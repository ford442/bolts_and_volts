import type { LevelManifestEntry } from '../../lib/levelManifest';
import type { AudioStatus } from '../useGameRuntime';

type Props = {
  levels: readonly LevelManifestEntry[];
  currentLevelId: string;
  onSelectLevel: (levelId: string) => void;
  volume: number;
  onVolume: (volume: number) => void;
  /** After the slider is released (focus goes back to the game). */
  onVolumeDone: () => void;
  finishedCount: number;
  onResetProgress: () => void;
  audioStatus: AudioStatus;
  onOpenSettings: () => void;
  /** A level that is not in the manifest is being played (a shared link). */
  customLevel: { id: string; name: string } | null;
  /** Opens the level editor on what is being played. */
  editHref: string;
};

/** Top right: level select, volume, Reset progress, sound status and the key help. */
const ControlsPanel = (props: Props) => {
  const { levels, audioStatus } = props;
  return (
    <div className="game-controls">
      <select value={props.currentLevelId} onChange={(e) => props.onSelectLevel(e.target.value)} className="game-control">
        {props.customLevel && (
          <option value={props.customLevel.id} disabled>
            {props.customLevel.name} (shared)
          </option>
        )}
        {levels.map((level, index) => (
          <option key={level.id} value={level.id}>
            {index + 1}. {level.name ?? level.id}
          </option>
        ))}
      </select>
      <input
        type="range"
        min="0"
        max="1"
        step="0.01"
        value={props.volume}
        onChange={(e) => props.onVolume(parseFloat(e.target.value))}
        onPointerUp={props.onVolumeDone}
      />
      <button
        type="button"
        data-testid="reset-progress"
        onClick={props.onResetProgress}
        title="Forget finished levels, checkpoints and best runs, and start again from the first level"
        className="game-control"
      >
        Reset progress ({props.finishedCount}/{levels.length})
      </button>
      <button type="button" data-testid="open-settings" onClick={props.onOpenSettings} title="Rebind keys and gamepad buttons, touch buttons, ghost and replays" className="game-control">
        Settings
      </button>
      <a href={props.editHref} data-testid="open-editor" title="Open this level in the level editor" className="game-control game-control--link">
        Edit level
      </a>
      {audioStatus.pending && (
        <div data-testid="audio-status" role="status" className="game-status">Loading sounds…</div>
      )}
      {!audioStatus.pending && audioStatus.failed.length > 0 && (
        <div data-testid="audio-status" role="status" className="game-status game-status--warning">
          Sounds unavailable: {audioStatus.failed.join(', ')}
        </div>
      )}
      <div className="game-help">
        Esc: pause • 1-9: switch map • R: restart map • C: switch dog (two-dog levels: swap control) • E: ability • gamepad: A jump, X ability, Y switch, Start pause (Settings rebinds)<br />G: grid (Shift+G: spacing) • H: authoring mode (P: copy platform) • K: cull debug
      </div>
    </div>
  );
};

export default ControlsPanel;
