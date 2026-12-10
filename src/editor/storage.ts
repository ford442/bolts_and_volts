import type { ProgressStorage } from '../game/session';
import type { LevelFile } from '../lib/levelSchema';

/**
 * Drafts saved in localStorage as they are edited, one per source (a manifest level, a file, a new level, a shared
 * link), so closing the tab or opening another level loses nothing. `last` is the source `?edit` reopens.
 */

export const EDITOR_STORAGE_KEY = 'bolts-and-volts:editor:v1';
/** Kept drafts; the oldest go first. */
export const MAX_STORED_DRAFTS = 20;

/** Where a draft came from: `level:<id>` (a manifest level), `file:<name>`, `new`, `shared`. */
export type SourceKey = string;
export const levelSource = (id: string): SourceKey => `level:${id}`;
export const fileSource = (name: string): SourceKey => `file:${name}`;
export const NEW_SOURCE: SourceKey = 'new';
export const SHARED_SOURCE: SourceKey = 'shared';

/** The manifest level id of a `level:` source, else null. */
export const sourceLevelId = (source: SourceKey): string | null => (source.startsWith('level:') ? source.slice('level:'.length) : null);

export type StoredDraft = { level: LevelFile; savedAt: number };
export type EditorStore = { drafts: Record<SourceKey, StoredDraft>; last: SourceKey | null };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const emptyStore = (): EditorStore => ({ drafts: {}, last: null });

/** Never throws: anything unreadable is an empty store (drafts are reopened through `openDraft`, which is lenient). */
export const loadStore = (storage: ProgressStorage | null): EditorStore => {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(EDITOR_STORAGE_KEY) ?? 'null');
    if (!isRecord(parsed) || !isRecord(parsed.drafts)) return emptyStore();
    const drafts: Record<SourceKey, StoredDraft> = {};
    for (const [key, value] of Object.entries(parsed.drafts)) {
      if (isRecord(value) && isRecord(value.level) && typeof value.savedAt === 'number') drafts[key] = { level: value.level as LevelFile, savedAt: value.savedAt };
    }
    return { drafts, last: typeof parsed.last === 'string' ? parsed.last : null };
  } catch {
    return emptyStore();
  }
};

export const saveStore = (storage: ProgressStorage | null, store: EditorStore): boolean => {
  if (!storage) return false;
  try {
    storage.setItem(EDITOR_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    // Quota or private mode: the draft is still in memory.
    return false;
  }
};

/** `store` with `level` as the draft of `source` (now the last one), keeping at most `MAX_STORED_DRAFTS`. */
export const withDraft = (store: EditorStore, source: SourceKey, level: LevelFile, now: number): EditorStore => {
  const drafts = { ...store.drafts, [source]: { level, savedAt: now } };
  const keys = Object.keys(drafts).sort((a, b) => drafts[a].savedAt - drafts[b].savedAt);
  while (keys.length > MAX_STORED_DRAFTS) delete drafts[keys.shift() as SourceKey];
  return { drafts, last: source };
};

/** `store` without the draft of `source` (reverted, or saved to its file). */
export const withoutDraft = (store: EditorStore, source: SourceKey): EditorStore => {
  const drafts = { ...store.drafts };
  delete drafts[source];
  return { drafts, last: store.last };
};

export const withLast = (store: EditorStore, source: SourceKey): EditorStore => ({ ...store, last: source });
