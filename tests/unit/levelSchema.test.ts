import { readFileSync } from 'node:fs';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { LEVEL_SCHEMA_PATH, renderLevelJsonSchema } from '../../scripts/level-json-schema';
import { LevelSchema, parseLenient } from '../../src/lib/levelSchema';

const SHIPPED = ['test-1', 'demo-decor', 'demo-pano', 'courier-1', 'courier-2'];
const readLevel = (name: string): unknown => JSON.parse(readFileSync(`public/levels/${name}.json`, 'utf8'));

type JsonSchemaNode = {
  type?: string;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchemaNode | JsonSchemaNode[];
  enum?: unknown[];
  minimum?: number;
};

/** The subset of draft-07 the generated schema uses: enough to check a level the way an editor would. */
const jsonSchemaErrors = (schema: JsonSchemaNode, value: unknown, path = '$'): string[] => {
  const errors: string[] = [];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: not one of ${schema.enum.join(', ')}`);
  switch (schema.type) {
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return [`${path}: not an object`];
      const record = value as Record<string, unknown>;
      for (const key of schema.required ?? []) if (!(key in record)) errors.push(`${path}.${key}: missing`);
      for (const [key, item] of Object.entries(record)) {
        const property = schema.properties?.[key];
        if (property) errors.push(...jsonSchemaErrors(property, item, `${path}.${key}`));
        else if (schema.additionalProperties === false) errors.push(`${path}.${key}: unknown key`);
      }
      break;
    }
    case 'array':
      if (!Array.isArray(value)) return [`${path}: not an array`];
      value.forEach((item, index) => {
        const itemSchema = Array.isArray(schema.items) ? schema.items[index] : schema.items;
        if (itemSchema) errors.push(...jsonSchemaErrors(itemSchema, item, `${path}[${index}]`));
      });
      break;
    case 'number':
    case 'integer':
      if (typeof value !== 'number' || (schema.type === 'integer' && !Number.isInteger(value))) errors.push(`${path}: not a ${schema.type}`);
      else if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: below ${schema.minimum}`);
      break;
    case 'string':
    case 'boolean':
      if (typeof value !== schema.type) errors.push(`${path}: not a ${schema.type}`);
      break;
  }
  return errors;
};

describe('level schema', () => {
  it(`${LEVEL_SCHEMA_PATH} is what scripts/gen-level-schema.ts writes`, () => {
    expect(readFileSync(LEVEL_SCHEMA_PATH, 'utf8'), `${LEVEL_SCHEMA_PATH} is stale: run npm run gen:level-schema`).toBe(
      renderLevelJsonSchema(),
    );
  });

  for (const name of SHIPPED) {
    it(`${name}.json points at the JSON Schema and matches LevelSchema and the JSON Schema`, () => {
      const level = readLevel(name) as Record<string, unknown>;
      expect(level.$schema).toBe('./level.schema.json');
      const result = v.safeParse(LevelSchema, level);
      expect(result.issues?.map((issue) => `${v.getDotPath(issue)}: ${issue.message}`) ?? []).toEqual([]);
      const jsonSchema = JSON.parse(readFileSync(LEVEL_SCHEMA_PATH, 'utf8')) as JsonSchemaNode;
      expect(jsonSchemaErrors(jsonSchema, level)).toEqual([]);
    });
  }

  it('the JSON Schema rejects a typo and a wrong type, as the validator would report them', () => {
    const jsonSchema = JSON.parse(readFileSync(LEVEL_SCHEMA_PATH, 'utf8')) as JsonSchemaNode;
    const level = {
      platforms: [{ postion: { x: 0, y: 0 }, size: { x: 1, y: 1 } }],
      terminals: [{ position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, disablesHazard: 0.5 }],
      decor: [{ image: './a.png', position: { x: 0, y: 0 }, layer: 'behind' }],
    };
    expect(jsonSchemaErrors(jsonSchema, level)).toEqual([
      '$.platforms[0].position: missing',
      '$.platforms[0].postion: unknown key',
      '$.terminals[0].disablesHazard: not a integer',
      '$.decor[0].layer: not one of distant, far, mid, foreground, front',
    ]);
  });
});

describe('parseLenient', () => {
  it('drops entries that fail, leaves out optional values that fail, and keeps only known keys', () => {
    const parsed = parseLenient(LevelSchema, {
      $schema: './level.schema.json',
      spawn: { x: 1, y: Number.NaN },
      camera: { followY: 'yes', lookAheadY: 2 },
      platforms: [
        { position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, oneWay: 'no', patrol: { x0: 0 } },
        { position: { x: 0 }, size: { x: 1, y: 1 } },
        null,
      ],
    });
    expect(parsed).toEqual({
      camera: { lookAheadY: 2 },
      platforms: [{ position: { x: 0, y: 0 }, size: { x: 1, y: 1 } }],
    });
  });

  it('fails a value that is not an object where the schema wants one', () => {
    expect(parseLenient(LevelSchema, [])).toBeUndefined();
    expect(parseLenient(LevelSchema, null)).toBeUndefined();
  });
});
