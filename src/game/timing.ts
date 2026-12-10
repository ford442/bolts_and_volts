/** Simulation tick. `Game::update` always advances by exactly this much, so physics never depends on frame pacing. */
export const FIXED_STEP = 1 / 60;
/** Most ticks run for one rendered frame. Past this, backlog is dropped so a background tab cannot spiral. */
export const MAX_STEPS_PER_FRAME = 4;
