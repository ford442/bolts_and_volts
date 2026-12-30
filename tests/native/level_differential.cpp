// The differential gate for the level blob: for every level in build/level-corpus, the LevelSpec that decodeLevel reads
// from the blob has the same Simulation::fingerprintLevel (every field, runtime ones included) as the one the JSON reader
// (level_reader.hpp, the mirror of Game::loadLevel) builds from the canonical text; and encodeLevel gives the blob back.
// scripts/test-level-differential.sh writes the corpus, builds and runs this.
#include <cstdio>
#include <fstream>
#include <set>
#include <sstream>
#include <string>

#include "json.hpp"
#include "level_reader.hpp"
#include "sim/LevelReader.hpp"

namespace {
bool readFile(const std::string& path, std::string& out) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return false;
    std::ostringstream text;
    text << in.rdbuf();
    out = text.str();
    return true;
}
}  // namespace

int main() {
    std::ifstream names("build/level-corpus/names.txt");
    int count = 0;
    int failures = 0;
    std::set<std::uint64_t> distinct;
    for (std::string name; std::getline(names, name); ++count) {
        const std::string stem = "build/level-corpus/" + std::to_string(count);
        std::string text;
        std::string blob;
        if (!readFile(stem + ".json", text) || !readFile(stem + ".level", blob)) return 2;
        const std::uint64_t expected = Simulation::fingerprintLevel(levelreader::readLevelSpec(Json::parse(text)));
        distinct.insert(expected);
        LevelSpec spec;
        const LevelRead read = decodeLevel(reinterpret_cast<const std::uint8_t*>(blob.data()), blob.size(), spec);
        std::vector<std::uint8_t> again;
        encodeLevel(spec, again);
        const char* problem = read != LevelRead::Ok ? "refused"
            : Simulation::fingerprintLevel(spec) != expected ? "another level"
            : std::string(again.begin(), again.end()) != blob ? "not canonical" : nullptr;
        if (problem) {
            if (failures++ < 20) std::printf("%d (%s): %s\n", count, name.c_str(), problem);
        }
    }
    std::printf("%d levels (%zu distinct), %d failures\n", count, distinct.size(), failures);
    return count > 0 && failures == 0 ? 0 : 1;
}
