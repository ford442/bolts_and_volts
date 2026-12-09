/**
 * The WebGL2 context: how it is requested, and what happens when the browser takes it away and gives it back.
 */

/**
 * Opaque 2D game view: no alpha channel to composite with the page, no MSAA (sprites are NEAREST-filtered
 * pixel art), no depth/stencil (nothing uses them). `premultipliedAlpha` and `preserveDrawingBuffer` are
 * spelled out at their defaults on purpose; `failIfMajorPerformanceCaveat: false` keeps software GL booting.
 */
export const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
  failIfMajorPerformanceCaveat: false,
};

/**
 * Low-latency presentation is a hint some browsers reject. `getContext` may reject it by returning null or by throwing,
 * so both lead to exactly one retry without it. (A throw from the retry propagates: there is no third option.)
 */
export function createWebGL2Context(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
  try {
    const context = canvas.getContext('webgl2', { ...CONTEXT_ATTRIBUTES, desynchronized: true });
    if (context) return context;
  } catch {
    // fall through to the retry
  }
  return canvas.getContext('webgl2', { ...CONTEXT_ATTRIBUTES, desynchronized: false });
}

/** What `onContextChange` listeners hear. While lost, every GL call is a no-op: callers should stop drawing. */
export type ContextStatus = 'lost' | 'restored';

/**
 * Owns the context and its loss/restore cycle. `rebuild` recreates every GL object (a restored context starts empty,
 * like a new one); it runs from `restore`, which the `webglcontextrestored` event calls.
 */
export class GlContext {
  readonly gl: WebGL2RenderingContext;
  readonly canvas: HTMLCanvasElement;
  private lost = false;
  private listeners = new Set<(status: ContextStatus) => void>();
  private restoreWaiters: Array<() => void> = [];
  private readonly rebuild: () => void;
  private readonly handleLost = (event: Event) => {
    // Without preventDefault the browser never fires webglcontextrestored.
    event.preventDefault();
    this.lost = true;
    this.emit('lost');
  };
  private readonly handleRestored = () => {
    try {
      this.restore();
    } catch (error) {
      // Stay "lost": the loop stays paused rather than drawing into half-built state.
      console.error('Failed to rebuild WebGL state after a context restore:', error);
    }
  };

  constructor(canvas: HTMLCanvasElement, rebuild: () => void) {
    const gl = createWebGL2Context(canvas);
    if (!gl) throw new Error('WebGL2 is not supported.');
    this.gl = gl;
    this.canvas = canvas;
    this.rebuild = rebuild;
    canvas.addEventListener('webglcontextlost', this.handleLost);
    canvas.addEventListener('webglcontextrestored', this.handleRestored);
  }

  /** True between `webglcontextlost` and a successful rebuild. */
  isLost(): boolean {
    return this.lost;
  }

  /** Hear about context loss and restore. Returns an unsubscribe function. */
  onChange(listener: (status: ContextStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves at the next successful restore (a lost context cannot create textures). */
  untilRestored(): Promise<void> {
    return new Promise((resolve) => this.restoreWaiters.push(resolve));
  }

  /** Rebuild, then report the context usable again. A throw from `rebuild` leaves it lost. */
  restore(): void {
    this.rebuild();
    this.lost = false;
    const waiters = this.restoreWaiters;
    this.restoreWaiters = [];
    for (const resolve of waiters) resolve();
    this.emit('restored');
  }

  /** Detach the loss/restore listeners (the GL objects go with the context). */
  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.handleLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleRestored);
    this.listeners.clear();
  }

  private emit(status: ContextStatus): void {
    for (const listener of [...this.listeners]) listener(status);
  }
}
