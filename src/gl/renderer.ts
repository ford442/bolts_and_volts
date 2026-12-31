import { VIEW_WORLD_WIDTH } from '../lib/authoring';
import type { CanvasSize } from '../lib/canvasSize';
import type { CullStats } from '../lib/culling';
import { GlContext, readGpuInfo, type ContextStatus, type GpuInfo } from './context';
import { Programs, type DrawStats } from './programs';
import { SceneComposer, type Scene, type SceneTextures } from './scene';
import { ENTITY_ATLAS_RECTS } from './sprites';
import { TextureStore, type TextureLoadOptions, type TextureObject } from './textures';

/**
 * The game's WebGL2 renderer, assembled from:
 * - `context.ts`: the context and its loss/restore cycle;
 * - `programs.ts`: the sprite and background programs, their geometry and the instance buffer;
 * - `textures.ts`: texture decode, upload and re-upload after a restore;
 * - `scene.ts`: a `Scene` turned into batched sprites in paint order (`sprites.ts` holds the sprite metadata);
 * - `overlays.ts`: collision, cull-rect and level-authoring overlays.
 * This class owns the view (projection, resize) and the order of a frame: clear, compose, draw.
 */

export type { ContextStatus } from './context';
export type { DrawStats } from './programs';

const CLEAR_COLOR = [0.1, 0.1, 0.1, 1.0] as const;

export class Renderer {
  private readonly context: GlContext;
  private readonly programs: Programs;
  private readonly textures: TextureStore;
  private readonly composer: SceneComposer;
  // World-space view and the sprite projection, rebuilt on resize or zoom (never per sprite).
  private view = { worldWidth: VIEW_WORLD_WIDTH, worldHeight: VIEW_WORLD_WIDTH };
  // World units across the canvas: the scene's `viewWidth` (the game's is fixed; the level editor zooms).
  private viewWidth = VIEW_WORLD_WIDTH;
  // One 1x1 texture per overlay-quad colour, made on first use (re-uploaded after a context restore like any other).
  private readonly solids = new Map<number, TextureObject>();
  private readonly projection = new Float32Array(16);
  // Backing-store pixels per CSS pixel; lets overlay lines keep a constant on-screen thickness at any DPR.
  private pixelRatio = 1;
  private drawStats: DrawStats = { drawCalls: 0, instances: 0 };
  // The camera of the frame being drawn: sprite positions in the batch are relative to it.
  private camera = { x: 0, y: 0 };

  private readonly gpuInfo: GpuInfo;

  constructor(
    canvas: HTMLCanvasElement, spriteVsSource: string, spriteFsSource: string, bgVsSource: string, bgFsSource: string,
    powerPreference?: WebGLPowerPreference,
  ) {
    this.context = new GlContext(canvas, () => {
      this.initGL();
      this.textures.restoreAll();
    }, powerPreference);
    this.gpuInfo = readGpuInfo(this.context.gl);
    this.programs = new Programs(this.context.gl, { spriteVs: spriteVsSource, spriteFs: spriteFsSource, bgVs: bgVsSource, bgFs: bgFsSource });
    this.textures = new TextureStore(this.context);
    this.initGL();
    const solid = (r: number, g: number, b: number, a: number) => this.textures.solid([r, g, b, a]);
    const sceneTextures: SceneTextures = {
      white: solid(255, 255, 255, 255),
      goal: solid(0, 255, 255, 170),
      collisionPlayer: solid(255, 0, 0, 128),
      collisionPlatform: solid(0, 255, 0, 128),
      // Solid fallbacks for when the optional entity atlas cannot be loaded.
      hazard: solid(255, 70, 40, 230),
      hazardOff: solid(150, 150, 150, 80),
      payload: solid(215, 155, 70, 255),
      terminal: solid(70, 235, 120, 230),
      terminalUsed: solid(60, 120, 90, 140),
      launcher: solid(255, 205, 40, 210),
      door: solid(120, 140, 200, 255),
      plate: solid(200, 90, 60, 255),
      platePressed: solid(90, 200, 90, 255),
      crate: solid(160, 110, 60, 255),
      collectible: solid(255, 230, 90, 255),
      catPatrol: solid(150, 110, 200, 255),
      catAlert: solid(235, 80, 170, 255),
      catStunned: solid(130, 125, 140, 200),
      catEye: solid(255, 255, 160, 255),
      // Level-authoring overlay colours (grid, platform outlines, snap marker; the snap colour also outlines the cull rect).
      gridMinor: solid(255, 255, 255, 70),
      gridMajor: solid(255, 255, 255, 150),
      gridAxis: solid(255, 140, 0, 220),
      outline: solid(255, 235, 0, 255),
      halo: solid(0, 0, 0, 230),
      snap: solid(255, 0, 220, 255),
    };
    this.composer = new SceneComposer(sceneTextures, (layer) => {
      // Paint order: sprites batched before this layer must land first.
      this.flush();
      this.programs.drawParallax(layer, this.camera, this.context.canvas, this.drawStats);
    }, (color) => this.solidColor(color));
  }

  /** The texture of an `OverlayQuad` colour (0xRRGGBBAA). */
  private solidColor(color: number): TextureObject {
    let texture = this.solids.get(color);
    if (!texture) {
      texture = this.textures.solid([(color >>> 24) & 255, (color >>> 16) & 255, (color >>> 8) & 255, color & 255]);
      this.solids.set(color, texture);
    }
    return texture;
  }

  /** Programs, geometry, one-time state and the projection: at construction and again after a context restore. */
  private initGL() {
    this.programs.init();
    this.updateViewport();
  }

  /** What the browser granted when the context was made. */
  public getGpuInfo(): GpuInfo {
    return this.gpuInfo;
  }

  /** True between `webglcontextlost` and a successful rebuild. Drawing while lost does nothing. */
  public isContextLost(): boolean {
    return this.context.isLost();
  }

  /** Hear about context loss and restore (the game loop pauses on `lost`). Returns an unsubscribe function. */
  public onContextChange(listener: (status: ContextStatus) => void): () => void {
    return this.context.onChange(listener);
  }

  /**
   * Rebuild after `webglcontextrestored`: programs, VAOs, buffers and one-time state, then every texture uploaded
   * again into the same `TextureObject`. Public so it can be exercised without a real GPU reset.
   */
  public restore() {
    this.context.restore();
  }

  /** Detach the context-loss listeners (the GL objects go with the context). */
  public dispose() {
    this.context.dispose();
  }

  /**
   * Match the drawing buffer to the canvas's on-screen size (see `observeCanvasSize`). Assigning
   * `canvas.width/height` clears the buffer even when the value is unchanged, so only touch it on a real change.
   */
  public resize(size: CanvasSize) {
    const canvas = this.context.canvas;
    if (canvas.width === size.width && canvas.height === size.height && this.pixelRatio === size.pixelRatio) return;
    canvas.width = size.width;
    canvas.height = size.height;
    this.pixelRatio = size.pixelRatio;
    this.updateViewport();
  }

  private updateViewport() {
    const { width, height } = this.context.canvas;
    this.context.gl.viewport(0, 0, width, height);
    // World policy: `viewWidth` (VIEW_WORLD_WIDTH in play) units across the backing-store width, height follows the
    // aspect (no letterboxing).
    const worldWidth = this.viewWidth;
    const worldHeight = worldWidth / (width / height);
    this.view = { worldWidth, worldHeight };
    this.projection.set([2.0 / worldWidth, 0, 0, 0, 0, 2.0 / worldHeight, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]);
    this.programs.setProjection(this.projection);
  }

  /** Show or hide the red player / green platform collision boxes (off by default). */
  public setCollisionDebug(enabled: boolean) {
    this.composer.collisionDebug = enabled;
  }

  public loadTexture(url: string, options: TextureLoadOptions = {}): Promise<TextureObject> {
    return this.textures.load(url, options);
  }

  /** The optional courier atlas; on failure the entities keep their solid colours and a warning is logged. */
  public async loadEntityAtlas(url = './entities.png', logPrefix = '[Bolts & Volts]'): Promise<void> {
    try {
      const texture = await this.loadTexture(url, { pixelated: true });
      if (Object.values(ENTITY_ATLAS_RECTS).some((rect) => rect.x + rect.width > texture.width || rect.y + rect.height > texture.height)) {
        throw new Error('Entity atlas does not contain all six 32px tiles');
      }
      this.composer.entityAtlas = texture;
    } catch (error) {
      this.composer.entityAtlas = null;
      console.warn(`${logPrefix} Failed to load entity atlas "${url}"`, error);
    }
  }

  /** Draw one frame. */
  public drawScene(scene: Scene) {
    this.drawStats = { drawCalls: 0, instances: 0 };
    this.composer.resetCullStats();
    if (this.context.isLost()) return;
    const gl = this.context.gl;
    if (scene.viewWidth !== this.viewWidth && scene.viewWidth > 0) {
      this.viewWidth = scene.viewWidth;
      this.updateViewport();
    }
    this.camera = scene.camera;
    gl.clearColor(...CLEAR_COLOR);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const px = (this.view.worldWidth / this.context.canvas.width) * this.pixelRatio;
    this.composer.compose(scene, { ...this.view, px });
    this.flush();
  }

  private flush() {
    this.programs.drawSprites(this.composer.batch, this.camera, this.drawStats);
  }

  /** Draw counters (drawn / total) from the most recent `drawScene`. */
  public getCullStats(): CullStats {
    return this.composer.getCullStats();
  }

  /** GL draw calls and sprite instances issued by the most recent `drawScene`. */
  public getDrawStats(): DrawStats {
    return this.drawStats;
  }
}
