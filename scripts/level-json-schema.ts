/**
 * The JSON Schema of the level format, rendered from `LevelSchema` (src/lib/levelSchema.ts). Written to
 * public/levels/level.schema.json by scripts/gen-level-schema.ts; each shipped level points at it with
 * `"$schema": "./level.schema.json"`, so editors autocomplete and check level files.
 */
import { toJsonSchema, type JsonSchema } from '@valibot/to-json-schema';
import { LevelSchema } from '../src/lib/levelSchema';

export const LEVEL_SCHEMA_PATH = 'public/levels/level.schema.json';

type Node = Record<string, unknown>;

/**
 * Objects reject unknown keys (the validator warns about them), except `{x, y}` vectors, which it does not check;
 * the root also takes `$schema`.
 */
const closeObjects = (node: unknown, isRoot: boolean): void => {
  if (Array.isArray(node)) {
    for (const item of node) closeObjects(item, false);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const schema = node as Node;
  const properties = schema.properties as Node | undefined;
  const isVec2 = properties !== undefined && Object.keys(properties).join() === 'x,y';
  if (schema.type === 'object' && properties && !isVec2) {
    if (isRoot) {
      const $schema = { type: 'string', description: 'Path or URL of this JSON Schema (editor hint; ignored by the game).' };
      schema.properties = { $schema, ...properties };
    }
    schema.additionalProperties = false;
  }
  for (const value of Object.values(schema)) closeObjects(value, false);
};

export const renderLevelJsonSchema = (): string => {
  const schema = toJsonSchema(LevelSchema, {
    target: 'draft-07',
    // The validator hints are TS-only metadata.
    ignoreActions: ['metadata'],
    // JSON has no NaN or Infinity, and the two custom checks (a non-blank image path, uv w and h > 0) have no JSON
    // Schema form: the validator still reports them.
    overrideAction: ({ valibotAction, jsonSchema }) =>
      valibotAction.type === 'finite' || valibotAction.type === 'check' ? jsonSchema : undefined,
  }) as JsonSchema & Node;
  closeObjects(schema, true);
  const { $schema, ...rest } = schema;
  return `${JSON.stringify({ $schema, title: 'Bolts & Volts level', ...rest }, null, 2)}\n`;
};

