# Level editor and share links

An in-app editor for level JSON, drawn on the game's own canvas with the game's own renderer, and level links that carry a whole level in the URL. Both read and write the one level schema (`src/lib/levelSchema.ts`): there is no second serializer.

## Using it

Open `?edit` (the **Edit level** button in the game opens `?edit=<current level id>`). `?edit=<id>` opens a manifest level; plain `?edit` reopens the draft edited last, else the level the game is on; `?edit#level=bvl1.…` opens a shared level.

- **Select** an entity by clicking it (the smallest box under the pointer wins; points like the spawn first). Drag it to move (moves snap by the grid step, so off-grid levels stay off-grid by the same amount); drag one of the eight grips to resize (the dragged edges snap to the grid, the others stay put). Empty space, the middle button or the right button pans; the wheel zooms around the pointer. Alt while dragging flips snapping.
- **Place** with the palette on the left: pick a kind, then click (default size, centred on the snapped point) or drag a box. Shift keeps the tool for the next one; Esc drops it. New plates and terminals target the first door or hazard id (a plate makes a new door id when there is none); new doors get a fresh id.
- **Inspector** (right): position and size, platform `oneWay` / `breakable` / `drawn`, patrols (x0/y0/x1/y1/speed; or drag the blue end grips on the canvas; a moving platform's centre is kept on its path), ids (renaming an id renames every plate and terminal that targets it), targets as a list of ids, `latch`, launcher `velocity`, cat `faceLeft`, dialogue speaker and text, labels. With nothing selected: name, description, author, spawn, the partner dog, the payload, bounds, kill plane and camera. Fields commit on Enter or blur (Esc cancels), one undo step each.
- **Issues**: the validator's report on the draft, live. Clicking one selects the entity it names. What the opened file had that the draft dropped (`parseLenient` leaves out an invalid entry or value) is listed separately.
- **Launcher arc**: selecting a launcher draws where the real simulation sends the dog from it (orange dots; see below).
- **Playtest**: ▶ Play (or `Shift+P`) plays the draft from the spawn; `P` plays it from the mouse pointer. `Esc` comes back to the editor, `R` plays again. Reaching the goal shows the time and respawns. Nothing is saved to progress or replays.
- **Files**: *Save* writes through the File System Access API where the browser has it (Chromium; the second save goes to the same file), else downloads; *Download* always downloads; *Open file…* reads a `.json`. The output is formatted like the shipped levels: `"$schema"` first, keys in schema order, one entry per line.
- **Autosave**: every draft is kept in `localStorage` (`bolts-and-volts:editor:v1`, the last 20 drafts, one per source: a manifest level, a file, a new level, a shared link) 400 ms after the last change, and right away when another draft is opened. Reopening a level with a kept draft restores it; *Revert* drops it.
- **Share link** copies a URL that plays the draft (`<page>#level=bvl1.…`).

Keys (not while typing in a field): `Ctrl/Cmd+Z` undo, `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` redo, `Ctrl/Cmd+D` duplicate, `Ctrl/Cmd+S` save, `Delete`/`Backspace` delete, arrows nudge the selection by one grid step (`Shift` ×10) or pan with nothing selected, `+`/`-` zoom, `F` fit the level, `G` grid, `Shift+G` grid step (1 / 0.5 / 0.25 / 0.1), `B` background art on/off, `P` / `Shift+P` playtest, `Esc` drop the tool, then the selection.

## How it fits in

```
GameCanvas ──?edit──▶ React.lazy(LevelEditor)            (its own chunk; the game bundle never loads it)
     │                      │
useGameRuntime ── EditorHost ┘   module, canvas, levels(), fetchLevel, texture loaders,
     │                           setDecorator, setListener, setMode, playtest(level, name)
startGameLoop ── decorate(scene, frame) ── drawScene
```

- **One renderer.** The editor draws through the game loop's `decorate` hook, called every frame right before `drawScene`. In edit mode it replaces what the scene shows: the draft's platforms, goals, launchers and entities (as snapshot-shaped lists, so the composer draws them as in play), the spawn and partner dogs, its free camera (`Scene.camera` and `Scene.viewWidth`: the renderer updates its projection when the width changes) and its overlay (`Scene.quads`: solid rectangles in world units, painted after the authoring grid). The loop is paused in edit mode (`paused` is true), so the simulation does not run under the editor.
- **The draft** (`src/editor/document.ts`) is a `LevelFile`, the schema's own type, read with `parseLenient`. Every edit is a pure function returning a new draft; undo/redo keep whole drafts (`src/editor/history.ts`, 200 steps), so there is no command log to get wrong. A drag previews without committing and commits once on release.
- **Playtest** goes through `EditorHost.playtest`, which normalizes the draft and loads it with the level loader's `loadData` (the same path as a fetched level: validation report, `game.loadLevel`, scene assets, textures) under the id `editor-draft`. Shell actions (`Esc`, `R`) are routed to the editor while it is open.
- **Launcher arc** (`src/editor/arc.ts`): the editor keeps a second `Game` of its own. Selecting a launcher loads the draft into it (without partner or payload), with the dog standing in the launcher, and ticks it with no keys held until the dog lands, respawns or 300 ticks pass. So platforms, ceilings, other launchers and the kill plane all count, exactly as in play.
- **Kill plane**: the overlay draws the plane the simulation will use (`killPlaneY` mirrors `Simulation::deriveKillY`), and the bounds.

## Share links

`#level=bvl1.<code>`: `bvl1.` then base64url (no padding) of the level JSON compressed with `CompressionStream('deflate-raw')`. `src/lib/levelShare.ts`, loaded only when a link or the editor asks for it.

A link is untrusted input, so decoding is strict where level files are lenient:

| Limit | Value |
| --- | --- |
| Code length | 64 KiB |
| Inflated JSON | 512 KiB (inflation stops at the limit: a small code cannot expand into a huge level) |
| Entries in one list | 2,000 |
| Entries in all lists | 5,000 |
| Any number | ±100,000 |
| Any string | 2,000 characters |
| Nesting | 8 levels |

The JSON must also pass the level schema with **no error** (`validateLevel`; warnings are allowed). Background layers and decor may only name images the game ships: a relative path with no scheme, host, leading `/` or `..`, ending in `.png`, `.webp`, `.jpg` or `.jpeg`. Anything else is dropped with a notice. The level then loads as a custom level: it shows as *(shared)* in the level list, its *Next* goes to the first level, and it writes no progress or replay. A new link pasted over the open game reloads the page, as a fresh visit would.

## Not done yet

- **Tile maps** (an optional tile layer imported from LDtk or Tiled, merged into rectangles for collision at load and drawn from one atlas, static geometry in its own GPU buffer). The editor works on rectangles only.
- Background layers and decor are kept as they are but not edited (edit them in the JSON).
- Multi-select, copy/paste between levels, a minimap.
