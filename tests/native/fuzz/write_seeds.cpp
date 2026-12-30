// Writes the seed corpora of the fuzz targets, from the repository root: every shipped level as it is
// (<out>/level/<id>), and states of each level's golden replay, every 150 ticks (<out>/state/<id>-<tick>).
//   write_seeds <out>

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "../level_files.hpp"
#include "../replay_codec.hpp"
#include "sim/SimState.hpp"

namespace {

void write(const std::filesystem::path& path, const std::vector<std::uint8_t>& bytes) {
    std::ofstream out(path, std::ios::binary);
    out.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
    if (!out) throw std::runtime_error("cannot write " + path.string());
}

// A golden replay file: comment lines, then the code.
replay::Replay readGolden(const std::string& id) {
    std::ifstream in("tests/replays/" + id + ".replay", std::ios::binary);
    std::string code;
    for (std::string line; std::getline(in, line);) {
        if (!line.empty() && line[0] != '#') code += line;
    }
    const replay::Decoded decoded = replay::decode(code);
    if (!decoded.ok) throw std::runtime_error(id + ".replay: " + decoded.error);
    return decoded.replay;
}

}  // namespace

int main(int argc, char** argv) {
    if (argc != 2) return 2;
    try {
        const std::filesystem::path out = argv[1];
        std::filesystem::create_directories(out / "level");
        std::filesystem::create_directories(out / "state");
        const std::vector<levelfiles::Level> levels = levelfiles::all();
        for (std::size_t i = 0; i < levels.size(); ++i) {
            const levelfiles::Level& level = levels[i];
            write(out / "level" / level.id, level.blob);
            const replay::Replay golden = readGolden(level.id);
            Simulation sim;
            SimState state;
            replay::play(sim, level.spec, golden, [&](int tick) {
                if (tick % 150 != 1) return;
                sim.captureState(state);
                std::vector<std::uint8_t> seed{static_cast<std::uint8_t>(i)};  // fuzz_state.cpp: which level
                seed.insert(seed.end(), state.bytes.begin(), state.bytes.end());
                write(out / "state" / (level.id + "-" + std::to_string(tick)), seed);
            });
        }
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
        return 1;
    }
    return 0;
}
