// libFuzzer target: bytes as a level blob (cpp/src/sim/LevelReader.cpp). Whatever they are, decodeLevel must stay inside
// them; what it accepts must be canonical, load, and play for a second. Run by scripts/fuzz.sh.

#include <vector>

#include "common.hpp"
#include "sim/LevelReader.hpp"

extern "C" int LLVMFuzzerTestOneInput(const std::uint8_t* data, std::size_t size) {
    LevelSpec level;
    level.spawn = Vec2{123.0f, 456.0f};
    if (decodeLevel(data, size, level) != LevelRead::Ok) {
        FUZZ_REQUIRE(level.spawn && level.spawn->x == 123.0f && level.spawn->y == 456.0f && level.platforms.empty());
        return 0;
    }
    std::vector<std::uint8_t> blob;
    encodeLevel(level, blob);
    FUZZ_REQUIRE(blob == std::vector<std::uint8_t>(data, data + size));

    Simulation sim;
    sim.loadLevel(level);
    FUZZ_REQUIRE(sim.levelHash() == Simulation::hashLevel(level));
    fuzz::play(sim);
    return 0;
}
