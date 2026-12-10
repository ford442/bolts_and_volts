/**
 * What the page URL asks for, read once at start-up: `?edit` opens the level editor (`?edit=<level id>` on that level),
 * and a `#level=<code>` fragment carries a shared level (src/lib/levelShare.ts). Tiny on purpose: it is all the game
 * bundle knows about either; the editor and the share decoder are loaded only when asked for.
 */

export type EditRequest = { edit: false } | { edit: true; levelId: string | null };

export const readEditRequest = (search: string): EditRequest => {
  const params = new URLSearchParams(search);
  if (!params.has('edit')) return { edit: false };
  const levelId = params.get('edit')?.trim() ?? '';
  return { edit: true, levelId: levelId || null };
};

/** The fragment key of a shared level: `#level=<code>`. */
export const SHARE_KEY = 'level';

/** The code of a shared level in a URL fragment (`#level=...`), or null. */
export const readShareCode = (hash: string): string | null => {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const code = params.get(SHARE_KEY)?.trim();
  return code ? code : null;
};
