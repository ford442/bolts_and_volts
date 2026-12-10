/** Shown while paused (Escape, a hidden tab, or the pause button). */
const PauseOverlay = ({ onResume, onSettings }: { onResume: () => void; onSettings: () => void }) => (
  <div data-testid="pause-overlay" className="game-overlay game-overlay--pause">
    <div className="game-overlay__stack">
      <div>Paused</div>
      <button type="button" onClick={onResume} className="game-overlay-button">Resume (Esc)</button>
      <button type="button" data-testid="pause-settings" onClick={onSettings} className="game-overlay-button">Settings</button>
    </div>
  </div>
);

export default PauseOverlay;
