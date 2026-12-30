// libFuzzer target: bytes as a saved state (Simulation::restoreState) of a shipped level. The first byte picks the level,
// and its top bit whether the 24-byte header is taken as it comes; otherwise the header is made right first, so that the
// mutations reach the body. A refused state must change nothing; an accepted one must come back byte for byte, and play
// on. Run by scripts/fuzz.sh from the repository root (it reads tests/replays/levels).

#include <vector>

#include "../level_files.hpp"
#include "common.hpp"
#include "sim/SimState.hpp"

extern "C" int LLVMFuzzerTestOneInput(const std::uint8_t* data, std::size_t size) {
    static const std::vector<levelfiles::Level> levels = levelfiles::all();
    if (size < 1) return 0;
    const LevelSpec& level = levels[(data[0] & 0x7f) % levels.size()].spec;
    const bool rawHeader = (data[0] & 0x80) != 0;
    std::vector<std::uint8_t> bytes(data + 1, data + size);

    Simulation sim;
    sim.loadLevel(level);
    SimState before;
    sim.captureState(before);
    if (!rawHeader && bytes.size() >= SIM_STATE_HEADER_SIZE) {
        std::copy(before.bytes.begin(), before.bytes.begin() + SIM_STATE_HEADER_SIZE, bytes.begin());
        const std::size_t body = bytes.size() - SIM_STATE_HEADER_SIZE;
        for (std::size_t i = 0; i < 4; ++i) bytes[SIM_STATE_HEADER_SIZE - 4 + i] = static_cast<std::uint8_t>(body >> (8 * i));
    }

    const StateLoad outcome = sim.restoreState(bytes.data(), bytes.size());
    SimState after;
    sim.captureState(after);
    if (outcome != StateLoad::Ok) {
        FUZZ_REQUIRE(after.bytes == before.bytes);
        return 0;
    }
    FUZZ_REQUIRE(after.bytes == bytes);
    fuzz::play(sim);
    return 0;
}
