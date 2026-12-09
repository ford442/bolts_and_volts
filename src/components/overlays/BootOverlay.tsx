import type { BootState } from '../useGameRuntime';

/** Full-page cover until the first level is in, or the start-up error with a way to retry. */
const BootOverlay = ({ boot }: { boot: BootState }) => {
  if (boot.phase === 'ready') return null;
  return (
    <div data-testid="boot-overlay" role={boot.phase === 'error' ? 'alert' : 'status'} className="game-overlay game-overlay--boot">
      {boot.phase === 'loading' ? (
        <div className="game-boot__title">Loading…</div>
      ) : (
        <div className="game-overlay__stack">
          <div className="game-boot__title game-boot__title--error">The game could not start</div>
          <div className="game-boot__message">{boot.message}</div>
          <button type="button" data-testid="boot-retry" onClick={() => window.location.reload()} className="game-overlay-button">Reload page</button>
        </div>
      )}
    </div>
  );
};

export default BootOverlay;
