#!/usr/bin/env node
// Packs art/source/atlas/ into public/atlas.png + public/atlas.json (npm run pack:atlas). atlas.src.json names each
// animation and how many frames its <name>.png holds, side by side; the frame size follows from the image, so
// replacing a PNG is all it takes to drop in new art. Each frame's `foot` (transparent rows under the lowest pixel
// with alpha > 10) is measured here. src/lib/atlasSchema.ts is what the game accepts; sharp is a dev dependency and
// never ships.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(root, 'art/source/atlas');
export const IMAGE_PATH = join(root, 'public/atlas.png');
export const JSON_PATH = join(root, 'public/atlas.json');

const WIDTH = 512;
/** Each frame's edge pixels are repeated this far around it, so sampling on a frame's edge never reads a neighbour. */
const EXTRUDE = 1;

export const readRgba = async (path) => {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};

const footOf = ({ data, width }, x0, w, h) => {
  for (let y = h - 1; y >= 0; y--) {
    for (let x = x0; x < x0 + w; x++) if (data[(y * width + x) * 4 + 3] > 10) return h - 1 - y;
  }
  return 0;
};

/** The atlas in memory: its pixels (straight RGBA) and its description. */
export const buildAtlas = async () => {
  const counts = JSON.parse(readFileSync(join(SOURCE, 'atlas.src.json'), 'utf8'));
  const frames = [];
  for (const [name, count] of Object.entries(counts)) {
    const image = await readRgba(join(SOURCE, `${name}.png`));
    const w = image.width / count;
    if (!Number.isInteger(w)) throw new Error(`${name}.png is ${image.width}px wide, not ${count} equal frames`);
    if (w + 2 * EXTRUDE > WIDTH) throw new Error(`${name}: a frame is wider than the atlas`);
    for (let i = 0; i < count; i++) frames.push({ name, image, sx: i * w, w, h: image.height, foot: footOf(image, i * w, w, image.height) });
  }

  // Shelves, tallest first; the sort is stable, so the result depends only on the sources.
  let x = 0;
  let y = 0;
  let shelf = 0;
  for (const frame of [...frames].sort((a, b) => b.h - a.h)) {
    const w = frame.w + 2 * EXTRUDE;
    const h = frame.h + 2 * EXTRUDE;
    if (x + w > WIDTH) { x = 0; y += shelf; shelf = 0; }
    frame.x = x + EXTRUDE;
    frame.y = y + EXTRUDE;
    x += w;
    shelf = Math.max(shelf, h);
  }
  const height = y + shelf;

  const data = Buffer.alloc(WIDTH * height * 4);
  const clamp = (v, max) => Math.min(max, Math.max(0, v));
  for (const { image, sx, w, h, x: left, y: top } of frames) {
    for (let dy = -EXTRUDE; dy < h + EXTRUDE; dy++) {
      for (let dx = -EXTRUDE; dx < w + EXTRUDE; dx++) {
        const from = (clamp(dy, h - 1) * image.width + sx + clamp(dx, w - 1)) * 4;
        image.data.copy(data, ((top + dy) * WIDTH + left + dx) * 4, from, from + 4);
      }
    }
  }

  const animations = {};
  for (const { name, x: left, y: top, w, h, foot } of frames) (animations[name] ??= []).push({ x: left, y: top, w, h, foot });
  return { data, width: WIDTH, height, json: { image: 'atlas.png', width: WIDTH, height, animations } };
};

/** One frame to a line, so a diff shows which frames moved. */
export const formatAtlasJson = ({ image, width, height, animations }) => {
  const entries = Object.entries(animations).map(([name, list]) => `    ${JSON.stringify(name)}: [\n${list.map((f) => `      ${JSON.stringify(f)}`).join(',\n')}\n    ]`);
  return `{\n  "image": ${JSON.stringify(image)},\n  "width": ${width},\n  "height": ${height},\n  "animations": {\n${entries.join(',\n')}\n  }\n}\n`;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { data, width, height, json } = await buildAtlas();
  await sharp(data, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toFile(IMAGE_PATH);
  writeFileSync(JSON_PATH, formatAtlasJson(json));
  console.log(`wrote public/atlas.png (${width}x${height}) and public/atlas.json`);
}
