import { useState } from 'react';
import { formatMissionTime, type NextLevel } from '../../game/session';
import type { CompletedReplay, CompletedRun } from '../useGameRuntime';

/** One results row: this run, and "best" (marked new when this run set it). */
const ResultRow = ({ label, value, best, isNew, testId }: { label: string; value: string; best: string | null; isNew: boolean; testId: string }) => (
  <tr data-testid={testId}>
    <th scope="row">{label}</th>
    <td>{value}</td>
    <td className="game-results__best">{isNew ? 'new best!' : best !== null ? `best ${best}` : ''}</td>
  </tr>
);

/** Time, respawns and collectibles of the finished run, against the level's previous best. */
const MissionResults = ({ completed }: { completed: CompletedRun }) => {
  const { run, previous } = completed;
  const collectibles = run.collectibles > 0;
  return (
    <table data-testid="mission-results" className="game-results">
      <tbody>
        <ResultRow
          testId="result-time"
          label="Time"
          value={formatMissionTime(run.ticks)}
          best={previous ? formatMissionTime(previous.ticks) : null}
          isNew={previous !== null && run.ticks < previous.ticks}
        />
        <ResultRow
          testId="result-respawns"
          label="Respawns"
          value={String(run.respawns)}
          best={previous ? String(previous.respawns) : null}
          isNew={previous !== null && run.respawns < previous.respawns}
        />
        {collectibles && (
          <ResultRow
            testId="result-collected"
            label="Bolts found"
            value={`${run.collected} / ${run.collectibles}`}
            best={previous ? `${previous.collected} / ${run.collectibles}` : null}
            isNew={previous !== null && run.collected > previous.collected}
          />
        )}
      </tbody>
    </table>
  );
};

/** The run's replay: how it compares with the ghost, whether it was kept, and its code to copy. */
const ReplayNote = ({ replay }: { replay: CompletedReplay }) => {
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(replay.code);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <div className="game-replay" data-testid="replay-note">
      {replay.ghostTicks !== null && <div data-testid="ghost-time">Ghost: {formatMissionTime(replay.ghostTicks)}</div>}
      {replay.newBest && <div data-testid="replay-new-best">New best run saved: it races you next time.</div>}
      {!replay.full && <div>Resumed from a checkpoint: not kept as a best run.</div>}
      <button type="button" data-testid="copy-replay" onClick={() => void copy()} className="game-overlay-button game-overlay-button--small">
        {copied === 'yes' ? 'Copied' : 'Copy replay code'}
      </button>
      {copied === 'failed' && <textarea readOnly rows={2} value={replay.code} aria-label="Replay code" className="settings-code" onFocus={(e) => e.currentTarget.select()} />}
    </div>
  );
};

/**
 * The complete screen: the run's results, Reload, and Next when the manifest names a following level (the route never
 * wraps).
 */
const LevelCompleteOverlay = ({ route, completed, onReload, onNext }: {
  route: NextLevel;
  completed: CompletedRun | null;
  onReload: () => void;
  onNext: (levelId: string) => void;
}) => (
  <div data-testid="level-complete" className="game-overlay game-overlay--complete">
    <div className="game-overlay__stack">
      <div>Level Complete!</div>
      {completed && <MissionResults completed={completed} />}
      {completed?.replay && <ReplayNote replay={completed.replay} />}
      {route.kind === 'end' && (
        <div data-testid="route-end" className="game-complete__route-end">That&apos;s the end of the route.</div>
      )}
      <div className="game-complete__buttons">
        <button type="button" data-testid="complete-reload" onClick={onReload} className="game-overlay-button">
          Reload
        </button>
        {route.kind === 'next' && (
          <button
            type="button"
            data-testid="complete-next"
            onClick={() => onNext(route.level.id)}
            className="game-overlay-button game-overlay-button--primary"
          >
            Next
          </button>
        )}
      </div>
    </div>
  </div>
);

export default LevelCompleteOverlay;
