#ifndef NATIVE_STATE_TRACE_HPP
#define NATIVE_STATE_TRACE_HPP

// Golden state-hash traces, tests/replays/<id>.trace: Simulation::stateHash() along a golden replay, after the load
// (tick 0), after every EVERY-th tick and after the last one. npm run record:replays writes them; the native tests
// (state_tests.cpp) and the WASM build (tests/unit/goldenReplays.test.ts, Game::stateHash) must both reproduce them, so
// together they prove the two builds agree bit for bit on every state field, not only on the counts.
//
// File: lines starting with '#' are comments; every other line is "<tick> <16 lowercase hex digits>".

#include <cstdint>
#include <sstream>
#include <string>
#include <vector>

#include "replay_codec.hpp"

namespace statetrace {

constexpr int EVERY = 60;

struct Point {
    int tick;
    std::uint64_t hash;
    bool operator==(const Point& other) const { return tick == other.tick && hash == other.hash; }
};

// Play `recording` on a fresh simulation (replay::play) and sample stateHash(). `result` receives how it ended.
inline std::vector<Point> record(const LevelSpec& spec, const replay::Replay& recording, replay::PlayResult* result = nullptr) {
    std::vector<Point> points;
    {
        Simulation started;
        std::string reason;
        if (replay::start(started, spec, recording, reason)) points.push_back({0, started.stateHash()});
    }
    Simulation sim;
    const int last = replay::ticksOf(recording);
    const replay::PlayResult played = replay::play(sim, spec, recording, [&](int tick) {
        if (tick % EVERY == 0 || tick == last) points.push_back({tick, sim.stateHash()});
    });
    // A run that completes before its keys end (not a golden) still gets its last tick.
    if (played.completed && played.ticks != last && played.ticks % EVERY != 0) points.push_back({played.ticks, sim.stateHash()});
    if (result) *result = played;
    return points;
}

inline std::string format(const std::string& id, const std::vector<Point>& points) {
    std::ostringstream out;
    out << "# " << id << ": Simulation::stateHash() (FNV-1a 64 of the SimState body) after the load (tick 0), every "
        << EVERY << "th tick and the last\n";
    out << "# tick of the golden replay. Written by npm run record:replays; the native and the WASM build must reproduce it.\n";
    for (const Point& point : points) out << point.tick << ' ' << replay::hashHex(point.hash) << '\n';
    return out.str();
}

// False for a line that is neither a comment nor "<tick> <hex>".
inline bool parse(const std::string& text, std::vector<Point>& out) {
    out.clear();
    std::istringstream lines(text);
    for (std::string line; std::getline(lines, line);) {
        if (line.empty() || line[0] == '#') continue;
        std::istringstream fields(line);
        int tick = -1;
        std::string hex;
        if (!(fields >> tick >> hex) || tick < 0 || hex.size() != 16) return false;
        for (const char c : hex) {
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        }
        out.push_back({tick, replay::parseHashHex(hex)});
    }
    return true;
}

}  // namespace statetrace

#endif  // NATIVE_STATE_TRACE_HPP
