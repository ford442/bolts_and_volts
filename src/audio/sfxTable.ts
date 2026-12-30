import * as v from 'valibot';

/**
 * The sound table, `public/audio/sfx.json`: which file plays for each sound name the game requests (the names
 * `Game::dispatchEvents` passes to `playSound` in cpp/src/Game.cpp), and how.
 *
 * - `file`: relative to `public/audio/`, no `..`.
 * - `gain`: playback gain, 0 to 2 (default 1).
 * - `pitchJitter`: each play is detuned by a random fraction within ± this much of the playback rate, 0 to 0.5 (default 0).
 * - `voices`: how many copies of this sound may play at once, 1 to 8 (default: only the shared pool of eight limits it);
 *   past it, the oldest copy of that sound is cut off.
 */
const FILE_PATTERN = /^[A-Za-z0-9_-][\w.-]*(\/[A-Za-z0-9_-][\w.-]*)*$/;

export const SfxEntrySchema = v.strictObject({
  file: v.pipe(v.string(), v.regex(FILE_PATTERN, 'a relative path inside public/audio/')),
  gain: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(2))),
  pitchJitter: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(0.5))),
  voices: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(8))),
});

const TableShape = v.object({
  version: v.literal(1),
  sounds: v.record(v.string(), v.unknown()),
});

/** One sound as `AudioManager.loadSfxBank` takes it. */
export type SfxSound = { url: string; gain: number; pitchJitter: number; voices?: number };

export type SfxTable = {
  sounds: Record<string, SfxSound>;
  /** Names of entries that were dropped, with the reason (shown in the console; the sound stays silent). */
  problems: Array<{ name: string; reason: string }>;
};

/**
 * Parse the table leniently, as levels are: a bad entry is dropped and named in `problems` and the others still load.
 * `baseUrl` is the folder the files live in (`assetUrl('audio/')`). A table that is not a table at all throws.
 */
export const parseSfxTable = (json: unknown, baseUrl: string): SfxTable => {
  const table = v.parse(TableShape, json);
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const sounds: SfxTable['sounds'] = {};
  const problems: SfxTable['problems'] = [];
  for (const [name, raw] of Object.entries(table.sounds)) {
    const result = v.safeParse(SfxEntrySchema, raw);
    if (!result.success) {
      problems.push({ name, reason: result.issues[0].message });
      continue;
    }
    const { file, gain = 1, pitchJitter = 0, voices } = result.output;
    sounds[name] = { url: `${base}${file}`, gain, pitchJitter, ...(voices === undefined ? {} : { voices }) };
  }
  return { sounds, problems };
};

/**
 * Fetch and parse the table. Never rejects: when the table cannot be read, `table` is empty and `failed` says so
 * (every sound then stays silent, as one whose file is missing does).
 */
export const loadSfxTable = async (
  tableUrl: string,
  baseUrl: string,
  fetchFn: (url: string) => Promise<Pick<Response, 'ok' | 'status' | 'json'>> = fetch,
): Promise<{ table: SfxTable; failed: string[] }> => {
  try {
    const response = await fetchFn(tableUrl);
    if (!response.ok) throw new Error(`${tableUrl} (${response.status})`);
    const table = parseSfxTable(await response.json(), baseUrl);
    for (const { name, reason } of table.problems) console.warn(`Ignoring sound "${name}" in the sound table: ${reason}`);
    return { table, failed: table.problems.map((p) => p.name) };
  } catch (error) {
    console.warn('Failed to load the sound table', error);
    return { table: { sounds: {}, problems: [] }, failed: ['sound table'] };
  }
};
