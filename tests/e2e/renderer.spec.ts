import { expect, test, type Page } from '@playwright/test';

// These tests drive `Renderer` directly in the browser (modules come from the Vite dev server), so they
// need neither the WASM module nor the full app: a tiny offscreen canvas and a handful of draw calls.

type Frame = { width: number; height: number; pixels: number[] };
type Rig = {
  renderer: {
    resize(size: { width: number; height: number; pixelRatio: number }): void;
    setCollisionDebug(on: boolean): void;
    getCullStats(): { entities: { drawn: number; total: number }; platforms: { drawn: number; total: number } };
    getDrawStats(): { drawCalls: number; instances: number };
    isContextLost(): boolean;
    onContextChange(listener: (status: 'lost' | 'restored') => void): () => void;
    loadEntityAtlas(url?: string, logPrefix?: string): Promise<void>;
  };
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  /**
   * Render an empty scene plus the given goals/platforms and read the pixels back in the same task.
   * `player` draws a solid white (or red) player at the origin (size 1) with the given tint; `whitePlatforms`
   * textures the platforms with solid white instead of leaving them undrawn.
   */
  draw(opts: {
    goals?: unknown[];
    platforms?: unknown[];
    player?: {
      tint: [number, number, number, number];
      color?: 'white' | 'red';
      sheet?: 'legacy' | 'full';
      state?: number;
      frame?: number;
      abilityState?: number;
      character?: number;
    };
    whitePlatforms?: boolean;
    /** Hazards / payload / terminals / doors / plates / crates / collectibles (`{ position, size, flag }` boxes), cats. */
    entities?: {
      hazards?: unknown[]; payloads?: unknown[]; terminals?: unknown[];
      doors?: unknown[]; plates?: unknown[]; crates?: unknown[]; collectibles?: unknown[]; cats?: unknown[];
    };
    /** Indices into `platforms` not to draw (broken breakables). */
    brokenPlatforms?: number[];
    /** A second dog, drawn with the player's texture and this tint. */
    partner?: { position: { x: number; y: number }; tint: [number, number, number, number] };
  }): Frame;
};
declare global {
  interface Window { __rig?: Rig }
}

/** Build a Renderer on a fresh 320x180 canvas inside the page and expose it as `window.__rig`. */
async function createRig(page: Page) {
  await page.evaluate(async () => {
    const [{ Renderer }, { emptyScene }, vs, fs, bvs, bfs] = await Promise.all([
      import('/src/gl/renderer.ts'),
      import('/src/gl/scene.ts'),
      import('/src/gl/shaders/tex.vert.glsl?raw').then((m) => m.default),
      import('/src/gl/shaders/tex.frag.glsl?raw').then((m) => m.default),
      import('/src/gl/shaders/background.vert.glsl?raw').then((m) => m.default),
      import('/src/gl/shaders/background.frag.glsl?raw').then((m) => m.default),
    ]);
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const renderer = new Renderer(canvas, vs, fs, bvs, bfs);
    const gl = canvas.getContext('webgl2')!;
    const swatch = async (color: string) => {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return renderer.loadTexture(c.toDataURL('image/png'));
    };
    const white = await swatch('#fff');
    const red = await swatch('#f00');
    const sheet = async (rows: number) => {
      const c = document.createElement('canvas');
      c.width = 256; c.height = rows * 64;
      const ctx = c.getContext('2d')!;
      const colors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff'];
      for (let row = 0; row < rows; row++) {
        ctx.fillStyle = colors[row];
        ctx.fillRect(0, row * 64, 256, 64);
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(3 * 64, 64, 64, 64); // run frame 3, selected from the sim rather than a JS clock
      return renderer.loadTexture(c.toDataURL('image/png'));
    };
    const legacySheet = await sheet(3);
    const fullSheet = await sheet(6);
    const draw: Rig['draw'] = (opts) => {
      const playerTexture = opts.player?.sheet
        ? (opts.player.sheet === 'full' ? fullSheet : legacySheet)
        : (opts.player?.color === 'red' ? red : white);
      const scene = emptyScene();
      scene.platforms = (opts.platforms ?? []) as never[];
      scene.platformTexture = opts.whitePlatforms ? white : null;
      scene.goals = (opts.goals ?? []) as never[];
      scene.entities = { ...scene.entities, ...opts.entities } as never;
      scene.brokenPlatforms = opts.brokenPlatforms ?? [];
      if (opts.partner) {
        scene.partners = [{
          position: opts.partner.position,
          size: { x: 1, y: 1 },
          animation: { state: 0, frame: 0, facingLeft: false },
          tint: opts.partner.tint,
          abilityState: 0,
          character: 1,
        }];
      }
      if (opts.player) {
        scene.player.texture = playerTexture;
        scene.player.animation = { state: opts.player.state ?? 0, frame: opts.player.frame ?? 0, facingLeft: false };
        scene.player.tint = opts.player.tint;
        scene.player.abilityState = opts.player.abilityState ?? 0;
        scene.player.character = opts.player.character ?? 0;
      }
      renderer.drawScene(scene);
      // The drawing buffer is only valid until the end of the task, so read it back right away.
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { width: canvas.width, height: canvas.height, pixels: Array.from(pixels) };
    };
    window.__rig = { renderer, canvas, gl, draw };
  });
}

test.beforeEach(async ({ page }) => {
  // Any document on the dev-server origin will do; this one is static and renders nothing.
  await page.goto('/levels/manifest.json');
});

test('creates an opaque, non-MSAA context with no depth or stencil buffer', async ({ page }) => {
  await createRig(page);
  const attrs = await page.evaluate(() => window.__rig!.gl.getContextAttributes());
  expect(attrs).toMatchObject({
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: false,
  });
});

test('retries once without `desynchronized` when the first context request is rejected', async ({ page }) => {
  const requests = await page.evaluate(async () => {
    const calls: Array<{ desynchronized: unknown }> = [];
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attrs?: unknown) {
      const desynchronized = (attrs as { desynchronized?: unknown } | undefined)?.desynchronized;
      if (type === 'webgl2') calls.push({ desynchronized });
      if (type === 'webgl2' && desynchronized === true) return null; // simulate a browser rejecting the hint
      return (original as (...a: unknown[]) => unknown).call(this, type, attrs);
    } as typeof original;
    try {
      const [{ Renderer }, vs, fs, bvs, bfs] = await Promise.all([
        import('/src/gl/renderer.ts'),
        import('/src/gl/shaders/tex.vert.glsl?raw').then((m) => m.default),
        import('/src/gl/shaders/tex.frag.glsl?raw').then((m) => m.default),
        import('/src/gl/shaders/background.vert.glsl?raw').then((m) => m.default),
        import('/src/gl/shaders/background.frag.glsl?raw').then((m) => m.default),
      ]);
      new Renderer(document.createElement('canvas'), vs, fs, bvs, bfs);
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
    return calls;
  });
  expect(requests).toEqual([{ desynchronized: true }, { desynchronized: false }]);
});

test('retries once without `desynchronized` when the first context request throws', async ({ page }) => {
  const requests = await page.evaluate(async () => {
    const calls: Array<{ desynchronized: unknown }> = [];
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attrs?: unknown) {
      const desynchronized = (attrs as { desynchronized?: unknown } | undefined)?.desynchronized;
      if (type === 'webgl2') calls.push({ desynchronized });
      if (type === 'webgl2' && desynchronized === true) throw new TypeError('desynchronized is not supported'); // a throwing rejection
      return (original as (...a: unknown[]) => unknown).call(this, type, attrs);
    } as typeof original;
    try {
      const [{ Renderer }, vs, fs, bvs, bfs] = await Promise.all([
        import('/src/gl/renderer.ts'),
        import('/src/gl/shaders/tex.vert.glsl?raw').then((m) => m.default),
        import('/src/gl/shaders/tex.frag.glsl?raw').then((m) => m.default),
        import('/src/gl/shaders/background.vert.glsl?raw').then((m) => m.default),
        import('/src/gl/shaders/background.frag.glsl?raw').then((m) => m.default),
      ]);
      new Renderer(document.createElement('canvas'), vs, fs, bvs, bfs);
    } finally {
      HTMLCanvasElement.prototype.getContext = original;
    }
    return calls;
  });
  expect(requests).toEqual([{ desynchronized: true }, { desynchronized: false }]);
});

test('resizing changes the backing store and viewport and the world is not stretched', async ({ page }) => {
  await createRig(page);
  // A 2 x 2 world-unit goal must stay square on screen and span 2/10 of the width, whatever the canvas shape or DPR.
  const shapes: Array<[number, number, number]> = [[320, 180, 1], [400, 200, 1], [200, 300, 1], [640, 360, 2]];
  const results = await page.evaluate((shapesIn) => {
    const rig = window.__rig!;
    return shapesIn.map(([width, height, pixelRatio]) => {
      rig.renderer.resize({ width, height, pixelRatio });
      const frame = rig.draw({ goals: [{ position: { x: 0, y: 0 }, size: { x: 2, y: 2 } }] });
      // Pixel bounding box of the cyan goal quad: green channel lit well above the grey clear colour.
      let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
      for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < frame.width; x++) {
          if (frame.pixels[(y * frame.width + x) * 4 + 1] > 100) {
            minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
          }
        }
      }
      return {
        canvas: [rig.canvas.width, rig.canvas.height],
        viewport: Array.from(rig.gl.getParameter(rig.gl.VIEWPORT) as Int32Array).slice(2),
        boxW: maxX - minX + 1,
        boxH: maxY - minY + 1,
      };
    });
  }, shapes);

  results.forEach((result, i) => {
    const [width, height] = shapes[i];
    expect(result.canvas).toEqual([width, height]);
    expect(result.viewport).toEqual([width, height]);
    expect(Math.abs(result.boxW - width / 5)).toBeLessThanOrEqual(2);
    expect(Math.abs(result.boxH - width / 5)).toBeLessThanOrEqual(2); // square: same pixel span on both axes
  });
});

test('collision boxes are hidden unless the debug flag is set', async ({ page }) => {
  await createRig(page);
  const centre = await page.evaluate(() => {
    const rig = window.__rig!;
    const platforms = [{ position: { x: 0, y: 0 }, size: { x: 2, y: 2 } }];
    const centreOf = (frame: Frame) => {
      const i = ((frame.height >> 1) * frame.width + (frame.width >> 1)) * 4;
      return { r: frame.pixels[i], g: frame.pixels[i + 1], b: frame.pixels[i + 2] };
    };
    const off = centreOf(rig.draw({ platforms }));
    rig.renderer.setCollisionDebug(true);
    const on = centreOf(rig.draw({ platforms }));
    rig.renderer.setCollisionDebug(false);
    const offAgain = centreOf(rig.draw({ platforms }));
    return { off, on, offAgain };
  });
  // A texture-less platform draws nothing but the clear colour (0.1 grey, 25 or 26 depending on rounding) while the flag is off.
  for (const channel of [centre.off.r, centre.off.g, centre.off.b]) expect(Math.abs(channel - 25.5)).toBeLessThanOrEqual(1);
  expect(centre.on.g).toBeGreaterThan(100); // 50% green overlay
  expect(centre.on.r).toBeLessThan(40);
  expect(centre.offAgain).toEqual(centre.off);
});

test('the player tint colours the player sprite only, and does not leak into later draws', async ({ page }) => {
  await createRig(page);
  const px = await page.evaluate(() => {
    const rig = window.__rig!;
    // The player is at the view centre; the platform is 3 world units to its right (32 px per unit on this canvas).
    const platforms = [{ position: { x: 3, y: 0 }, size: { x: 1, y: 1 } }];
    const at = (frame: Frame, worldX: number) => {
      const i = ((frame.height >> 1) * frame.width + (frame.width >> 1) + Math.round(worldX * 32)) * 4;
      return [frame.pixels[i], frame.pixels[i + 1], frame.pixels[i + 2]];
    };
    const warm = { tint: [1.0, 0.78, 0.45, 1.0] as [number, number, number, number] };
    const first = rig.draw({ player: warm, platforms, whitePlatforms: true });
    // Platforms are drawn before the player in a frame, so a tint left on after the first frame would show here.
    const second = rig.draw({ player: warm, platforms, whitePlatforms: true });
    const untinted = rig.draw({ player: { tint: [1, 1, 1, 0] }, platforms, whitePlatforms: true });
    return {
      firstPlayer: at(first, 0), firstPlatform: at(first, 3),
      secondPlayer: at(second, 0), secondPlatform: at(second, 3),
      untintedPlayer: at(untinted, 0),
    };
  });
  const close = (actual: number[], expected: number[]) => {
    for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(2);
  };
  close(px.firstPlayer, [255, 199, 115]); // (1.0, 0.78, 0.45) * 255 on white
  close(px.secondPlayer, [255, 199, 115]);
  close(px.firstPlatform, [255, 255, 255]);
  close(px.secondPlatform, [255, 255, 255]);
  close(px.untintedPlayer, [255, 255, 255]);
});

test('a tint multiplies the sample, and desaturate swaps its own hue for the tint colour', async ({ page }) => {
  await createRig(page);
  const px = await page.evaluate(() => {
    const rig = window.__rig!;
    const centre = (frame: Frame) => {
      const i = ((frame.height >> 1) * frame.width + (frame.width >> 1)) * 4;
      return [frame.pixels[i], frame.pixels[i + 1], frame.pixels[i + 2]];
    };
    const draw = (tint: [number, number, number, number]) => centre(rig.draw({ player: { tint, color: 'red' } }));
    return {
      untinted: draw([1, 1, 1, 0]),
      multiplied: draw([0.55, 0.95, 1.0, 0]), // cool tint, hue kept
      recoloured: draw([1.0, 0.78, 0.45, 1.0]), // warm tint on the grey of red: luma 0.299
    };
  });
  const close = (actual: number[], expected: number[]) => {
    for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(2);
  };
  close(px.untinted, [255, 0, 0]);
  close(px.multiplied, [140, 0, 0]); // 0.55 * 255
  close(px.recoloured, [76, 59, 34]); // 0.299 * (1.0, 0.78, 0.45) * 255
});

test('player UVs select fall and active ability rows on tall sheets, jump on legacy sheets, and keep the sim frame', async ({ page }) => {
  await createRig(page);
  const pixels = await page.evaluate(() => {
    const rig = window.__rig!;
    const at = (sheet: 'legacy' | 'full', state: number, abilityState = 0, character = 0, frame = 0) => {
      const result = rig.draw({ player: { tint: [1, 1, 1, 0], sheet, state, abilityState, character, frame } });
      const i = ((result.height >> 1) * result.width + (result.width >> 1)) * 4;
      return result.pixels.slice(i, i + 3);
    };
    return {
      idle: at('full', 0), run: at('full', 1), runFrame3: at('full', 1, 0, 0, 3),
      jump: at('full', 2), fall: at('full', 3),
      pound: at('full', 3, 1, 0), hover: at('full', 2, 1, 1),
      cooldown: at('full', 3, 2, 1),
      legacyFall: at('legacy', 3), legacyPound: at('legacy', 3, 1, 0), legacyHover: at('legacy', 2, 1, 1),
    };
  });
  expect(pixels).toEqual({
    idle: [255, 0, 0], run: [0, 255, 0], runFrame3: [255, 255, 255],
    jump: [0, 0, 255], fall: [255, 255, 0],
    pound: [255, 0, 255], hover: [0, 255, 255], cooldown: [255, 255, 0],
    legacyFall: [0, 0, 255], legacyPound: [0, 0, 255], legacyHover: [0, 0, 255],
  });
});

test('hazards, terminals and the payload draw as flat quads, faded once switched off, the payload over the player', async ({ page }) => {
  await createRig(page);
  const px = await page.evaluate(() => {
    const rig = window.__rig!;
    const at = (frame: Frame, worldX: number) => {
      const i = ((frame.height >> 1) * frame.width + (frame.width >> 1) + Math.round(worldX * 32)) * 4;
      return [frame.pixels[i], frame.pixels[i + 1], frame.pixels[i + 2]];
    };
    const box = (x: number, flag: boolean) => ({ position: { x, y: 0 }, size: { x: 1, y: 1 }, flag });
    const white = { tint: [1, 1, 1, 0] as [number, number, number, number] };
    const live = rig.draw({ player: white, entities: { hazards: [box(-3, true)], terminals: [box(3, false)], payloads: [box(0, true)] } });
    const liveStats = { ...rig.renderer.getCullStats().entities };
    const off = rig.draw({ entities: { hazards: [box(-3, false), box(40, true)], terminals: [box(3, true)] } });
    const offStats = { ...rig.renderer.getCullStats().entities };
    return {
      hazard: at(live, -3), terminal: at(live, 3), payload: at(live, 0),
      hazardOff: at(off, -3), terminalUsed: at(off, 3), liveStats, offStats,
    };
  });
  const close = (actual: number[], expected: number[]) => {
    for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(3);
  };
  // Colour * alpha + the 0.1-grey clear colour (25.5) * (1 - alpha), for the Renderer's entity textures.
  close(px.hazard, [233, 66, 39]);
  close(px.terminal, [66, 215, 111]);
  close(px.payload, [215, 155, 70]); // opaque, and drawn after the white player
  close(px.hazardOff, [65, 65, 65]);
  close(px.terminalUsed, [44, 77, 61]);
  expect(px.liveStats).toEqual({ drawn: 3, total: 3 });
  expect(px.offStats).toEqual({ drawn: 2, total: 3 }); // the hazard at x = 40 is culled
});

test('doors fade when open, broken crates and platforms vanish, breakables are tinted, cats and the partner draw', async ({ page }) => {
  await createRig(page);
  const px = await page.evaluate(() => {
    const rig = window.__rig!;
    const at = (frame: Frame, worldX: number) => {
      const i = ((frame.height >> 1) * frame.width + (frame.width >> 1) + Math.round(worldX * 32)) * 4;
      return [frame.pixels[i], frame.pixels[i + 1], frame.pixels[i + 2]];
    };
    const box = (x: number, flag: boolean) => ({ position: { x, y: 0 }, size: { x: 1, y: 1 }, flag });
    const first = rig.draw({
      entities: { doors: [box(-4, false), box(-2, true)], crates: [box(0, false), box(2, true)], collectibles: [box(4, false)] },
    });
    const firstStats = { ...rig.renderer.getCullStats().entities };
    const second = rig.draw({
      whitePlatforms: true,
      platforms: [{ position: { x: -3, y: 0 }, size: { x: 1, y: 1 } }, { position: { x: 3, y: 0 }, size: { x: 1, y: 1 }, breakable: true }],
      brokenPlatforms: [0],
      entities: { cats: [{ position: { x: -1.5, y: 0 }, size: { x: 1, y: 1 }, state: 0, facingLeft: false }] },
      player: { tint: [1, 1, 1, 0] },
      partner: { position: { x: 1.5, y: 0 }, tint: [1, 0, 0, 0] },
    });
    return {
      closed: at(first, -4), open: at(first, -2), crate: at(first, 0), broken: at(first, 2), collectible: at(first, 4), firstStats,
      brokenPlatform: at(second, -3), breakable: at(second, 3), cat: at(second, -1.5), partner: at(second, 1.5),
    };
  });
  const close = (actual: number[], expected: number[]) => {
    for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(3);
  };
  close(px.closed, [120, 140, 200]);
  close(px.open, [43, 46, 57]); // 18% door over the 0.1-grey clear colour
  close(px.crate, [160, 110, 60]);
  close(px.broken, [26, 26, 26]);
  close(px.collectible, [255, 230, 90]);
  expect(px.firstStats).toEqual({ drawn: 4, total: 5 }); // the broken crate is not drawn
  close(px.brokenPlatform, [26, 26, 26]);
  expect(px.breakable[0]).toBeGreaterThan(200);
  expect(px.breakable[0]).toBeGreaterThan(px.breakable[1]);
  expect(px.breakable[1]).toBeGreaterThan(px.breakable[2]);
  close(px.cat, [150, 110, 200]);
  close(px.partner, [209, 5, 5]); // white texture, red tint, at 80% over the clear colour
});

test('entity atlas selects all six original pixel-art states without inheriting the player tint', async ({ page }) => {
  await createRig(page);
  const px = await page.evaluate(async () => {
    const rig = window.__rig!;
    await rig.renderer.loadEntityAtlas('/entities.png');
    const box = (x: number, flag: boolean) => ({ position: { x, y: 0 }, size: { x: 1, y: 1 }, flag });
    const at = (frame: Frame, worldX: number, dx = 0, dy = 0) => {
      const i = (((frame.height >> 1) + dy) * frame.width + (frame.width >> 1) + worldX * 32 + dx) * 4;
      return frame.pixels.slice(i, i + 3);
    };
    const draw = (flag: boolean) => rig.draw({
      player: { tint: [1, 0.3, 0.2, 1] },
      entities: { hazards: [box(-3, flag)], payloads: [box(0, flag)], terminals: [box(3, flag)] },
    });
    const first = draw(false);
    const second = draw(true);
    return {
      hazardOff: at(first, -3), payload: at(first, 0), terminal: at(first, 3),
      hazard: at(second, -3), carried: at(second, 0), used: at(second, 3),
      hazardEye: at(second, -3, -6, -1),
      hazardCorner: at(second, -3, -15, -15),
      stats: rig.renderer.getCullStats().entities,
    };
  });
  // These are opaque, recognizable texels in the original PNG, not the old fallback quad colours.
  expect(px.hazard).toEqual([214, 59, 48]);
  expect(px.hazardOff).toEqual([98, 108, 122]);
  expect(px.payload).toEqual([255, 195, 66]);
  expect(px.carried).toEqual([92, 226, 240]);
  expect(px.terminal).toEqual([70, 230, 128]);
  expect(px.used).toEqual([46, 104, 92]);
  expect(px.hazardEye).toEqual([255, 214, 76]);
  for (const channel of px.hazardCorner) expect(Math.abs(channel - 25.5)).toBeLessThanOrEqual(1);
  expect(px.stats).toEqual({ drawn: 3, total: 3 });
});

test('a forced missing entity image warns and keeps the solid courier fallback', async ({ page }) => {
  await createRig(page);
  await page.route('**/entities-missing.png', (route) => route.abort());
  const warnings: string[] = [];
  page.on('console', (message) => { if (message.type() === 'warning') warnings.push(message.text()); });
  const px = await page.evaluate(async () => {
    const rig = window.__rig!;
    await rig.renderer.loadEntityAtlas('./entities-missing.png', '[atlas-test]');
    const box = (x: number, flag: boolean) => ({ position: { x, y: 0 }, size: { x: 1, y: 1 }, flag });
    const sample = (flag: boolean) => {
      const frame = rig.draw({ entities: { hazards: [box(-3, flag)], payloads: [box(0, flag)], terminals: [box(3, flag)] } });
      return [-3, 0, 3].map((x) => {
        const i = ((frame.height >> 1) * frame.width + (frame.width >> 1) + x * 32) * 4;
        return frame.pixels.slice(i, i + 3);
      });
    };
    return { ready: sample(false), switched: sample(true) };
  });
  expect(warnings.some((message) => message.includes('[atlas-test] Failed to load entity atlas "./entities-missing.png"'))).toBe(true);
  const close = (actual: number[], expected: number[]) => {
    for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(3);
  };
  close(px.ready[0], [65, 65, 65]);
  close(px.ready[1], [215, 155, 70]);
  close(px.ready[2], [66, 215, 111]);
  close(px.switched[0], [233, 66, 39]);
  close(px.switched[1], [215, 155, 70]);
  close(px.switched[2], [44, 77, 61]);
});

test('sprites sharing a texture draw as one instanced call; a texture change starts the next, culled sprites add none', async ({ page }) => {
  await createRig(page);
  const result = await page.evaluate(() => {
    const rig = window.__rig!;
    // 60 platforms on screen plus 40 far off to the right (culled), all with the same white texture.
    const platforms = [
      ...Array.from({ length: 60 }, (_, i) => ({ position: { x: -4.5 + (i % 10), y: -2 + Math.floor(i / 10) * 0.5 }, size: { x: 0.8, y: 0.2 } })),
      ...Array.from({ length: 40 }, (_, i) => ({ position: { x: 100 + i, y: 0 }, size: { x: 0.8, y: 0.2 } })),
    ];
    rig.draw({ platforms, whitePlatforms: true });
    const platformsOnly = { ...rig.renderer.getDrawStats(), cull: { ...rig.renderer.getCullStats().platforms } };
    // Goals are a different texture drawn after the platforms: one more range, one more call.
    rig.draw({ platforms, whitePlatforms: true, goals: [{ position: { x: 0, y: 2 }, size: { x: 1, y: 1 } }, { position: { x: 2, y: 2 }, size: { x: 1, y: 1 } }] });
    const withGoals = { ...rig.renderer.getDrawStats() };
    return { platformsOnly, withGoals };
  });
  expect(result.platformsOnly).toEqual({ drawCalls: 1, instances: 60, cull: { drawn: 60, total: 100 } });
  expect(result.withGoals).toEqual({ drawCalls: 2, instances: 62 });
});

// Playwright cannot dispatch a real GPU reset, but WEBGL_lose_context makes the browser lose and restore the context
// for real: the actual webglcontextlost / webglcontextrestored events, with every GL object gone in between.
test('after a context loss and restore, the same renderer draws the same frame again without a reload', async ({ page }) => {
  await createRig(page);
  const result = await page.evaluate(async () => {
    const rig = window.__rig!;
    await rig.renderer.loadEntityAtlas('/entities.png');
    const scene = {
      player: { tint: [1.0, 0.78, 0.45, 1.0] as [number, number, number, number] }, // white loaded image, warm tint
      platforms: [{ position: { x: 3, y: 0 }, size: { x: 1, y: 1 } }],
      whitePlatforms: true,
      goals: [{ position: { x: -3, y: 0 }, size: { x: 1, y: 1 } }],
      entities: { hazards: [{ position: { x: 1.5, y: 0 }, size: { x: 1, y: 1 }, flag: true }] },
    };
    const at = (frame: Frame, worldX: number) => {
      const i = ((frame.height >> 1) * frame.width + (frame.width >> 1) + Math.round(worldX * 32)) * 4;
      return [frame.pixels[i], frame.pixels[i + 1], frame.pixels[i + 2]];
    };
    const sample = (frame: Frame) => ({ player: at(frame, 0), platform: at(frame, 3), goal: at(frame, -3), hazard: at(frame, 1.5) });
    const before = sample(rig.draw(scene));

    const ext = rig.gl.getExtension('WEBGL_lose_context')!;
    const statuses: string[] = [];
    rig.renderer.onContextChange((status) => statuses.push(status));
    const next = (status: string) => new Promise<void>((resolve) => {
      const off = rig.renderer.onContextChange((s) => { if (s === status) { off(); resolve(); } });
    });
    const lostEvent = next('lost');
    ext.loseContext();
    await lostEvent;
    // Chrome only allows restoreContext once the lost event's dispatch has returned (it checks defaultPrevented
    // then); the promise above resumes inside that dispatch, so yield one task first.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const lostFlag = rig.renderer.isContextLost();
    rig.draw(scene); // must be a harmless no-op while lost
    const drawCallsWhileLost = rig.renderer.getDrawStats().drawCalls;

    const restoredEvent = next('restored');
    ext.restoreContext();
    await restoredEvent;
    const after = sample(rig.draw(scene));
    return { before, after, lostFlag, drawCallsWhileLost, lostAfter: rig.renderer.isContextLost(), statuses, drawCallsAfter: rig.renderer.getDrawStats().drawCalls };
  });
  expect(result.lostFlag).toBe(true);
  expect(result.drawCallsWhileLost).toBe(0);
  expect(result.lostAfter).toBe(false);
  expect(result.statuses).toEqual(['lost', 'restored']);
  expect(result.drawCallsAfter).toBeGreaterThan(0);
  const close = (actual: number[], expected: number[]) => {
    for (let i = 0; i < 3; i++) expect(Math.abs(actual[i] - expected[i])).toBeLessThanOrEqual(2);
  };
  close(result.before.player, [255, 199, 115]);
  close(result.before.platform, [255, 255, 255]);
  close(result.after.player, result.before.player); // the loaded image texture was uploaded again
  close(result.after.platform, result.before.platform);
  close(result.after.goal, result.before.goal); // solid textures too
  close(result.before.hazard, [214, 59, 48]);
  close(result.after.hazard, result.before.hazard); // atlas texture and fixed UVs survive restoration
});

test('the player sheet foot metadata matches the transparent rows under the feet in wazzy_spritesheet.png', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { animationMap } = await import('/src/gl/sprites.ts');
    const image = new Image();
    image.src = '/wazzy_spritesheet.png';
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0);
    const measured: Record<string, number[]> = {};
    const declared: Record<string, readonly number[]> = {};
    for (const [name, animation] of Object.entries(animationMap)) {
      const { row, frames, frameSize } = animation;
      if ((row + 1) * frameSize.y > image.height) continue; // not in this sheet: animationForState falls back to jump
      declared[name] = animation.footPx;
      measured[name] = [];
      for (let f = 0; f < frames; f++) {
        const data = ctx.getImageData(f * frameSize.x, row * frameSize.y, frameSize.x, frameSize.y).data;
        let bottommost = -1;
        for (let y = frameSize.y - 1; y >= 0 && bottommost < 0; y--) {
          for (let x = 0; x < frameSize.x; x++) {
            if (data[(y * frameSize.x + x) * 4 + 3] > 10) { bottommost = y; break; }
          }
        }
        measured[name].push(bottommost < 0 ? 0 : frameSize.y - 1 - bottommost);
      }
    }
    return { measured, declared };
  });
  expect(Object.keys(result.measured)).toEqual(['idle', 'run', 'jump']);
  expect(result.declared).toEqual(result.measured);
});

test('platforms tile the texture along their width instead of stretching it', async ({ page }) => {
  await createRig(page);
  const columns = await page.evaluate(async () => {
    const rig = window.__rig!;
    const { emptyScene } = await import('/src/gl/scene.ts');
    // Left half black, right half white: one tile per PLATFORM_TILE_WIDTH (2) world units.
    const c = document.createElement('canvas');
    c.width = 2; c.height = 1;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = '#fff'; ctx.fillRect(1, 0, 1, 1);
    const halves = await (rig.renderer as unknown as { loadTexture(url: string, o: object): Promise<unknown> })
      .loadTexture(c.toDataURL('image/png'), { repeat: true });
    const scene = emptyScene();
    scene.platformTexture = halves as never;
    scene.platforms = [{ position: { x: 0, y: 0 }, size: { x: 8, y: 1 } }];
    (rig.renderer as unknown as { drawScene(s: unknown): void }).drawScene(scene);
    const { gl, canvas } = rig;
    const pixels = new Uint8Array(canvas.width * 4);
    gl.readPixels(0, canvas.height >> 1, canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    // 32 px per world unit: sample the middle of each world unit from x = -4 to 4.
    return Array.from({ length: 8 }, (_, unit) => pixels[(Math.round((unit + 0.5 + 1) * 32)) * 4]);
  });
  // Four tiles of [black, white], not one stretched [black x4, white x4].
  expect(columns).toEqual([0, 255, 0, 255, 0, 255, 0, 255]);
});
