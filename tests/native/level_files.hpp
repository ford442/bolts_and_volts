#ifndef NATIVE_LEVEL_FILES_HPP
#define NATIVE_LEVEL_FILES_HPP

// The shipped levels as the native tests read them: tests/replays/levels/<id>.level, the level blob of each level in
// public/levels/manifest.json (`npm run gen:replay-levels` writes them; tests/unit/goldenReplays.test.ts fails when one is
// stale, missing or left over). Read with the same decodeLevel as the game. Run from the repository root.

#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <stdexcept>
#include <string>
#include <vector>

#include "sim/LevelReader.hpp"

namespace levelfiles {

constexpr const char* DIR = "tests/replays/levels";

struct Level {
    std::string id;
    std::vector<std::uint8_t> blob;
    LevelSpec spec;
};

inline std::vector<std::uint8_t> readBytes(const std::filesystem::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw std::runtime_error("cannot read " + path.string() + " (run from the repository root; npm run gen:replay-levels writes level files)");
    return std::vector<std::uint8_t>(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
}

inline Level load(const std::string& id) {
    Level level;
    level.id = id;
    level.blob = readBytes(std::filesystem::path(DIR) / (id + ".level"));
    if (decodeLevel(level.blob.data(), level.blob.size(), level.spec) != LevelRead::Ok) {
        throw std::runtime_error(id + ".level is not a level blob of this format (npm run gen:replay-levels)");
    }
    return level;
}

// Every shipped level, by id.
inline std::vector<Level> all() {
    std::vector<std::string> ids;
    for (const auto& entry : std::filesystem::directory_iterator(DIR)) {
        if (entry.path().extension() == ".level") ids.push_back(entry.path().stem().string());
    }
    std::sort(ids.begin(), ids.end());
    std::vector<Level> levels;
    for (const std::string& id : ids) levels.push_back(load(id));
    return levels;
}

}  // namespace levelfiles

#endif  // NATIVE_LEVEL_FILES_HPP
