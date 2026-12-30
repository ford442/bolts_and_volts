#ifndef SIM_STATE_FIELDS_HPP
#define SIM_STATE_FIELDS_HPP

// The one list of what a simulation's state is. Internal to cpp/src/sim (SimState.cpp) and its tests.
//
// Every data member of Simulation, and every field of every struct it keeps, is named here exactly once, as one of:
//   state    a tick can change it: captured, restored and hashed, in the order listed (a struct field is state only
//            inside a member that is state; Platform::position is state in platforms_, level data in LevelSpec)
//   index    state that indexes `count` things: a restore checks the bound
//   fixed    a struct field that only the level sets (loadLevel copies or derives it and nothing changes it afterwards):
//            not state, but part of the level (and so of its hash, through the blob: LevelReader.cpp)
//   derived  a Simulation member that loadLevel rebuilds from the level (grids, lookup tables, tuning)
//   scratch  a Simulation member that no tick reads before writing it (buffers, the undrained events)
//
// tests/native/state_tests.cpp parses the headers that declare these types and fails when a member is missing here (or
// named here but not declared): a field nobody classified would be a silent desync, so adding one forces the decision.
// A visitor gets `state(name, value)`, `index(name, value, count)`, `fixed(name, value)`, `derived(name)` and
// `scratch(name)`; `value` is const when the walk only reads.

#include <type_traits>

#include "Simulation.hpp"

namespace simstate {

#define SIM_STATE_FIELDS(Type) \
    template <class V, class S> \
    std::enable_if_t<std::is_same<std::remove_const_t<S>, Type>::value> fields(V& v, S& s)

// --- Types.hpp ---------------------------------------------------------------------------------------------------

SIM_STATE_FIELDS(Vec2) {
    v.state("x", s.x);
    v.state("y", s.y);
}

SIM_STATE_FIELDS(PlatformPatrol) {
    v.fixed("from", s.from);
    v.fixed("to", s.to);
    v.fixed("speed", s.speed);
}

SIM_STATE_FIELDS(Platform) {
    v.state("position", s.position);  // movers and crates move; the rest stay where loadLevel put them
    v.fixed("size", s.size);
    v.fixed("oneWay", s.oneWay);
    v.fixed("patrol", s.patrol);
    v.fixed("breakable", s.breakable);
}

SIM_STATE_FIELDS(Door) {
    v.fixed("id", s.id);
    v.fixed("position", s.position);
    v.fixed("size", s.size);
    v.state("open", s.open);
}

SIM_STATE_FIELDS(Crate) {
    v.fixed("position", s.position);  // level data only: a live crate is a platform plus a CrateBody
    v.fixed("size", s.size);
}

SIM_STATE_FIELDS(Plate) {
    v.fixed("position", s.position);
    v.fixed("size", s.size);
    v.fixed("target", s.target);
    v.fixed("latch", s.latch);
    v.state("pressed", s.pressed);
}

SIM_STATE_FIELDS(Launcher) {
    v.fixed("position", s.position);
    v.fixed("size", s.size);
    v.fixed("velocity", s.velocity);
}

SIM_STATE_FIELDS(Hazard) {
    v.fixed("id", s.id);
    v.state("position", s.position);
    v.fixed("size", s.size);
    v.fixed("x0", s.x0);
    v.fixed("x1", s.x1);
    v.fixed("speed", s.speed);
    v.state("enabled", s.enabled);
    v.state("direction", s.direction);
}

SIM_STATE_FIELDS(Payload) {
    v.state("position", s.position);
    v.fixed("size", s.size);
    v.fixed("origin", s.origin);
    v.state("carried", s.carried);
}

SIM_STATE_FIELDS(Terminal) {
    v.fixed("position", s.position);
    v.fixed("size", s.size);
    v.fixed("target", s.target);
    v.state("used", s.used);
}

SIM_STATE_FIELDS(Cat) {
    v.state("position", s.position);
    v.fixed("size", s.size);
    v.fixed("x0", s.x0);
    v.fixed("x1", s.x1);
    v.fixed("speed", s.speed);
    v.state("direction", s.direction);
    v.fixed("baseY", s.baseY);
    v.state("state", s.state);
    v.state("timer", s.timer);
    v.state("velocity", s.velocity);
}

SIM_STATE_FIELDS(Collectible) {
    v.fixed("position", s.position);
    v.fixed("size", s.size);
    v.state("collected", s.collected);
}

SIM_STATE_FIELDS(AnimationState) {
    v.state("currentState", s.currentState);
    v.state("currentFrame", s.currentFrame);
    v.state("facingLeft", s.facingLeft);
}

// --- Simulation.hpp, TriggerContacts.hpp ---------------------------------------------------------------------------

SIM_STATE_FIELDS(LevelBounds) {
    v.fixed("min", s.min);
    v.fixed("max", s.max);
}

SIM_STATE_FIELDS(CameraTuning) {
    v.fixed("followY", s.followY);
    v.fixed("verticalDeadzone", s.verticalDeadzone);
    v.fixed("lookAheadY", s.lookAheadY);
}

// Level data only: never state. Every field is in the blob (tests/native/level_tests.cpp walks this list to check it).
SIM_STATE_FIELDS(LevelSpec) {
    v.fixed("spawn", s.spawn);
    v.fixed("platforms", s.platforms);
    v.fixed("goals", s.goals);
    v.fixed("checkpoints", s.checkpoints);
    v.fixed("bounds", s.bounds);
    v.fixed("killY", s.killY);
    v.fixed("camera", s.camera);
    v.fixed("hazards", s.hazards);
    v.fixed("payload", s.payload);
    v.fixed("terminals", s.terminals);
    v.fixed("launchers", s.launchers);
    v.fixed("partner", s.partner);
    v.fixed("doors", s.doors);
    v.fixed("crates", s.crates);
    v.fixed("plates", s.plates);
    v.fixed("cats", s.cats);
    v.fixed("collectibles", s.collectibles);
    v.fixed("dialogue", s.dialogue);
}

SIM_STATE_FIELDS(MissionResults) {
    v.state("ticks", s.ticks);
    v.state("respawns", s.respawns);
    v.state("collected", s.collected);
    v.fixed("collectibles", s.collectibles);  // the level's count
}

SIM_STATE_FIELDS(CrateBody) {
    v.fixed("platform", s.platform);
    v.state("velocityY", s.velocityY);
}

SIM_STATE_FIELDS(Mover) {
    v.fixed("platform", s.platform);
    v.fixed("from", s.from);
    v.fixed("to", s.to);
    v.fixed("length", s.length);
    v.fixed("speed", s.speed);
    v.state("distance", s.distance);
    v.state("direction", s.direction);
}

SIM_STATE_FIELDS(PlayerBody) {
    v.state("position", s.position);
    v.state("velocity", s.velocity);
    v.state("size", s.size);  // no rule changes it today; kept as state so one that does cannot desync
    v.state("grounded", s.grounded);
}

SIM_STATE_FIELDS(TriggerContacts) {
    v.state("inside_", s.inside());
}

SIM_STATE_FIELDS(Dog) {
    v.state("body", s.body);
    v.state("character", s.character);
    v.state("abilityState", s.abilityState);
    v.state("abilityActiveTimer", s.abilityActiveTimer);
    v.state("abilityCooldownTimer", s.abilityCooldownTimer);
    v.state("targetVelocityX", s.targetVelocityX);
    v.state("coyoteTimer", s.coyoteTimer);
    v.state("jumpBufferTimer", s.jumpBufferTimer);
    v.state("jumpBuffered", s.jumpBuffered);
    v.state("jumpCutArmed", s.jumpCutArmed);
    v.state("groundPlatform", s.groundPlatform);  // only ever compared with a platform index, never used as one
    v.state("moverGhost", s.moverGhost);
    v.state("checkpointContacts", s.checkpointContacts);
    v.state("launcherContacts", s.launcherContacts);
    v.state("respawnPoint", s.respawnPoint);
    v.state("animation", s.animation);
    v.state("animationTimer", s.animationTimer);
}

#undef SIM_STATE_FIELDS

}  // namespace simstate

// In declaration order (Simulation.hpp). A vector's length is set by loadLevel from the level, so it is part of the
// layout, not of the state: a restore requires the same lengths.
template <class V, class S>
void Simulation::visitMembers(V& v, S& s) {
    v.state("dogs_", s.dogs_);
    v.index("active_", s.active_, s.dogs_.size());
    v.state("camera_", s.camera_);
    v.derived("cameraTuning_");
    v.derived("bounds_");
    v.derived("killY_");
    v.state("platforms_", s.platforms_);
    v.derived("platformGrid_");
    v.scratch("candidates_");
    v.state("movers_", s.movers_);
    v.derived("moverIndices_");
    v.state("platformOff_", s.platformOff_);
    v.derived("levelPlatformCount_");
    v.state("doors_", s.doors_);
    v.state("crates_", s.crates_);
    v.state("plates_", s.plates_);
    v.derived("plateTargets_");
    v.derived("terminalTargets_");
    v.scratch("doorActive_");
    v.scratch("hazardActive_");
    v.state("cats_", s.cats_);
    v.state("collectibles_", s.collectibles_);
    v.derived("dialogue_");
    v.state("dialogueFired_", s.dialogueFired_);
    v.state("results_", s.results_);
    v.state("completed_", s.completed_);
    v.index("payloadCarrier_", s.payloadCarrier_, s.dogs_.size());
    v.derived("goals_");
    v.state("goalReached_", s.goalReached_);
    v.derived("checkpoints_");
    v.state("activeCheckpoint_", s.activeCheckpoint_);  // -1 or a checkpoint; only stored and reported, never an index
    v.derived("minPlatformHalfHeight_");
    v.derived("minPlatformHalfWidth_");
    v.state("hazards_", s.hazards_);
    v.state("payload_", s.payload_);
    v.state("terminals_", s.terminals_);
    v.derived("launchers_");
    v.state("jumpHeld_", s.jumpHeld_);
    v.state("abilityKeyHeld_", s.abilityKeyHeld_);
    v.state("swapKeyHeld_", s.swapKeyHeld_);
    v.state("inputResync_", s.inputResync_);
    v.scratch("events_");  // drained after every call; restoreState drops any left
    v.derived("levelHash_");
}

#endif // SIM_STATE_FIELDS_HPP
