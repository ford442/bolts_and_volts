/**
 * A long loop played through media elements, which decode as they go: only a small buffer of PCM is resident, where an
 * `AudioBuffer` holds the whole track. An element's own `loop` leaves a gap at the wrap (encoder padding and the seek:
 * about 30 ms for MP3 in Chromium), so two elements take turns: the idle one starts from the top `OVERLAP_SECONDS`
 * before the playing one ends. A loaded element costs memory of its own (about 9 MiB in Chromium), so the idle one is
 * loaded `PRELOAD_SECONDS` ahead and emptied again once it has run out.
 */

/** Long enough to cover an element's start-up and an MP3's leading padding. */
export const OVERLAP_SECONDS = 0.1;
export const PRELOAD_SECONDS = 5;

export type MediaDeck = Pick<HTMLAudioElement,
  'src' | 'preload' | 'currentTime' | 'duration' | 'paused' | 'ended' | 'play' | 'pause' | 'load' | 'removeAttribute'
  | 'getAttribute' | 'onloadedmetadata' | 'onerror' | 'ontimeupdate' | 'onended'>;

/** Resolves once `deck` knows its duration; rejects if it cannot play the source. */
export const loadDeck = (deck: MediaDeck, src: string): Promise<void> => new Promise((resolve, reject) => {
  deck.onloadedmetadata = () => { deck.onloadedmetadata = deck.onerror = null; resolve(); };
  deck.onerror = () => { deck.onloadedmetadata = deck.onerror = null; reject(new Error('The media element cannot play this track')); };
  deck.preload = 'auto';
  deck.src = src;
});

/** Let go of the element's source and decoder. */
export const unloadDeck = (deck: MediaDeck): void => {
  deck.onloadedmetadata = deck.onerror = deck.ontimeupdate = deck.onended = null;
  deck.pause();
  deck.removeAttribute('src');
  deck.load();
};

export class StreamedLoop {
  private current: MediaDeck;
  private idle: MediaDeck;
  private readonly src: string;
  private handover: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  /** `first` has `src` loaded (`loadDeck`); `second` is empty. */
  constructor(first: MediaDeck, second: MediaDeck, src: string) {
    this.current = first;
    this.idle = second;
    this.src = src;
    this.watch();
  }

  /** Start, or carry on after the browser refused or paused it. Call from a user gesture when autoplay is blocked. */
  play(): Promise<void> {
    if (this.stopped || !this.current.paused) return Promise.resolve();
    return this.current.play();
  }

  stop(): void {
    this.stopped = true;
    this.clearHandover();
    unloadDeck(this.current);
    unloadDeck(this.idle);
  }

  private watch(): void {
    // `timeupdate` comes a few times a second: close to the end, a timer takes over for the precise moment.
    this.current.ontimeupdate = () => {
      const remaining = this.current.duration - this.current.currentTime - OVERLAP_SECONDS;
      if (remaining < PRELOAD_SECONDS) this.fill(this.idle);
      if (this.handover === null && !this.current.paused && remaining < 0.5) {
        this.handover = setTimeout(() => {
          this.handover = null;
          if (!this.current.paused) this.swap();
        }, Math.max(0, remaining * 1000));
      }
    };
    // A throttled or late timer: carry on from the end itself.
    this.current.onended = () => this.swap();
  }

  private fill(deck: MediaDeck): void {
    if (deck.getAttribute('src')) return;
    deck.preload = 'auto';
    deck.src = this.src;
  }

  private clearHandover(): void {
    if (this.handover !== null) clearTimeout(this.handover);
    this.handover = null;
  }

  private swap(): void {
    if (this.stopped) return;
    this.clearHandover();
    const previous = this.current;
    const next = this.idle;
    previous.ontimeupdate = null;
    // It plays out its last moment, then lets the track go.
    const empty = () => {
      previous.onended = null;
      previous.removeAttribute('src');
      previous.load();
    };
    if (previous.ended) empty(); else previous.onended = empty;
    this.current = next;
    this.idle = previous;
    this.fill(next);
    next.currentTime = 0;
    this.watch();
    void next.play().catch((error: unknown) => {
      // Some browsers let only an element a gesture has started play again: loop on that one instead, gap and all.
      console.warn('Failed to hand the music over', error);
      if (this.stopped || this.current !== next) return;
      next.ontimeupdate = next.onended = null;
      this.current = previous;
      this.idle = next;
      this.fill(previous);
      previous.currentTime = 0;
      this.watch();
      void previous.play().catch((again: unknown) => console.warn('Failed to loop music', again));
    });
  }
}
