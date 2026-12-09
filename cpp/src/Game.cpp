#include "Game.hpp"
#include <algorithm>

using emscripten::val;

namespace {

// The level arrives normalized (`normalizeLevelData` in src/lib/levelData.ts, reading the schema in levelSchema.ts):
// every entry is complete, every number finite, and an optional field is absent rather than invalid. So nothing here
// checks types again or skips entries; it only copies, and indices (terminal -> hazard) match the TypeScript side.

bool has(const val& object, const char* key) {
    return object.hasOwnProperty(key);
}

Vec2 vec2(const val& object) {
    return { object["x"].as<float>(), object["y"].as<float>() };
}

// `level[key]`, an array, read entry by entry; absent: empty.
template <typename T, typename Read>
std::vector<T> readList(const val& level, const char* key, Read read) {
    std::vector<T> out;
    if (!has(level, key)) return out;
    const val list = level[key];
    const unsigned length = list["length"].as<unsigned>();
    out.reserve(length);
    for (unsigned i = 0; i < length; ++i) out.push_back(read(list[i]));
    return out;
}

// `{ position, size }`: a goal or checkpoint box.
Platform readBox(const val& entry) {
    Platform box{};
    box.position = vec2(entry["position"]);
    box.size = vec2(entry["size"]);
    return box;
}

// `{ position, size, oneWay?: true, patrol?: { x0, y0, x1, y1, speed } }`.
Platform readPlatform(const val& entry) {
    Platform platform = readBox(entry);
    platform.oneWay = has(entry, "oneWay") && entry["oneWay"].isTrue();
    if (has(entry, "patrol")) {
        const val patrol = entry["patrol"];
        platform.patrol = PlatformPatrol{
            { patrol["x0"].as<float>(), patrol["y0"].as<float>() },
            { patrol["x1"].as<float>(), patrol["y1"].as<float>() },
            patrol["speed"].as<float>(),
        };
    }
    return platform;
}

// `{ position, size, velocity }`.
Launcher readLauncher(const val& entry) {
    const Platform box = readBox(entry);
    return { box.position, box.size, vec2(entry["velocity"]) };
}

// `{ position, size, patrol?: { x0, x1, speed } }`; without a patrol the hazard is static.
Hazard readHazard(const val& entry) {
    const Platform box = readBox(entry);
    Hazard hazard{};
    hazard.position = box.position;
    hazard.size = box.size;
    hazard.x0 = hazard.x1 = hazard.position.x;
    if (has(entry, "patrol")) {
        const val patrol = entry["patrol"];
        hazard.x0 = patrol["x0"].as<float>();
        hazard.x1 = patrol["x1"].as<float>();
        hazard.speed = patrol["speed"].as<float>();
    }
    return hazard;
}

// `{ position, size, disablesHazard }` (a non-negative integer).
Terminal readTerminal(const val& entry) {
    const Platform box = readBox(entry);
    Terminal terminal{};
    terminal.position = box.position;
    terminal.size = box.size;
    terminal.targetHazard = entry["disablesHazard"].as<int>();
    return terminal;
}

std::string readString(const val& object, const char* key, const char* fallback) {
    return has(object, key) ? object[key].as<std::string>() : fallback;
}

// Shown until the first level JSON loads.
LevelSpec defaultLevel() {
    LevelSpec level;
    level.spawn = Vec2{0.0f, -1.5f};
    level.platforms = {
        { {-12.25f, -2.0f}, {110.0f, 0.2f} },
        { {0.0f, -0.8f}, {2.0f, 0.2f} },
        { {2.0f, -0.6f}, {1.0f, 0.2f} },
        { {4.0f, -0.4f}, {1.0f, 0.2f} },
        { {6.0f, -0.2f}, {1.5f, 0.2f} },
        { {8.0f, 0.2f}, {1.0f, 0.2f} },
        { {10.0f, 0.6f}, {1.0f, 0.2f} },
    };
    return level;
}

} // namespace


Game::Game() {
    sim.loadLevel(defaultLevel());
}

void Game::setSoundCallback(SoundCallback callback) {
    soundCallback = callback;
}

void Game::setLevelCompleteCallback(LevelCompleteCallback callback) {
    levelCompleteCallback = callback;
}

void Game::setCheckpointCallback(CheckpointCallback callback) {
    checkpointCallback = callback;
}

bool Game::restoreCheckpoint(int index) {
    const bool restored = sim.restoreCheckpoint(index);
    dispatchEvents();
    return restored;
}

void Game::playSound(const std::string& soundName) {
    if (!soundCallback.isNull()) {
        soundCallback(soundName);
    }
}

void Game::loadLevel(const LevelValue& level) {
    if (level.isNull() || level.isUndefined()) return;

    LevelSpec spec;
    if (has(level, "spawn")) spec.spawn = vec2(level["spawn"]);
    spec.platforms = readList<Platform>(level, "platforms", readPlatform);
    spec.goals = readList<Platform>(level, "goals", readBox);
    spec.checkpoints = readList<Platform>(level, "checkpoints", readBox);
    spec.hazards = readList<Hazard>(level, "hazards", readHazard);
    spec.terminals = readList<Terminal>(level, "terminals", readTerminal);
    spec.launchers = readList<Launcher>(level, "launchers", readLauncher);
    if (has(level, "payload")) {
        const Platform box = readBox(level["payload"]);
        Payload payload{};
        payload.position = box.position;
        payload.size = box.size;
        spec.payload = payload;
    }
    if (has(level, "bounds")) {
        const val bounds = level["bounds"];
        spec.bounds = LevelBounds{ vec2(bounds["min"]), vec2(bounds["max"]) };
    }
    // Absent: the simulation derives the kill plane from the bounds or the platforms.
    if (has(level, "killY")) spec.killY = level["killY"].as<float>();
    // Absent: the camera follows X only.
    if (has(level, "camera")) {
        const val camera = level["camera"];
        if (has(camera, "followY")) spec.camera.followY = camera["followY"].as<bool>();
        if (has(camera, "verticalDeadzone")) spec.camera.verticalDeadzone = camera["verticalDeadzone"].as<float>();
        if (has(camera, "lookAheadY")) spec.camera.lookAheadY = camera["lookAheadY"].as<float>();
    }

    levelName = readString(level, "name", "untitled-level");
    levelDescription = readString(level, "description", "");
    sim.loadLevel(spec);
    // Nothing from the previous level carries over: undelivered events (a callback that loads a level mid-dispatch
    // stops the rest of that dispatch), its particles, and the key edges (a key held through the load is not a press).
    sim.drainEvents(pendingEvents);
    pendingEvents.clear();
    particleSystem.clear();
    sim.resyncInput();
}

void Game::handleInput(const InputState& input) {
    sim.handleInput(input);
    dispatchEvents();
}

void Game::update(float deltaTime) {
    const float dt = std::min(deltaTime, Simulation::MAX_STEP);
    if (!(dt > 0.0f)) return;
    // Age existing particles before this tick's events spawn new ones.
    particleSystem.update(dt);
    sim.update(dt);
    dispatchEvents();
}

void Game::switchCharacter() {
    sim.switchCharacter();
    dispatchEvents();
}

void Game::dispatchEvents() {
    sim.drainEvents(pendingEvents);
    const Vec2 playerSize = sim.player().size;
    // Index loop over copies: a JS callback that re-enters the game would drain into pendingEvents again.
    for (std::size_t i = 0; i < pendingEvents.size(); ++i) {
        const SimEvent event = pendingEvents[i];
        particleSystem.onEvent(event, playerSize);
        switch (event.type) {
            case SimEventType::Jumped:
            case SimEventType::Launched: playSound("jump"); break;
            case SimEventType::Landed: playSound("land"); break;
            case SimEventType::PoundStarted: playSound("ground_pound"); break;
            case SimEventType::HoverStarted: playSound("hover"); break;
            case SimEventType::CharacterSwitched: playSound("switch"); break;
            case SimEventType::GoalReached:
                if (!levelCompleteCallback.isNull()) levelCompleteCallback();
                break;
            case SimEventType::CheckpointReached:
                if (!checkpointCallback.isNull()) checkpointCallback(event.index);
                break;
            case SimEventType::PoundImpact:
            case SimEventType::HoverTick:
            case SimEventType::Running:
            case SimEventType::Respawned:
            case SimEventType::PayloadPickedUp:
            case SimEventType::TerminalUsed:
                break;
        }
    }
}


std::string Game::getLevelName() const { return levelName; }

std::string Game::getLevelDescription() const { return levelDescription; }

int Game::captureFrame() {
    using namespace FrameLayout;
    const std::vector<Hazard>& hazards = sim.hazards();
    const std::optional<Payload>& payload = sim.payload();
    const std::vector<Terminal>& terminals = sim.terminals();
    const std::vector<Mover>& movers = sim.movers();
    const std::vector<Platform>& platforms = sim.platforms();
    const std::vector<Particle>& particles = particleSystem.getParticles();
    const PlayerBody& player = sim.player();
    const AnimationState& animation = sim.animation();
    const size_t payloadCount = payload ? 1 : 0;
    const size_t length = HEADER_SIZE
        + (hazards.size() + payloadCount + terminals.size()) * ENTITY_STRIDE
        + movers.size() * MOVER_STRIDE
        + particles.size() * PARTICLE_STRIDE;
    frameBuffer.resize(length);
    float* out = frameBuffer.data();
    std::fill(out, out + HEADER_SIZE, 0.0f);  // reserved slots stay 0

    out[PLAYER_X] = player.position.x;
    out[PLAYER_Y] = player.position.y;
    out[PLAYER_W] = player.size.x;
    out[PLAYER_H] = player.size.y;
    out[CAMERA_X] = sim.camera().x;
    out[CAMERA_Y] = sim.camera().y;
    out[ANIM_STATE] = static_cast<float>(static_cast<int>(animation.currentState));
    out[ANIM_FRAME] = static_cast<float>(animation.currentFrame);
    out[FACING_LEFT] = animation.facingLeft ? 1.0f : 0.0f;
    out[CHARACTER] = static_cast<float>(static_cast<int>(sim.character()));
    out[ABILITY_STATE] = static_cast<float>(static_cast<int>(sim.abilityState()));
    out[ABILITY_COOLDOWN] = sim.abilityCooldownPercent();
    out[PARTICLE_COUNT] = static_cast<float>(particles.size());
    out[HAZARD_COUNT] = static_cast<float>(hazards.size());
    out[PAYLOAD_COUNT] = static_cast<float>(payloadCount);
    out[TERMINAL_COUNT] = static_cast<float>(terminals.size());
    out[MOVER_COUNT] = static_cast<float>(movers.size());

    // Platforms and goals are not in the snapshot: they cannot change after loadLevel, and the renderer draws the
    // arrays src/game/loop.ts kept from the level it passed in. Movers are the exception: their current centre is in
    // the movers block, keyed by platform index, and the loop writes it into that array.
    float* cursor = out + HEADER_SIZE;
    const auto writeEntity = [&cursor](const Vec2& position, const Vec2& size, bool flag) {
        cursor[0] = position.x;
        cursor[1] = position.y;
        cursor[2] = size.x;
        cursor[3] = size.y;
        cursor[4] = flag ? 1.0f : 0.0f;
        cursor += ENTITY_STRIDE;
    };
    for (const Hazard& h : hazards) writeEntity(h.position, h.size, h.enabled);
    if (payload) writeEntity(payload->position, payload->size, payload->carried);
    for (const Terminal& t : terminals) writeEntity(t.position, t.size, t.used);
    for (const Mover& m : movers) {
        const Vec2& position = platforms[static_cast<size_t>(m.platform)].position;
        cursor[0] = static_cast<float>(m.platform);
        cursor[1] = position.x;
        cursor[2] = position.y;
        cursor += MOVER_STRIDE;
    }
    for (const Particle& p : particles) {
        cursor[0] = p.position.x;
        cursor[1] = p.position.y;
        cursor[2] = p.size;
        cursor[3] = p.maxLife > 0.0f ? p.life / p.maxLife : 0.0f;
        cursor += PARTICLE_STRIDE;
    }
    return static_cast<int>(length);
}

uintptr_t Game::framePtr() const {
    return reinterpret_cast<uintptr_t>(frameBuffer.data());
}
