import type { Ref } from 'react';

/** K: drawn / total counters, written by the game loop every frame (no React state). */
const CullReadout = ({ textRef }: { textRef: Ref<HTMLDivElement> }) => (
  <div ref={textRef} data-testid="cull-hud" className="game-panel game-readout game-readout--cull" />
);

export default CullReadout;
