import { describe, expect, it } from 'vitest';
import {
  initialSession, isSimPaused, phaseOf, routeShellAction, sessionView, transition,
  type PhaseName, type SessionEvent, type SessionState, type ShellRoute,
} from '../../src/game/runtime/sessionMachine';

const state = (patch: Partial<SessionState> = {}): SessionState => ({ ...initialSession(false), ...patch });
const run = (from: SessionState, ...events: (SessionEvent | SessionEvent['type'])[]): SessionState =>
  events.reduce<SessionState>((s, e) => transition(s, typeof e === 'string' ? ({ type: e } as SessionEvent) : e), from);
const settings = { resumeOnClose: true };

describe('session machine: single transitions', () => {
  const cases: [string, Partial<SessionState>, SessionEvent, Partial<SessionState>][] = [
    ['the pause key pauses', {}, { type: 'pause-toggled' }, { run: 'paused' }],
    ['the pause key resumes', { run: 'paused' }, { type: 'pause-toggled' }, { run: 'playing' }],
    ['the pause key cannot lift a finished level', { run: 'complete' }, { type: 'pause-toggled' }, {}],
    ['Resume lifts a pause', { run: 'paused' }, { type: 'resumed' }, { run: 'playing' }],
    ['a landed load ends the complete screen', { run: 'complete' }, { type: 'level-loaded' }, { run: 'playing' }],
    ['a landed load ends a pause', { run: 'paused' }, { type: 'level-loaded' }, { run: 'playing' }],
    ['a hidden tab pauses play', {}, { type: 'tab-hidden' }, { run: 'paused' }],
    ['a hidden tab leaves the complete screen', { run: 'complete' }, { type: 'tab-hidden' }, {}],
    ['a hidden tab does nothing in the editor\'s edit mode', { mode: 'edit' }, { type: 'tab-hidden' }, {}],
    ['a hidden tab pauses a playtest', { mode: 'playtest' }, { type: 'tab-hidden' }, { run: 'paused' }],
    ['settings from play pause and remember to resume', {}, { type: 'settings-opened' }, { settings: { resumeOnClose: true }, run: 'paused' }],
    ['settings from the pause screen return there', { run: 'paused' }, { type: 'settings-opened' }, { settings: { resumeOnClose: false } }],
    ['settings over the complete screen', { run: 'complete' }, { type: 'settings-opened' }, { settings: { resumeOnClose: false } }],
    ['settings open twice is once', { settings, run: 'paused' }, { type: 'settings-opened' }, {}],
    ['closing settings resumes what they paused', { settings, run: 'paused' }, { type: 'settings-closed' }, { settings: null, run: 'playing' }],
    ['closing settings keeps an earlier pause', { settings: { resumeOnClose: false }, run: 'paused' }, { type: 'settings-closed' }, { settings: null }],
    ['closing settings keeps a finished level', { settings, run: 'complete' }, { type: 'settings-closed' }, { settings: null }],
    ['closing settings that are not open', { run: 'paused' }, { type: 'settings-closed' }, {}],
    ['a goal ends the level', {}, { type: 'goal-reached' }, { run: 'complete' }],
    ['a goal reached while paused still ends the level', { run: 'paused' }, { type: 'goal-reached' }, { run: 'complete' }],
    ['a goal in a playtest shows no complete screen', { mode: 'playtest' }, { type: 'goal-reached' }, { playtestDone: true }],
    ['a loaded level clears a finished playtest', { mode: 'playtest', playtestDone: true }, { type: 'sim-loaded' }, { playtestDone: false }],
    ['back to editing resumes and clears the playtest', { mode: 'playtest', run: 'paused', playtestDone: true }, { type: 'editor-mode-set', mode: 'edit' }, { mode: 'edit', run: 'playing', playtestDone: false }],
    ['setting playtest mode leaves the pause alone', { mode: 'edit', run: 'paused' }, { type: 'editor-mode-set', mode: 'playtest' }, { mode: 'playtest' }],
    ['asking for a playtest enters it', { mode: 'edit' }, { type: 'playtest-started' }, { mode: 'playtest' }],
  ];

  it.each(cases)('%s', (_name, from, event, expected) => {
    const before = state(from);
    const after = transition(before, event);
    expect(after).toEqual({ ...before, ...expected });
    // Structural sharing: an event that changes nothing returns the same object.
    if (Object.keys(expected).length === 0) expect(after).toBe(before);
  });
});

describe('session machine: sequences', () => {
  it('settings opened while paused, then closed, leaves the game paused', () => {
    expect(run(state(), 'pause-toggled', 'settings-opened', 'settings-closed')).toEqual(state({ run: 'paused' }));
  });

  it('settings opened from play, then closed, resumes', () => {
    expect(run(state(), 'settings-opened', 'settings-closed')).toEqual(state());
  });

  it('a tab hidden under settings opened from play still resumes on close', () => {
    expect(run(state(), 'settings-opened', 'tab-hidden', 'settings-closed')).toEqual(state());
  });

  it('level complete, then Reload: Escape does nothing until the load lands', () => {
    const complete = run(state(), 'goal-reached', 'pause-toggled', 'sim-loaded');
    expect(complete.run).toBe('complete');
    expect(run(complete, 'level-loaded').run).toBe('playing');
  });

  // Current behaviour, pinned: the shell refuses to *start* a load under the settings screen, but one already in
  // flight lifts the pause behind it when it lands.
  it('a level load that lands while settings are open plays behind them', () => {
    const landed = run(state(), 'settings-opened', 'level-loaded');
    expect(landed).toEqual(state({ settings }));
    expect(isSimPaused(landed)).toBe(false);
    expect(phaseOf(landed)).toBe('settings');
    expect(run(landed, 'settings-closed')).toEqual(state());
  });

  it('a playtest: goal, play again, back to editing', () => {
    const done = run(state({ mode: 'edit' }), 'playtest-started', 'sim-loaded', 'goal-reached');
    expect([done.run, done.playtestDone, isSimPaused(done)]).toEqual(['playing', true, true]);
    const again = run(done, 'playtest-started', 'sim-loaded', 'level-loaded');
    expect(isSimPaused(again)).toBe(false);
    const back = run(again, { type: 'editor-mode-set', mode: 'edit' });
    expect([phaseOf(back), isSimPaused(back)]).toEqual(['editor-edit', true]);
  });
});

describe('session machine: selectors', () => {
  const rows: [string, Partial<SessionState>, PhaseName, boolean, ShellRoute, ShellRoute][] = [
    // state, what is in front, simulation paused, where Esc goes, where R goes
    ['playing', {}, 'playing', false, 'toggle-pause', 'restart'],
    ['paused', { run: 'paused' }, 'paused', true, 'toggle-pause', 'restart'],
    ['complete', { run: 'complete' }, 'complete', true, 'toggle-pause', 'restart'],
    ['settings', { settings, run: 'paused' }, 'settings', true, 'close-settings', 'ignore'],
    ['editor, editing', { mode: 'edit' }, 'editor-edit', true, 'editor', 'editor'],
    ['editor, playtest', { mode: 'playtest' }, 'playtest', false, 'editor', 'editor'],
    ['editor, finished playtest', { mode: 'playtest', playtestDone: true }, 'playtest', true, 'editor', 'editor'],
    ['editor, settings over a paused playtest', { mode: 'playtest', run: 'paused', settings }, 'settings', true, 'editor', 'editor'],
  ];

  it.each(rows)('%s', (_name, patch, phase, paused, escape, restart) => {
    const s = state(patch);
    expect(phaseOf(s)).toBe(phase);
    expect(isSimPaused(s)).toBe(paused);
    expect(routeShellAction(s, 'pause')).toBe(escape);
    expect(routeShellAction(s, 'restart')).toBe(restart);
  });

  it('starts in edit mode at ?edit, and the shell sees it', () => {
    expect(sessionView(initialSession(true))).toEqual({ phase: 'playing', settingsOpen: false, editorMode: 'edit' });
    expect(sessionView(initialSession(false))).toEqual({ phase: 'playing', settingsOpen: false, editorMode: null });
  });
});
