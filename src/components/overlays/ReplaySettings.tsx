import { useState } from 'react';
import { formatMissionTime } from '../../game/session';
import { GHOST_MODES, type GhostMode, type ReplayStore } from '../../game/replayStore';
import type { ImportOutcome } from '../../game/replayImport';
import type { LevelManifestEntry } from '../../lib/levelManifest';

type Props = {
  levels: readonly LevelManifestEntry[];
  replays: ReplayStore;
  onGhostMode: (mode: GhostMode) => void;
  onImport: (text: string) => Promise<ImportOutcome>;
  /** Close the screen and start the current level again, so the ghost can race from tick 0. */
  onRace: () => void;
};

const GHOST_LABELS: Record<GhostMode, string> = { off: 'Off', best: 'My best run', imported: 'Imported run' };

/** Copies `text` where the browser allows; the textarea below always holds it for a manual copy. */
const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * Best runs and the ghost: which run races you, each level's best time with its code to copy, and a box to paste
 * someone else's code (checked by playing it before it is kept).
 */
const ReplaySettings = ({ levels, replays, onGhostMode, onImport, onRace }: Props) => {
  const [shown, setShown] = useState('');
  const [note, setNote] = useState('');
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);

  const copy = async (levelName: string, code: string) => {
    setShown(code);
    setNote((await copyText(code)) ? `Copied the best run of ${levelName}.` : 'Select the code below and copy it.');
  };

  const doImport = async () => {
    setBusy(true);
    setNote('Checking the replay…');
    const outcome = await onImport(pasted);
    setBusy(false);
    if (outcome.ok) {
      setNote(`Imported ${outcome.levelName}: ${formatMissionTime(outcome.ticks)}. It races you from the next start of that level.`);
      setPasted('');
    } else {
      setNote(outcome.error);
    }
  };

  return (
    <div className="settings-section" data-testid="replay-settings">
      <h3>Ghost</h3>
      <div className="settings-row">
        <select
          value={replays.ghost}
          data-testid="ghost-mode"
          aria-label="Ghost"
          className="game-control"
          onChange={(e) => onGhostMode(e.target.value as GhostMode)}
        >
          {GHOST_MODES.map((mode) => <option key={mode} value={mode}>{GHOST_LABELS[mode]}</option>)}
        </select>
        <button type="button" className="game-overlay-button" onClick={onRace}>Restart this level</button>
        <span className="settings-note">A pale copy of that run races you from the start of a level.</span>
      </div>

      <h3>Best runs</h3>
      <table className="settings-table" data-testid="best-runs">
        <thead>
          <tr><th scope="col">Level</th><th scope="col">Mine</th><th scope="col">Imported</th><th scope="col" /></tr>
        </thead>
        <tbody>
          {levels.map((level) => {
            const mine = replays.best[level.id];
            const theirs = replays.imported[level.id];
            return (
              <tr key={level.id} data-testid={`best-${level.id}`}>
                <th scope="row">{level.name ?? level.id}</th>
                <td>{mine ? formatMissionTime(mine.ticks) : '–'}</td>
                <td>{theirs ? formatMissionTime(theirs.ticks) : '–'}</td>
                <td>
                  {mine && (
                    <button type="button" className="game-control" onClick={() => void copy(level.name ?? level.id, mine.code)}>Copy code</button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {shown && (
        <textarea className="settings-code" readOnly rows={3} value={shown} aria-label="Replay code" data-testid="replay-export" onFocus={(e) => e.currentTarget.select()} />
      )}

      <h3>Import a run</h3>
      <textarea
        className="settings-code"
        rows={3}
        value={pasted}
        placeholder="Paste a replay code (bv1.…)"
        aria-label="Replay code to import"
        data-testid="replay-import"
        onChange={(e) => setPasted(e.target.value)}
      />
      <div className="settings-row">
        <button type="button" className="game-overlay-button" data-testid="replay-import-button" disabled={busy || pasted.trim() === ''} onClick={() => void doImport()}>Import</button>
      </div>
      <div className="settings-message" role="status" data-testid="replay-message">{note}</div>
    </div>
  );
};

export default ReplaySettings;
