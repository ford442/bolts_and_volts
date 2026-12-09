import type { Ref } from 'react';
import './AbilityHud.css';

/**
 * Markup for the ability overlay. The game loop fills it in (`createAbilityHudWriter`, src/game/abilityHud.ts), so
 * it renders once with no per-frame props — React never re-renders it as the ability changes.
 * Colours come from `--hud-accent` (the character's tint) and `data-state` on the root; see AbilityHud.css.
 */
const AbilityHud = ({ rootRef }: { rootRef: Ref<HTMLDivElement> }) => (
  <div ref={rootRef} data-testid="ability-hud" data-state="ready" className="ability-hud">
    <div className="ability-hud-row">
      <span data-hud="character" data-testid="hud-character" className="ability-hud-character" />
      <span data-hud="state" data-testid="hud-state" className="ability-hud-state" />
    </div>
    <div data-hud="ability" data-testid="hud-ability" className="ability-hud-ability" />
    <div
      data-hud="bar"
      role="progressbar"
      aria-label="Ability cooldown"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      className="ability-hud-bar"
    >
      <div data-hud="fill" className="ability-hud-fill" />
    </div>
  </div>
);

export default AbilityHud;
