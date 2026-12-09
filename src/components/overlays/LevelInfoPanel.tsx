import type { Ref } from 'react';
import type { LevelMetadata } from '../../game/levelLoader';
import AbilityHud from '../AbilityHud';

/** Top left: the level's name, description and author, over the ability HUD (which the game loop fills in). */
const LevelInfoPanel = ({ metadata, abilityHudRef }: { metadata: LevelMetadata; abilityHudRef: Ref<HTMLDivElement> }) => (
  <div className="game-panel game-level-info">
    <div className="game-level-info__name">{metadata.name}</div>
    {metadata.description && <div className="game-level-info__description">{metadata.description}</div>}
    {metadata.author && <div className="game-level-info__author">by {metadata.author}</div>}
    <AbilityHud rootRef={abilityHudRef} />
  </div>
);

export default LevelInfoPanel;
