import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLevelLoader, type LevelLoaderDeps, type LevelMetadata } from '../../src/game/levelLoader';
import type { SceneAssets } from '../../src/game/loop';
import { emptyProgress, type Progress } from '../../src/game/session';
import type { BackgroundLayer, DecorLayers } from '../../src/gl/scene';
import type { TextureObject } from '../../src/gl/textures';
import type { CoreLevel } from '../../src/lib/levelData';
import type { LevelManifestEntry } from '../../src/lib/levelManifest';

const LEVELS: LevelManifestEntry[] = [
  { id: 'a', file: 'a.json', name: 'Level A' },
  { id: 'b', file: 'b.json', name: 'Level B', author: 'Manifest Author' },
];

const levelJson = (name: string) => ({
  name,
  spawn: { x: 0, y: 0 },
  platforms: [{ position: { x: 0, y: -1 }, size: { x: 4, y: 0.5 } }],
  goals: [{ position: { x: 3, y: 0 }, size: { x: 1, y: 1 } }],
  checkpoints: [{ position: { x: 1, y: 0 }, size: { x: 1, y: 1 } }],
  dialogue: [{ position: { x: 1, y: 0 }, size: { x: 1, y: 1 }, text: ' Mind the gap. ', speaker: 'Volts' }],
  author: 'File Author',
});

type Deferred = { resolve: (value: { ok: boolean; status: number; json(): Promise<unknown> }) => void };

const setup = (files: Record<string, unknown>, initialProgress: Progress = emptyProgress()) => {
  const texture = {} as TextureObject;
  const assets: SceneAssets = {
    playerTexture: texture, platformTexture: texture, backgroundLayers: [], decorLayers: { distant: [], mid: [], foreground: [] },
    platforms: [], platformVisualFlags: [], goals: [], launchers: [],
  };
  const loaded: CoreLevel[] = [];
  const started: { levelId: string; level: CoreLevel; checkpoint: number | null }[] = [];
  const restored: number[] = [];
  let knownCheckpoints = 1;
  let refuse = false;
  let progress = initialProgress;
  const events: string[] = [];
  const metadata: LevelMetadata[] = [];
  const pending = new Map<string, Deferred>();
  const deps: LevelLoaderDeps = {
    fetch: (url) => {
      const file = url.replace(/^.*levels\//, '').replace(/\?.*$/, '');
      if (file in files) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(structuredClone(files[file])) });
      if (file.startsWith('slow-')) return new Promise((resolve) => pending.set(file, { resolve }));
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new Error('no body')) });
    },
    loadLevel: (level) => {
      if (refuse) return false;
      loaded.push(level);
      return true;
    },
    game: {
      restoreCheckpoint: (index: number) => { restored.push(index); return index < knownCheckpoints; },
    },
    levels: () => LEVELS,
    assets,
    loadBackgroundLayers: async (configs) => configs.map((c) => ({ ...c, texture }) as BackgroundLayer),
    loadDecorLayers: async () => ({ distant: [], mid: [], foreground: [] }) as DecorLayers,
    progress: () => progress,
    saveProgress: (next) => { progress = next; },
    playMusic: (url) => events.push(`music ${url}`),
    disposed: () => false,
    onTarget: (id) => events.push(`target ${id}`),
    onSimLevel: (id) => events.push(`sim ${id}`),
    onSimLoaded: ({ levelId, level, checkpoint }) => { started.push({ levelId, level, checkpoint }); },
    onDialogue: (lines) => events.push(`dialogue ${lines.map((line) => `${line.speaker}: ${line.text}`).join(' | ')}`),
    onIssues: (issues) => events.push(issues ? `issues ${issues.errors}/${issues.warnings}` : 'no issues'),
    onMetadata: (m) => metadata.push(m),
    now: () => 42,
  };
  return {
    deps, assets, loaded, started, restored, events, metadata, pending,
    progress: () => progress,
    refuseLevels: () => { refuse = true; },
    setKnownCheckpoints: (n: number) => { knownCheckpoints = n; },
  };
};

afterEach(() => vi.restoreAllMocks());

describe('createLevelLoader', () => {
  it('loads a level into the game and the scene, and reports its metadata', async () => {
    const rig = setup({ 'a.json': levelJson('From File') });
    const fetchSpy = vi.spyOn(rig.deps, 'fetch');
    const { load } = createLevelLoader(rig.deps);
    expect(await load('a')).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(expect.stringMatching(/levels\/a\.json$/));
    expect(rig.loaded).toHaveLength(1);
    expect(rig.assets.platforms).toBe(rig.loaded[0].platforms);
    expect(rig.assets.goals).toEqual([{ position: { x: 3, y: 0 }, size: { x: 1, y: 1 } }]);
    expect(rig.assets.platformVisualFlags).toEqual([true]);
    expect(rig.events).toEqual(['target a', 'no issues', 'sim a', 'dialogue Volts: Mind the gap.', 'music ./background-music.mp3']);
    expect(rig.loaded[0].dialogue).toEqual([{ position: { x: 1, y: 0 }, size: { x: 1, y: 1 } }]);
    // The run's start (where a recording begins) is reported with the level the simulation holds, from the spawn.
    expect(rig.started).toEqual([{ levelId: 'a', level: rig.loaded[0], checkpoint: null }]);
    expect(rig.metadata).toEqual([{ id: 'a', name: 'From File', description: '', author: 'File Author' }]);
  });

  it('cache-busts on request and reports validation issues', async () => {
    const rig = setup({ 'b.json': { platforms: [] } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'groupCollapsed').mockImplementation(() => {});
    vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(rig.deps, 'fetch');
    const { load } = createLevelLoader(rig.deps);
    await load('b', { cacheBust: true });
    expect(fetchSpy).toHaveBeenCalledWith(expect.stringMatching(/levels\/b\.json\?ts=42$/));
    expect(rig.events.some((e) => e.startsWith('issues '))).toBe(true);
    expect(rig.metadata.at(-1)).toMatchObject({ id: 'b', name: 'Level B', author: 'Manifest Author' });
  });

  it('keeps the previous level on an HTTP error, with the default background and the manifest metadata', async () => {
    const rig = setup({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { load } = createLevelLoader(rig.deps);
    expect(await load('b')).toBe(true);
    expect(rig.loaded).toEqual([]);
    expect(rig.events).toEqual(['target b', 'issues 1/0']);
    expect(rig.assets.backgroundLayers).toHaveLength(1);
    expect(rig.metadata).toEqual([{ id: 'b', name: 'Level B', description: '', author: 'Manifest Author' }]);
  });

  it('takes the name and description from the file, else from the manifest', async () => {
    const { name: _name, ...nameless } = levelJson('unused');
    const rig = setup({ 'a.json': { ...levelJson('  Padded  '), description: ' Words. ' }, 'b.json': nameless });
    const { load } = createLevelLoader(rig.deps);
    await load('a');
    await load('b');
    expect(rig.metadata.map(({ name, description }) => [name, description])).toEqual([['Padded', 'Words.'], ['Level B', '']]);
  });

  it('a level the simulation refuses is a failed load: nothing starts, and the previous geometry stays', async () => {
    const rig = setup({ 'a.json': levelJson('A') });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    rig.refuseLevels();
    expect(await createLevelLoader(rig.deps).load('a')).toBe(true); // the latest load, ended with the default background
    expect(rig.started).toEqual([]);
    expect(rig.events).toEqual(['target a', 'no issues', 'issues 1/0']);
    expect(rig.assets.platforms).toEqual([]);
    expect(errors.mock.calls.flat().join(' ')).toMatch(/simulation refused the level/);
  });

  it('restores a saved checkpoint, forgets one the level no longer has, and forgets it on a restart', async () => {
    const files = { 'a.json': levelJson('A') };
    const saved: Progress = { completed: [], checkpoints: { a: 0 }, bests: {} };

    const resume = setup(files, saved);
    await createLevelLoader(resume.deps).load('a');
    expect(resume.restored).toEqual([0]);
    expect(resume.started.map((start) => start.checkpoint)).toEqual([0]); // the run resumes from checkpoint 0
    expect(resume.progress().checkpoints).toEqual({ a: 0 });

    const edited = setup(files, saved);
    edited.setKnownCheckpoints(0);
    await createLevelLoader(edited.deps).load('a');
    expect(edited.restored).toEqual([0]);
    expect(edited.started.map((start) => start.checkpoint)).toEqual([null]);
    expect(edited.progress().checkpoints).toEqual({});

    const restart = setup(files, saved);
    await createLevelLoader(restart.deps).load('a', { restart: true });
    expect(restart.restored).toEqual([]);
    expect(restart.started.map((start) => start.checkpoint)).toEqual([null]);
    expect(restart.progress().checkpoints).toEqual({});
  });

  it('a slow earlier load that a later one replaced changes nothing and resolves false', async () => {
    const levels: LevelManifestEntry[] = [{ id: 'slow', file: 'slow-1.json' }, { id: 'a', file: 'a.json' }];
    const rig = setup({ 'a.json': levelJson('A') });
    rig.deps.levels = () => levels;
    const { load } = createLevelLoader(rig.deps);
    const slow = load('slow');
    await Promise.resolve();
    expect(await load('a')).toBe(true);
    rig.pending.get('slow-1.json')!.resolve({ ok: true, status: 200, json: () => Promise.resolve(levelJson('Slow')) });
    expect(await slow).toBe(false);
    expect(rig.loaded.map((l) => l.name)).toEqual(['A']);
    expect(rig.metadata.map((m) => m.name)).toEqual(['A']);
  });
  it('loads a level object without fetching (a playtest, a shared link), and it wins over a slower file load', async () => {
    const rig = setup({}, { ...emptyProgress(), checkpoints: { draft: 0 } });
    rig.deps.levels = () => [{ id: 'slow', file: 'slow-2.json' }];
    const fetchSpy = vi.spyOn(rig.deps, 'fetch');
    const { load, loadData } = createLevelLoader(rig.deps);
    const slow = load('slow');
    await Promise.resolve();
    expect(await loadData(levelJson('Draft'), { id: 'draft', file: 'editor draft', name: 'Draft' })).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1); // only the slow file
    expect(rig.loaded.map((l) => l.name)).toEqual(['Draft']);
    expect(rig.assets.platforms).toBe(rig.loaded[0].platforms);
    // Always from the spawn: no saved checkpoint is restored.
    expect(rig.restored).toEqual([]);
    expect(rig.started).toEqual([{ levelId: 'draft', level: rig.loaded[0], checkpoint: null }]);
    expect(rig.metadata.at(-1)).toMatchObject({ id: 'draft', name: 'Draft', author: 'File Author' });
    rig.pending.get('slow-2.json')!.resolve({ ok: true, status: 200, json: () => Promise.resolve(levelJson('Late')) });
    expect(await slow).toBe(false);
    expect(rig.loaded.map((l) => l.name)).toEqual(['Draft']);
  });
});
