/**
 * Level files on the player's disk: the File System Access API where the browser has it (save back to the same file),
 * else a download and a file input. The API is not in TypeScript's DOM types yet, so its few calls are typed here.
 */

type FileHandle = {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
};
type PickerTypes = { types?: { description: string; accept: Record<string, string[]> }[]; suggestedName?: string };
type FileSystemAccessWindow = {
  showSaveFilePicker?: (options: PickerTypes) => Promise<FileHandle>;
  showOpenFilePicker?: (options: PickerTypes & { multiple?: boolean }) => Promise<FileHandle[]>;
};

export type LevelFileHandle = FileHandle;

const PICKER_TYPES = [{ description: 'Bolts & Volts level', accept: { 'application/json': ['.json'] } }];

const api = (): FileSystemAccessWindow => window as unknown as FileSystemAccessWindow;

export const canSaveInPlace = (): boolean => typeof window !== 'undefined' && typeof api().showSaveFilePicker === 'function';

/** The user closed the picker: not an error worth showing. */
export const isAbort = (error: unknown): boolean => error instanceof DOMException && error.name === 'AbortError';

/** Write `text` to `handle`, or to a file the player picks (returned, to save there again). */
export const saveToFile = async (text: string, suggestedName: string, handle: LevelFileHandle | null): Promise<LevelFileHandle> => {
  const target = handle ?? (await api().showSaveFilePicker!({ suggestedName, types: PICKER_TYPES }));
  const writable = await target.createWritable();
  await writable.write(text);
  await writable.close();
  return target;
};

/** Save `text` through the browser's download. */
export const downloadText = (text: string, fileName: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers start the download after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** Pick a level file: with the API (its handle is kept for saving back), else through `fallback` (a file input). */
export const pickLevelFile = async (fallback: () => Promise<File | null>): Promise<{ file: File; handle: LevelFileHandle | null } | null> => {
  const open = api().showOpenFilePicker;
  if (typeof open === 'function') {
    const [handle] = await open({ types: PICKER_TYPES, multiple: false });
    return handle ? { file: await handle.getFile(), handle } : null;
  }
  const file = await fallback();
  return file ? { file, handle: null } : null;
};
