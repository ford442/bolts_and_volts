#ifndef NATIVE_FUZZ_COMMON_HPP
#define NATIVE_FUZZ_COMMON_HPP

// Shared by the fuzz targets (scripts/fuzz.sh). A broken property aborts, which libFuzzer reports with the input.

#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>

#include "../replay_codec.hpp"
#include "sim/Simulation.hpp"

#define FUZZ_REQUIRE(condition)                                                                 \
    do {                                                                                        \
        if (!(condition)) {                                                                     \
            std::fprintf(stderr, "%s:%d: broken property: %s\n", __FILE__, __LINE__, #condition); \
            std::abort();                                                                       \
        }                                                                                       \
    } while (false)

namespace fuzz {

// A second of play with keys that reach every verb: run both ways, jump, both abilities, swap dogs.
inline void play(Simulation& sim, int ticks = 60) {
    constexpr int KEYS[] = {replay::RIGHT, replay::RIGHT | replay::JUMP, replay::ABILITY, replay::SWAP, replay::LEFT | replay::ABILITY, replay::LEFT | replay::JUMP};
    std::vector<SimEvent> events;
    for (int i = 0; i < ticks; ++i) {
        sim.handleInput(replay::inputOf(KEYS[i / 5 % 6]));
        sim.update(replay::STEP);
        sim.drainEvents(events);
    }
}

}  // namespace fuzz

#endif  // NATIVE_FUZZ_COMMON_HPP
