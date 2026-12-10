import { formatMissionTime, type NextLevel } from '../../game/session';
import type { CompletedRun } from '../useGameRuntime';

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
