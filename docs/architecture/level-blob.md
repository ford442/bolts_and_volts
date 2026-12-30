# Level blob

How a level gets into C++. The level JSON stays the authoring format ([`level-format.md`](./level-format.md)); TypeScript
checks and normalizes it (`normalizeLevelData`) and encodes the result as a **level blob**, and C++ reads only that. The
blob is *the level exactly as the simulation sees it*: every number is the float32 the simulation computes with, every
default is resolved, and what the simulation never looks at (`name`, `description`, labels, dialogue lines, decor,
backgrounds) is not in it.

| | |
| --- | --- |
| Layout, defined once | `LAYOUT` in `scripts/gen-level-blob.mjs`, which writes `cpp/src/sim/LevelBlob.hpp` and `src/lib/levelBlob.ts` (`tests/unit/levelBlob.test.ts` fails while either is stale) |
| TypeScript | `encodeLevel(CoreLevel): Uint8Array`, `src/lib/levelEncoder.ts` |
| C++ | `decodeLevel` and `encodeLevel`, `cpp/src/sim/LevelReader.cpp` (no emscripten; used by the game, the native tests and any verifier) |

## Bytes

Little-endian. Every field is 4 bytes: a float32 or a uint32.

1. **Header** (128 bytes): the magic `BVlv`, the format number (1), the blob's length in bytes, a flags word, then the
   single values (spawn, partner, payload box, bounds, `killY`, camera vertical dead zone and look-ahead), then one count
   per list, then the count of strings. An absent optional has its flag clear and its values zero. The two camera numbers
   are always written: the defaults (0.75 and 0.8) are part of the layout, and C++ takes `CameraTuning`'s from there too.
2. **The lists**, in the order of their counts: platforms (in resolve order), goals, checkpoints, hazards, terminals,
   launchers, doors, crates, plates, cats, collectibles, dialogue boxes. Each is a run of fixed-length records.

   | record | bytes | fields |
   | --- | --- | --- |
   | box (goal, checkpoint, crate, collectible, dialogue) | 16 | centre x, y, full width, height; every other record starts with these four |
   | platform | 40 | flags (1 one-way, 2 breakable, 4 has a patrol), x0, y0, x1, y1, speed (zeros without a patrol) |
   | hazard | 32 | id, x0, x1, speed (static: x0 = x1 = x, speed 0) |
   | terminal | 20 | target |
   | launcher | 24 | velocity x, y |
   | door | 20 | id |
   | plate | 24 | target, flags (1 latch) |
   | cat | 32 | flags (1 faces left), x0, x1, speed (no patrol: x0 = x1 = x, speed 0) |

3. **The string table**: one uint32 byte length per string, then the strings' UTF-8 bytes back to back, then zeros up to
   a multiple of 4. A string field (an id or a target) is 0 for "none", else 1 + the string's index. Each distinct string
   is there once, in the order the records first use it.

The exact offsets are in the generated files.

## One level, one blob

There is exactly one valid encoding of a level, so "the same level" and "the same bytes" are one question. `decodeLevel`
enforces it: after reading a blob it encodes the result and refuses any difference (an unknown flag bit, a value in the
fields of something absent, an unused, repeated or misplaced string, padding that is not zero).

## What the reader refuses

`decodeLevel` is safe on any bytes, and changes nothing when it refuses:

- `OtherFormat`: the magic is right and the format number is not this one;
- `Damaged`: everything else that is not the canonical blob of a level: a wrong magic, a length that is not the buffer's,
  counts or strings that do not fit it, a string reference past the table, a NaN.

It does not judge the values. Infinity is allowed: a finite JSON number past float32 range (`1e39`) becomes one, and the
simulation copes (`npm run fuzz` looks for bytes that prove either claim wrong). Nor does it cap the size; what it
allocates is proportional to the blob's length. The cost of *playing* a level grows with its lists, so a server that takes
levels from strangers should cap the blob's length first (the shipped levels are under 1 kB).

## Changing the format

A new level field goes in the schema (`levelSchema.ts`), the `Core*` type, `LAYOUT`, `encodeLevel` (TypeScript) and
`walkLevel` (C++, one place for both directions).

The format number is part of the hashed bytes, so any change to the layout is a new `format` and changes the hash of
every level. Appending a field for a new feature therefore retires existing replays of unchanged levels, unless their
hash is migrated.
