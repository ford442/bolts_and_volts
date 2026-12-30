# Architecture Notes

Use this folder for evolving architecture snapshots and subsystem notes.

Current canonical technical overviews:

- [`/CLAUDE.md`](../../CLAUDE.md)
- [`/AGENTS.md`](../../AGENTS.md)
- [`/README.md`](../../README.md)
- [`cpp-sim.md`](./cpp-sim.md) — C++ simulation reference: tick order, entities, snapshot, native tests
- [`ts-shell.md`](./ts-shell.md) — TypeScript/React reference: loop, input, replays, renderer, runtime, editor, PWA
- [`authoring-and-assets.md`](./authoring-and-assets.md) — authoring hotkeys, coordinates, assets, known issues
- [`level-format.md`](./level-format.md) — level JSON + manifest schema
- [`level-blob.md`](./level-blob.md) — the binary form of a level: how it crosses into C++, and what the level hash hashes
- [`replays.md`](./replays.md) — input bits, the replay string, level hash, ghosts, golden replays, `SIM_VERSION`
- [`level-editor.md`](./level-editor.md) — the in-app editor (`?edit`), playtest, launcher arcs, autosave, `#level=` share links and their limits

As the project grows, add focused docs here (camera system, level schema, renderer pipeline, WASM bridge contracts).
