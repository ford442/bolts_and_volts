// Replay tests (built with sim_tests.cpp by scripts/test-sim.sh; run from the repository root):
//   - the wire format of docs/architecture/replays.md: round trips, a vector produced by the TypeScript codec, rejection
//     of damaged input;
//   - "loadLevel is a pure reset": a simulation that has played another level runs a shipped level exactly like a fresh
//     one (what lets a second Game replay a ghost, and a verifier replay an imported run);
//   - the golden replays: every tests/replays/<id>.replay is played on its level (tests/replays/levels/<id>.json) and
//     must complete with the counts its header states, so each shipped level stays completable. A level or a simulation
//     change that breaks one fails here: see tests/replays/README.md for re-recording.

#include <doctest/doctest.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "json.hpp"
#include "level_reader.hpp"
#include "replay_codec.hpp"
#include "sim/SimVersion.hpp"

namespace fs = std::filesystem;

namespace {

const char* const REPLAYS_DIR = "tests/replays";

std::string readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) FAIL("cannot read " << path.string() << " (run the tests from the repository root)");
    std::ostringstream text;
    text << in.rdbuf();
    return text.str();
}

struct Golden {
    std::string id;
    replay::Replay replay;
    std::string levelText;
    // From the "# ticks=N respawns=N collected=a/b" comment.
    int ticks = -1;
    int respawns = -1;
    int collected = -1;
    int collectibles = -1;
};

// Ids of the levels in public/levels/manifest.json, in order.
std::vector<std::string> manifestIds() {
    const Json manifest = Json::parse(readFile("public/levels/manifest.json"));
    std::vector<std::string> ids;
    const Json& levels = manifest["levels"];
    for (std::size_t i = 0; i < levels.size(); ++i) ids.push_back(levels.at(i)["id"].asString());
    return ids;
}

Golden loadGolden(const std::string& id) {
    Golden golden;
    golden.id = id;
    std::istringstream lines(readFile(fs::path(REPLAYS_DIR) / (id + ".replay")));
    std::string code;
    for (std::string line; std::getline(lines, line);) {
        if (!line.empty() && line[0] == '#') {
            const std::size_t at = line.find("ticks=");
            if (at != std::string::npos && line.find("respawns=") != std::string::npos) {
                std::sscanf(line.c_str() + at, "ticks=%d respawns=%d collected=%d/%d", &golden.ticks, &golden.respawns, &golden.collected,
                            &golden.collectibles);
            }
        } else {
            code += line;
        }
    }
    const replay::Decoded decoded = replay::decode(code);
    if (!decoded.ok) FAIL(id << ".replay does not decode: " << decoded.error);
    golden.replay = decoded.replay;
    golden.levelText = readFile(fs::path(REPLAYS_DIR) / "levels" / (id + ".json"));
    return golden;
}

LevelSpec levelOf(const Golden& golden) { return levelreader::readLevelSpec(Json::parse(golden.levelText)); }

}  // namespace

// --- Wire format --------------------------------------------------------------------------------------------------

TEST_CASE("replay codec: a vector written by the TypeScript codec") {
    // Produced by encodeReplay in src/game/replay.ts. The last two runs have the same keys: one run in the canonical form.
    const std::string expected = "bv1.AQZ0ZXN0LTHL8pzkhCIjJQMEggGmBwDyEVd28Us";
    replay::Replay replay;
    replay.simVersion = 1;
    replay.levelId = "test-1";
    replay.levelHash = replay::parseHashHex("cbf29ce484222325");
    replay.checkpoint = 2;
    replay.runs = {{2, 5}, {6, 30}, {0, 1}, {18, 70}, {18, 2}};
    CHECK(replay::encode(replay) == expected);

    const replay::Decoded decoded = replay::decode(expected);
    REQUIRE(decoded.ok);
    CHECK(decoded.replay.simVersion == 1);
    CHECK(decoded.replay.levelId == "test-1");
    CHECK(replay::hashHex(decoded.replay.levelHash) == "cbf29ce484222325");
    CHECK(decoded.replay.checkpoint == 2);
    REQUIRE(decoded.replay.runs.size() == 4);
    CHECK(decoded.replay.runs[3].bits == 18);
    CHECK(decoded.replay.runs[3].length == 72);
    CHECK(replay::ticksOf(decoded.replay) == 108);
    CHECK(replay::encode(decoded.replay) == expected);

    SUBCASE("a non-ASCII level id, no checkpoint, a long run") {
        const replay::Decoded other = replay::decode("bv1.AQfDvG7Dry0yASNFZ4mrze8AAf-nwwFQXVII");
        REQUIRE(other.ok);
        CHECK(other.replay.levelId == "\xC3\xBCn\xC3\xAF-2");
        CHECK(other.replay.checkpoint == -1);
        CHECK(replay::hashHex(other.replay.levelHash) == "0123456789abcdef");
        REQUIRE(other.replay.runs.size() == 1);
        CHECK(other.replay.runs[0].bits == 31);
        CHECK(other.replay.runs[0].length == 100000);
        CHECK(replay::encode(other.replay) == "bv1.AQfDvG7Dry0yASNFZ4mrze8AAf-nwwFQXVII");
    }
}

TEST_CASE("replay codec: the FNV-1a hashes") {
    CHECK(replay::hashHex(replay::fnv1a64("{\"a\":1}")) == "9c3e82dd6fcae8b1");  // the same text in src/game/replay.ts
    CHECK(replay::hashHex(replay::fnv1a64("")) == "cbf29ce484222325");
    CHECK(replay::fnv1a64("a") == 0xaf63dc4c8601ec8cULL);  // the published FNV-1a 64 test vector
}

TEST_CASE("replay codec: whitespace is ignored, damaged input is rejected") {
    const std::string code = "bv1.AQZ0ZXN0LTHL8pzkhCIjJQMEggGmBwDyEVd28Us";
    REQUIRE(replay::decode(code).ok);

    CHECK(replay::decode("  bv1.AQZ0ZXN0LTHL8pzk\n\thCIjJQMEggGmBwDyEVd28Us \r\n").ok);

    CHECK_FALSE(replay::decode("").ok);
    CHECK_FALSE(replay::decode("bv1.").ok);
    CHECK_FALSE(replay::decode("bv2.AQZ0ZXN0LTHL8pzkhCIjJQMEggGmBwDyEVd28Us").ok);
    CHECK_FALSE(replay::decode(code.substr(4)).ok);  // no prefix
    CHECK_FALSE(replay::decode(code.substr(0, code.size() - 1)).ok);  // truncated
    CHECK_FALSE(replay::decode(code + "A").ok);                        // an impossible length
    CHECK_FALSE(replay::decode(code + "AA").ok);                       // extra bytes: the checksum no longer matches
    CHECK_FALSE(replay::decode("bv1.AQZ0ZXN0LTHL8pzkhCIjJQMEggGmBwDyEV+28Us").ok);  // '+' is not base64url

    // Any single changed character fails (the checksum, or the canonical-padding rule).
    for (std::size_t i = 4; i < code.size(); ++i) {
        std::string damaged = code;
        damaged[i] = damaged[i] == 'A' ? 'B' : 'A';
        CHECK_MESSAGE(!replay::decode(damaged).ok, "position " << i);
    }
}

TEST_CASE("replay codec: limits") {
    replay::Replay replay;
    replay.simVersion = 1;
    replay.levelId = "x";
    replay.levelHash = 1;
    replay.runs = {{0, replay::MAX_TICKS}};
    CHECK(replay::decode(replay::encode(replay)).ok);
    replay.runs = {{0, replay::MAX_TICKS}, {1, 1}};
    CHECK_FALSE(replay::decode(replay::encode(replay)).ok);  // longer than 30 minutes
    replay.runs.clear();
    CHECK_FALSE(replay::decode(replay::encode(replay)).ok);  // no run at all
    replay.runs = {{0, 1}};
    replay.levelId.assign(129, 'a');
    CHECK_FALSE(replay::decode(replay::encode(replay)).ok);  // a level id over 128 bytes
    replay.levelId = "";
    CHECK_FALSE(replay::decode(replay::encode(replay)).ok);  // an empty one
}

TEST_CASE("the replay step is the float the game loop's 1/60 becomes") {
    CHECK(replay::STEP == 1.0f / 60.0f);
}

// --- loadLevel is a pure reset ------------------------------------------------------------------------------------

namespace {

void fold(std::uint64_t& hash, const void* data, std::size_t size) {
    const auto* bytes = static_cast<const std::uint8_t*>(data);
    for (std::size_t i = 0; i < size; ++i) {
        hash ^= bytes[i];
        hash *= 0x100000001b3ULL;
    }
}

template <typename T>
void foldValue(std::uint64_t& hash, const T& value) {
    fold(hash, &value, sizeof(T));
}

// Everything the rules keep that a run can read, as one hash, bit for bit.
std::uint64_t stateHash(const Simulation& sim) {
    std::uint64_t hash = 0xcbf29ce484222325ULL;
    for (const Dog& dog : sim.dogs()) {
        foldValue(hash, dog.body.position);
        foldValue(hash, dog.body.velocity);
        foldValue(hash, dog.body.grounded);
        foldValue(hash, dog.character);
        foldValue(hash, dog.abilityState);
        foldValue(hash, dog.abilityActiveTimer);
        foldValue(hash, dog.abilityCooldownTimer);
        foldValue(hash, dog.coyoteTimer);
        foldValue(hash, dog.jumpBufferTimer);
        foldValue(hash, dog.jumpBuffered);
        foldValue(hash, dog.jumpCutArmed);
        foldValue(hash, dog.groundPlatform);
        foldValue(hash, dog.respawnPoint);
        foldValue(hash, dog.targetVelocityX);
    }
    foldValue(hash, sim.activeIndex());
    foldValue(hash, sim.camera());
    foldValue(hash, sim.results().ticks);
    foldValue(hash, sim.results().respawns);
    foldValue(hash, sim.results().collected);
    foldValue(hash, sim.completed());
    for (const Platform& platform : sim.platforms()) foldValue(hash, platform.position);
    for (const bool off : sim.disabledPlatforms()) foldValue(hash, off);
    for (const Hazard& hazard : sim.hazards()) {
        foldValue(hash, hazard.position);
        foldValue(hash, hazard.enabled);
    }
    if (sim.payload()) {
        foldValue(hash, sim.payload()->position);
        foldValue(hash, sim.payload()->carried);
    }
    for (const Terminal& terminal : sim.terminals()) foldValue(hash, terminal.used);
    for (const Door& door : sim.doors()) foldValue(hash, door.open);
    for (const Plate& plate : sim.plates()) foldValue(hash, plate.pressed);
    for (const CrateBody& crate : sim.crates()) foldValue(hash, crate.velocityY);
    for (const Cat& cat : sim.cats()) {
        foldValue(hash, cat.position);
        foldValue(hash, cat.state);
        foldValue(hash, cat.timer);
        foldValue(hash, cat.velocity);
    }
    for (const Collectible& collectible : sim.collectibles()) foldValue(hash, collectible.collected);
    foldValue(hash, sim.activeCheckpoint());
    return hash;
}

// A fixed pseudo-random key pattern (an LCG, no <random>): each pattern holds its keys for a few ticks, so presses and
// releases happen, and sometimes the character key.
struct Keys {
    std::uint32_t state;
    int bits = 0;
    int left = 0;
    explicit Keys(std::uint32_t seed) : state(seed) {}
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

void tickBits(Simulation& sim, int bits) {
    std::vector<SimEvent> events;
    sim.handleInput(replay::inputOf(bits));
    sim.update(replay::STEP);
    sim.drainEvents(events);
}

void start(Simulation& sim, const LevelSpec& spec) {
    std::vector<SimEvent> events;
    sim.loadLevel(spec);
    sim.drainEvents(events);
    sim.resyncInput();
}

}  // namespace

TEST_CASE("loadLevel is a pure reset: a simulation with history runs a shipped level like a fresh one") {
    std::vector<Golden> goldens;
    for (const std::string& id : manifestIds()) goldens.push_back(loadGolden(id));
    REQUIRE(goldens.size() >= 2);

    for (const Golden& target : goldens) {
        const LevelSpec spec = levelOf(target);
        for (const Golden& before : goldens) {
            if (before.id == target.id) continue;
            Simulation fresh;
            start(fresh, spec);

            // The other level first, played with mixed keys (and an odd number of character switches at least once),
            // then the target loaded over it.
            Simulation worn;
            start(worn, levelOf(before));
            Keys history(12345u);
            for (int t = 0; t < 400; ++t) tickBits(worn, history.next());
            // End on the other character (or the other dog): the state most likely to leak into the next load.
            tickBits(worn, 0);
            const bool otherOne = worn.dogs().size() > 1 ? worn.activeIndex() == 1 : worn.character() == CharacterType::Volts;
            if (!otherOne) tickBits(worn, replay::SWAP);
            tickBits(worn, replay::RIGHT | replay::JUMP);
            REQUIRE((worn.dogs().size() > 1 ? worn.activeIndex() == 1 : worn.character() == CharacterType::Volts));
            start(worn, spec);

            REQUIRE(stateHash(fresh) == stateHash(worn));
            Keys keys(777u);
            for (int t = 0; t < 700; ++t) {
                const int bits = keys.next();
                tickBits(fresh, bits);
                tickBits(worn, bits);
                REQUIRE_MESSAGE(stateHash(fresh) == stateHash(worn),
                                "after " << before.id << ", " << target.id << " diverges at tick " << t + 1);
            }
            // And the level's own golden keys, which actually get somewhere.
            start(fresh, spec);
            start(worn, spec);
            int tick = 0;
            for (const replay::Run& run : target.replay.runs) {
                for (int i = 0; i < run.length; ++i) {
                    tickBits(fresh, run.bits);
                    tickBits(worn, run.bits);
                    ++tick;
                    REQUIRE_MESSAGE(stateHash(fresh) == stateHash(worn),
                                    "after " << before.id << ", " << target.id << " (golden keys) diverges at tick " << tick);
                }
            }
        }
    }
}

// --- Golden replays ----------------------------------------------------------------------------------------------

TEST_CASE("every shipped level has a golden replay and a level file") {
    REQUIRE_MESSAGE(fs::is_directory(REPLAYS_DIR), "tests/replays is missing: run the tests from the repository root");
    for (const std::string& id : manifestIds()) {
        CHECK_MESSAGE(fs::exists(fs::path(REPLAYS_DIR) / (id + ".replay")), "no golden replay for level " << id << " (npm run record:replays)");
        CHECK_MESSAGE(fs::exists(fs::path(REPLAYS_DIR) / "levels" / (id + ".json")), "no level file for " << id << " (npm run gen:replay-levels)");
    }
}

TEST_CASE("golden replays complete their levels with the recorded counts") {
    REQUIRE_MESSAGE(fs::is_directory(REPLAYS_DIR), "tests/replays is missing: run the tests from the repository root");
    int played = 0;
    for (const fs::directory_entry& entry : fs::directory_iterator(REPLAYS_DIR)) {
        if (entry.path().extension() != ".replay") continue;
        const std::string id = entry.path().stem().string();
        SUBCASE(id.c_str()) {
            const Golden golden = loadGolden(id);
            CHECK(golden.replay.levelId == id);
            CHECK_MESSAGE(golden.replay.simVersion == SIM_VERSION,
                          id << ".replay was recorded with simulation version " << golden.replay.simVersion << ", this build is " << SIM_VERSION
                             << " (npm run record:replays)");
            CHECK_MESSAGE(replay::hashHex(golden.replay.levelHash) == replay::hashHex(replay::fnv1a64(golden.levelText)),
                          "the level changed since " << id << ".replay was recorded (npm run gen:replay-levels, then npm run record:replays)");
            REQUIRE(golden.ticks >= 0);

            Simulation sim;
            const replay::PlayResult result = replay::play(sim, levelOf(golden), golden.replay);
            REQUIRE_MESSAGE(result.completed, id << ": " << result.reason << " (after " << result.ticks << " ticks, " << sim.results().respawns << " respawns)");
            CHECK(result.results.ticks == golden.ticks);
            CHECK(result.results.respawns == golden.respawns);
            CHECK(result.results.collected == golden.collected);
            CHECK(result.results.collectibles == golden.collectibles);
            // Recorded tight: the last key press is the tick that finishes the level.
            CHECK(result.ticks == replay::ticksOf(golden.replay));
            ++played;
        }
    }
    CHECK(played >= 0);
}

TEST_CASE("a level always starts as Bolts, whoever was driven before") {
    LevelSpec one;
    one.spawn = Vec2{0.0f, 0.6f};
    one.platforms = {Platform{{0.0f, 0.0f}, {40.0f, 0.2f}}};
    LevelSpec two = one;
    two.partner = Vec2{2.0f, 0.6f};

    Simulation sim;
    start(sim, one);
    tickBits(sim, 0);  // the first tick after a load only records which keys are held
    tickBits(sim, replay::SWAP);
    REQUIRE(sim.character() == CharacterType::Volts);
    start(sim, one);
    CHECK(sim.character() == CharacterType::Bolts);

    start(sim, two);
    tickBits(sim, 0);
    tickBits(sim, replay::SWAP);
    REQUIRE(sim.activeIndex() == 1);
    start(sim, one);
    CHECK(sim.dogs().size() == 1);
    CHECK(sim.character() == CharacterType::Bolts);
    start(sim, two);
    CHECK(sim.activeIndex() == 0);
    CHECK(sim.character() == CharacterType::Bolts);
}
