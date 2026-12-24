#ifndef SIM_STATE_HPP
#define SIM_STATE_HPP

// A simulation's dynamic state as bytes: everything a tick can change, and nothing loadLevel rebuilds from the level.
// Simulation::captureState writes one, restoreState puts it back, and stateHash() is the FNV-1a 64 of its body. A
// restored simulation runs on exactly as the captured one would have (same inputs, same ticks, bit for bit), which is
// what a rewind, a replay scrub, an editor "playtest from here" and rollback netcode need.
//
// The fields and their order come from one list, cpp/src/sim/StateFields.hpp; tests/native/state_tests.cpp fails when a
// member of Simulation (or of a struct it keeps) is on neither that list's state nor its fixed/derived/scratch entries.
// Layout: docs/architecture/replays.md, "State".

#include <cstddef>
#include <cstdint>
#include <vector>

// Bump when the state's byte layout changes (a field joins or leaves the list, or its encoding changes). That retires
// saved states and changes every stateHash, so re-record the golden hash traces (npm run record:replays). A layout
// change alone is not a behaviour change: SIM_VERSION stays.
constexpr std::uint32_t SIM_STATE_FORMAT = 1;

// "BVst" read as a little-endian uint32: the first four bytes of every state.
constexpr std::uint32_t SIM_STATE_MAGIC = 0x74735642u;

// Bytes before the body: magic, SIM_STATE_FORMAT, SIM_VERSION (uint32 each), the level fingerprint (uint64), the body's
// length (uint32). All little-endian.
constexpr std::size_t SIM_STATE_HEADER_SIZE = 24;

struct SimState {
    std::vector<std::uint8_t> bytes;  // header, then body; captureState reuses the capacity
};

// Why restoreState refused a state (it then changes nothing).
enum class StateLoad {
    Ok,
    Damaged,       // too short, not a state, or a body that does not decode for this level (counts, flags, indices)
    OtherFormat,   // another SIM_STATE_FORMAT
    OtherVersion,  // another SIM_VERSION
    OtherLevel,    // captured on a level with another fingerprint
};

#endif // SIM_STATE_HPP
