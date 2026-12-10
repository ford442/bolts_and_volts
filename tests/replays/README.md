# Golden replays

One complete run per shipped level, `<id>.replay`, plus `levels/<id>.json`, the level exactly as the simulation reads it
(the canonical text of `normalizeLevelData(json).coreLevel`; its FNV-1a 64 is the replay's level hash). Format:
[`docs/architecture/replays.md`](../../docs/architecture/replays.md).

`npm run test:sim` plays every `.replay` on the C++ simulation (`tests/native/replay_tests.cpp`) and requires the level
to complete with the counts in the file's `# ticks=... respawns=... collected=a/b` comment, so each level stays
completable. `tests/unit/goldenReplays.test.ts` checks the files against the TypeScript side and, with the WASM module
built, plays them through the real `Game` too (that is what proves the native level reader matches `Game.cpp`).

The solutions are in `tests/native/solutions.hpp`: closed-loop bot plans (walk, jump, search for a hop) that read the
simulation, as the TypeScript plans in `tests/unit/levelSolutions.test.ts` do. The bot records the keys of every tick.

## When a golden fails

| It says | Why | What to do |
| --- | --- | --- |
| `the level changed since ... was recorded` / a stale level file | A level JSON (or the normalizer) changed in a way the simulation can see | `npm run gen:replay-levels`, then `npm run record:replays`; if a plan can no longer finish the level, the level may no longer be completable, or the plan needs a tweak |
| `recorded with simulation version N` | `SIM_VERSION` was bumped | `npm run record:replays` |
| the level does not complete, or the counts differ | The simulation's behaviour changed | Decide whether that was intended |

## When to bump `SIM_VERSION`

`SIM_VERSION` (`cpp/src/sim/SimVersion.hpp`, copied as `REPLAY_SIM_VERSION` in `src/game/replay.ts`) says "the same level
and the same keys give the same run". Bump it with any intended change that can alter a run: tuning in `Types.hpp`,
collision, abilities, a trigger or entity rule, the tick order, how a level field or an input is read. A change that
only touches rendering, particles, sound or the shell does not. After a bump, re-record, read the diff of the counts in
the `.replay` headers (a change nobody meant shows up there), and commit them with the change. Replays players saved
or shared under the old version are then refused rather than played wrongly.

A golden that fails when you did not mean to change behaviour is the point of these files: find out why before
re-recording.

## Re-recording

```bash
npm run gen:replay-levels
npm run record:replays
npm run record:replays -- courier-3   # one level
```

The recorder needs only a host C++ compiler. It plays each recording back through the same `replay::play` the tests use,
trims the keys after the completing tick, and writes the header from what it measured.
