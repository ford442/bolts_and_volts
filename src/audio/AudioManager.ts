export const createAudioGraph = (context: Pick<AudioContext, 'createGain' | 'destination'>) => {
  const masterGain = context.createGain();
  const musicGain = context.createGain();
  const sfxGain = context.createGain();
  musicGain.connect(masterGain);
  sfxGain.connect(masterGain);
  masterGain.connect(context.destination);
  return { masterGain, musicGain, sfxGain };
};

type VoiceSlot = { source: AudioBufferSourceNode | null; order: number };

export class AudioManager {
  private audioContext: AudioContext;
  private graph: ReturnType<typeof createAudioGraph>;
  private sfxBuffers: Map<string, AudioBuffer> = new Map();
  private voices: VoiceSlot[] = Array.from({ length: 8 }, () => ({ source: null, order: 0 }));
  private voiceOrder = 0;
  private musicSource: AudioBufferSourceNode | null = null;
  private musicUrl: string | null = null;
  private pendingMusic: { url: string; promise: Promise<void> } | null = null;
  private musicGeneration = 0;
  private disposed = false;

  constructor() {
    this.audioContext = new window.AudioContext();
    this.graph = createAudioGraph(this.audioContext);
  }

  async loadSfx(name: string, url: string) {
    if (this.disposed) return;
    const response = await fetch(url);
    if (this.disposed) return;
    if (!response.ok) throw new Error(`Unable to load sound: ${url} (${response.status})`);
    const arrayBuffer = await response.arrayBuffer();
    if (this.disposed) return;
    const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
    if (!this.disposed) this.sfxBuffers.set(name, audioBuffer);
  }

  /**
   * Load every sound in `urls` side by side. One that fails to fetch or decode does not stop the rest (or the caller):
   * it is reported in `failed` and `playSfx` stays silent for that name. Never rejects.
   */
  async loadSfxBank(urls: Readonly<Record<string, string>>): Promise<{ failed: string[] }> {
    const entries = Object.entries(urls);
    const results = await Promise.allSettled(entries.map(([name, url]) => this.loadSfx(name, url)));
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
    const slot = this.voices.find((voice) => !voice.source)
      ?? this.voices.reduce((oldest, voice) => voice.order < oldest.order ? voice : oldest);
    this.releaseVoice(slot, true);
    // BufferSources are one-shot: reuse the bounded slots, but create a fresh source for each playback.
    const source = this.audioContext.createBufferSource();
    slot.source = source;
    slot.order = ++this.voiceOrder;
    source.buffer = buffer;
    source.connect(this.graph.sfxGain);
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
    slot.source = null;
    source.onended = null;
    if (stop) source.stop();
    source.disconnect();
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
    let source: AudioBufferSourceNode | null = null;
    const isCurrent = () => !this.disposed && generation === this.musicGeneration;
    try {
      const response = await fetch(url);
      if (!isCurrent()) return;
      if (!response.ok) throw new Error(`Unable to load music: ${url} (${response.status})`);
      const arrayBuffer = await response.arrayBuffer();
      if (!isCurrent()) return;
      const buffer = await this.audioContext.decodeAudioData(arrayBuffer);
      if (!isCurrent()) return;
      source = this.audioContext.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(this.graph.musicGain);
      source.start(0);
      this.releaseMusic();
      this.musicSource = source;
      this.musicUrl = url;
    } catch (error) {
      source?.disconnect();
      if (isCurrent()) console.warn(`Failed to play music: ${url}`, error);
    }
  }

  private releaseMusic() {
    this.musicSource?.stop();
    this.musicSource?.disconnect();
    this.musicSource = null;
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
    this.graph.musicGain.disconnect();
    this.graph.sfxGain.disconnect();
    this.graph.masterGain.disconnect();
    void this.audioContext.close().catch((error: unknown) => console.warn('Failed to close audio context', error));
  }
}
