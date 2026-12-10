#ifndef NATIVE_LEVEL_READER_HPP
#define NATIVE_LEVEL_READER_HPP

// Reads a normalized level (the text of tests/replays/levels/<id>.json) into a LevelSpec. This mirrors, field for field,
// the loader in cpp/src/Game.cpp (which reads the same object as an emscripten::val): the same fields, the same
// defaults, and the same rule that nothing is checked again because the TypeScript normalizer already did. The golden
// replays are played through both (here, and through the real WASM in tests/unit/goldenReplays.test.ts), so a
// difference between the two readers fails one of them. Change them together.

#include <string>
#include <vector>

#include "json.hpp"
#include "sim/Simulation.hpp"

namespace levelreader {

inline Vec2 vec2(const Json& object) { return {object["x"].asFloat(), object["y"].asFloat()}; }

// `level[key]`, an array, read entry by entry; absent: empty.
template <typename T, typename Read>
std::vector<T> readList(const Json& level, const char* key, Read read) {
    std::vector<T> out;
    if (!level.has(key)) return out;
    const Json& list = level[key];
    out.reserve(list.size());
    for (std::size_t i = 0; i < list.size(); ++i) out.push_back(read(list.at(i)));
    return out;
}

inline Platform readBox(const Json& entry) {
    Platform box{};
    box.position = vec2(entry["position"]);
    box.size = vec2(entry["size"]);
    return box;
}

inline bool flag(const Json& entry, const char* key) { return entry.has(key) && entry[key].isTrue(); }

inline std::string readString(const Json& object, const char* key, const char* fallback) {
    return object.has(key) ? object[key].asString() : std::string(fallback);
}

inline Platform readPlatform(const Json& entry) {
    Platform platform = readBox(entry);
    platform.oneWay = flag(entry, "oneWay");
    platform.breakable = flag(entry, "breakable");
    if (entry.has("patrol")) {
        const Json& patrol = entry["patrol"];
        platform.patrol = PlatformPatrol{
            {patrol["x0"].asFloat(), patrol["y0"].asFloat()},
            {patrol["x1"].asFloat(), patrol["y1"].asFloat()},
            patrol["speed"].asFloat(),
        };
    }
    return platform;
}

inline Launcher readLauncher(const Json& entry) {
    const Platform box = readBox(entry);
    return {box.position, box.size, vec2(entry["velocity"])};
}

inline Hazard readHazard(const Json& entry) {
    const Platform box = readBox(entry);
    Hazard hazard{};
    hazard.id = readString(entry, "id", "");
    hazard.position = box.position;
    hazard.size = box.size;
    hazard.x0 = hazard.x1 = hazard.position.x;
    if (entry.has("patrol")) {
        const Json& patrol = entry["patrol"];
        hazard.x0 = patrol["x0"].asFloat();
        hazard.x1 = patrol["x1"].asFloat();
        hazard.speed = patrol["speed"].asFloat();
    }
    return hazard;
}

inline Terminal readTerminal(const Json& entry) {
    const Platform box = readBox(entry);
    Terminal terminal{};
    terminal.position = box.position;
    terminal.size = box.size;
    terminal.target = readString(entry, "target", "");
    return terminal;
}

inline Door readDoor(const Json& entry) {
    const Platform box = readBox(entry);
    return Door{entry["id"].asString(), box.position, box.size, false};
}

inline Crate readCrate(const Json& entry) {
    const Platform box = readBox(entry);
    return Crate{box.position, box.size};
}

inline Plate readPlate(const Json& entry) {
    const Platform box = readBox(entry);
    return Plate{box.position, box.size, entry["target"].asString(), flag(entry, "latch"), false};
}

inline Cat readCat(const Json& entry) {
    const Platform box = readBox(entry);
    Cat cat{};
    cat.position = box.position;
    cat.size = box.size;
    cat.x0 = cat.x1 = cat.position.x;
    if (entry.has("patrol")) {
        const Json& patrol = entry["patrol"];
        cat.x0 = patrol["x0"].asFloat();
        cat.x1 = patrol["x1"].asFloat();
        cat.speed = patrol["speed"].asFloat();
    }
    cat.direction = flag(entry, "faceLeft") ? -1.0f : 1.0f;
    return cat;
}

inline Collectible readCollectible(const Json& entry) {
    const Platform box = readBox(entry);
    return Collectible{box.position, box.size, false};
}

inline LevelSpec readLevelSpec(const Json& level) {
    LevelSpec spec;
    if (level.has("spawn")) spec.spawn = vec2(level["spawn"]);
    spec.platforms = readList<Platform>(level, "platforms", readPlatform);
    spec.goals = readList<Platform>(level, "goals", readBox);
    spec.checkpoints = readList<Platform>(level, "checkpoints", readBox);
    spec.hazards = readList<Hazard>(level, "hazards", readHazard);
    spec.terminals = readList<Terminal>(level, "terminals", readTerminal);
    spec.launchers = readList<Launcher>(level, "launchers", readLauncher);
    spec.doors = readList<Door>(level, "doors", readDoor);
    spec.crates = readList<Crate>(level, "crates", readCrate);
    spec.plates = readList<Plate>(level, "plates", readPlate);
    spec.cats = readList<Cat>(level, "cats", readCat);
    spec.collectibles = readList<Collectible>(level, "collectibles", readCollectible);
    spec.dialogue = readList<Platform>(level, "dialogue", readBox);
    if (level.has("partner")) spec.partner = vec2(level["partner"]);
    if (level.has("payload")) {
        const Platform box = readBox(level["payload"]);
        Payload payload{};
        payload.position = box.position;
        payload.size = box.size;
        spec.payload = payload;
    }
    if (level.has("bounds")) {
        const Json& bounds = level["bounds"];
        spec.bounds = LevelBounds{vec2(bounds["min"]), vec2(bounds["max"])};
    }
    if (level.has("killY")) spec.killY = level["killY"].asFloat();
    if (level.has("camera")) {
        const Json& camera = level["camera"];
        if (camera.has("followY")) spec.camera.followY = camera["followY"].asBool();
        if (camera.has("verticalDeadzone")) spec.camera.verticalDeadzone = camera["verticalDeadzone"].asFloat();
        if (camera.has("lookAheadY")) spec.camera.lookAheadY = camera["lookAheadY"].asFloat();
    }
    return spec;
}

}  // namespace levelreader

#endif  // NATIVE_LEVEL_READER_HPP
