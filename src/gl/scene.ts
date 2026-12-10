import type { CatView, FlagBox, ParticleView, PlayerAnimation } from '../game/snapshot';
import { AbilityState, CatState } from '../game/snapshot';
import { VIEW_WORLD_WIDTH, type AuthoringOverlay } from '../lib/authoring';
import { boxOverlapsRect, CULL_DEBUG_INSET, CULL_MARGIN, emptyCullStats, insetRect, visibleRect, type CullStats, type Rect } from '../lib/culling';
import type { DecorLayerName } from '../lib/levelData';
import { paintAuthoringOverlay, paintCullRect, QuadPainter, type OverlayTextures } from './overlays';
import type { ParallaxDraw } from './programs';
import { newSpriteInstance, spriteAt, SpriteBatch } from './spriteBatch';
import { animationForState, ENTITY_ATLAS_RECTS, footOffset, NO_TINT, platformTiles, type EntityAtlasState, type Tint } from './sprites';
import type { TextureObject } from './textures';

/**
 * Scene composition: what one frame shows (`Scene`) turned into sprites, in paint order, in a `SpriteBatch`. No GL
 * here; full-screen parallax layers, which use the other program, go through the `drawParallax` callback, which must
 * draw the sprites batched so far first.
 */

type Vec2 = { x: number; y: number };
export type Box = { position: Vec2; size: Vec2 };

/** Opacity applied to the player, its payload and particles while level-authoring mode is on. */
const AUTHORING_DIM_ALPHA = 0.3;
/** One-way platforms use the platform texture, see-through, so they read as "you can jump up through this". */
const ONE_WAY_PLATFORM_ALPHA = 0.6;
/** Breakable platforms: the platform texture, warmed and cracked-looking, so "pound this" reads at a glance. */
const BREAKABLE_TINT: Tint = [1.0, 0.62, 0.4, 0.6];
/** An open door stays faintly visible, so the player can see where it will close. */
const OPEN_DOOR_ALPHA = 0.18;
/** The dog the keys are not driving is drawn slightly faded. */
const PARTNER_ALPHA = 0.8;
const GHOST_ALPHA = 0.4;

/** Full-screen camera-parallax quad (the original background layer kind). */
export type ParallaxBackgroundLayer = ParallaxDraw & { mode: 'parallax' };

/**
 * A painted image placed at a fixed rectangle in world space, so platforms can be authored
 * against it. `parallaxX/Y` of 1 keep it locked to the world; smaller values let it drift
 * slowly while staying aligned whenever the camera is at the image's centre.
 */
export type WorldBackgroundLayer = {
  mode: 'world';
  texture: TextureObject;
  /** Centre of the image, world units. */
  position: Vec2;
  /** Full width/height, world units. */
  size: Vec2;
  parallaxX: number;
  parallaxY: number;
};

export type BackgroundLayer = ParallaxBackgroundLayer | WorldBackgroundLayer;

export type DecorItem = {
  position: Vec2;
  size: Vec2;
  texture: TextureObject;
  layer: DecorLayerName;
  parallaxX: number;
  parallaxY: number;
  offsetY: number;
  frameCoord: Vec2;
  frameSize: Vec2;
};

export type DecorLayers = Record<DecorLayerName, DecorItem[]>;
export const emptyDecorLayers = (): DecorLayers => ({ distant: [], mid: [], foreground: [] });

/** Courier entities from the frame snapshot. The arrays are the snapshot's own (refilled in place every frame). */
export type SceneEntities = {
  /** `flag`: enabled. */
  hazards: FlagBox[];
  /** Zero or one entry; `flag`: carried. */
  payloads: FlagBox[];
  /** `flag`: used. */
  terminals: FlagBox[];
  /** `flag`: open. */
  doors: FlagBox[];
  /** `flag`: pressed. */
  plates: FlagBox[];
  /** `flag`: broken (not drawn). */
  crates: FlagBox[];
  /** `flag`: collected (not drawn). */
  collectibles: FlagBox[];
  cats: CatView[];
};

export type ScenePlayer = {
  position: Vec2;
  size: Vec2;
  /** Null: no player drawn. */
  texture: TextureObject | null;
  animation: PlayerAnimation | null;
  /** This instance's own tint, so nothing drawn after the player can pick it up. */
  tint: Tint;
  abilityState: number;
  character: number;
};

/** The other dog on a two-dog level: same sheet as the player, its own tint. */
export type ScenePartner = {
  position: Vec2;
  size: Vec2;
  animation: PlayerAnimation;
  tint: Tint;
  abilityState: number;
  character: number;
};

/** The dogs of a recorded run replayed beside the live one (`Ghost`): same sheet, drawn pale and translucent. */
export type SceneGhost = ScenePartner;

/**
 * A solid rectangle drawn over everything else, in world units: the level editor's outlines, grips, paths and arcs.
 * `color` is 0xRRGGBBAA.
 */
export type OverlayQuad = { x: number; y: number; w: number; h: number; color: number };

/** Everything one frame draws. The game loop keeps one and refreshes its fields every frame. */
export type Scene = {
  camera: Vec2;
  /** World units across the canvas (the game shows `VIEW_WORLD_WIDTH`; the level editor zooms). */
  viewWidth: number;
  backgroundLayers: readonly BackgroundLayer[];
  decorLayers: DecorLayers;
  platforms: readonly (Box & { oneWay?: boolean; breakable?: boolean })[];
  /** Index-aligned with `platforms`; false: collides but is not drawn. */
  platformVisualFlags: readonly boolean[];
  /** Indices into `platforms` of broken breakables (ascending): not drawn. */
  brokenPlatforms: readonly number[];
  /** Null: platforms are not drawn. */
  platformTexture: TextureObject | null;
  goals: readonly Box[];
  launchers: readonly Box[];
  entities: SceneEntities;
  player: ScenePlayer;
  /** Drawn under the player, with the player's texture. */
  partners: readonly ScenePartner[];
  /** Drawn under everything else that moves, with the player's texture. */
  ghosts: readonly SceneGhost[];
  particles: readonly ParticleView[];
  authoring: AuthoringOverlay | null;
  /** Shrink the cull rect inside the screen and outline it. */
  cullDebug: boolean;
  /** Painted last, over the authoring overlay. */
  quads: readonly OverlayQuad[];
};

export const emptyScene = (): Scene => ({
  camera: { x: 0, y: 0 },
  viewWidth: VIEW_WORLD_WIDTH,
  backgroundLayers: [],
  decorLayers: emptyDecorLayers(),
  platforms: [],
  platformVisualFlags: [],
  brokenPlatforms: [],
  platformTexture: null,
  goals: [],
  launchers: [],
  entities: { hazards: [], payloads: [], terminals: [], doors: [], plates: [], crates: [], collectibles: [], cats: [] },
  player: {
    position: { x: 0, y: 0 },
    size: { x: 1, y: 1 },
    texture: null,
    animation: null,
    tint: NO_TINT,
    abilityState: AbilityState.Ready,
    character: 0,
  },
  partners: [],
  ghosts: [],
  particles: [],
  authoring: null,
  cullDebug: false,
  quads: [],
});

/** Solid colours the composer draws with (the renderer creates them). */
export type SceneTextures = OverlayTextures & {
  white: TextureObject;
  goal: TextureObject;
  collisionPlayer: TextureObject;
  collisionPlatform: TextureObject;
  hazard: TextureObject;
  hazardOff: TextureObject;
  payload: TextureObject;
  terminal: TextureObject;
  terminalUsed: TextureObject;
  launcher: TextureObject;
  door: TextureObject;
  plate: TextureObject;
  platePressed: TextureObject;
  crate: TextureObject;
  collectible: TextureObject;
  /** Cat body per `CatState`, plus the eye marking the way it faces. */
  catPatrol: TextureObject;
  catAlert: TextureObject;
  catStunned: TextureObject;
  catEye: TextureObject;
};

/** The world-space view: its size, and world units per CSS pixel (for constant-width overlay lines). */
export type SceneView = { worldWidth: number; worldHeight: number; px: number };

export class SceneComposer {
  readonly batch = new SpriteBatch<TextureObject>();
  private readonly sprite = newSpriteInstance();
  private readonly painter = new QuadPainter(this.batch, newSpriteInstance());
  private readonly platformVisible: boolean[] = [];
  private readonly platformBroken: boolean[] = [];
  private cullStats: CullStats = emptyCullStats();
  /** The optional entity atlas (entities.png); null: solid fallback colours. */
  entityAtlas: TextureObject | null = null;
  /** Red player / green platform collision boxes. */
  collisionDebug = false;

  private readonly textures: SceneTextures;
  private readonly drawParallax: (layer: ParallaxBackgroundLayer) => void;
  private readonly solidColor: (color: number) => TextureObject;

  /** `solidColor` gives the 1x1 texture of an `OverlayQuad` colour (the renderer keeps one per colour). */
  constructor(textures: SceneTextures, drawParallax: (layer: ParallaxBackgroundLayer) => void, solidColor: (color: number) => TextureObject) {
    this.textures = textures;
    this.drawParallax = drawParallax;
    this.solidColor = solidColor;
  }

  /** Zero the counters (a frame that draws nothing). */
  resetCullStats(): void {
    this.cullStats = emptyCullStats();
  }

  /** Drawn / total counters from the most recent `compose`. */
  getCullStats(): CullStats {
    return this.cullStats;
  }

  /** Push `scene` into the batch, in paint order. The caller draws what is left in the batch afterwards. */
  compose(scene: Scene, view: SceneView): void {
    const stats = (this.cullStats = emptyCullStats());
    const batch = this.batch;
    const textures = this.textures;
    const { camera, platforms } = scene;
    batch.reset();
    for (const layer of scene.backgroundLayers) {
      if (layer.mode === 'world') this.pushWorldLayer(camera, layer, view);
      else this.drawParallax(layer);
    }

    // Render-only visible-rect culling: physics never sees this rect (its broadphase is a grid over the whole level,
    // cpp/src/sim/PlatformGrid). In cull-debug mode the rect is shrunk inside the screen so items visibly drop out
    // before reaching the edge. Sprites are culled here, on the CPU, before they reach the instance buffer.
    let cullRect: Rect = visibleRect(camera, { x: view.worldWidth, y: view.worldHeight }, CULL_MARGIN);
    if (scene.cullDebug) cullRect = insetRect(cullRect, CULL_DEBUG_INSET);
    const platformVisible = this.platformVisible;
    platformVisible.length = platforms.length;
    for (let i = 0; i < platforms.length; i++) {
      platformVisible[i] = boxOverlapsRect(platforms[i].position, platforms[i].size, cullRect);
      if (platformVisible[i]) stats.platforms.drawn++;
    }
    stats.platforms.total = platforms.length;
    const platformBroken = this.platformBroken;
    platformBroken.length = platforms.length;
    platformBroken.fill(false);
    for (const index of scene.brokenPlatforms) if (index < platforms.length) platformBroken[index] = true;

    this.pushDecor(camera, scene.decorLayers.distant, cullRect);

    const platformTexture = scene.platformTexture;
    if (platformTexture) {
      for (let i = 0; i < platforms.length; i++) {
        if (scene.platformVisualFlags[i] === false || !platformVisible[i] || platformBroken[i]) continue;
        const { position, size, oneWay, breakable } = platforms[i];
        const s = spriteAt(this.sprite, position.x, position.y, size.x, size.y, platformTexture);
        // Repeat the texture along the platform (REPEAT wrap) instead of stretching one copy over any width.
        s.frameW = platformTexture.width * platformTiles(size.x);
        if (oneWay === true) s.alpha = ONE_WAY_PLATFORM_ALPHA;
        if (breakable === true) {
          s.tintR = BREAKABLE_TINT[0]; s.tintG = BREAKABLE_TINT[1]; s.tintB = BREAKABLE_TINT[2]; s.tintDesaturate = BREAKABLE_TINT[3];
        }
        batch.push(platformTexture, s);
      }
    }

    this.pushDecor(camera, scene.decorLayers.mid, cullRect);

    // Goals: bright boxes, so the player has a clear target. Triggers, drawn over platforms and under the player.
    stats.goals.total = scene.goals.length;
    for (const goal of scene.goals) {
      if (this.pushBox(goal, textures.goal, 1, cullRect)) stats.goals.drawn++;
    }

    // Launchers, terminals and hazards are triggers: over platforms, under the player.
    const { entities } = scene;
    stats.entities.total = entities.hazards.length + entities.payloads.length + entities.terminals.length + scene.launchers.length
      + entities.doors.length + entities.plates.length + entities.crates.length + entities.collectibles.length + entities.cats.length;
    const pushEntity = (box: Box, fallback: TextureObject, alpha: number, state?: EntityAtlasState) => {
      const atlas = state ? this.entityAtlas : null;
      const texture = atlas ?? fallback;
      const s = spriteAt(this.sprite, box.position.x, box.position.y, box.size.x, box.size.y, texture);
      s.alpha = alpha;
      if (atlas && state) {
        const rect = ENTITY_ATLAS_RECTS[state];
        s.frameX = rect.x; s.frameY = rect.y;
        s.frameW = rect.width; s.frameH = rect.height;
      }
      if (batch.pushIfVisible(texture, s, cullRect)) stats.entities.drawn++;
    };
    for (const plate of entities.plates) pushEntity(plate, plate.flag ? textures.platePressed : textures.plate, 1);
    // Doors and crates are solid (the sim collides with them); drawn with the triggers since they come from the snapshot.
    for (const door of entities.doors) pushEntity(door, textures.door, door.flag ? OPEN_DOOR_ALPHA : 1);
    for (const crate of entities.crates) if (!crate.flag) pushEntity(crate, textures.crate, 1);
    for (const item of entities.collectibles) if (!item.flag) pushEntity(item, textures.collectible, 1);
    for (const launcher of scene.launchers) pushEntity(launcher, textures.launcher, 1);
    for (const terminal of entities.terminals) {
      pushEntity(terminal, terminal.flag ? textures.terminalUsed : textures.terminal, 1, terminal.flag ? 'terminalUsed' : 'terminal');
    }
    for (const hazard of entities.hazards) {
      pushEntity(hazard, hazard.flag ? textures.hazard : textures.hazardOff, 1, hazard.flag ? 'hazard' : 'hazardOff');
    }

    // Cats: a body coloured by state and an eye on the side they face.
    for (const cat of entities.cats) {
      const body = cat.state === CatState.Stunned ? textures.catStunned
        : cat.state === CatState.Patrol ? textures.catPatrol : textures.catAlert;
      const s = spriteAt(this.sprite, cat.position.x, cat.position.y, cat.size.x, cat.size.y, body);
      if (!batch.pushIfVisible(body, s, cullRect)) continue;
      stats.entities.drawn++;
      if (cat.state === CatState.Stunned) continue; // eyes shut
      const eye = Math.min(cat.size.x, cat.size.y) * 0.25;
      const ex = cat.position.x + (cat.facingLeft ? -1 : 1) * (cat.size.x / 2 - eye);
      const ey = cat.position.y + cat.size.y / 2 - eye;
      batch.push(textures.catEye, spriteAt(this.sprite, ex, ey, eye, eye, textures.catEye));
    }

    // Authoring mode: fade the player, its debug box, the payload and particles so platforms and the background stay readable.
    const dimAlpha = scene.authoring?.strongOutlines === true ? AUTHORING_DIM_ALPHA : 1;

    const player = scene.player;
    if (player.texture) {
      for (const ghost of scene.ghosts) {
        this.pushDog(player.texture, ghost, ghost.animation, ghost.tint, ghost.abilityState, ghost.character, dimAlpha * GHOST_ALPHA);
      }
      for (const partner of scene.partners) {
        this.pushDog(player.texture, partner, partner.animation, partner.tint, partner.abilityState, partner.character, dimAlpha * PARTNER_ALPHA);
      }
    }
    if (player.texture && player.animation) {
      this.pushDog(player.texture, player, player.animation, player.tint, player.abilityState, player.character, dimAlpha);
      if (this.collisionDebug) this.pushBox(player, textures.collisionPlayer, dimAlpha, null);
    }

    // The payload goes over the player: when carried it sits on top of the collision box.
    for (const payload of entities.payloads) pushEntity(payload, textures.payload, dimAlpha, payload.flag ? 'payloadCarried' : 'payload');

    stats.particles.total = scene.particles.length;
    for (const p of scene.particles) {
      const s = spriteAt(this.sprite, p.position.x, p.position.y, p.size, p.size, textures.white);
      s.alpha = dimAlpha;
      if (batch.pushIfVisible(textures.white, s, cullRect)) stats.particles.drawn++;
    }

    this.pushDecor(camera, scene.decorLayers.foreground, cullRect);

    // Debug collision boxes: platforms green (the player's red box went in with the player).
    if (this.collisionDebug) {
      for (let i = 0; i < platforms.length; i++) {
        if (platformVisible[i]) this.pushBox(platforms[i], textures.collisionPlatform, 1, null);
      }
    }

    if (scene.authoring) {
      paintAuthoringOverlay(this.painter, scene.authoring, { camera, ...view }, platforms, platformVisible, textures);
    }
    for (const quad of scene.quads) this.painter.fillRect(quad.x, quad.y, quad.w, quad.h, this.solidColor(quad.color));
    if (scene.cullDebug) paintCullRect(this.painter, cullRect, view.px, textures.snap);
  }

  /** One dog from the shared sheet, lowered by the frame's transparent rows under the feet so they meet the box bottom. */
  private pushDog(texture: TextureObject, box: Box, anim: PlayerAnimation, tint: Tint, abilityState: number, character: number, alpha: number): void {
    const animation = animationForState(anim.state, abilityState, character, texture.height);
    const frame = anim.frame % animation.frames;
    const y = box.position.y - footOffset(animation, frame, box.size.y);
    const s = spriteAt(this.sprite, box.position.x, y, box.size.x, box.size.y, texture);
    s.frameX = frame * animation.frameSize.x; s.frameY = animation.row * animation.frameSize.y;
    s.frameW = animation.frameSize.x; s.frameH = animation.frameSize.y;
    s.flip = anim.facingLeft;
    s.alpha = alpha;
    s.tintR = tint[0]; s.tintG = tint[1]; s.tintB = tint[2]; s.tintDesaturate = tint[3];
    this.batch.push(texture, s);
  }

  /** Solid quad (goals, debug boxes), culled against `rect` when given. */
  private pushBox(box: Box, texture: TextureObject, alpha: number, rect: Rect | null): boolean {
    const s = spriteAt(this.sprite, box.position.x, box.position.y, box.size.x, box.size.y, texture);
    s.alpha = alpha;
    if (rect) return this.batch.pushIfVisible(texture, s, rect);
    this.batch.push(texture, s);
    return true;
  }

  private pushWorldLayer(camera: Vec2, layer: WorldBackgroundLayer, view: SceneView): void {
    // Parallax pivots on the image centre: effective camera = centre + (camera - centre) * factor.
    // factor 1 is identical to the world camera; the image is exactly aligned when the camera sits at its centre.
    const effectiveX = layer.position.x + (camera.x - layer.position.x) * layer.parallaxX;
    const effectiveY = layer.position.y + (camera.y - layer.position.y) * layer.parallaxY;
    // Cheap cull: skip the draw when the image rectangle is entirely off screen.
    const dx = Math.abs(layer.position.x - effectiveX);
    const dy = Math.abs(layer.position.y - effectiveY);
    if (dx > (layer.size.x + view.worldWidth) / 2 || dy > (layer.size.y + view.worldHeight) / 2) return;
    // The whole batch shares one camera uniform, so move the quad by (camera - effective camera) instead.
    const s = spriteAt(
      this.sprite,
      layer.position.x + camera.x - effectiveX,
      layer.position.y + camera.y - effectiveY,
      layer.size.x,
      layer.size.y,
      layer.texture,
    );
    this.batch.push(layer.texture, s);
  }

  private pushDecor(camera: Vec2, items: readonly DecorItem[], cullRect: Rect): void {
    for (const item of items) {
      this.cullStats.decor.total++;
      // Decor is drawn against a parallax-scaled camera and nudged down by offsetY. With one camera uniform for the
      // whole batch, the quad moves by (camera - camera * parallax) instead, which also makes the plain view rect the
      // right cull rect for it (the same test as `parallaxRect` around the scaled camera).
      const s = spriteAt(
        this.sprite,
        item.position.x + camera.x * (1 - item.parallaxX),
        item.position.y - item.offsetY + camera.y * (1 - item.parallaxY),
        item.size.x,
        item.size.y,
        item.texture,
      );
      s.frameX = item.frameCoord.x; s.frameY = item.frameCoord.y;
      s.frameW = item.frameSize.x; s.frameH = item.frameSize.y;
      if (this.batch.pushIfVisible(item.texture, s, cullRect)) this.cullStats.decor.drawn++;
    }
  }
}
