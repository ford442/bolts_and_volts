// SimState tests (built with sim_tests.cpp by scripts/test-sim.sh; run from the repository root):
//   - field coverage: every data member of Simulation, and every field of every struct the state walks, is classified
//     in cpp/src/sim/StateFields.hpp (state, index, fixed, derived or scratch). A member nobody classified fails here;
//     it would otherwise be a silent desync after a restore.
//   - restore: on every shipped level, a state captured at tick k and restored (into the same simulation, a fresh one,
//     or one with another history) runs on with the same stateHash() on every tick as the original run, and capture
//     after restore gives the same bytes;
//   - the format: header, refusals that change nothing, and a sweep of single-byte corruptions;
//   - the golden state-hash traces, tests/replays/<id>.trace (the WASM build checks the same files).

#include <doctest/doctest.h>

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "level_files.hpp"
#include "random_keys.hpp"
#include "replay_codec.hpp"
#include "sim/SimState.hpp"
#include "sim/SimVersion.hpp"
#include "sim/StateFields.hpp"
#include "state_trace.hpp"

namespace fs = std::filesystem;

namespace {

std::string readFile(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) FAIL("cannot read " << path.string() << " (run the tests from the repository root)");
    std::ostringstream text;
    text << in.rdbuf();
    return text.str();
}

// --- A small reader for the member declarations of a C++ struct or class ------------------------------------------

// The source without comments and preprocessor lines.
std::string stripComments(const std::string& source) {
    std::string out;
    bool lineStart = true;
    for (std::size_t i = 0; i < source.size(); ++i) {
        if (lineStart) {
            std::size_t j = i;
            while (j < source.size() && (source[j] == ' ' || source[j] == '\t')) ++j;
            if (j < source.size() && source[j] == '#') {
                while (i < source.size() && source[i] != '\n') ++i;
                out += '\n';
                continue;
            }
        }
        if (source.compare(i, 2, "//") == 0) {
            while (i < source.size() && source[i] != '\n') ++i;
            out += '\n';
            lineStart = true;
            continue;
        }
        if (source.compare(i, 2, "/*") == 0) {
            const std::size_t end = source.find("*/", i + 2);
            i = end == std::string::npos ? source.size() : end + 1;
            out += ' ';
            continue;
        }
        out += source[i];
        lineStart = source[i] == '\n';
    }
    return out;
}

std::string trim(const std::string& text) {
    const std::size_t first = text.find_first_not_of(" \t\r\n");
    if (first == std::string::npos) return "";
    return text.substr(first, text.find_last_not_of(" \t\r\n") - first + 1);
}

bool startsWithWord(const std::string& text, const char* word) {
    const std::size_t length = std::char_traits<char>::length(word);
    return text.compare(0, length, word) == 0 && (text.size() == length || !(std::isalnum(static_cast<unsigned char>(text[length])) || text[length] == '_'));
}

// The non-static data members of `struct type` / `class type` in `source`, in declaration order. A declaration with
// several declarators ("int a, b;") is reported as one name with a comma, which the test rejects.
std::vector<std::string> declaredMembers(const std::string& source, const std::string& type) {
    const std::string text = stripComments(source);
    // The definition: "struct type" or "class type" (whole words), then an optional base list, then '{' (a forward
    // declaration ends in ';' first).
    const auto isWord = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
    std::size_t at = std::string::npos;
    for (const char* keyword : {"struct ", "class "}) {
        const std::string opening = keyword + type;
        for (std::size_t found = text.find(opening); found != std::string::npos && at == std::string::npos; found = text.find(opening, found + 1)) {
            const std::size_t end = found + opening.size();
            if ((found > 0 && isWord(text[found - 1])) || (end < text.size() && isWord(text[end]))) continue;
            const std::size_t brace = text.find_first_of("{;", end);
            if (brace != std::string::npos && text[brace] == '{') at = brace + 1;
        }
    }
    if (at == std::string::npos) FAIL("no definition of " << type << " found");

    // Skip a balanced block whose '{' is at text[at - 1]; leaves `at` after its '}'.
    const auto skipBlock = [&text](std::size_t& at) {
        int depth = 1;
        while (at < text.size() && depth > 0) {
            if (text[at] == '{') ++depth;
            if (text[at] == '}') --depth;
            ++at;
        }
    };

    std::vector<std::string> members;
    std::string statement;
    int depth = 0;  // parentheses and braces inside the current statement
    const auto finish = [&members](std::string declaration) {
        declaration = trim(declaration);
        if (declaration.empty()) return;
        for (const char* skip : {"static", "using", "friend", "typedef", "template", "enum", "struct", "class", "union"}) {
            if (startsWithWord(declaration, skip)) return;
        }
        const std::size_t init = declaration.find_first_of("={");
        const std::string head = trim(declaration.substr(0, init));
        if (head.find('(') != std::string::npos) return;  // a function declaration
        // The declarator: the last identifier of the head, or every name when there are several.
        int angle = 0;
        bool several = false;
        for (const char c : head) {
            if (c == '<') ++angle;
            if (c == '>') --angle;
            if (c == ',' && angle == 0) several = true;
        }
        std::size_t end = head.size();
        std::size_t begin = end;
        while (begin > 0 && (std::isalnum(static_cast<unsigned char>(head[begin - 1])) || head[begin - 1] == '_')) --begin;
        members.push_back(several ? head : head.substr(begin, end - begin));
    };

    while (at < text.size()) {
        const char c = text[at++];
        if (depth == 0 && c == '}') break;  // the end of the type
        if (depth == 0 && c == '{' && statement.find('(') != std::string::npos) {
            skipBlock(at);  // an inline function body ends the declaration
            statement.clear();
            continue;
        }
        if (c == '(' || c == '{') ++depth;
        if (c == ')' || c == '}') --depth;
        if (depth == 0 && c == ';') {
            finish(statement);
            statement.clear();
            continue;
        }
        if (depth == 0 && c == ':') {
            const std::string label = trim(statement);
            if (label == "public" || label == "private" || label == "protected") {
                statement.clear();
                continue;
            }
        }
        statement += c;
    }
    return members;
}

// Records what a field list names, without reading any value.
struct NameCollector {
    std::vector<std::string> all;
    std::vector<std::string> stateNames;
    template <class T> void state(const char* name, T&) { add(name, true); }
    template <class T> void index(const char* name, T&, std::size_t) { add(name, true); }
    template <class T> void fixed(const char* name, T&) { add(name, false); }
    void derived(const char* name) { add(name, false); }
    void scratch(const char* name) { add(name, false); }
    void add(const char* name, bool isState) {
        all.emplace_back(name);
        if (isState) stateNames.emplace_back(name);
    }
};

void requireCovered(const std::string& type, const std::string& header, const std::vector<std::string>& listed) {
    const std::vector<std::string> declared = declaredMembers(readFile(header), type);
    REQUIRE_MESSAGE(!declared.empty(), "no members of " << type << " found in " << header);
    for (const std::string& name : declared) {
        CHECK_MESSAGE(name.find(',') == std::string::npos, type << ": declare one member per line (" << name << ")");
        CHECK_MESSAGE(std::count(listed.begin(), listed.end(), name) == 1,
                      type << "::" << name << " (" << header << ") is not classified in cpp/src/sim/StateFields.hpp: list it as state, "
                           << "index, fixed, derived or scratch (state: bump SIM_STATE_FORMAT and npm run record:replays)");
    }
    for (const std::string& name : listed) {
        CHECK_MESSAGE(std::count(declared.begin(), declared.end(), name) == 1,
                      "cpp/src/sim/StateFields.hpp lists " << type << "::" << name << ", which " << header << " does not declare (or lists it twice)");
    }
}

template <class T>
std::vector<std::string> listedFields(T& instance) {
    NameCollector names;
    simstate::fields(names, instance);
    return names.all;
}

const char* const TYPES = "cpp/src/Types.hpp";
const char* const SIMULATION = "cpp/src/sim/Simulation.hpp";
const char* const CONTACTS = "cpp/src/sim/TriggerContacts.hpp";

// --- Levels and ticks ---------------------------------------------------------------------------------------------

using levelfiles::Level;

std::vector<Level> shippedLevels() {
    std::vector<Level> levels = levelfiles::all();
    REQUIRE(levels.size() >= 2);
    return levels;
}

void start(Simulation& sim, const LevelSpec& spec) {
    std::vector<SimEvent> events;
    sim.loadLevel(spec);
    sim.drainEvents(events);
    sim.resyncInput();
}

// One tick as the game loop runs it. True when a goal was reached on it.
bool tick(Simulation& sim, int bits) {
    std::vector<SimEvent> events;
    sim.handleInput(replay::inputOf(bits));
    sim.update(replay::STEP);
    sim.drainEvents(events);
    return std::any_of(events.begin(), events.end(), [](const SimEvent& event) { return event.type == SimEventType::GoalReached; });
}

std::vector<int> randomKeys(std::uint32_t seed, int ticks) {
    RandomKeys keys(seed);
    std::vector<int> out;
    for (int i = 0; i < ticks; ++i) out.push_back(keys.next());
    return out;
}

std::uint64_t fnv1a64(const std::uint8_t* bytes, std::size_t size) {
    std::uint64_t hash = 0xcbf29ce484222325ULL;
    for (std::size_t i = 0; i < size; ++i) {
        hash ^= bytes[i];
        hash *= 0x100000001b3ULL;
    }
    return hash;
}

std::uint32_t u32At(const SimState& state, std::size_t at) {
    std::uint32_t value = 0;
    for (int i = 0; i < 4; ++i) value |= static_cast<std::uint32_t>(state.bytes[at + static_cast<std::size_t>(i)]) << (8 * i);
    return value;
}

void setU32At(SimState& state, std::size_t at, std::uint32_t value) {
    for (int i = 0; i < 4; ++i) state.bytes[at + static_cast<std::size_t>(i)] = static_cast<std::uint8_t>(value >> (8 * i));
}

// A simulation that has lived: another level played with other keys, then `spec` loaded and played a while with other
// keys again, so every field holds something unrelated to the run a state is restored from.
void wear(Simulation& sim, const LevelSpec& other, const LevelSpec& spec, std::uint32_t seed) {
    start(sim, other);
    for (const int bits : randomKeys(seed, 300)) tick(sim, bits);
    start(sim, spec);
    for (const int bits : randomKeys(seed + 1, 450)) tick(sim, bits);
}

// An oracle independent of StateFields.hpp: FNV-1a 64 over everything a run shows through the public API, written out
// field by field. Not the state (it leaves out what no accessor shows: goal and dialogue flags, the key latches), but a
// state field the list forgot shows up here, or in the events, once it matters.
struct Observer {
    std::uint64_t hash = 0xcbf29ce484222325ULL;
    void bytes(const void* data, std::size_t size) {
        const auto* at = static_cast<const std::uint8_t*>(data);
        for (std::size_t i = 0; i < size; ++i) {
            hash ^= at[i];
            hash *= 0x100000001b3ULL;
        }
    }
    void operator()(float value) { bytes(&value, sizeof value); }
    void operator()(int value) { bytes(&value, sizeof value); }
    void operator()(std::size_t value) { (*this)(static_cast<int>(value)); }
    void operator()(bool value) { (*this)(value ? 1 : 0); }
    void operator()(const Vec2& value) {
        (*this)(value.x);
        (*this)(value.y);
    }
    void operator()(const std::vector<bool>& flags) {
        (*this)(flags.size());
        for (const bool flag : flags) (*this)(flag);
    }
};

std::uint64_t observe(const Simulation& sim) {
    Observer o;
    for (const Dog& dog : sim.dogs()) {
        o(dog.body.position);
        o(dog.body.velocity);
        o(dog.body.size);
        o(dog.body.grounded);
        o(static_cast<int>(dog.character));
        o(static_cast<int>(dog.abilityState));
        o(dog.abilityActiveTimer);
        o(dog.abilityCooldownTimer);
        o(dog.targetVelocityX);
        o(dog.coyoteTimer);
        o(dog.jumpBufferTimer);
        o(dog.jumpBuffered);
        o(dog.jumpCutArmed);
        o(dog.groundPlatform);
        o(dog.moverGhost);
        o(dog.checkpointContacts.inside());
        o(dog.launcherContacts.inside());
        o(dog.respawnPoint);
        o(static_cast<int>(dog.animation.currentState));
        o(dog.animation.currentFrame);
        o(dog.animation.facingLeft);
        o(dog.animationTimer);
    }
    o(sim.activeIndex());
    o(sim.camera());
    for (const Platform& platform : sim.platforms()) o(platform.position);
    o(sim.disabledPlatforms());
    for (const Mover& mover : sim.movers()) {
        o(mover.distance);
        o(mover.direction);
    }
    for (const Door& door : sim.doors()) o(door.open);
    for (const CrateBody& crate : sim.crates()) o(crate.velocityY);
    for (const Plate& plate : sim.plates()) o(plate.pressed);
    for (const Cat& cat : sim.cats()) {
        o(cat.position);
        o(cat.direction);
        o(static_cast<int>(cat.state));
        o(cat.timer);
        o(cat.velocity);
    }
    for (const Collectible& collectible : sim.collectibles()) o(collectible.collected);
    for (const Hazard& hazard : sim.hazards()) {
        o(hazard.position);
        o(hazard.enabled);
        o(hazard.direction);
    }
    if (sim.payload()) {
        o(sim.payload()->position);
        o(sim.payload()->carried);
    }
    for (const Terminal& terminal : sim.terminals()) o(terminal.used);
    o(sim.results().ticks);
    o(sim.results().respawns);
    o(sim.results().collected);
    o(sim.completed());
    o(sim.activeCheckpoint());
    return o.hash;
}

// One tick; returns a hash of the events it produced (type, index, position, velocity, in order).
std::uint64_t tickObserved(Simulation& sim, int bits) {
    std::vector<SimEvent> events;
    sim.handleInput(replay::inputOf(bits));
    sim.update(replay::STEP);
    sim.drainEvents(events);
    Observer o;
    for (const SimEvent& event : events) {
        o(static_cast<int>(event.type));
        o(event.index);
        o(event.position);
        o(event.velocity);
    }
    return o.hash;
}

}  // namespace

// --- Field coverage ---------------------------------------------------------------------------------------------

TEST_CASE("state coverage: the member reader finds what a declaration adds") {
    // The guard below is only as good as this reader: a member added anywhere in the class must show up.
    const std::string source = readFile(SIMULATION);
    const std::vector<std::string> before = declaredMembers(source, "Simulation");
    REQUIRE(std::count(before.begin(), before.end(), "dogs_") == 1);
    REQUIRE(std::count(before.begin(), before.end(), "events_") == 1);
    CHECK(std::count(before.begin(), before.end(), "MAX_STEP") == 0);   // static
    CHECK(std::count(before.begin(), before.end(), "player") == 0);     // an inline function
    CHECK(std::count(before.begin(), before.end(), "loadLevel") == 0);  // a function

    for (const char* anchor : {"    std::size_t active_ = 0;", "    bool swapKeyHeld_ = false;", "    std::vector<SimEvent> events_;"}) {
        std::string edited = source;
        const std::size_t at = edited.find(anchor);
        REQUIRE(at != std::string::npos);
        edited.insert(at, "    bool sneaky_ = false;  // a comment {\n    Vec2 hidden_{0.0f, 0.0f};\n");
        const std::vector<std::string> after = declaredMembers(edited, "Simulation");
        CHECK(std::count(after.begin(), after.end(), "sneaky_") == 1);
        CHECK(std::count(after.begin(), after.end(), "hidden_") == 1);
        CHECK(after.size() == before.size() + 2);
    }

    const std::string snippet =
        "struct Other { int skip; };\n"
        "struct Probe {\n"
        "    static constexpr int LIMIT = 3;  /* not a member */\n"
        "    std::vector<int> list = std::vector<int>(2);\n"
        "    int count() const { return static_cast<int>(list.size()); }\n"
        "    enum class Kind { A, B } kind = Kind::A;\n"
        "    AnimationState animation{PlayerState::Idle, 0, false};\n"
        "    int a, b;\n"
        "private:\n"
        "    std::optional<Vec2> spot;\n"
        "};\n";
    const std::vector<std::string> probe = declaredMembers(snippet, "Probe");
    CHECK(probe == std::vector<std::string>{"list", "animation", "int a, b", "spot"});
}

TEST_CASE("state coverage: every member is classified in StateFields.hpp") {
    std::set<std::string> checked;
    const auto check = [&checked](const std::string& type, const char* header, const std::vector<std::string>& listed) {
        checked.insert(type);
        requireCovered(type, header, listed);
    };

    {
        Simulation sim;
        NameCollector names;
        Simulation::visitMembers(names, sim);
        check("Simulation", SIMULATION, names.all);
    }
    TriggerContacts contacts;
    check("TriggerContacts", CONTACTS, listedFields(contacts));

    Vec2 vec{};
    PlatformPatrol patrol{};
    Platform platform{};
    Door door{};
    Crate crate{};
    Plate plate{};
    Launcher launcher{};
    Hazard hazard{};
    Payload payload{};
    Terminal terminal{};
    Cat cat{};
    Collectible collectible{};
    AnimationState animation{};
    check("Vec2", TYPES, listedFields(vec));
    check("PlatformPatrol", TYPES, listedFields(patrol));
    check("Platform", TYPES, listedFields(platform));
    check("Door", TYPES, listedFields(door));
    check("Crate", TYPES, listedFields(crate));
    check("Plate", TYPES, listedFields(plate));
    check("Launcher", TYPES, listedFields(launcher));
    check("Hazard", TYPES, listedFields(hazard));
    check("Payload", TYPES, listedFields(payload));
    check("Terminal", TYPES, listedFields(terminal));
    check("Cat", TYPES, listedFields(cat));
    check("Collectible", TYPES, listedFields(collectible));
    check("AnimationState", TYPES, listedFields(animation));

    LevelBounds bounds{};
    CameraTuning camera{};
    LevelSpec level{};
    MissionResults results{};
    CrateBody crateBody{};
    Mover mover{};
    PlayerBody body{};
    Dog dog{};
    check("LevelBounds", SIMULATION, listedFields(bounds));
    check("CameraTuning", SIMULATION, listedFields(camera));
    check("LevelSpec", SIMULATION, listedFields(level));
    check("MissionResults", SIMULATION, listedFields(results));
    check("CrateBody", SIMULATION, listedFields(crateBody));
    check("Mover", SIMULATION, listedFields(mover));
    check("PlayerBody", SIMULATION, listedFields(body));
    check("Dog", SIMULATION, listedFields(dog));

    // Every type that has a field list is checked above (a new SIM_STATE_FIELDS needs a line here).
    const std::string lists = readFile("cpp/src/sim/StateFields.hpp");
    const std::string use = "SIM_STATE_FIELDS(";
    int found = 0;
    for (std::size_t at = lists.find(use); at != std::string::npos; at = lists.find(use, at + 1)) {
        const std::size_t begin = at + use.size();
        const std::string type = lists.substr(begin, lists.find(')', begin) - begin);
        if (type == "Type") continue;  // the macro's own definition
        ++found;
        CHECK_MESSAGE(checked.count(type) == 1, "StateFields.hpp has a field list for " << type << " that state_tests.cpp does not check");
    }
    CHECK(found + 1 == static_cast<int>(checked.size()));  // every list, plus Simulation::visitMembers
}

TEST_CASE("state coverage: Dog is all state") {
    // A dog is the body and everything the rules keep per body: nothing in it is level data.
    Dog dog{};
    NameCollector names;
    simstate::fields(names, dog);
    CHECK(names.stateNames == names.all);
}

// --- The format ---------------------------------------------------------------------------------------------------

TEST_CASE("state: header, hash and a capture that does not depend on the buffer it reuses") {
    const std::vector<Level> levels = shippedLevels();
    for (const Level& level : levels) {
        CAPTURE(level.id);
        Simulation sim;
        start(sim, level.spec);
        for (const int bits : randomKeys(42u, 200)) tick(sim, bits);

        SimState state;
        state.bytes.assign(5000, 0xAB);  // a reused buffer: nothing of it may survive
        sim.captureState(state);
        REQUIRE(state.bytes.size() > SIM_STATE_HEADER_SIZE);
        CHECK(u32At(state, 0) == SIM_STATE_MAGIC);
        CHECK(u32At(state, 4) == SIM_STATE_FORMAT);
        CHECK(u32At(state, 8) == static_cast<std::uint32_t>(SIM_VERSION));
        CHECK((static_cast<std::uint64_t>(u32At(state, 12)) | (static_cast<std::uint64_t>(u32At(state, 16)) << 32)) == sim.levelHash());
        CHECK(u32At(state, 20) == state.bytes.size() - SIM_STATE_HEADER_SIZE);
        CHECK(sim.stateHash() == fnv1a64(state.bytes.data() + SIM_STATE_HEADER_SIZE, state.bytes.size() - SIM_STATE_HEADER_SIZE));

        SimState again;
        sim.captureState(again);
        CHECK(again.bytes == state.bytes);
        CHECK(sim.levelHash() == Simulation::hashLevel(level.spec));
    }

    // The hash tells levels apart, and a field the sim reads changes it (level_tests.cpp checks every field).
    std::set<std::uint64_t> hashes;
    for (const Level& level : levels) hashes.insert(Simulation::hashLevel(level.spec));
    CHECK(hashes.size() == levels.size());
    LevelSpec nudged = levels[0].spec;
    REQUIRE(!nudged.platforms.empty());
    nudged.platforms[0].size.x += 0.25f;
    CHECK(Simulation::hashLevel(nudged) != Simulation::hashLevel(levels[0].spec));
    nudged = levels[0].spec;
    nudged.camera.followY = !nudged.camera.followY;
    CHECK(Simulation::hashLevel(nudged) != Simulation::hashLevel(levels[0].spec));
}

TEST_CASE("state: a refused restore changes nothing and says why") {
    const std::vector<Level> levels = shippedLevels();
    Simulation source;
    start(source, levels[0].spec);
    for (const int bits : randomKeys(5u, 300)) tick(source, bits);
    SimState state;
    source.captureState(state);

    Simulation target;
    start(target, levels[0].spec);
    for (const int bits : randomKeys(6u, 100)) tick(target, bits);
    SimState before;
    target.captureState(before);

    const auto refused = [&](const SimState& bad, StateLoad expected) {
        CHECK(target.restoreState(bad) == expected);
        SimState after;
        target.captureState(after);
        CHECK(after.bytes == before.bytes);
    };

    SimState bad = state;
    bad.bytes.resize(SIM_STATE_HEADER_SIZE - 1);
    refused(bad, StateLoad::Damaged);
    bad = state;
    bad.bytes.pop_back();
    refused(bad, StateLoad::Damaged);  // the header's length no longer matches
    bad = state;
    bad.bytes.pop_back();
    setU32At(bad, 20, u32At(bad, 20) - 1);
    refused(bad, StateLoad::Damaged);  // consistent header, short body
    bad = state;
    bad.bytes.push_back(0);
    setU32At(bad, 20, u32At(bad, 20) + 1);
    refused(bad, StateLoad::Damaged);  // a byte left over
    bad = state;
    bad.bytes[0] ^= 1;
    refused(bad, StateLoad::Damaged);
    bad = state;
    setU32At(bad, 4, SIM_STATE_FORMAT + 1);
    refused(bad, StateLoad::OtherFormat);
    bad = state;
    setU32At(bad, 8, static_cast<std::uint32_t>(SIM_VERSION + 1));
    refused(bad, StateLoad::OtherVersion);
    bad = state;
    setU32At(bad, SIM_STATE_HEADER_SIZE, 2);  // dogs_: two dogs on a one-dog level
    refused(bad, levels[0].spec.partner ? StateLoad::Ok : StateLoad::Damaged);
    CHECK(target.restoreState(nullptr, 0) == StateLoad::Damaged);

    // Another level: refused by its hash, even if the layout happened to fit.
    Simulation elsewhere;
    start(elsewhere, levels[1].spec);
    SimState other;
    elsewhere.captureState(other);
    refused(other, StateLoad::OtherLevel);

    // A simulation that never loaded a level only takes its own kind.
    Simulation blank;
    CHECK(blank.restoreState(state) == StateLoad::OtherLevel);

    CHECK(target.restoreState(state) == StateLoad::Ok);
    CHECK(target.stateHash() == source.stateHash());
}

TEST_CASE("state: any single corrupted byte is refused without a trace, or restored exactly") {
    // Floats take any bits, so many corruptions are valid states; the point is that nothing in between happens: a
    // refusal leaves the simulation untouched, and an accepted state reads back byte for byte.
    const std::vector<Level> levels = shippedLevels();
    const std::uint8_t values[] = {0x00, 0x01, 0x02, 0x7F, 0x80, 0xFF};
    for (const Level& level : levels) {
        CAPTURE(level.id);
        Simulation source;
        start(source, level.spec);
        for (const int bits : randomKeys(11u, 500)) tick(source, bits);
        SimState original;
        source.captureState(original);

        Simulation target;
        start(target, level.spec);
        REQUIRE(target.restoreState(original) == StateLoad::Ok);
        SimState readBack;
        int accepted = 0;
        int refusedCount = 0;
        for (std::size_t at = 0; at < original.bytes.size(); ++at) {
            for (const std::uint8_t value : values) {
                if (original.bytes[at] == value) continue;
                SimState corrupt = original;
                corrupt.bytes[at] = value;
                const StateLoad result = target.restoreState(corrupt);
                target.captureState(readBack);
                if (result == StateLoad::Ok) {
                    ++accepted;
                    REQUIRE_MESSAGE(at >= SIM_STATE_HEADER_SIZE, "a corrupted header byte " << at << " was accepted");
                    REQUIRE_MESSAGE(readBack.bytes == corrupt.bytes, "byte " << at << " = " << int(value) << " restored inexactly");
                    REQUIRE(target.restoreState(original) == StateLoad::Ok);
                } else {
                    ++refusedCount;
                    REQUIRE_MESSAGE(readBack.bytes == original.bytes, "byte " << at << " = " << int(value) << " was refused after changing the state");
                }
            }
        }
        CHECK(accepted > 0);
        CHECK(refusedCount > 0);
    }
}

TEST_CASE("state: whatever values a restored state holds, the simulation plays on") {
    // Found by tests/native/fuzz/fuzz_state.cpp: a huge animation timer never finished counting down, and a counter at
    // the end of its range overflowed. Every 4 bytes of a state in turn, as each of these numbers; the sanitizer build
    // of this test sees the overflows.
    const std::uint32_t EXTREMES[] = {
        0x7F800000u,  // infinity
        0xFF800000u,  // -infinity
        0x7FC00000u,  // NaN
        0x7149F2CAu,  // 1e30
        0xF149F2CAu,  // -1e30
        0x7FFFFFFFu,  // INT_MAX (and a NaN)
        0x80000000u,  // INT_MIN, and -0
    };
    for (const Level& level : shippedLevels()) {
        CAPTURE(level.id);
        Simulation sim;
        start(sim, level.spec);
        for (int i = 0; i < 40; ++i) {
            sim.handleInput(replay::inputOf(replay::RIGHT));
            sim.update(replay::STEP);
        }
        SimState state;
        sim.captureState(state);
        int accepted = 0;
        std::vector<SimEvent> events;
        for (std::size_t at = SIM_STATE_HEADER_SIZE; at + 4 <= state.bytes.size(); ++at) {
            for (const std::uint32_t value : EXTREMES) {
                SimState changed = state;
                for (std::size_t i = 0; i < 4; ++i) changed.bytes[at + i] = static_cast<std::uint8_t>(value >> (8 * i));
                if (sim.restoreState(changed) != StateLoad::Ok) continue;
                ++accepted;
                for (int i = 0; i < 20; ++i) {  // long enough for a frame of the animation
                    sim.handleInput(replay::inputOf(i < 10 ? replay::RIGHT | replay::JUMP : replay::ABILITY));
                    sim.update(replay::STEP);
                    sim.drainEvents(events);
                }
            }
        }
        CHECK(accepted > 500);
    }
}

TEST_CASE("state: a restored body with a negative size and a huge speed takes no substep") {
    // The other end of the float to int conversion: minimised from a fuzz_state crash (velocity.y and size.y of a dog).
    const std::vector<Level> levels = shippedLevels();
    Simulation sim;
    start(sim, levels[0].spec);
    SimState state;
    sim.captureState(state);
    const auto put = [&](std::size_t at, float value) {
        std::uint8_t* bytes = &state.bytes[SIM_STATE_HEADER_SIZE + 4 + at];  // past the count of dogs: the first body
        REQUIRE(at + 4 <= state.bytes.size() - SIM_STATE_HEADER_SIZE - 4);
        std::uint32_t bits = 0;
        std::memcpy(&bits, &value, sizeof bits);
        for (std::size_t i = 0; i < 4; ++i) bytes[i] = static_cast<std::uint8_t>(bits >> (8 * i));
    };
    put(12, 1e28f);
    put(20, -1.0f);
    REQUIRE(sim.restoreState(state) == StateLoad::Ok);
    REQUIRE(sim.player().velocity.y == 1e28f);
    REQUIRE(sim.player().size.y == -1.0f);
    const float before = sim.player().position.y;
    sim.update(replay::STEP);
    CHECK(sim.player().position.y == before);
}

TEST_CASE("state: restoring drops the events not yet drained") {
    const std::vector<Level> levels = shippedLevels();
    Simulation sim;
    start(sim, levels[0].spec);
    SimState state;
    sim.captureState(state);
    for (int i = 0; i < 30; ++i) {
        sim.handleInput(replay::inputOf(replay::RIGHT | (i < 3 ? replay::JUMP : 0)));
        sim.update(replay::STEP);  // not drained
    }
    REQUIRE(sim.restoreState(state) == StateLoad::Ok);
    std::vector<SimEvent> events;
    sim.drainEvents(events);
    CHECK(events.empty());
}

// --- Restore and run on -----------------------------------------------------------------------------------------

TEST_CASE("state: a restored simulation runs on exactly like the one it was captured from") {
    // Compared on three things each tick: stateHash(), but also observe() and the events, which do not come from the
    // field list. A state field wrongly listed as not state is invisible to stateHash() (it leaves the hash with the
    // capture), so only an oracle written independently of StateFields.hpp can see it. The targets hold unrelated values
    // in every field before the restore: a fresh load, and one simulation that keeps being restored from one point of
    // the run to another (after wearing it on another level and on this one with other keys).
    const std::vector<Level> levels = shippedLevels();
    const int TICKS = 1500;
    const int EVERY = 25;    // a capture every EVERY ticks
    const int FOLLOW = 240;  // ticks compared after each restore (to the end of the run from a few of them)
    for (std::size_t l = 0; l < levels.size(); ++l) {
        const Level& level = levels[l];
        const Level& other = levels[(l + 1) % levels.size()];
        for (const std::uint32_t seed : {1u, 2024u}) {
            CAPTURE(level.id);
            CAPTURE(seed);
            const std::vector<int> keys = randomKeys(seed, TICKS);

            // The reference run, measured after every tick, with a state every EVERY ticks.
            Simulation original;
            start(original, level.spec);
            std::vector<std::uint64_t> hashes{original.stateHash()};
            std::vector<std::uint64_t> observed{observe(original)};
            std::vector<std::uint64_t> events{0};
            std::vector<SimState> states;
            for (int t = 0; t < TICKS; ++t) {
                if (t % EVERY == 0) {
                    states.emplace_back();
                    original.captureState(states.back());
                }
                events.push_back(tickObserved(original, keys[static_cast<std::size_t>(t)]));
                hashes.push_back(original.stateHash());
                observed.push_back(observe(original));
            }

            Simulation worn;
            wear(worn, other.spec, level.spec, seed * 31u);
            for (std::size_t c = 0; c < states.size(); ++c) {
                const int k = static_cast<int>(c) * EVERY;
                const int until = (c == 0 || c == states.size() / 2) ? TICKS : std::min(TICKS, k + FOLLOW);
                for (const std::string into : {"itself", "a fresh simulation", "a worn simulation"}) {
                    CAPTURE(k);
                    CAPTURE(into);
                    Simulation fresh;
                    Simulation* target = into == "itself" ? &original : into == "a worn simulation" ? &worn : &fresh;
                    if (target == &fresh) start(fresh, level.spec);
                    REQUIRE(target->restoreState(states[c]) == StateLoad::Ok);
                    REQUIRE(target->stateHash() == hashes[static_cast<std::size_t>(k)]);
                    REQUIRE(observe(*target) == observed[static_cast<std::size_t>(k)]);
                    SimState readBack;
                    target->captureState(readBack);
                    REQUIRE(readBack.bytes == states[c].bytes);
                    for (int t = k; t < until; ++t) {
                        const std::size_t after = static_cast<std::size_t>(t) + 1;
                        const std::uint64_t tickEvents = tickObserved(*target, keys[static_cast<std::size_t>(t)]);
                        if (tickEvents != events[after] || observe(*target) != observed[after] || target->stateHash() != hashes[after]) {
                            FAIL("restored at tick " << k << " into " << into << ", diverges at tick " << after << " ("
                                 << (tickEvents != events[after] ? "events" : observe(*target) != observed[after] ? "observed state" : "stateHash") << ")");
                        }
                    }
                }
            }
        }
    }
}

TEST_CASE("state: a scripted scene restored at every tick, into a fresh simulation and into the one that finished") {
    // What random keys rarely reach: a lift that passes down through a standing dog (it ghosts the lift for that dog),
    // a checkpoint, a dialogue box and a goal. Restoring before the goal into the simulation that already reached it
    // must reach it again, so a goal or dialogue flag left out of the state would show.
    LevelSpec level;
    level.spawn = Vec2{0.0f, 0.6f};
    level.platforms = {Platform{{0.0f, 0.0f}, {40.0f, 0.2f}}};
    Platform lift{{0.0f, 2.0f}, {2.0f, 0.2f}};
    lift.patrol = PlatformPatrol{{0.0f, 2.0f}, {0.0f, -1.0f}, 2.0f};
    level.platforms.push_back(lift);
    level.checkpoints = {Platform{{2.0f, 0.6f}, {0.4f, 1.0f}}};
    level.dialogue = {Platform{{3.5f, 0.6f}, {0.4f, 1.0f}}};
    level.goals = {Platform{{6.0f, 0.6f}, {0.5f, 1.0f}}};
    std::vector<int> keys(100, 0);
    keys.resize(320, replay::RIGHT);

    Simulation original;
    start(original, level);
    std::vector<std::uint64_t> hashes{original.stateHash()};
    std::vector<std::uint64_t> observed{observe(original)};
    std::vector<std::uint64_t> events{0};
    std::vector<SimState> states(keys.size());
    bool ghosted = false;
    std::vector<SimEvent> seen;
    for (std::size_t t = 0; t < keys.size(); ++t) {
        original.captureState(states[t]);
        original.handleInput(replay::inputOf(keys[t]));
        original.update(replay::STEP);
        std::vector<SimEvent> tickEvents;
        original.drainEvents(tickEvents);
        Observer o;
        for (const SimEvent& event : tickEvents) {
            o(static_cast<int>(event.type));
            o(event.index);
            o(event.position);
            o(event.velocity);
            seen.push_back(event);
        }
        events.push_back(o.hash);
        hashes.push_back(original.stateHash());
        observed.push_back(observe(original));
        ghosted = ghosted || original.dogs()[0].moverGhost[1];
    }
    // The scene does what it is for.
    const auto happened = [&seen](SimEventType type) {
        return std::any_of(seen.begin(), seen.end(), [type](const SimEvent& event) { return event.type == type; });
    };
    REQUIRE(ghosted);
    REQUIRE(happened(SimEventType::CheckpointReached));
    REQUIRE(happened(SimEventType::DialogueTriggered));
    REQUIRE(happened(SimEventType::GoalReached));
    REQUIRE(original.completed());

    for (std::size_t k = 0; k < keys.size(); ++k) {
        for (const std::string into : {"the finished simulation", "a fresh simulation"}) {
            CAPTURE(k);
            CAPTURE(into);
            Simulation fresh;
            start(fresh, level);
            Simulation& target = into == "a fresh simulation" ? fresh : original;
            REQUIRE(target.restoreState(states[k]) == StateLoad::Ok);
            REQUIRE(observe(target) == observed[k]);
            for (std::size_t t = k; t < keys.size(); ++t) {
                const std::uint64_t tickEvents = tickObserved(target, keys[t]);
                if (tickEvents != events[t + 1] || observe(target) != observed[t + 1] || target.stateHash() != hashes[t + 1]) {
                    FAIL("restored at tick " << k << " into " << into << ", diverges at tick " << t + 1);
                }
            }
        }
    }
}

TEST_CASE("state: a golden run restored part way completes on the same tick with the same counts") {
    // Into a fresh simulation, and into the one that already completed the level (its goal flags must come back).
    const std::vector<Level> levels = shippedLevels();
    for (const Level& level : levels) {
        CAPTURE(level.id);
        const replay::Decoded decoded = replay::decode([&] {
            std::istringstream lines(readFile(fs::path("tests/replays") / (level.id + ".replay")));
            std::string code;
            for (std::string line; std::getline(lines, line);) {
                if (!line.empty() && line[0] != '#') code += line;
            }
            return code;
        }());
        REQUIRE(decoded.ok);
        std::vector<int> keys;
        for (const replay::Run& run : decoded.replay.runs) keys.insert(keys.end(), static_cast<std::size_t>(run.length), run.bits);

        Simulation original;
        start(original, level.spec);
        std::vector<std::uint64_t> hashes{original.stateHash()};
        std::vector<SimState> states;
        int completedAt = -1;
        for (std::size_t t = 0; t < keys.size() && completedAt < 0; ++t) {
            if (t % 250 == 0) {
                states.emplace_back();
                original.captureState(states.back());
            }
            if (tick(original, keys[t])) completedAt = static_cast<int>(t) + 1;
            hashes.push_back(original.stateHash());
        }
        REQUIRE(completedAt == static_cast<int>(keys.size()));
        const MissionResults expected = original.results();

        for (std::size_t c = 0; c < states.size(); ++c) {
            for (const bool intoFinished : {false, true}) {
                const std::size_t k = c * 250;
                CAPTURE(k);
                CAPTURE(intoFinished);
                Simulation fresh;
                start(fresh, level.spec);
                Simulation& resumed = intoFinished ? original : fresh;
                REQUIRE(resumed.restoreState(states[c]) == StateLoad::Ok);
                int resumedAt = -1;
                for (std::size_t t = k; t < keys.size() && resumedAt < 0; ++t) {
                    if (tick(resumed, keys[t])) resumedAt = static_cast<int>(t) + 1;
                    REQUIRE(resumed.stateHash() == hashes[t + 1]);
                }
                CHECK(resumedAt == completedAt);
                CHECK(resumed.results().ticks == expected.ticks);
                CHECK(resumed.results().respawns == expected.respawns);
                CHECK(resumed.results().collected == expected.collected);
            }
        }
    }
}

// --- Golden hash traces ------------------------------------------------------------------------------------------

TEST_CASE("golden state-hash traces: the native build reproduces tests/replays/<id>.trace") {
    for (const Level& level : shippedLevels()) {
        CAPTURE(level.id);
        const fs::path path = fs::path("tests/replays") / (level.id + ".trace");
        REQUIRE_MESSAGE(fs::exists(path), "no " << path.string() << " (npm run record:replays)");
        std::vector<statetrace::Point> expected;
        REQUIRE_MESSAGE(statetrace::parse(readFile(path), expected), path.string() << " does not parse");

        std::istringstream lines(readFile(fs::path("tests/replays") / (level.id + ".replay")));
        std::string code;
        for (std::string line; std::getline(lines, line);) {
            if (!line.empty() && line[0] != '#') code += line;
        }
        const replay::Decoded decoded = replay::decode(code);
        REQUIRE(decoded.ok);
        replay::PlayResult result;
        const std::vector<statetrace::Point> actual = statetrace::record(level.spec, decoded.replay, &result);
        REQUIRE(result.completed);
        REQUIRE(expected.size() == actual.size());
        CHECK(actual.front().tick == 0);
        CHECK(actual.back().tick == replay::ticksOf(decoded.replay));
        for (std::size_t i = 0; i < actual.size(); ++i) {
            REQUIRE_MESSAGE(actual[i] == expected[i], level.id << " leaves its trace at tick " << actual[i].tick << " (" << replay::hashHex(actual[i].hash)
                                                              << ", the file says " << expected[i].tick << " " << replay::hashHex(expected[i].hash)
                                                              << "). A behaviour change? Else, after an intended state layout change: npm run record:replays");
        }
    }
}
