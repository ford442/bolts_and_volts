import type * as v from 'valibot';
import { LevelSchema, unwrap, type LevelFile } from '../lib/levelSchema';

/**
 * The draft as a level file, laid out like the shipped levels: `"$schema"` first, then the fields in the order the
 * schema lists them; one line per platform, goal, hazard...; every entry's keys in schema order too. A file written
 * here reads back as the same draft (tests/unit/editorFormat.test.ts checks every shipped level).
 */

export const SCHEMA_REF = './level.schema.json';

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `value` with its object keys in `schema`'s order (keys the schema does not list keep their place, after). */
const ordered = (value: unknown, schema: v.GenericSchema | undefined): unknown => {
  const base = schema ? unwrap(schema).base : undefined;
  if (Array.isArray(value)) return value.map((item) => ordered(item, base?.type === 'array' ? base.item : undefined));
  if (!isObject(value)) return value;
  const entries = base?.type === 'object' ? base.entries ?? {} : {};
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(entries)) if (value[key] !== undefined) out[key] = ordered(value[key], entries[key]);
  for (const key of Object.keys(value)) if (!(key in out) && value[key] !== undefined) out[key] = ordered(value[key], undefined);
  return out;
};

/** One line, with a space inside braces and after colons and commas: `{ "x": 1, "y": 2 }`. */
const compact = (value: unknown): string => {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${value.map(compact).join(', ')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value);
    return keys.length === 0 ? '{}' : `{ ${keys.map((key) => `${JSON.stringify(key)}: ${compact(value[key])}`).join(', ')} }`;
  }
  return JSON.stringify(value);
};

export const formatLevel = (draft: LevelFile): string => {
  const level = ordered(draft, LevelSchema) as Record<string, unknown>;
  const lines = [`  "$schema": ${JSON.stringify(SCHEMA_REF)}`];
  for (const [key, value] of Object.entries(level)) {
    if (Array.isArray(value) && value.length > 0 && value.every(isObject)) {
      lines.push(`  ${JSON.stringify(key)}: [\n${value.map((item) => `    ${compact(item)}`).join(',\n')}\n  ]`);
    } else {
      lines.push(`  ${JSON.stringify(key)}: ${compact(value)}`);
    }
  }
  return `{\n${lines.join(',\n')}\n}\n`;
};

/** A file name for the draft: its name in kebab case. */
export const levelFileName = (draft: LevelFile, fallback = 'level'): string => {
  const slug = (draft.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${slug || fallback}.json`;
};
