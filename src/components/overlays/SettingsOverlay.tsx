import { useState } from 'react';
import type { Actions } from '../../game/actions';
import type { Bindings } from '../../game/bindings';
import type { ImportOutcome } from '../../game/replayImport';
import type { GhostMode, ReplayStore } from '../../game/replayStore';
import type { LevelManifestEntry } from '../../lib/levelManifest';
import ControlsSettings from './ControlsSettings';
import ReplaySettings from './ReplaySettings';
import './SettingsOverlay.css';

type Props = {
  levels: readonly LevelManifestEntry[];
  bindings: Bindings;
  replays: ReplayStore;
  actions: Actions;
  onBindings: (bindings: Bindings) => void;
  onGhostMode: (mode: GhostMode) => void;
  onImport: (text: string) => Promise<ImportOutcome>;
  onRace: () => void;
  onClose: () => void;
};

type Tab = 'controls' | 'replays';

/** Controls and replays, over a paused game. Esc (the pause key) closes it, unless a key is being captured. */
const SettingsOverlay = (props: Props) => {
  const [tab, setTab] = useState<Tab>('controls');
  return (
    <div className="game-overlay game-overlay--settings" role="dialog" aria-modal="true" aria-label="Settings" data-testid="settings-overlay">
      <div className="settings-panel">
        <div className="settings-header">
          <div className="settings-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'controls'} data-testid="tab-controls" onClick={() => setTab('controls')}>Controls</button>
            <button type="button" role="tab" aria-selected={tab === 'replays'} data-testid="tab-replays" onClick={() => setTab('replays')}>Replays</button>
          </div>
          <button type="button" className="game-overlay-button" data-testid="settings-close" onClick={props.onClose}>Close (Esc)</button>
        </div>
        <div className="settings-body">
          {tab === 'controls' && <ControlsSettings bindings={props.bindings} actions={props.actions} onChange={props.onBindings} />}
          {tab === 'replays' && (
            <ReplaySettings levels={props.levels} replays={props.replays} onGhostMode={props.onGhostMode} onImport={props.onImport} onRace={props.onRace} />
          )}
        </div>
      </div>
    </div>
  );
};

export default SettingsOverlay;
