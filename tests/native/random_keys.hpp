#ifndef NATIVE_RANDOM_KEYS_HPP
#define NATIVE_RANDOM_KEYS_HPP

// A fixed pseudo-random key pattern for the native tests (an LCG, no <random>, so every platform and every run gets the
// same keys): each pattern holds its keys for a few ticks, so presses and releases happen, and sometimes the ability and
// character keys. Bits as in a replay (replay_codec.hpp).

#include <cstdint>

#include "replay_codec.hpp"

struct RandomKeys {
    std::uint32_t state;
    int bits = 0;
    int left = 0;
    explicit RandomKeys(std::uint32_t seed) : state(seed) {}
    int next() {
        if (left-- <= 0) {
            state = state * 1664525u + 1013904223u;
            const unsigned roll = state >> 16;
            left = 3 + static_cast<int>(roll % 25);
            bits = 0;
            if (roll & 1) bits |= replay::RIGHT;
            else if (roll & 2) bits |= replay::LEFT;
            if (roll & 4) bits |= replay::JUMP;
            if (((roll >> 3) & 7) == 0) bits |= replay::ABILITY;
            if (((roll >> 6) & 15) == 0) bits |= replay::SWAP;
        }
        return bits;
    }
};

#endif  // NATIVE_RANDOM_KEYS_HPP
