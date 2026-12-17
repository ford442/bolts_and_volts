#ifndef NATIVE_REPLAY_CODEC_HPP
#define NATIVE_REPLAY_CODEC_HPP

// The replay wire format of docs/architecture/replays.md (src/game/replay.ts is the TypeScript side): decode and encode,
// the FNV-1a hashes, and `playReplay`, which runs a replay on a Simulation the way src/game/replay.ts `playReplay` runs
// it on a Game. Header-only; shared by tests/native/replay_tests.cpp and tests/native/record_replays.cpp.

#include <algorithm>
#include <cstdint>
#include <string>
#include <vector>

#include "sim/Simulation.hpp"

namespace replay {

constexpr const char* PREFIX = "bv1.";
constexpr int MAX_TICKS = 60 * 60 * 30;
constexpr std::size_t MAX_LEVEL_ID_BYTES = 128;

// Bit i of a tick's keys: left, right, jump, ability, swap (INPUT_BIT in src/game/replay.ts).
constexpr int LEFT = 1;
constexpr int RIGHT = 2;
constexpr int JUMP = 4;
constexpr int ABILITY = 8;
constexpr int SWAP = 16;
constexpr int BITS_MASK = 31;

inline InputState inputOf(int bits) {
    return InputState{(bits & LEFT) != 0, (bits & RIGHT) != 0, (bits & JUMP) != 0, (bits & ABILITY) != 0, (bits & SWAP) != 0};
}

struct Run {
    int bits;
    int length;
};

struct Replay {
    int simVersion = 0;
    std::string levelId;
    std::uint64_t levelHash = 0;
    int checkpoint = -1;  // -1: from the spawn
    std::vector<Run> runs;
};

inline int ticksOf(const Replay& replay) {
    int ticks = 0;
    for (const Run& run : replay.runs) ticks += run.length;
    return ticks;
}

inline std::uint64_t fnv1a64(const std::string& bytes) {
    std::uint64_t hash = 0xcbf29ce484222325ULL;
    for (const char c : bytes) {
        hash ^= static_cast<std::uint8_t>(c);
        hash *= 0x100000001b3ULL;
    }
    return hash;
}

inline std::uint32_t fnv1a32(const std::vector<std::uint8_t>& bytes, std::size_t length) {
    std::uint32_t hash = 0x811c9dc5u;
    for (std::size_t i = 0; i < length; ++i) {
        hash ^= bytes[i];
        hash *= 0x01000193u;
    }
    return hash;
}

inline std::string hashHex(std::uint64_t hash) {
    static const char* digits = "0123456789abcdef";
    std::string out(16, '0');
    for (int i = 15; i >= 0; --i) {
        out[static_cast<std::size_t>(i)] = digits[hash & 0xf];
        hash >>= 4;
    }
    return out;
}

inline std::uint64_t parseHashHex(const std::string& text) {
    std::uint64_t value = 0;
    for (const char c : text) {
        value <<= 4;
        if (c >= '0' && c <= '9') value |= static_cast<std::uint64_t>(c - '0');
        else if (c >= 'a' && c <= 'f') value |= static_cast<std::uint64_t>(c - 'a' + 10);
    }
    return value;
}

namespace detail {

constexpr const char* BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

inline std::string toBase64Url(const std::vector<std::uint8_t>& bytes) {
    std::string out;
    for (std::size_t i = 0; i < bytes.size(); i += 3) {
        const unsigned b0 = bytes[i];
        const unsigned b1 = i + 1 < bytes.size() ? bytes[i + 1] : 0u;
        const unsigned b2 = i + 2 < bytes.size() ? bytes[i + 2] : 0u;
        out += BASE64URL[b0 >> 2];
        out += BASE64URL[((b0 & 3u) << 4) | (b1 >> 4)];
        if (i + 1 < bytes.size()) out += BASE64URL[((b1 & 15u) << 2) | (b2 >> 6)];
        if (i + 2 < bytes.size()) out += BASE64URL[b2 & 63u];
    }
    return out;
}

// False for a stray character, an impossible length or non-canonical leftover bits.
inline bool fromBase64Url(const std::string& text, std::vector<std::uint8_t>& out) {
    out.clear();
    if (text.size() % 4 == 1) return false;
    for (std::size_t i = 0; i < text.size(); i += 4) {
        unsigned acc = 0;
        unsigned bits = 0;
        const std::size_t group = std::min<std::size_t>(4, text.size() - i);
        for (std::size_t j = 0; j < group; ++j) {
            const char c = text[i + j];
            int value = -1;
            for (int k = 0; k < 64; ++k) {
                if (BASE64URL[k] == c) {
                    value = k;
                    break;
                }
            }
            if (value < 0) return false;
            acc = (acc << 6) | static_cast<unsigned>(value);
            bits += 6;
        }
        const unsigned usable = bits / 8;
        const unsigned leftover = bits - usable * 8;
        if ((acc & ((1u << leftover) - 1u)) != 0) return false;
        acc >>= leftover;
        for (int k = static_cast<int>(usable) - 1; k >= 0; --k) out.push_back(static_cast<std::uint8_t>((acc >> (8 * k)) & 255u));
    }
    return true;
}

inline void pushVarint(std::vector<std::uint8_t>& out, std::uint64_t value) {
    while (value >= 128) {
        out.push_back(static_cast<std::uint8_t>((value % 128) | 128));
        value /= 128;
    }
    out.push_back(static_cast<std::uint8_t>(value));
}

}  // namespace detail

inline std::string encode(const Replay& replay) {
    std::vector<std::uint8_t> bytes;
    detail::pushVarint(bytes, static_cast<std::uint64_t>(replay.simVersion));
    detail::pushVarint(bytes, replay.levelId.size());
    for (const char c : replay.levelId) bytes.push_back(static_cast<std::uint8_t>(c));
    for (int shift = 56; shift >= 0; shift -= 8) bytes.push_back(static_cast<std::uint8_t>((replay.levelHash >> shift) & 0xff));
    detail::pushVarint(bytes, replay.checkpoint < 0 ? 0u : static_cast<std::uint64_t>(replay.checkpoint) + 1u);
    // Adjacent runs with equal bits are one run in the canonical form.
    std::vector<Run> runs;
    for (const Run& run : replay.runs) {
        if (run.length <= 0) continue;
        if (!runs.empty() && runs.back().bits == run.bits) runs.back().length += run.length;
        else runs.push_back(run);
    }
    detail::pushVarint(bytes, runs.size());
    for (const Run& run : runs) {
        detail::pushVarint(bytes, static_cast<std::uint64_t>(run.length - 1) * 32u + static_cast<std::uint64_t>(run.bits & BITS_MASK));
    }
    const std::uint32_t sum = fnv1a32(bytes, bytes.size());
    bytes.push_back(static_cast<std::uint8_t>(sum >> 24));
    bytes.push_back(static_cast<std::uint8_t>((sum >> 16) & 255u));
    bytes.push_back(static_cast<std::uint8_t>((sum >> 8) & 255u));
    bytes.push_back(static_cast<std::uint8_t>(sum & 255u));
    return std::string(PREFIX) + detail::toBase64Url(bytes);
}

struct Decoded {
    bool ok = false;
    std::string error;
    Replay replay;
};

// Reads what encode() wrote (whitespace anywhere is ignored). Never throws.
inline Decoded decode(const std::string& text) {
    Decoded result;
    auto fail = [&result](const char* error) {
        result.ok = false;
        result.error = error;
        return result;
    };
    std::string compact;
    for (const char c : text) {
        if (c != ' ' && c != '\n' && c != '\t' && c != '\r' && c != '\f' && c != '\v') compact += c;
    }
    const std::string prefix = PREFIX;
    if (compact.compare(0, prefix.size(), prefix) != 0) return fail("not a replay code");
    std::vector<std::uint8_t> bytes;
    if (!detail::fromBase64Url(compact.substr(prefix.size()), bytes) || bytes.size() < 4 + 2) return fail("not valid base64url");
    const std::size_t bodyLength = bytes.size() - 4;
    const std::uint32_t expected = (static_cast<std::uint32_t>(bytes[bodyLength]) << 24) | (static_cast<std::uint32_t>(bytes[bodyLength + 1]) << 16)
        | (static_cast<std::uint32_t>(bytes[bodyLength + 2]) << 8) | static_cast<std::uint32_t>(bytes[bodyLength + 3]);
    if (fnv1a32(bytes, bodyLength) != expected) return fail("checksum mismatch");

    std::size_t pos = 0;
    auto varint = [&](std::uint64_t& value) {
        value = 0;
        std::uint64_t scale = 1;
        for (int i = 0; i < 8; ++i) {
            if (pos >= bodyLength) return false;
            const std::uint8_t byte = bytes[pos++];
            value += static_cast<std::uint64_t>(byte & 127u) * scale;
            if ((byte & 128u) == 0) return true;
            scale *= 128;
        }
        return false;
    };

    std::uint64_t simVersion = 0;
    std::uint64_t idLength = 0;
    if (!varint(simVersion) || !varint(idLength)) return fail("truncated");
    if (idLength == 0 || idLength > MAX_LEVEL_ID_BYTES || pos + idLength + 8 > bodyLength) return fail("bad level id");
    Replay replay;
    replay.simVersion = static_cast<int>(simVersion);
    replay.levelId.assign(bytes.begin() + static_cast<std::ptrdiff_t>(pos), bytes.begin() + static_cast<std::ptrdiff_t>(pos + idLength));
    pos += static_cast<std::size_t>(idLength);
    for (int i = 0; i < 8; ++i) replay.levelHash = (replay.levelHash << 8) | bytes[pos++];
    std::uint64_t checkpointCode = 0;
    std::uint64_t runCount = 0;
    if (!varint(checkpointCode) || !varint(runCount)) return fail("truncated");
    if (runCount == 0 || runCount > static_cast<std::uint64_t>(MAX_TICKS)) return fail("no run, or too many");
    replay.checkpoint = checkpointCode == 0 ? -1 : static_cast<int>(checkpointCode - 1);
    std::uint64_t ticks = 0;
    for (std::uint64_t i = 0; i < runCount; ++i) {
        std::uint64_t packed = 0;
        if (!varint(packed)) return fail("truncated");
        const std::uint64_t length = packed / 32 + 1;
        ticks += length;
        if (ticks > static_cast<std::uint64_t>(MAX_TICKS)) return fail("longer than 30 minutes");
        replay.runs.push_back({static_cast<int>(packed % 32), static_cast<int>(length)});
    }
    if (pos != bodyLength) return fail("extra data after the last run");
    result.ok = true;
    result.replay = std::move(replay);
    return result;
}

// --- Playing a replay -----------------------------------------------------------------------------------------

// The tick Game::update gets from the TypeScript loop: 1/60 as a double, narrowed to float by embind.
constexpr float STEP = static_cast<float>(1.0 / 60.0);

struct PlayResult {
    bool completed = false;
    int ticks = 0;  // ticks run (through the completing one)
    MissionResults results;
    std::string reason;
};

// Start `sim` on `spec` the way Game starts a run: Game::loadLevel (sim.loadLevel, drop events, resyncInput), then
// Game::restoreCheckpoint when the replay starts at one. False (with `reason`) when the level has no such checkpoint.
inline bool start(Simulation& sim, const LevelSpec& spec, const Replay& replay, std::string& reason) {
    std::vector<SimEvent> events;
    sim.loadLevel(spec);
    sim.drainEvents(events);
    sim.resyncInput();
    if (replay.checkpoint >= 0) {
        const bool restored = sim.restoreCheckpoint(replay.checkpoint);
        sim.drainEvents(events);
        if (!restored) {
            reason = "the level has no such checkpoint";
            return false;
        }
    }
    return true;
}

// start(), then play the replay's keys until a goal is reached or the keys run out. `onTick` (optional) runs after each
// tick with the 1-based tick number.
template <typename OnTick>
PlayResult play(Simulation& sim, const LevelSpec& spec, const Replay& replay, OnTick onTick) {
    PlayResult out;
    std::vector<SimEvent> events;
    if (!start(sim, spec, replay, out.reason)) return out;
    for (const Run& run : replay.runs) {
        const InputState input = inputOf(run.bits);
        for (int i = 0; i < run.length; ++i) {
            sim.handleInput(input);
            sim.update(STEP);
            ++out.ticks;
            sim.drainEvents(events);
            onTick(out.ticks);
            for (const SimEvent& event : events) {
                if (event.type == SimEventType::GoalReached) {
                    out.completed = true;
                    out.results = sim.results();
                    return out;
                }
            }
        }
    }
    out.results = sim.results();
    out.reason = "the replay ends before the level is finished";
    return out;
}

inline PlayResult play(Simulation& sim, const LevelSpec& spec, const Replay& replay) {
    return play(sim, spec, replay, [](int) {});
}

}  // namespace replay

#endif  // NATIVE_REPLAY_CODEC_HPP
