import * as v from 'valibot';

/**
 * The sprite atlas description, `public/atlas.json`, written by scripts/pack_atlas.mjs from art/source/atlas/ with the
 * image beside it. Every animation the renderer draws is listed here, so art changes without a code change. Unlike a
 * level, a bad atlas is not repaired: it is a build product, and the game does not start without it.
 */
export const ANIMATION_NAMES = [
  'dog_idle', 'dog_run', 'dog_jump', 'dog_fall', 'dog_pound', 'dog_hover',
  'hazard', 'hazard_off', 'payload', 'payload_carried', 'terminal', 'terminal_used',
  'door_closed', 'door_open', 'plate_up', 'plate_down', 'crate', 'collectible', 'launcher',
  'cat_patrol', 'cat_alert', 'cat_stunned',
] as const;
export type AnimationName = (typeof ANIMATION_NAMES)[number];

const pixel = v.pipe(v.number(), v.integer(), v.minValue(0));
const extent = v.pipe(v.number(), v.integer(), v.minValue(1));

/** A rectangle of the image, and the transparent rows under its lowest opaque pixel (lowers a dog onto its feet). */
const FrameSchema = v.strictObject({ x: pixel, y: pixel, w: extent, h: extent, foot: pixel });
export type AtlasFrame = v.InferOutput<typeof FrameSchema>;

const frames = v.pipe(v.array(FrameSchema), v.minLength(1));

const AtlasSchema = v.strictObject({
  image: v.pipe(v.string(), v.regex(/^[\w-]+\.(png|webp)$/, 'an image file beside the atlas')),
  width: extent,
  height: extent,
  animations: v.object(Object.fromEntries(ANIMATION_NAMES.map((name) => [name, frames])) as Record<AnimationName, typeof frames>),
});
export type AtlasData = v.InferOutput<typeof AtlasSchema>;

/** Parse and check the description. Throws, naming what is wrong. */
export const parseAtlas = (json: unknown): AtlasData => {
  const atlas = v.parse(AtlasSchema, json);
  for (const name of ANIMATION_NAMES) {
    for (const { x, y, w, h, foot } of atlas.animations[name]) {
      if (x + w > atlas.width || y + h > atlas.height) throw new Error(`atlas: a frame of "${name}" is outside the image`);
      if (foot >= h) throw new Error(`atlas: a frame of "${name}" has a foot offset of its whole height`);
    }
  }
  return atlas;
};
