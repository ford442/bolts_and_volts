#ifndef SIM_VERSION_HPP
#define SIM_VERSION_HPP

// The version of the simulation's behaviour: the same level and the same sequence of inputs give the same run.
// A replay (src/game/replay.ts, tests/replays) records it, and a replay of another version is not played or trusted.
//
// Bump it with any change that can alter a run: tuning in Types.hpp, collision, abilities, a trigger or entity rule,
// the tick order, how a level field is read, how an input is interpreted. Then re-record the golden replays
// (tests/replays/README.md). A change that only touches rendering, particles, sound or the shell does not bump it.
//
// src/game/replay.ts holds a copy (REPLAY_SIM_VERSION); tests/unit/replay.test.ts fails when the two differ.
constexpr int SIM_VERSION = 1;

#endif // SIM_VERSION_HPP
