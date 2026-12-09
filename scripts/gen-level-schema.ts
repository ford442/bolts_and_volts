/**
 * Writes public/levels/level.schema.json (see scripts/level-json-schema.ts). tests/unit/levelSchema.test.ts fails
 * when the committed file is stale.
 *
 *   npm run gen:level-schema
 */
import { writeFileSync } from 'node:fs';
import { LEVEL_SCHEMA_PATH, renderLevelJsonSchema } from './level-json-schema';

writeFileSync(LEVEL_SCHEMA_PATH, renderLevelJsonSchema());
console.log(`wrote ${LEVEL_SCHEMA_PATH}`);
