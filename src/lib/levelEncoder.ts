import { LEVEL_BLOB as B, LEVEL_BLOB_LISTS } from './levelBlob';
import type { CoreLevel, Vec2 } from './levelSchema';

/**
 * A normalized level → the level blob C++ reads (docs/architecture/level-blob.md; layout: levelBlob.ts, generated).
 * The blob is the level exactly as the simulation sees it: every number as the float32 the simulation computes with,
 * defaults resolved, no `name` or `description`. So two levels have the same bytes exactly when they are the same level
 * to the simulation, and the level hash (`levelHash` in src/game/replay.ts) is the hash of these bytes.
 */

type Box = { position: Vec2; size: Vec2 };

/** Collects ids; `ref` gives the value of a string field: 0 for none, else 1 + the string's index in the table. */
class StringTable {
  readonly entries: Uint8Array[] = [];
  private readonly refs = new Map<string, number>();
  private readonly encoder = new TextEncoder();

  ref(text: string | undefined): number {
    if (!text) return 0;
    const bytes = this.encoder.encode(text);
    // Keyed by the bytes: two strings that differ only in a lone surrogate encode alike and are one entry.
    const key = bytes.join();
    let ref = this.refs.get(key);
    if (ref === undefined) {
      this.entries.push(bytes);
      ref = this.entries.length;
      this.refs.set(key, ref);
    }
    return ref;
  }
}

const align4 = (bytes: number): number => (bytes + 3) & ~3;

export const encodeLevel = (level: CoreLevel): Uint8Array => {
  const { goals = [], checkpoints = [], hazards = [], terminals = [], launchers = [], doors = [] } = level;
  const { crates = [], plates = [], cats = [], collectibles = [], dialogue = [] } = level;
  // References in record order, so an id's place in the table is where it is first used.
  const strings = new StringTable();
  const hazardIds = hazards.map((hazard) => strings.ref(hazard.id));
  const terminalTargets = terminals.map((terminal) => strings.ref(terminal.target));
  const doorIds = doors.map((door) => strings.ref(door.id));
  const plateTargets = plates.map((plate) => strings.ref(plate.target));

  const tableAt = LEVEL_BLOB_LISTS.reduce<number>((at, { key, bytes }) => at + (level[key]?.length ?? 0) * bytes, B.H_BYTES);
  const textAt = tableAt + 4 * strings.entries.length;
  const size = align4(strings.entries.reduce((at, bytes) => at + bytes.length, textAt));

  // Zero-filled: what is absent stays 0.
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  const u32 = (at: number, value: number): void => view.setUint32(at, value, true);
  const f32 = (at: number, value: number): void => view.setFloat32(at, value, true);

  u32(B.H_MAGIC, B.MAGIC);
  u32(B.H_FORMAT, B.FORMAT);
  u32(B.H_SIZE, size);
  const { spawn, partner, payload, bounds, killY, camera } = level;
  u32(B.H_FLAGS, (spawn ? B.LEVEL_HAS_SPAWN : 0) | (partner ? B.LEVEL_HAS_PARTNER : 0) | (payload ? B.LEVEL_HAS_PAYLOAD : 0)
    | (bounds ? B.LEVEL_HAS_BOUNDS : 0) | (killY !== undefined ? B.LEVEL_HAS_KILL_Y : 0) | (camera?.followY ? B.LEVEL_CAMERA_FOLLOW_Y : 0));
  if (spawn) {
    f32(B.H_SPAWN_X, spawn.x);
    f32(B.H_SPAWN_Y, spawn.y);
  }
  if (partner) {
    f32(B.H_PARTNER_X, partner.x);
    f32(B.H_PARTNER_Y, partner.y);
  }
  if (payload) {
    f32(B.H_PAYLOAD_X, payload.position.x);
    f32(B.H_PAYLOAD_Y, payload.position.y);
    f32(B.H_PAYLOAD_W, payload.size.x);
    f32(B.H_PAYLOAD_H, payload.size.y);
  }
  if (bounds) {
    f32(B.H_BOUNDS_MIN_X, bounds.min.x);
    f32(B.H_BOUNDS_MIN_Y, bounds.min.y);
    f32(B.H_BOUNDS_MAX_X, bounds.max.x);
    f32(B.H_BOUNDS_MAX_Y, bounds.max.y);
  }
  if (killY !== undefined) f32(B.H_KILL_Y, killY);
  f32(B.H_CAMERA_VERTICAL_DEADZONE, camera?.verticalDeadzone ?? B.DEFAULT_CAMERA_VERTICAL_DEADZONE);
  f32(B.H_CAMERA_LOOK_AHEAD_Y, camera?.lookAheadY ?? B.DEFAULT_CAMERA_LOOK_AHEAD_Y);

  let at: number = B.H_BYTES;
  /** One list: its count in the header, then a record per entry. `write` fills in what follows the box. */
  const list = <T extends Box>(countAt: number, bytes: number, entries: readonly T[], write?: (at: number, entry: T, index: number) => void): void => {
    u32(countAt, entries.length);
    entries.forEach((entry, index) => {
      f32(at + B.BOX_X, entry.position.x);
      f32(at + B.BOX_Y, entry.position.y);
      f32(at + B.BOX_W, entry.size.x);
      f32(at + B.BOX_H, entry.size.y);
      write?.(at, entry, index);
      at += bytes;
    });
  };

  list(B.H_PLATFORM_COUNT, B.PLATFORM_BYTES, level.platforms, (record, { oneWay, breakable, patrol }) => {
    u32(record + B.PLATFORM_FLAGS, (oneWay ? B.PLATFORM_ONE_WAY : 0) | (breakable ? B.PLATFORM_BREAKABLE : 0) | (patrol ? B.PLATFORM_HAS_PATROL : 0));
    if (!patrol) return;
    f32(record + B.PLATFORM_X0, patrol.x0);
    f32(record + B.PLATFORM_Y0, patrol.y0);
    f32(record + B.PLATFORM_X1, patrol.x1);
    f32(record + B.PLATFORM_Y1, patrol.y1);
    f32(record + B.PLATFORM_SPEED, patrol.speed);
  });
  list(B.H_GOAL_COUNT, B.BOX_BYTES, goals);
  list(B.H_CHECKPOINT_COUNT, B.BOX_BYTES, checkpoints);
  list(B.H_HAZARD_COUNT, B.HAZARD_BYTES, hazards, (record, { position, patrol }, i) => {
    u32(record + B.HAZARD_ID, hazardIds[i]);
    f32(record + B.HAZARD_X0, patrol?.x0 ?? position.x);
    f32(record + B.HAZARD_X1, patrol?.x1 ?? position.x);
    f32(record + B.HAZARD_SPEED, patrol?.speed ?? 0);
  });
  list(B.H_TERMINAL_COUNT, B.TERMINAL_BYTES, terminals, (record, _terminal, i) => u32(record + B.TERMINAL_TARGET, terminalTargets[i]));
  list(B.H_LAUNCHER_COUNT, B.LAUNCHER_BYTES, launchers, (record, { velocity }) => {
    f32(record + B.LAUNCHER_VX, velocity.x);
    f32(record + B.LAUNCHER_VY, velocity.y);
  });
  list(B.H_DOOR_COUNT, B.DOOR_BYTES, doors, (record, _door, i) => u32(record + B.DOOR_ID, doorIds[i]));
  list(B.H_CRATE_COUNT, B.BOX_BYTES, crates);
  list(B.H_PLATE_COUNT, B.PLATE_BYTES, plates, (record, { latch }, i) => {
    u32(record + B.PLATE_TARGET, plateTargets[i]);
    u32(record + B.PLATE_FLAGS, latch ? B.PLATE_LATCH : 0);
  });
  list(B.H_CAT_COUNT, B.CAT_BYTES, cats, (record, { position, patrol, faceLeft }) => {
    u32(record + B.CAT_FLAGS, faceLeft ? B.CAT_FACE_LEFT : 0);
    f32(record + B.CAT_X0, patrol?.x0 ?? position.x);
    f32(record + B.CAT_X1, patrol?.x1 ?? position.x);
    f32(record + B.CAT_SPEED, patrol?.speed ?? 0);
  });
  list(B.H_COLLECTIBLE_COUNT, B.BOX_BYTES, collectibles);
  list(B.H_DIALOGUE_COUNT, B.BOX_BYTES, dialogue);

  u32(B.H_STRING_COUNT, strings.entries.length);
  let text = textAt;
  strings.entries.forEach((bytes, i) => {
    u32(tableAt + 4 * i, bytes.length);
    out.set(bytes, text);
    text += bytes.length;
  });
  return out;
};
