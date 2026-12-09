/** Shown while paused (Escape). */
const PauseOverlay = ({ onResume }: { onResume: () => void }) => (
  <div data-testid="pause-overlay" className="game-overlay game-overlay--pause">
    <div className="game-overlay__stack">
      <div>Paused</div>
      <button type="button" onClick={onResume} className="game-overlay-button">Resume (Esc)</button>
    </div>
  </div>
);

export default PauseOverlay;
