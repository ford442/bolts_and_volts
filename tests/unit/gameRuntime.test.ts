import { afterEach, describe, expect, it, vi } from 'vitest';
import { BINDINGS_KEY, defaultBindings } from '../../src/game/bindings';
import type { EditorListener } from '../../src/game/editorHost';
import { decodeReplay } from '../../src/game/replay';
import { REPLAYS_KEY } from '../../src/game/replayStore';
import { INITIAL_VOLUME } from '../../src/game/runtime/GameRuntime';
import { PROGRESS_KEY } from '../../src/game/session';
import { DEFAULT_LEVELS } from '../../src/lib/levelManifest';
import { encodeLevelShare } from '../../src/lib/levelShare';
import { harness, levelJson, settle, type HarnessOptions } from './runtimeFakes';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const boot = async (options: HarnessOptions = {}) => {
  const h = harness(options);
  return { h, ...(await h.boot()) };
};
type Booted = Awaited<ReturnType<typeof boot>>;

const onLevel = ({ state }: Booted, id: string, name: string) =>
  vi.waitFor(() => expect([state().currentLevelId, state().metadata.id, state().metadata.name]).toEqual([id, id, name]));
/** A `loadLevel` control has no promise: wait until it has landed. */
const loadLevel = async (t: Booted, id: string, name: string) => {
  t.runtime.controls.loadLevel(id);
  await onLevel(t, id, name);
  await settle();
};
const stored = (t: Booted, key: string) => JSON.parse(t.h.data.get(key) ?? 'null');
const press = ({ runtime }: Booted, action: 'pause' | 'restart') => {
  runtime.actions.press(action, 'test');
  runtime.actions.release(action, 'test');
};
/** A full run of `ticks` on the level being played, up to its goal. */
const finish = (t: Booted, ticks: number) => {
  t.h.frames(ticks);
  t.h.game.complete({ ticks });
};

describe('boot', () => {
  it('goes from loading to ready on the first level, with the loop running', async () => {
    const h = harness();
    const runtime = h.create();
    expect(runtime.getState().boot).toEqual({ phase: 'loading' });
    expect(h.games).toHaveLength(0);
    const t = { h, ...(await h.boot()) };
    expect(t.state()).toMatchObject({ boot: { phase: 'ready' }, phase: 'playing', currentLevelId: 'a', finishedCount: 0, editorHost: null, editorMode: null });
    expect(t.state().levels.map((level) => level.id)).toEqual(['a', 'b', 'c']);
    expect(h.game.names).toEqual(['Alpha']);
    expect(h.loops).toBe(1);
    h.frames(3);
    expect(h.game.updates).toBeGreaterThan(0);
    expect(h.devices.polls).toBeGreaterThan(0);
    expect(h.audio.volume).toEqual([INITIAL_VOLUME]);
  });

  it('starts where the player left off and puts the saved checkpoint back', async () => {
    const t = await boot({ storage: { [PROGRESS_KEY]: JSON.stringify({ completed: ['a'], checkpoints: { b: 1 }, bests: {} }) } });
    expect(t.state()).toMatchObject({ currentLevelId: 'b', finishedCount: 1 });
    expect(t.h.game.restored).toEqual([1]);
  });

  it('reports a module that cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await boot({ loadModule: () => Promise.reject(new Error('no wasm here')) });
    expect(t.state().boot).toEqual({ phase: 'error', message: 'no wasm here' });
    expect(t.h.loops).toBe(0);
    expect(() => t.stop()).not.toThrow();
  });

  it('plays the built-in list when the manifest is missing', async () => {
    const t = await boot({ files: { 'levels/manifest.json': undefined, [`levels/${DEFAULT_LEVELS[0].file}`]: levelJson('Fallback') } });
    expect(t.state().boot).toEqual({ phase: 'ready' });
    expect(t.state().levels).toBe(DEFAULT_LEVELS);
    expect(t.h.game.names).toEqual(['Fallback']);
  });

  it('plays the built-in list when the manifest is not readable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness({ files: { [`levels/${DEFAULT_LEVELS[0].file}`]: levelJson('Fallback') } });
    const fetch = h.ports.fetch;
    h.ports.fetch = (url) => (url.includes('manifest') ? Promise.reject(new TypeError('offline')) : fetch(url));
    const t = await h.boot();
    expect(t.state().boot).toEqual({ phase: 'ready' });
    expect(t.state().levels).toBe(DEFAULT_LEVELS);
  });

  it('names a sound that failed, without holding up the game', async () => {
    const t = await boot({ failedSounds: ['jump'] });
    await vi.waitFor(() => expect(t.state().audioStatus).toEqual({ pending: false, failed: ['jump'] }));
    expect(t.state().boot).toEqual({ phase: 'ready' });
  });

  it('boots without a sound table', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = await boot({ files: { 'audio/sfx.json': undefined } });
    await vi.waitFor(() => expect(t.state().audioStatus).toEqual({ pending: false, failed: ['sound table'] }));
    expect(t.state().boot).toEqual({ phase: 'ready' });
  });

  it('plays the sounds the game asks for and hands the canvas size to the renderer before drawing', async () => {
    const t = await boot();
    t.h.game.playSound('jump');
    expect(t.h.audio.sounds).toEqual(['jump']);
    const size = { width: 640, height: 360, pixelRatio: 1 };
    t.h.resize(size);
    expect(t.h.renderer.sizes).toEqual([]);
    t.h.frames(1);
    expect(t.h.renderer.sizes).toEqual([size]);
  });
});

describe('teardown', () => {
  it('releases everything it created', async () => {
    const t = await boot({ search: '?e2e' });
    expect(t.h.page.hook).not.toBeNull();
    t.stop();
    expect(t.h.loops).toBe(0);
    expect(t.h.games.map((game) => game.deleted)).toEqual([true, true]);
    expect([t.h.renderer.disposed, t.h.audio.disposed, t.h.devices.disposed]).toEqual([1, 1, 1]);
    expect(t.h.listenerCount()).toBe(0);
    expect(t.h.page.hook).toBeNull();
    press(t, 'pause');
    expect(t.state().phase).toBe('playing');
  });

  it('survives a mount torn down before the module arrives (StrictMode), leaving one game', async () => {
    const h = harness();
    const runtime = h.create();
    runtime.start(h.surface)();
    runtime.start(h.surface);
    await vi.waitFor(() => expect(runtime.getState().boot).toEqual({ phase: 'ready' }));
    await settle();
    expect(h.games).toHaveLength(2); // the live game and the ghost's
    expect(h.loops).toBe(1);
    expect(h.renderer.created).toBe(1);
    expect([h.audio.created, h.audio.disposed, h.devices.live]).toEqual([2, 1, 1]);
  });

  it('drops a load that lands after teardown', async () => {
    const t = await boot();
    t.h.hold('levels/b.json');
    t.runtime.controls.loadLevel('b');
    t.stop();
    t.h.release('levels/b.json');
    await settle();
    expect(t.h.game.names).toEqual(['Alpha']);
  });
});

describe('level switches', () => {
  it('lands only the newest of rapid switches', async () => {
    const t = await boot();
    t.h.hold('levels/b.json');
    t.runtime.controls.loadLevel('b');
    t.runtime.controls.loadLevel('c');
    await onLevel(t, 'c', 'Gamma');
    t.h.release('levels/b.json');
    await settle();
    expect(t.h.game.names).toEqual(['Alpha', 'Gamma']);
    expect(t.state().currentLevelId).toBe('c');
  });

  it('leaves the pause to the newest load', async () => {
    const t = await boot();
    t.runtime.controls.togglePause();
    t.h.hold('levels/b.json');
    t.h.hold('levels/c.json');
    t.runtime.controls.loadLevel('b');
    t.runtime.controls.loadLevel('c');
    t.h.release('levels/b.json');
    await settle();
    expect(t.state().phase).toBe('paused');
    t.h.release('levels/c.json');
    await vi.waitFor(() => expect(t.state().phase).toBe('playing'));
  });

  it('starts no load under the settings screen', async () => {
    const t = await boot();
    t.runtime.controls.openSettings();
    t.runtime.controls.loadLevel('b');
    t.runtime.controls.selectLevel(1);
    await settle();
    expect(t.h.game.names).toEqual(['Alpha']);
    expect(t.state()).toMatchObject({ phase: 'paused', settingsOpen: true });
  });

  it('lets a load already in flight land under the settings screen', async () => {
    const t = await boot();
    t.h.hold('levels/b.json');
    t.runtime.controls.loadLevel('b');
    t.runtime.controls.openSettings();
    t.h.release('levels/b.json');
    await onLevel(t, 'b', 'Beta');
    await settle();
    expect(t.state()).toMatchObject({ phase: 'playing', settingsOpen: true });
    t.runtime.controls.closeSettings();
    expect(t.state()).toMatchObject({ phase: 'playing', settingsOpen: false });
  });

  it('selects by manifest index and ignores one out of range', async () => {
    const t = await boot();
    t.runtime.controls.selectLevel(7);
    t.runtime.controls.selectLevel(-1);
    t.runtime.controls.selectLevel(2);
    await onLevel(t, 'c', 'Gamma');
    expect(t.h.game.names).toEqual(['Alpha', 'Gamma']);
  });

  it('restarts from the spawn with a fresh fetch and forgets the checkpoint', async () => {
    const t = await boot();
    t.h.game.reachCheckpoint(1);
    expect(stored(t, PROGRESS_KEY).checkpoints).toEqual({ a: 1 });
    press(t, 'restart');
    await vi.waitFor(() => expect(t.h.game.names).toHaveLength(2));
    expect(t.h.requests.at(-1)).toMatch(/levels\/a\.json\?ts=1234$/);
    expect(t.h.game.restored).toEqual([]);
    expect(stored(t, PROGRESS_KEY).checkpoints).toEqual({});
  });

  it('resumes from the saved checkpoint when the level is picked again', async () => {
    const t = await boot();
    t.h.game.reachCheckpoint(1);
    await loadLevel(t, 'b', 'Beta');
    await loadLevel(t, 'a', 'Alpha');
    expect(t.h.game.restored).toEqual([1]);
  });

  it('credits a goal to the level the simulation holds while the next one is still loading', async () => {
    const t = await boot();
    t.h.hold('levels/b.json');
    t.runtime.controls.loadLevel('b');
    finish(t, 2);
    expect(stored(t, PROGRESS_KEY).completed).toEqual(['a']);
  });
});

describe('level complete', () => {
  it('shows the run and merges it into the best', async () => {
    const t = await boot();
    finish(t, 5);
    expect(t.state()).toMatchObject({ phase: 'complete', finishedCount: 1, dialogue: null });
    expect(t.state().completedRun).toMatchObject({ run: { ticks: 5 }, best: { ticks: 5 }, previous: null });
    const updates = t.h.game.updates;
    t.h.frames(5);
    expect(t.h.game.updates).toBe(updates);
  });

  it('is not lifted by Escape, and Next follows the route to its end', async () => {
    const t = await boot();
    finish(t, 2);
    press(t, 'pause');
    expect(t.state().phase).toBe('complete');
    await loadLevel(t, 'b', 'Beta');
    expect(t.state()).toMatchObject({ phase: 'playing', completedRun: null });
    finish(t, 2);
    expect(t.state()).toMatchObject({ phase: 'complete', finishedCount: 2 });
  });

  it('warns when the route names a level that is not there', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = await boot();
    await loadLevel(t, 'c', 'Gamma');
    finish(t, 2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"ghost"'));
  });

  it('then Reload plays the level again against its best', async () => {
    const t = await boot();
    finish(t, 4);
    t.runtime.controls.restart();
    await vi.waitFor(() => expect(t.state().phase).toBe('playing'));
    expect(t.state().completedRun).toBeNull();
    t.h.frames(1);
    finish(t, 9);
    expect(t.state().completedRun?.previous).toMatchObject({ ticks: 4 });
    expect(t.state().completedRun?.best).toMatchObject({ ticks: 4 });
  });

  it('Reset progress forgets progress and replays and goes to the first level', async () => {
    const t = await boot();
    finish(t, 3);
    await loadLevel(t, 'b', 'Beta');
    t.runtime.controls.resetProgress();
    await onLevel(t, 'a', 'Alpha');
    expect(t.state()).toMatchObject({ finishedCount: 0, replays: { best: {}, imported: {}, ghost: 'best' } });
    expect(t.h.data.has(PROGRESS_KEY)).toBe(false);
    expect(t.h.data.has(REPLAYS_KEY)).toBe(false);
  });
});

describe('replays and the ghost', () => {
  it('keeps a full run as the best and races it on the next start', async () => {
    const t = await boot();
    finish(t, 6);
    const replay = t.state().completedRun?.replay;
    expect(replay).toMatchObject({ full: true, newBest: true, ghostTicks: null });
    expect(stored(t, REPLAYS_KEY).best.a).toEqual({ code: replay?.code, ticks: 6 });
    expect(t.h.ghost.loaded).toEqual([]);

    t.runtime.controls.restart();
    await vi.waitFor(() => expect(t.state().phase).toBe('playing'));
    expect(t.h.ghost.names).toEqual(['Alpha']);
    t.h.frames(4);
    expect(t.h.ghost.updates).toBe(t.h.game.updates - 6);
    finish(t, 8);
    expect(t.state().completedRun?.replay).toMatchObject({ newBest: false, ghostTicks: 6 });
  });

  it('does not keep or race a run resumed from a checkpoint', async () => {
    const t = await boot({ storage: { [PROGRESS_KEY]: JSON.stringify({ completed: [], checkpoints: { a: 0 }, bests: {} }) } });
    finish(t, 3);
    expect(t.state().completedRun?.replay).toMatchObject({ full: false, newBest: false });
    expect(t.h.data.has(REPLAYS_KEY)).toBe(false);
  });

  it('refuses an import before the game is up', async () => {
    const h = harness();
    const runtime = h.create();
    expect(await runtime.controls.importReplay('bv1.x')).toEqual({ ok: false, error: 'The game is still loading.' });
  });

  it('imports a replay by playing it in a scratch game, and shows it as the ghost', async () => {
    const t = await boot();
    finish(t, 6);
    const code = t.state().completedRun!.replay!.code;
    t.h.scratchGamesCompleteAfter(6);
    const outcome = await t.runtime.controls.importReplay(code);
    expect(outcome).toMatchObject({ ok: true, ticks: 6, levelName: 'Alpha' });
    expect(t.state().replays.ghost).toBe('imported');
    expect(stored(t, REPLAYS_KEY).imported.a.ticks).toBe(6);
    expect(t.h.games.at(-1)?.deleted).toBe(true);
    expect(decodeReplay(stored(t, REPLAYS_KEY).imported.a.code).ok).toBe(true);
  });

  it('keeps what was stored when an import is not a replay', async () => {
    const t = await boot();
    const before = t.state().replays;
    expect(await t.runtime.controls.importReplay('not a replay')).toMatchObject({ ok: false });
    expect(t.state().replays).toBe(before);
  });

  it('honours the ghost being turned off, and remembers it', async () => {
    const t = await boot();
    finish(t, 4);
    t.runtime.controls.setGhostMode('off');
    t.runtime.controls.restart();
    await vi.waitFor(() => expect(t.state().phase).toBe('playing'));
    expect(t.h.ghost.loaded).toEqual([]);
    expect(t.h.create().getState().replays.ghost).toBe('off');
  });
});

describe('pause, settings and shell actions', () => {
  it('Escape stops the ticks and lets them go again', async () => {
    const t = await boot();
    press(t, 'pause');
    expect(t.state().phase).toBe('paused');
    expect(t.runtime.controls.isPaused()).toBe(true);
    const updates = t.h.game.updates;
    t.h.frames(5);
    expect(t.h.game.updates).toBe(updates);
    press(t, 'pause');
    t.h.frames(5);
    expect(t.h.game.updates).toBeGreaterThan(updates);
  });

  it('Escape closes the settings, and R does nothing under them', async () => {
    const t = await boot();
    t.runtime.controls.openSettings();
    press(t, 'restart');
    await settle();
    expect(t.h.game.names).toEqual(['Alpha']);
    press(t, 'pause');
    expect(t.state()).toMatchObject({ settingsOpen: false, phase: 'playing' });
  });

  it('pauses when the tab is hidden and lets go of the pads', async () => {
    const t = await boot();
    t.h.hideTab();
    expect(t.state().phase).toBe('paused');
    expect(t.h.devices.released).toBe(1);
    t.runtime.controls.resume();
    expect(t.state().phase).toBe('playing');
  });

  it('reloads the page for a new share link pasted over the game, once', async () => {
    const t = await boot();
    t.h.changeHash('#somewhere');
    expect(t.h.page.reloads).toBe(0);
    t.h.changeHash('#level=bvl1.abc');
    t.h.changeHash('#level=bvl1.abc');
    expect(t.h.page.reloads).toBe(1);
  });
});

describe('what the player sets', () => {
  it('keeps the volume across a remount', async () => {
    const t = await boot();
    t.runtime.controls.setVolume(0.2);
    t.runtime.controls.resumeAudio();
    expect(t.state().volume).toBe(0.2);
    expect([t.h.audio.volume.at(-1), t.h.audio.resumed]).toEqual([0.2, 1]);
    t.stop();
    const stop = t.runtime.start(t.h.surface);
    expect(t.h.audio.volume.at(-1)).toBe(0.2);
    stop();
  });

  it('persists bindings, and the next runtime reads them', async () => {
    const t = await boot();
    const bindings = defaultBindings();
    bindings.keyboard.jump = ['KeyW'];
    t.runtime.controls.setBindings(bindings);
    expect(t.state().bindings).toBe(bindings);
    expect(stored(t, BINDINGS_KEY).keyboard.jump).toEqual(['KeyW']);
    expect(t.h.create().getState().bindings.keyboard.jump).toEqual(['KeyW']);
  });
});

describe('dialogue and notifications', () => {
  it('shows a line, restarts it on a repeat, and clears it on a load', async () => {
    const t = await boot();
    t.h.game.talk(9);
    expect(t.state().dialogue).toBeNull();
    t.h.game.talk(0);
    const first = t.state().dialogue;
    expect(first).toMatchObject({ text: 'Hello from Alpha', speaker: 'Volts' });
    t.h.game.talk(0);
    expect(t.state().dialogue?.key).toBe(first!.key + 1);
    t.runtime.controls.dismissDialogue();
    expect(t.state().dialogue).toBeNull();
    t.h.game.talk(0);
    await loadLevel(t, 'b', 'Beta');
    expect(t.state().dialogue).toBeNull();
  });

  it('tells subscribers about transitions, never about frames', async () => {
    const t = await boot();
    await vi.waitFor(() => expect(t.state().audioStatus.pending).toBe(false));
    const listener = vi.fn();
    t.runtime.subscribe(listener);
    const before = t.state();
    t.h.frames(120);
    expect(t.h.game.updates).toBeGreaterThan(100);
    expect(listener).not.toHaveBeenCalled();
    expect(t.state()).toBe(before);
    press(t, 'pause');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('a shared level link', () => {
  const shared = async (level: unknown = levelJson('Linked'), extra: HarnessOptions = {}) =>
    boot({ hash: `#level=${await encodeLevelShare(level)}`, ...extra });

  it('plays the linked level as a custom one', async () => {
    const t = await shared();
    expect(t.h.game.names).toEqual(['Linked']);
    expect(t.state()).toMatchObject({ customLevel: { id: 'shared-level', name: 'Linked' }, currentLevelId: 'shared-level', phase: 'playing' });
  });

  it('writes no progress and no replays', async () => {
    const t = await shared();
    t.h.game.reachCheckpoint(0);
    finish(t, 4);
    expect(t.state()).toMatchObject({ phase: 'complete', finishedCount: 0 });
    expect(t.state().completedRun).toEqual({ run: expect.objectContaining({ ticks: 4 }), best: expect.anything(), previous: null, replay: null });
    expect(t.h.data.has(PROGRESS_KEY)).toBe(false);
    expect(t.h.data.has(REPLAYS_KEY)).toBe(false);
    expect(t.h.ghost.loaded).toEqual([]);
  });

  it('restarts the linked level, without fetching a file', async () => {
    const t = await shared();
    const requests = t.h.requests.length;
    press(t, 'restart');
    await vi.waitFor(() => expect(t.h.game.names).toEqual(['Linked', 'Linked']));
    expect(t.h.requests).toHaveLength(requests);
  });

  it('is left behind by picking a manifest level', async () => {
    const t = await shared();
    await loadLevel(t, 'b', 'Beta');
    expect(t.state().customLevel).toBeNull();
    finish(t, 3);
    expect(stored(t, PROGRESS_KEY).completed).toEqual(['b']);
  });

  it('that cannot be opened says so and starts the campaign', async () => {
    const t = await boot({ hash: '#level=bvl1.!!!' });
    expect(t.state().notice).toMatch(/^Could not open the shared level:/);
    expect(t.state().customLevel).toBeNull();
    expect(t.h.game.names).toEqual(['Alpha']);
    t.runtime.controls.dismissNotice();
    expect(t.state().notice).toBeNull();
  });
});

describe('the editor', () => {
  const editor = async () => {
    const t = await boot({ editMode: true, hash: '#level=bvl1.ignored' });
    const host = t.state().editorHost!;
    const listener = { onShellAction: vi.fn<EditorListener['onShellAction']>(), onPlaytestComplete: vi.fn<EditorListener['onPlaytestComplete']>() };
    host.setListener(listener);
    return { ...t, host, listener };
  };

  it('starts in edit mode with the simulation standing still, and ignores a hidden tab', async () => {
    const t = await editor();
    expect(t.state()).toMatchObject({ editorMode: 'edit', phase: 'playing', notice: null });
    expect(t.host.levels().map((level) => level.id)).toEqual(['a', 'b', 'c']);
    t.h.frames(5);
    expect(t.h.game.updates).toBe(0);
    t.h.hideTab();
    expect(t.state().phase).toBe('playing');
  });

  it('gets Pause and Restart itself', async () => {
    const t = await editor();
    press(t, 'pause');
    press(t, 'restart');
    expect(t.listener.onShellAction.mock.calls).toEqual([['pause'], ['restart']]);
    expect(t.state().phase).toBe('playing');
  });

  it('playtests its draft: no progress, the result goes to the editor, and the simulation waits', async () => {
    const t = await editor();
    expect(await t.host.playtest(levelJson('Draft'), 'Draft')).toBe(true);
    expect(t.state()).toMatchObject({ editorMode: 'playtest', customLevel: { id: 'editor-draft', name: 'Draft' } });
    finish(t, 4);
    expect(t.listener.onPlaytestComplete).toHaveBeenCalledWith(expect.objectContaining({ ticks: 4 }));
    expect(t.state()).toMatchObject({ phase: 'playing', completedRun: null });
    expect(t.h.data.has(PROGRESS_KEY)).toBe(false);
    const updates = t.h.game.updates;
    t.h.frames(5);
    expect(t.h.game.updates).toBe(updates);

    await t.host.playtest(levelJson('Draft'), 'Draft');
    t.h.frames(3);
    expect(t.h.game.updates).toBeGreaterThan(updates);
  });

  it('goes back to editing from a paused playtest', async () => {
    const t = await editor();
    await t.host.playtest(levelJson('Draft'), 'Draft');
    t.h.hideTab();
    expect(t.state().phase).toBe('paused');
    t.host.setMode('edit');
    expect(t.state()).toMatchObject({ editorMode: 'edit', phase: 'playing', dialogue: null });
  });

  it('draws through the decorator and fetches manifest levels fresh', async () => {
    const t = await editor();
    const decorate = vi.fn();
    t.host.setDecorator(decorate);
    t.h.frames(2);
    expect(decorate).toHaveBeenCalledTimes(2);
    expect(await t.host.fetchLevel('b')).toMatchObject({ name: 'Beta' });
    expect(t.h.requests.at(-1)).toMatch(/levels\/b\.json\?ts=1234$/);
    await expect(t.host.fetchLevel('nope')).rejects.toThrow('No level "nope"');
  });
});

describe('the ?e2e hook', () => {
  it('starts frozen and unfreezes to play a replay through the loop', async () => {
    const t = await boot({ search: '?e2e' });
    const hook = t.h.page.hook!;
    t.h.frames(5);
    expect(t.h.game.updates).toBe(0);
    expect(hook.levels()).toEqual(['a', 'b', 'c']);
    hook.freeze(false);
    finish(t, 4);
    const code = t.state().completedRun!.replay!.code;
    const played = hook.play('a', code);
    await vi.waitFor(() => expect(t.state().phase).toBe('playing'));
    await settle();
    finish(t, 4);
    expect(await played).toMatchObject({ completed: true });
    expect(await hook.load('b')).toBe(true);
    expect(hook.ticks()).toBeGreaterThan(0);
  });
});
