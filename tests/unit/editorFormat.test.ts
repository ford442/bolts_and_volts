import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { emptyDraft, openDraft } from '../../src/editor/document';
import { formatLevel, levelFileName } from '../../src/editor/format';
import { normalizeLevelData } from '../../src/lib/levelData';
import { LevelSchema } from '../../src/lib/levelSchema';
import { validateLevel } from '../../src/lib/levelValidator';

const levelsDir = fileURLToPath(new URL('../../public/levels/', import.meta.url));
const shipped = readdirSync(levelsDir).filter((file) => file.endsWith('.json') && file !== 'manifest.json' && file !== 'level.schema.json');

describe('formatLevel', () => {
  it.each(shipped)('%s: exported unchanged, it passes the schema and loads exactly as the original', (file) => {
    const original = JSON.parse(readFileSync(`${levelsDir}${file}`, 'utf8'));
    const { draft } = openDraft(original);
    const text = formatLevel(draft);
    const exported = JSON.parse(text);
    expect(v.safeParse(LevelSchema, exported).success).toBe(true);
    expect(validateLevel(exported)).toEqual(validateLevel(original));
    expect(normalizeLevelData(exported)).toEqual(normalizeLevelData(original));
    // Opening the export again gives the same draft, and the same text.
    expect(openDraft(exported).draft).toEqual(draft);
    expect(formatLevel(openDraft(exported).draft)).toBe(text);
  });

  it('writes "$schema" first, fields in schema order, one entry per line', () => {
    const text = formatLevel({ goals: emptyDraft().goals, name: 'Demo', platforms: [{ size: { x: 2, y: 1 }, position: { x: 0, y: 0 } }] });
    expect(text).toBe([
      '{',
      '  "$schema": "./level.schema.json",',
      '  "name": "Demo",',
      '  "platforms": [',
      '    { "position": { "x": 0, "y": 0 }, "size": { "x": 2, "y": 1 } }',
      '  ],',
      '  "goals": [',
      '    { "position": { "x": 11, "y": 0.6 }, "size": { "x": 1, "y": 1 } }',
      '  ]',
      '}',
      '',
    ].join('\n'));
  });

  it('names the file after the level', () => {
    expect(levelFileName({ name: 'Courier Run — Two-Dog Job!' })).toBe('courier-run-two-dog-job.json');
    expect(levelFileName({})).toBe('level.json');
  });
});
