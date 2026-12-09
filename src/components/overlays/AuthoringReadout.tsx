import type { Ref } from 'react';

/** H: mouse, snap and camera coordinates (written by the game loop every frame) and the last copy note. */
const AuthoringReadout = ({ textRef, note }: { textRef: Ref<HTMLDivElement>; note: string }) => (
  <div data-testid="authoring-hud" className="game-panel game-readout game-readout--authoring">
    <div ref={textRef} />
    {note && <div className="game-readout__note">{note}</div>}
  </div>
);

export default AuthoringReadout;
