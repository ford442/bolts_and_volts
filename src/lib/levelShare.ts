import { fromBase64Url, toBase64Url } from '../game/replay';
import { isPlainObject, LevelSchema, parseLenient, type LevelFile } from './levelSchema';
import { formatLevelIssue, validateLevel } from './levelValidator';

/**
 * A level carried in a link: `#level=bvl1.<base64url of the deflated JSON>`. Opening one plays it (or, at `?edit`,
 * opens it in the editor). A link is untrusted input, so decoding is strict where the level files are lenient:
 * - the code and the JSON it inflates to have hard size limits (a small code cannot inflate into a huge level);
 * - lists, coordinates, sizes and strings are capped, so a level cannot exhaust the simulation's fixed WASM heap;
 * - the JSON must pass the level schema with no error (`validateLevel`; warnings are allowed);
 * - images may only be files the game ships (a relative path on this site, no other host): layers and decor that name
 *   anything else are dropped, with a warning.
 * Loaded only when a link or the editor asks for it, so the game bundle does not carry it.
 */

export const SHARE_PREFIX = 'bvl1.';

export const SHARE_LIMITS = {
  /** Characters in the code. Browsers keep URLs far longer, but a link this long is already awkward to paste. */
  codeLength: 64 * 1024,
  /** Bytes of JSON once inflated. */
  jsonBytes: 512 * 1024,
  /** Entries in one list (platforms, hazards, decor, ...). */
  entriesPerList: 2000,
  /** Entries in every list together. */
  entries: 5000,
  /** Largest |number| anywhere in the level (world units, speeds, pixels). */
  magnitude: 100_000,
  /** Characters in one string (a dialogue line, the name). */
  text: 2000,
  /** Levels are a few objects deep; anything deeper is not a level. */
  depth: 8,
} as const;

export type ShareDecodeResult =
  | { ok: true; level: LevelFile; warnings: string[] }
  | { ok: false; error: string };

const fail = (error: string): ShareDecodeResult => ({ ok: false, error });

const pipe = async (bytes: Uint8Array, transform: GenericTransformStream, limit: number): Promise<Uint8Array | 'too-large'> => {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(transform).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      return 'too-large';
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

/** The link code of a level (any JSON value; the editor passes its draft). Rejects when it is over the size limits. */
export const encodeLevelShare = async (level: unknown): Promise<string> => {
  const json = new TextEncoder().encode(JSON.stringify(level));
  if (json.length > SHARE_LIMITS.jsonBytes) throw new Error(`The level is too large to share (${json.length} bytes of JSON, limit ${SHARE_LIMITS.jsonBytes}).`);
  const deflated = await pipe(json, new CompressionStream('deflate-raw'), Infinity);
  const code = SHARE_PREFIX + toBase64Url(deflated as Uint8Array);
  if (code.length > SHARE_LIMITS.codeLength) throw new Error(`The level is too large to share (a ${code.length}-character link, limit ${SHARE_LIMITS.codeLength}).`);
  return code;
};

/** A link-ready URL for `code` on the page at `base` (its query and fragment are replaced). */
export const shareUrl = (base: string, code: string, edit = false): string => {
  const url = new URL(base);
  url.search = edit ? '?edit' : '';
  url.hash = `level=${code}`;
  return url.toString();
};

export const decodeLevelShare = async (code: string): Promise<ShareDecodeResult> => {
  const text = code.trim();
  if (!text.startsWith(SHARE_PREFIX)) return fail(`This is not a level link (its code should start with "${SHARE_PREFIX}").`);
  if (text.length > SHARE_LIMITS.codeLength) return fail('This level link is too long.');
  const bytes = fromBase64Url(text.slice(SHARE_PREFIX.length));
  if (!bytes || bytes.length === 0) return fail('This level link is damaged (not valid base64url).');
  let json: unknown;
  try {
    const inflated = await pipe(bytes, new DecompressionStream('deflate-raw'), SHARE_LIMITS.jsonBytes);
    if (inflated === 'too-large') return fail(`This level link holds more than ${SHARE_LIMITS.jsonBytes} bytes of level.`);
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(inflated));
  } catch {
    return fail('This level link is damaged (it does not inflate to JSON).');
  }
  return checkSharedLevel(json);
};

/** The first limit `value` breaks, or null. Walks the JSON itself (not the schema), so nothing is too big to look at. */
const limitProblem = (value: unknown, path: string, depth: number, totals: { entries: number }): string | null => {
  if (depth > SHARE_LIMITS.depth) return `${path || 'the level'} is nested too deeply`;
  if (typeof value === 'number') {
    return Math.abs(value) > SHARE_LIMITS.magnitude ? `${path} is ${value}; numbers are limited to ±${SHARE_LIMITS.magnitude}` : null;
  }
  if (typeof value === 'string') {
    return value.length > SHARE_LIMITS.text ? `${path} is ${value.length} characters long; the limit is ${SHARE_LIMITS.text}` : null;
  }
  if (Array.isArray(value)) {
    if (value.length > SHARE_LIMITS.entriesPerList) return `${path} has ${value.length} entries; the limit is ${SHARE_LIMITS.entriesPerList}`;
    totals.entries += value.length;
    if (totals.entries > SHARE_LIMITS.entries) return `the level has more than ${SHARE_LIMITS.entries} entries in all`;
    for (let i = 0; i < value.length; i++) {
      const problem = limitProblem(value[i], `${path}[${i}]`, depth + 1, totals);
      if (problem) return problem;
    }
    return null;
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key.length > SHARE_LIMITS.text) return `${path} has a key ${key.length} characters long`;
      const problem = limitProblem(child, path ? `${path}.${key}` : key, depth + 1, totals);
      if (problem) return problem;
    }
  }
  return null;
};

/**
 * An image path the game can only resolve to one of its own files: relative to the page (no scheme, no host, no
 * leading slash, no `..`), an image extension.
 */
export const isBundledImagePath = (path: unknown): boolean =>
  typeof path === 'string' && /^(?:\.\/)?(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:png|webp|jpe?g)$/i.test(path.trim());

/** Check a level that arrived from outside (a link, a pasted file): limits, schema errors, images. */
export const checkSharedLevel = (json: unknown): ShareDecodeResult => {
  if (!isPlainObject(json)) return fail('A shared level must be a JSON object.');
  const problem = limitProblem(json, '', 0, { entries: 0 });
  if (problem) return fail(`This level is over a sharing limit: ${problem}.`);
  const errors = validateLevel(json).filter((issue) => issue.severity === 'error');
  if (errors.length > 0) {
    return fail(`This level does not pass the level format (${errors.length} error${errors.length === 1 ? '' : 's'}): ${formatLevelIssue('shared', errors[0])}`);
  }
  const level = parseLenient(LevelSchema, json) as LevelFile;
  const warnings: string[] = [];
  if (level.backgroundLayers) {
    const kept = level.backgroundLayers.filter((layer) => isBundledImagePath(layer.image));
    if (kept.length < level.backgroundLayers.length) warnings.push(`${level.backgroundLayers.length - kept.length} background layer(s) dropped: images must be files the game ships.`);
    if (kept.length > 0) level.backgroundLayers = kept; else delete level.backgroundLayers;
  }
  if (level.decor) {
    const kept = level.decor.filter((item) => isBundledImagePath(typeof item.image === 'string' ? item.image : item.texture));
    if (kept.length < level.decor.length) warnings.push(`${level.decor.length - kept.length} decor item(s) dropped: images must be files the game ships.`);
    if (kept.length > 0) level.decor = kept; else delete level.decor;
  }
  return { ok: true, level, warnings };
};
