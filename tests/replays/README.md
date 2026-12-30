# Golden replays

One complete run per shipped level, `<id>.replay`, its state-hash trace `<id>.trace`, plus `levels/<id>.level`, the
level exactly as the simulation reads it (its [level blob](../../docs/architecture/level-blob.md); the FNV-1a 64 of the
file is the replay's level hash). Format:
[`docs/architecture/replays.md`](../../docs/architecture/replays.md).

`npm run test:sim` plays every `.replay` on the C++ simulation (`tests/native/replay_tests.cpp`) and requires the level
to complete with the counts in the file's `# ticks=... respawns=... collected=a/b` comment, so each level stays
completable. `tests/unit/goldenReplays.test.ts` checks the files against the TypeScript side and, with the WASM module
built (`npm run build:wasm:verifier`), plays them through the real `Game` too.

`<id>.trace` is `Simulation::stateHash()` after the load, every 60th tick and the last tick of that replay
(docs/architecture/replays.md, "State"). The native tests reproduce it, and so must the WASM `Game` in
`tests/unit/goldenReplays.test.ts`: that is the native-vs-WASM check for every state field.

The solutions are in `tests/native/solutions.hpp`: closed-loop bot plans (walk, jump, search for a hop) that read the
simulation, as the TypeScript plans in `tests/unit/levelSolutions.test.ts` do. The bot records the keys of every tick.

## When a golden fails

| It says | Why | What to do |
| --- | --- | --- |
| `the level changed since ... was recorded` / a stale level file | A level JSON (or the normalizer) changed in a way the simulation can see | `npm run gen:replay-levels`, then `npm run record:replays`; if a plan can no longer finish the level, the level may no longer be completable, or the plan needs a tweak |
| `recorded with simulation version N` | `SIM_VERSION` was bumped | `npm run record:replays` |
| `not a level blob of this format` | The level blob's layout changed (`scripts/gen-level-blob.mjs`) | `npm run gen:replay-levels`, then `npm run record:replays`; the `.trace` files must stay byte-identical |
| the level does not complete, or the counts differ | The simulation's behaviour changed | Decide whether that was intended |
| a run `leaves its trace at tick N`, the counts still match | The state changed somewhere the counts do not show (behaviour), or the state layout changed (`cpp/src/sim/StateFields.hpp`) | A behaviour change: as above. A layout change: bump `SIM_STATE_FORMAT`, then `npm run record:replays` (the `.replay` files must stay byte-identical) |
| only the WASM run differs from a `.trace` | The two builds disagree: most likely an emsdk bump changed float codegen | Find out why; never re-record to hide it |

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
trims the keys after the completing tick, writes the header from what it measured, and writes the trace.
