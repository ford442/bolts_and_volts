import { loadDeck, StreamedLoop, unloadDeck, type MediaDeck } from './StreamedLoop';

export const createAudioGraph = (context: Pick<AudioContext, 'createGain' | 'destination'>) => {
  const masterGain = context.createGain();
  const musicGain = context.createGain();
  const sfxGain = context.createGain();
  musicGain.connect(masterGain);
  sfxGain.connect(masterGain);
  masterGain.connect(context.destination);
  return { masterGain, musicGain, sfxGain };
};

type VoiceSlot = { source: AudioBufferSourceNode | null; gain: GainNode | null; name: string; order: number };

/** How one sound is played (the sound table, src/audio/sfxTable.ts). All optional. */
export type SfxOptions = {
  /** Playback gain (default 1). */
  gain?: number;
  /** Each play's playback rate is 1 ± a random fraction up to this (default 0). */
  pitchJitter?: number;
  /** At most this many copies of this sound at once; the oldest is cut off for a new one. Default: the shared pool only. */
  voices?: number;
};
/** A bank entry: a URL, or a URL with its options. */
export type SfxSource = string | (SfxOptions & { url: string });

/** Tracks at least this long are streamed (`StreamedLoop`); shorter ones are decoded whole, for an exact loop. */
export const STREAM_MIN_SECONDS = 20;

/** The playing track, however it is played. */
type Music = {
  /** Start a track that autoplay rules held back; does nothing when it is playing. */
  resume(): void;
  release(): void;
};

export class AudioManager {
  private audioContext: AudioContext;
  private graph: ReturnType<typeof createAudioGraph>;
  private sfxBuffers: Map<string, AudioBuffer> = new Map();
  private sfxOptions: Map<string, SfxOptions> = new Map();
  private voices: VoiceSlot[] = Array.from({ length: 8 }, () => ({ source: null, gain: null, name: '', order: 0 }));
  private voiceOrder = 0;
  private music: Music | null = null;
  private musicUrl: string | null = null;
  private pendingMusic: { url: string; promise: Promise<void> } | null = null;
  private musicGeneration = 0;
  private disposed = false;
  private readonly random: () => number;

  private readonly createDeck: () => MediaDeck;

  /**
   * `random` is for the pitch jitter (cosmetic: never the sim's); tests pass a fixed one. `createDeck` makes the media
   * elements long music plays through.
   */
  constructor(random: () => number = Math.random, createDeck: () => MediaDeck = () => new Audio()) {
    this.random = random;
    this.createDeck = createDeck;
    this.audioContext = new window.AudioContext();
    this.graph = createAudioGraph(this.audioContext);
  }

  async loadSfx(name: string, url: string, options: SfxOptions = {}) {
    if (this.disposed) return;
    const response = await fetch(url);
    if (this.disposed) return;
    if (!response.ok) throw new Error(`Unable to load sound: ${url} (${response.status})`);
    const arrayBuffer = await response.arrayBuffer();
    if (this.disposed) return;
    const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
    if (this.disposed) return;
    this.sfxBuffers.set(name, audioBuffer);
    this.sfxOptions.set(name, options);
  }

  /**
   * Load every sound in `urls` side by side. One that fails to fetch or decode does not stop the rest (or the caller):
   * it is reported in `failed` and `playSfx` stays silent for that name. Never rejects.
   */
  async loadSfxBank(bank: Readonly<Record<string, SfxSource>>): Promise<{ failed: string[] }> {
    const entries = Object.entries(bank).map(([name, source]): [string, string, SfxOptions] => {
      if (typeof source === 'string') return [name, source, {}];
      const { url, ...options } = source;
      return [name, url, options];
    });
    const results = await Promise.allSettled(entries.map(([name, url, options]) => this.loadSfx(name, url, options)));
    const failed: string[] = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') return;
      const [name, url] = entries[index];
      failed.push(name);
      if (!this.disposed) console.warn(`Failed to load SFX "${name}" (${url})`, result.reason);
    });
    return { failed };
  }

  playSfx(name: string) {
    const buffer = this.sfxBuffers.get(name);
    if (!buffer || this.disposed || this.audioContext.state !== 'running') return;
    const options = this.sfxOptions.get(name) ?? {};
    const oldest = (slots: VoiceSlot[]) => slots.reduce((a, b) => (b.order < a.order ? b : a));
    // A per-sound limit cuts off that sound's own oldest copy; otherwise a free slot, otherwise the oldest of any.
    const same = options.voices === undefined ? [] : this.voices.filter((voice) => voice.source && voice.name === name);
    const slot = (same.length >= (options.voices ?? Infinity) ? oldest(same) : undefined)
      ?? this.voices.find((voice) => !voice.source)
      ?? oldest(this.voices);
    this.releaseVoice(slot, true);
    // BufferSources are one-shot: reuse the bounded slots, but create a fresh source for each playback.
    const source = this.audioContext.createBufferSource();
    slot.source = source;
    slot.name = name;
    slot.order = ++this.voiceOrder;
    source.buffer = buffer;
    if (options.pitchJitter) source.playbackRate.value = 1 + (this.random() * 2 - 1) * options.pitchJitter;
    if (options.gain !== undefined && options.gain !== 1) {
      slot.gain = this.audioContext.createGain();
      slot.gain.gain.value = options.gain;
      slot.gain.connect(this.graph.sfxGain);
      source.connect(slot.gain);
    } else {
      source.connect(this.graph.sfxGain);
    }
    source.onended = () => {
      if (slot.source === source) this.releaseVoice(slot, false);
    };
    try {
      source.start(0);
    } catch (error) {
      this.releaseVoice(slot, false);
      throw error;
    }
  }

  private releaseVoice(slot: VoiceSlot, stop: boolean) {
    const source = slot.source;
    if (!source) return;
    const gain = slot.gain;
    slot.source = null;
    slot.gain = null;
    source.onended = null;
    if (stop) source.stop();
    source.disconnect();
    gain?.disconnect();
  }

  playMusic(url: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.musicUrl === url) {
      ++this.musicGeneration;
      this.pendingMusic = null;
      return Promise.resolve();
    }
    if (this.pendingMusic?.url === url) return this.pendingMusic.promise;
    const generation = ++this.musicGeneration;
    const promise = this.replaceMusic(url, generation).finally(() => {
      if (!this.disposed && generation === this.musicGeneration) this.pendingMusic = null;
    });
    this.pendingMusic = { url, promise };
    return promise;
  }

  private async replaceMusic(url: string, generation: number) {
    let next: Music | null = null;
    const isCurrent = () => !this.disposed && generation === this.musicGeneration;
    try {
      const response = await fetch(url);
      if (!isCurrent()) return;
      if (!response.ok) throw new Error(`Unable to load music: ${url} (${response.status})`);
      const arrayBuffer = await response.arrayBuffer();
      if (!isCurrent()) return;
      next = await this.streamedMusic(arrayBuffer, isCurrent);
      if (!isCurrent()) return next?.release();
      if (!next) {
        const buffer = await this.audioContext.decodeAudioData(arrayBuffer);
        if (!isCurrent()) return;
        next = this.bufferedMusic(buffer);
      }
      this.releaseMusic();
      this.music = next;
      this.musicUrl = url;
    } catch (error) {
      next?.release();
      if (isCurrent()) console.warn(`Failed to play music: ${url}`, error);
    }
  }

  /**
   * A long track, playing from its compressed bytes through media elements; null for a short one, or one an element
   * cannot read (decoding it then either works or says what is wrong). The file is fetched whole first and played from a
   * blob URL, so it needs no range requests from the server or the service worker.
   */
  private async streamedMusic(bytes: ArrayBuffer, isCurrent: () => boolean): Promise<Music | null> {
    const blobUrl = URL.createObjectURL(new Blob([bytes]));
    const decks = [this.createDeck()];
    const sources: MediaElementAudioSourceNode[] = [];
    let loop: StreamedLoop | null = null;
    const release = () => {
      if (loop) loop.stop();
      else decks.forEach(unloadDeck);
      sources.forEach((source) => source.disconnect());
      URL.revokeObjectURL(blobUrl);
    };
    try {
      try {
        await loadDeck(decks[0], blobUrl);
      } catch {
        release();
        return null;
      }
      const { duration } = decks[0];
      if (!isCurrent() || !(duration >= STREAM_MIN_SECONDS) || duration === Infinity) {
        release();
        return null;
      }
      decks.push(this.createDeck());
      for (const deck of decks) {
        const source = this.audioContext.createMediaElementSource(deck as HTMLAudioElement);
        sources.push(source);
        source.connect(this.graph.musicGain);
      }
      const playing = (loop = new StreamedLoop(decks[0], decks[1], blobUrl));
      const resume = () => {
        // A refusal by the autoplay rules is expected: the next gesture tries again.
        void playing.play().catch((error: unknown) => {
          if ((error as { name?: string } | null)?.name !== 'NotAllowedError') console.warn('Failed to play music', error);
        });
      };
      // Under a suspended context the element would run on unheard: it waits for the gesture that resumes the context.
      if (this.audioContext.state === 'running') resume();
      return { resume, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  private bufferedMusic(buffer: AudioBuffer): Music {
    const source = this.audioContext.createBufferSource();
    try {
      source.buffer = buffer;
      source.loop = true;
      source.connect(this.graph.musicGain);
      source.start(0);
    } catch (error) {
      source.disconnect();
      throw error;
    }
    return {
      resume: () => {},  // it starts with the context
      release: () => {
        source.stop();
        source.disconnect();
      },
    };
  }

  private releaseMusic() {
    this.music?.release();
    this.music = null;
    this.musicUrl = null;
  }

  stopMusic() {
    ++this.musicGeneration;
    this.pendingMusic = null;
    this.releaseMusic();
  }

  setVolume(volume: number) {
    if (!this.disposed) this.graph.masterGain.gain.setValueAtTime(volume, this.audioContext.currentTime);
  }

  async resumeContext() {
    if (this.disposed) return;
    // Before any await: a media element may only start inside the gesture itself.
    this.music?.resume();
    if (this.audioContext.state === 'suspended') {
      try {
        await this.audioContext.resume();
      } catch (error) {
        if (!this.disposed) console.warn('Failed to resume audio context', error);
      }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopMusic();
    for (const slot of this.voices) this.releaseVoice(slot, true);
    this.sfxBuffers.clear();
    this.sfxOptions.clear();
    this.graph.musicGain.disconnect();
    this.graph.sfxGain.disconnect();
    this.graph.masterGain.disconnect();
    void this.audioContext.close().catch((error: unknown) => console.warn('Failed to close audio context', error));
  }
}
