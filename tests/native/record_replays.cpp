// Regenerates tests/replays/<id>.replay from the scripted solutions (tests/native/solutions.hpp), and its state-hash
// trace tests/replays/<id>.trace (state_trace.hpp). Built and run by
// scripts/record-replays.sh (`npm run record:replays`) from the repository root, after `npm run gen:replay-levels`.
//
//   record_replays [levelId ...]      record those levels (default: all of them)
//
// Each solution plays the real simulation through a Bot; the recording is then played again through the same
// replay::play the tests use, to measure the counts the golden file states and to trim any ticks after completion.

#include <algorithm>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "level_reader.hpp"
#include "replay_codec.hpp"
#include "solutions.hpp"
#include "state_trace.hpp"
#include "sim/SimVersion.hpp"

namespace {

std::string readFile(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw std::runtime_error("cannot read " + path + " (run `npm run gen:replay-levels` first, from the repository root)");
    std::ostringstream text;
    text << in.rdbuf();
    return text.str();
}

}  // namespace

int main(int argc, char** argv) {
    std::vector<std::string> wanted;
    for (int i = 1; i < argc; ++i) wanted.emplace_back(argv[i]);
    int failures = 0;
    for (const solutions::Solution& solution : solutions::all()) {
        if (!wanted.empty() && std::find(wanted.begin(), wanted.end(), solution.id) == wanted.end()) continue;
        try {
            const std::string levelText = readFile(std::string("tests/replays/levels/") + solution.id + ".json");
            const LevelSpec level = levelreader::readLevelSpec(Json::parse(levelText));
            Bot bot(level);
            solution.solve(bot, level);
            if (!bot.completed) throw std::runtime_error("the plan ended without reaching the goal");

            replay::Replay recording = bot.toReplay(SIM_VERSION, solution.id, replay::fnv1a64(levelText));
            // Drop what came after the completing tick.
            int left = bot.completedAtTick;
            std::vector<replay::Run> trimmed;
            for (const replay::Run& run : recording.runs) {
                if (left <= 0) break;
                const int length = std::min(run.length, left);
                trimmed.push_back({run.bits, length});
                left -= length;
            }
            recording.runs = trimmed;

            Simulation measured;
            const replay::PlayResult result = replay::play(measured, level, recording);
            if (!result.completed) throw std::runtime_error("the recording does not complete when played back: " + result.reason);

            const std::string path = std::string("tests/replays/") + solution.id + ".replay";
            std::ofstream out(path, std::ios::binary);
            out << "# " << solution.id << ": ticks=" << result.results.ticks << " respawns=" << result.results.respawns
                << " collected=" << result.results.collected << "/" << result.results.collectibles << "\n";
            out << "# level=" << replay::hashHex(recording.levelHash) << " sim=" << SIM_VERSION << " input-ticks=" << replay::ticksOf(recording) << "\n";
            out << replay::encode(recording) << "\n";
            const std::vector<statetrace::Point> trace = statetrace::record(level, recording);
            const std::string tracePath = std::string("tests/replays/") + solution.id + ".trace";
            std::ofstream traceOut(tracePath, std::ios::binary);
            traceOut << statetrace::format(solution.id, trace);

            std::printf("%-12s ticks=%d respawns=%d collected=%d/%d (%d input ticks) -> %s\n", solution.id, result.results.ticks,
                        result.results.respawns, result.results.collected, result.results.collectibles, replay::ticksOf(recording), path.c_str());
        } catch (const std::exception& error) {
            std::fprintf(stderr, "%-12s FAILED: %s\n", solution.id, error.what());
            ++failures;
        }
    }
    return failures == 0 ? 0 : 1;
}
