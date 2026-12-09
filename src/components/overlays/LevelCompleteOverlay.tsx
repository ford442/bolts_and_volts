import type { NextLevel } from '../../game/session';

/** The complete screen: Reload, and Next when the manifest names a following level (the route never wraps). */
const LevelCompleteOverlay = ({ route, onReload, onNext }: { route: NextLevel; onReload: () => void; onNext: (levelId: string) => void }) => (
  <div data-testid="level-complete" className="game-overlay game-overlay--complete">
    <div className="game-overlay__stack">
      <div>Level Complete!</div>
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
