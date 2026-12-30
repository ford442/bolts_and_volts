import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioManager, createAudioGraph } from '../../src/audio/AudioManager';

class FakeGain {
  gain = { setValueAtTime: vi.fn() };
  connect = vi.fn();
  disconnect = vi.fn();
}

class FakeSource {
  buffer: AudioBuffer | null = null;
  loop = false;
  playbackRate = { value: 1 };
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

class FakeContext {
  state = 'running';
  currentTime = 12;
  destination = {};
  gains: FakeGain[] = [];
  sources: FakeSource[] = [];
  createGain = vi.fn(() => {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain;
  });
  createBufferSource = vi.fn(() => {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  });
  decodeAudioData = vi.fn(async () => ({}) as AudioBuffer);
  resume = vi.fn(async () => { this.state = 'running'; });
  close = vi.fn(async () => { this.state = 'closed'; });
}

const response = (ok = true) => ({
  ok,
  status: ok ? 200 : 404,
  arrayBuffer: vi.fn(async () => new ArrayBuffer(1)),
}) as unknown as Response;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe('AudioManager', () => {
  let context: FakeContext;
  let manager: AudioManager;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    context = new FakeContext();
    vi.stubGlobal('window', { AudioContext: vi.fn(function () { return context; }) });
    fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response());
    vi.stubGlobal('fetch', fetchMock);
    manager = new AudioManager();
  });

  afterEach(() => {
    manager.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('creates separate music and SFX buses feeding only a master connected to the destination', () => {
    const fake = new FakeContext();
    const graph = createAudioGraph(fake as unknown as AudioContext);
    expect(graph.masterGain).toBe(fake.gains[0]);
    expect(graph.musicGain).toBe(fake.gains[1]);
    expect(graph.sfxGain).toBe(fake.gains[2]);
    expect(fake.gains[0].connect).toHaveBeenCalledExactlyOnceWith(fake.destination);
    expect(fake.gains[1].connect).toHaveBeenCalledExactlyOnceWith(fake.gains[0]);
    expect(fake.gains[2].connect).toHaveBeenCalledExactlyOnceWith(fake.gains[0]);
  });

  it('changes only the master volume', () => {
    manager.setVolume(0.35);
    expect(context.gains[0].gain.setValueAtTime).toHaveBeenCalledExactlyOnceWith(0.35, 12);
    expect(context.gains[1].gain.setValueAtTime).not.toHaveBeenCalled();
    expect(context.gains[2].gain.setValueAtTime).not.toHaveBeenCalled();
  });

  it('ignores unknown SFX names and keeps SFX silent until the context runs', async () => {
    manager.playSfx('missing');
    await manager.loadSfx('jump', './jump.mp3');
    context.state = 'suspended';
    manager.playSfx('jump');
    expect(context.sources).toHaveLength(0);
    expect(context.resume).not.toHaveBeenCalled();
    await manager.resumeContext();
    manager.playSfx('jump');
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0].buffer).not.toBeNull();
    expect(context.sources[0].connect).toHaveBeenCalledExactlyOnceWith(context.gains[2]);
    expect(context.sources[0].start).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('keeps eight reusable voice slots, stealing the oldest active voice', async () => {
    await manager.loadSfx('jump', './jump.mp3');
    for (let i = 0; i < 8; ++i) manager.playSfx('jump');
    const staleEnded = context.sources[0].onended;
    manager.playSfx('jump');
    expect(context.sources).toHaveLength(9);
    expect(context.sources[0].stop).toHaveBeenCalledOnce();
    expect(context.sources[0].disconnect).toHaveBeenCalledOnce();
    expect(context.sources[0].onended).toBeNull();
    staleEnded?.();
    expect(context.sources[8].disconnect).not.toHaveBeenCalled();
    manager.playSfx('jump');
    expect(context.sources[1].stop).toHaveBeenCalledOnce();
    expect(context.sources.filter((source) => source.onended)).toHaveLength(8);
  });

  it('releases ended voices and fills their free slots before stealing', async () => {
    await manager.loadSfx('land', './land.mp3');
    for (let i = 0; i < 8; ++i) manager.playSfx('land');
    context.sources[3].onended?.();
    expect(context.sources[3].disconnect).toHaveBeenCalledOnce();
    expect(context.sources[3].stop).not.toHaveBeenCalled();
    expect(context.sources[3].onended).toBeNull();
    manager.playSfx('land');
    expect(context.sources[0].stop).not.toHaveBeenCalled();
    expect(context.sources[8]).not.toBe(context.sources[3]);
    expect(context.sources.filter((source) => source.onended)).toHaveLength(8);
  });

  it('plays at a per-sound gain through its own gain node, released with the voice', async () => {
    await manager.loadSfx('collect', './collect.mp3', { gain: 0.5 });
    manager.playSfx('collect');
    const voiceGain = context.gains[3];
    expect(voiceGain.gain).toMatchObject({ value: 0.5 });
    expect(voiceGain.connect).toHaveBeenCalledExactlyOnceWith(context.gains[2]);
    expect(context.sources[0].connect).toHaveBeenCalledExactlyOnceWith(voiceGain);
    context.sources[0].onended?.();
    expect(voiceGain.disconnect).toHaveBeenCalledOnce();
  });

  it('detunes each play by up to the sound\'s pitch jitter, and not at all without one', async () => {
    const random = vi.fn().mockReturnValueOnce(0).mockReturnValueOnce(1).mockReturnValueOnce(0.5);
    manager.dispose();
    context.state = 'running'; // dispose() closed the shared fake
    manager = new AudioManager(random);
    await manager.loadSfx('plate', './plate.mp3', { pitchJitter: 0.1 });
    await manager.loadSfx('land', './land.mp3');
    manager.playSfx('plate');
    manager.playSfx('plate');
    manager.playSfx('plate');
    manager.playSfx('land');
    expect(context.sources.map((source) => source.playbackRate.value)).toEqual([0.9, 1.1, 1, 1]);
    expect(random).toHaveBeenCalledTimes(3);
  });

  it('cuts off a sound\'s own oldest copy at its voice limit, leaving other sounds alone', async () => {
    await manager.loadSfx('jump', './jump.mp3', { voices: 2 });
    await manager.loadSfx('land', './land.mp3');
    manager.playSfx('jump');
    manager.playSfx('land');
    manager.playSfx('jump');
    manager.playSfx('jump');
    expect(context.sources).toHaveLength(4);
    expect(context.sources[0].stop).toHaveBeenCalledOnce();   // the first jump was cut off
    expect(context.sources[1].stop).not.toHaveBeenCalled();   // the land was not
    expect(context.sources[2].stop).not.toHaveBeenCalled();
  });

  it('keeps per-sound options from a bank entry given as an object', async () => {
    await manager.loadSfxBank({ jump: { url: './jump.mp3', voices: 1 }, land: './land.mp3' });
    manager.playSfx('jump');
    manager.playSfx('jump');
    expect(context.sources[0].stop).toHaveBeenCalledOnce();
  });

  it('releases a voice when its source cannot start', async () => {
    await manager.loadSfx('jump', './jump.mp3');
    context.createBufferSource.mockImplementationOnce(() => {
      const source = new FakeSource();
      source.start.mockImplementation(() => { throw new Error('start failed'); });
      context.sources.push(source);
      return source;
    });
    expect(() => manager.playSfx('jump')).toThrow('start failed');
    expect(context.sources[0].disconnect).toHaveBeenCalledOnce();
    expect(context.sources[0].onended).toBeNull();
  });

  it('loads a bank of sounds side by side and reports the ones that failed, without rejecting', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockImplementation(async (input) => response(!String(input).includes('missing')));
    const result = await manager.loadSfxBank({ jump: './jump.mp3', land: './missing-land.mp3', hover: './hover.mp3' });
    expect(result).toEqual({ failed: ['land'] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledOnce();
    // The ones that arrived play; the one that did not stays silent.
    await manager.playSfx('jump');
    await manager.playSfx('land');
    expect(context.sources).toHaveLength(1);
  });

  it('survives a network error in a bank, and an empty bank', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await manager.loadSfxBank({ jump: './jump.mp3' })).toEqual({ failed: ['jump'] });
    expect(await manager.loadSfxBank({})).toEqual({ failed: [] });
  });

  it('rejects unsuccessful SFX loads without creating a playable voice', async () => {
    fetchMock.mockResolvedValueOnce(response(false));
    await expect(manager.loadSfx('jump', './jump.mp3')).rejects.toThrow('404');
    manager.playSfx('jump');
    expect(context.sources).toHaveLength(0);
    expect(context.decodeAudioData).not.toHaveBeenCalled();
  });

  it('starts decoded looping music without resuming an autoplay-suspended context', async () => {
    context.state = 'suspended';
    await manager.playMusic('./music.mp3');
    expect(context.state).toBe('suspended');
    expect(context.resume).not.toHaveBeenCalled();
    expect(context.sources[0].loop).toBe(true);
    expect(context.sources[0].connect).toHaveBeenCalledExactlyOnceWith(context.gains[1]);
    expect(context.sources[0].start).toHaveBeenCalledExactlyOnceWith(0);
    await manager.resumeContext();
    expect(context.resume).toHaveBeenCalledOnce();
    await manager.resumeContext();
    expect(context.resume).toHaveBeenCalledOnce();
  });

  it('handles resume failures without an unhandled keydown rejection', async () => {
    context.state = 'suspended';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    context.resume.mockRejectedValueOnce(new Error('resume blocked'));
    await expect(manager.resumeContext()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    expect(context.state).toBe('suspended');
  });

  it('deduplicates pending and current URLs without refetching or restarting', async () => {
    const load = deferred<Response>();
    fetchMock.mockReturnValueOnce(load.promise);
    const first = manager.playMusic('./a.mp3');
    expect(manager.playMusic('./a.mp3')).toBe(first);
    expect(fetchMock).toHaveBeenCalledOnce();
    load.resolve(response());
    await first;
    await manager.playMusic('./a.mp3');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0].stop).not.toHaveBeenCalled();
  });

  it('keeps the previous track running until its replacement is decoded', async () => {
    await manager.playMusic('./a.mp3');
    const decode = deferred<AudioBuffer>();
    const decoding = deferred<void>();
    context.decodeAudioData.mockImplementationOnce(() => {
      decoding.resolve();
      return decode.promise;
    });
    const next = manager.playMusic('./b.mp3');
    await decoding.promise;
    expect(context.sources[0].stop).not.toHaveBeenCalled();
    decode.resolve({} as AudioBuffer);
    await next;
    expect(context.sources).toHaveLength(2);
    expect(context.sources[0].stop).toHaveBeenCalledOnce();
    expect(context.sources[0].disconnect).toHaveBeenCalledOnce();
    expect(context.sources[1].start).toHaveBeenCalledOnce();
  });

  it.each(['fetch', 'sync-fetch', 'http', 'decode', 'start'])('logs %s failures and leaves the prior track running', async (failure) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await manager.playMusic('./a.mp3');
    if (failure === 'fetch') fetchMock.mockRejectedValueOnce(new Error('network failure'));
    if (failure === 'sync-fetch') fetchMock.mockImplementationOnce(() => { throw new Error('fetch failed'); });
    if (failure === 'http') fetchMock.mockResolvedValueOnce(response(false));
    if (failure === 'decode') context.decodeAudioData.mockRejectedValueOnce(new Error('invalid audio'));
    if (failure === 'start') context.createBufferSource.mockImplementationOnce(() => {
      const source = new FakeSource();
      source.start.mockImplementation(() => { throw new Error('start failed'); });
      context.sources.push(source);
      return source;
    });
    await manager.playMusic('./b.mp3');
    expect(warn).toHaveBeenCalledOnce();
    expect(context.sources[0].stop).not.toHaveBeenCalled();
    expect(context.sources[0].disconnect).not.toHaveBeenCalled();
    if (failure === 'start') expect(context.sources[1].disconnect).toHaveBeenCalledOnce();
    await manager.playMusic('./b.mp3');
    expect(context.sources.at(-1)?.start).toHaveBeenCalledOnce();
    expect(context.sources[0].stop).toHaveBeenCalledOnce();
  });

  it('ignores an older request that finishes after the latest one', async () => {
    const older = deferred<Response>();
    fetchMock.mockReturnValueOnce(older.promise);
    const oldRequest = manager.playMusic('./a.mp3');
    await manager.playMusic('./b.mp3');
    older.resolve(response());
    await oldRequest;
    expect(context.sources).toHaveLength(1);
    expect(context.decodeAudioData).toHaveBeenCalledOnce();
    await manager.playMusic('./b.mp3');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('also guards stale decode completions', async () => {
    const olderDecode = deferred<AudioBuffer>();
    const decoding = deferred<void>();
    context.decodeAudioData.mockImplementationOnce(() => {
      decoding.resolve();
      return olderDecode.promise;
    });
    const oldRequest = manager.playMusic('./a.mp3');
    await decoding.promise;
    await manager.playMusic('./b.mp3');
    olderDecode.resolve({} as AudioBuffer);
    await oldRequest;
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0].stop).not.toHaveBeenCalled();
  });

  it('requesting the current track cancels another pending replacement', async () => {
    await manager.playMusic('./a.mp3');
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const next = manager.playMusic('./b.mp3');
    await manager.playMusic('./a.mp3');
    pending.resolve(response());
    await next;
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0].stop).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await manager.playMusic('./b.mp3');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(context.sources[0].stop).toHaveBeenCalledOnce();
  });

  it('stopMusic cancels pending playback and permits explicitly restarting the same URL', async () => {
    await manager.playMusic('./a.mp3');
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    const next = manager.playMusic('./b.mp3');
    manager.stopMusic();
    manager.stopMusic();
    pending.resolve(response());
    await next;
    expect(context.sources).toHaveLength(1);
    expect(context.sources[0].stop).toHaveBeenCalledOnce();
    expect(context.sources[0].disconnect).toHaveBeenCalledOnce();
    await manager.playMusic('./a.mp3');
    expect(context.sources).toHaveLength(2);
  });

  it('disposes all nodes, voices and pending callbacks exactly once', async () => {
    await manager.loadSfx('jump', './jump.mp3');
    await manager.playMusic('./a.mp3');
    for (let i = 0; i < 8; ++i) manager.playSfx('jump');
    const pendingDecode = deferred<AudioBuffer>();
    const decoding = deferred<void>();
    context.decodeAudioData.mockImplementationOnce(() => {
      decoding.resolve();
      return pendingDecode.promise;
    });
    const next = manager.playMusic('./b.mp3');
    await decoding.promise;
    manager.dispose();
    manager.dispose();
    pendingDecode.resolve({} as AudioBuffer);
    await next;
    await manager.playMusic('./c.mp3');
    await manager.loadSfx('land', './land.mp3');
    await manager.resumeContext();
    manager.playSfx('jump');
    manager.setVolume(0.2);
    expect(context.sources).toHaveLength(9);
    for (const source of context.sources) {
      expect(source.stop).toHaveBeenCalledOnce();
      expect(source.disconnect).toHaveBeenCalledOnce();
      expect(source.onended).toBeNull();
    }
    for (const gain of context.gains) expect(gain.disconnect).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(context.resume).not.toHaveBeenCalled();
    expect(context.gains[0].gain.setValueAtTime).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not store a sound decoded after disposal', async () => {
    const pendingDecode = deferred<AudioBuffer>();
    const decoding = deferred<void>();
    context.decodeAudioData.mockImplementationOnce(() => {
      decoding.resolve();
      return pendingDecode.promise;
    });
    const loading = manager.loadSfx('jump', './jump.mp3');
    await decoding.promise;
    manager.dispose();
    pendingDecode.resolve({} as AudioBuffer);
    await loading;
    manager.playSfx('jump');
    expect(context.sources).toHaveLength(0);
  });

  it('does not decode or create nodes when fetches finish after disposal', async () => {
    const sfx = deferred<Response>();
    const music = deferred<Response>();
    fetchMock.mockReturnValueOnce(sfx.promise).mockReturnValueOnce(music.promise);
    const loadingSfx = manager.loadSfx('jump', './jump.mp3');
    const loadingMusic = manager.playMusic('./music.mp3');
    manager.dispose();
    const sfxResponse = response(false);
    const musicResponse = response();
    sfx.resolve(sfxResponse);
    music.resolve(musicResponse);
    await Promise.all([loadingSfx, loadingMusic]);
    expect(sfxResponse.arrayBuffer).not.toHaveBeenCalled();
    expect(musicResponse.arrayBuffer).not.toHaveBeenCalled();
    expect(context.decodeAudioData).not.toHaveBeenCalled();
    expect(context.sources).toHaveLength(0);
  });
});
