// Native tests for the world verbs (breakables and crates, plates and doors, space cats, the two-dog tag team,
// collectibles, dialogue and mission counters). Built with sim_tests.cpp by scripts/test-sim.sh; same driving rule:
// handleInput(keys), then update(1/60).

#include <doctest/doctest.h>

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "sim/Simulation.hpp"

namespace {

constexpr float DT = 1.0f / 60.0f;

constexpr InputState IDLE{false, false, false, false, false};
constexpr InputState LEFT{true, false, false, false, false};
constexpr InputState RIGHT{false, true, false, false, false};
constexpr InputState JUMP{false, false, true, false, false};
constexpr InputState ABILITY{false, false, false, true, false};

using Events = std::vector<SimEvent>;

int count(const Events& events, SimEventType type) {
    return static_cast<int>(std::count_if(events.begin(), events.end(), [type](const SimEvent& e) { return e.type == type; }));
}

bool has(const Events& events, SimEventType type) { return count(events, type) > 0; }

const SimEvent* find(const Events& events, SimEventType type) {
    const auto it = std::find_if(events.begin(), events.end(), [type](const SimEvent& e) { return e.type == type; });
    return it == events.end() ? nullptr : &*it;
}

Events tick(Simulation& sim, const InputState& input = IDLE) {
    sim.handleInput(input);
    sim.update(DT);
    Events events;
    sim.drainEvents(events);
    return events;
}

// Ticks `n` times; all their events.
Events run(Simulation& sim, int n, const InputState& input = IDLE) {
    Events all;
    for (int i = 0; i < n; ++i) {
        const Events events = tick(sim, input);
        all.insert(all.end(), events.begin(), events.end());
    }
    return all;
}

Platform box(float x, float y, float w, float h) { return {{x, y}, {w, h}}; }

Platform breakable(float x, float y, float w, float h) {
    Platform platform = box(x, y, w, h);
    platform.breakable = true;
    return platform;
}

float feet(const PlayerBody& body) { return body.position.y - body.size.y * 0.5f; }

// A 40-wide floor, 0.2 thick, top at y = 0.1.
LevelSpec floorLevel(Vec2 spawn = {0.0f, 0.6f}) {
    LevelSpec level;
    level.spawn = spawn;
    level.platforms = {box(0.0f, 0.0f, 40.0f, 0.2f)};
    return level;
}

Simulation load(const LevelSpec& level) {
    Simulation sim;
    sim.loadLevel(level);
    return sim;
}

void settle(Simulation& sim) {
    for (int i = 0; i < 240 && !sim.player().grounded; ++i) tick(sim);
    REQUIRE(sim.player().grounded);
}

// Jump, press the ability on the way down (a ground pound for Bolts), and run until the dog stands again. All the
// events from the press on.
Events poundDown(Simulation& sim) {
    tick(sim, JUMP);
    for (int i = 0; i < 120 && sim.player().velocity.y >= 0.0f; ++i) tick(sim);
    REQUIRE(sim.player().velocity.y < 0.0f);
    Events all = tick(sim, ABILITY);
    REQUIRE(sim.abilityState() == AbilityState::Active);
    for (int i = 0; i < 240 && !sim.player().grounded; ++i) {
        const Events events = tick(sim);
        all.insert(all.end(), events.begin(), events.end());
    }
    REQUIRE(sim.player().grounded);
    return all;
}

Door door(std::string id, float x, float y, float w, float h) { return Door{std::move(id), {x, y}, {w, h}, false}; }

// A plate lying on floorLevel's floor (top 0.1).
Plate plate(float x, std::string target, bool latch = false) {
    return Plate{{x, 0.15f}, {1.0f, 0.1f}, std::move(target), latch, false};
}

// A 0.6 x 0.5 cat standing on floorLevel's floor, facing `direction`.
Cat cat(float x, float x0, float x1, float speed, float direction) {
    Cat c{};
    c.position = {x, 0.35f};
    c.size = {0.6f, 0.5f};
    c.x0 = x0;
    c.x1 = x1;
    c.speed = speed;
    c.direction = direction;
    return c;
}

} // namespace

// --- Breakables and crates ---------------------------------------------------------------------------------------

TEST_CASE("a ground pound breaks a breakable platform and carries on to the floor below") {
    LevelSpec level = floorLevel({0.0f, 2.6f});
    level.platforms.push_back(breakable(0.0f, 2.0f, 4.0f, 0.2f));  // index 1, top 2.1
    Simulation sim = load(level);
    settle(sim);
    REQUIRE(sim.groundPlatform() == 1);

    const Events events = poundDown(sim);
    const SimEvent* broke = find(events, SimEventType::Broke);
    REQUIRE(broke != nullptr);
    CHECK(broke->index == 1);
    CHECK(sim.disabledPlatforms()[1]);
    CHECK(sim.groundPlatform() == 0);
    CHECK(feet(sim.player()) == doctest::Approx(0.1f));
    CHECK(count(events, SimEventType::PoundImpact) == 1);  // on the floor, not on the shelf

    // Gone for good: a full jump does not bump into it.
    float highest = sim.player().position.y;
    for (int i = 0; i < 90; ++i) {
        tick(sim, JUMP);
        highest = std::max(highest, sim.player().position.y);
    }
    CHECK(highest > 1.3f);
}

TEST_CASE("only a pound breaks: landing, walking, Volts' hover and a pound onto a solid platform leave it whole") {
    LevelSpec level = floorLevel({0.0f, 2.6f});
    level.platforms.push_back(breakable(0.0f, 2.0f, 4.0f, 0.2f));
    level.platforms.push_back(box(8.0f, 2.0f, 4.0f, 0.2f));

    SUBCASE("Bolts jumps and lands") {
        Simulation sim = load(level);
        settle(sim);
        tick(sim, JUMP);
        CHECK_FALSE(has(run(sim, 90, RIGHT), SimEventType::Broke));
        CHECK_FALSE(sim.disabledPlatforms()[1]);
    }
    SUBCASE("Volts hovers down onto it") {
        Simulation sim = load(level);
        sim.switchCharacter();
        settle(sim);
        const Events events = poundDown(sim);  // the ability is a hover for Volts
        CHECK(has(events, SimEventType::HoverStarted));
        CHECK_FALSE(has(events, SimEventType::Broke));
        CHECK(sim.groundPlatform() == 1);
    }
    SUBCASE("Bolts pounds onto an ordinary platform") {
        LevelSpec other = level;
        other.spawn = Vec2{8.0f, 2.6f};
        Simulation sim = load(other);
        settle(sim);
        const Events events = poundDown(sim);
        CHECK(has(events, SimEventType::PoundImpact));
        CHECK(sim.groundPlatform() == 2);
    }
}

TEST_CASE("one pound goes through a stack of breakables") {
    LevelSpec level = floorLevel({0.0f, 2.6f});
    level.platforms.push_back(breakable(0.0f, 2.0f, 4.0f, 0.2f));
    level.platforms.push_back(breakable(0.0f, 1.0f, 4.0f, 0.2f));
    Simulation sim = load(level);
    settle(sim);
    const Events events = poundDown(sim);
    CHECK(count(events, SimEventType::Broke) == 2);
    CHECK(sim.groundPlatform() == 0);
}

TEST_CASE("a crate falls, rests on the floor and holds a dog up") {
    LevelSpec level = floorLevel({3.0f, 3.0f});
    level.crates = {Crate{{3.0f, 2.0f}, {0.8f, 0.8f}}};
    Simulation sim = load(level);
    REQUIRE(sim.crates().size() == 1);
    const std::size_t crate = static_cast<std::size_t>(sim.crates()[0].platform);
    CHECK(crate == sim.levelPlatformCount());
    run(sim, 180);
    const Platform& body = sim.platforms()[crate];
    CHECK(body.position.y - body.size.y * 0.5f == doctest::Approx(0.1f));
    CHECK(sim.player().grounded);
    CHECK(static_cast<std::size_t>(sim.groundPlatform()) == crate);
    CHECK(feet(sim.player()) == doctest::Approx(0.9f));

    // Solid from the side as well: walking left off it and back into it stops at its face.
    run(sim, 60, LEFT);
    run(sim, 120, RIGHT);
    CHECK(sim.player().position.x == doctest::Approx(3.0f - 0.4f - 0.25f));
}

TEST_CASE("a pound breaks a crate") {
    LevelSpec level = floorLevel({3.0f, 1.6f});
    level.crates = {Crate{{3.0f, 0.5f}, {0.8f, 0.8f}}};
    Simulation sim = load(level);
    settle(sim);
    const Events events = poundDown(sim);
    const SimEvent* broke = find(events, SimEventType::Broke);
    REQUIRE(broke != nullptr);
    CHECK(static_cast<std::size_t>(broke->index) == sim.levelPlatformCount());
    CHECK(sim.groundPlatform() == 0);
}

TEST_CASE("pounding the shelf under a crate drops it onto a plate, which opens the door") {
    LevelSpec level = floorLevel({4.4f, 2.6f});
    level.platforms.push_back(breakable(5.0f, 2.0f, 3.0f, 0.2f));  // x in [3.5, 6.5], top 2.1
    level.crates = {Crate{{5.8f, 2.5f}, {0.8f, 0.8f}}};
    level.plates = {plate(5.8f, "door")};
    level.doors = {door("door", 10.0f, 1.1f, 0.4f, 2.0f)};
    Simulation sim = load(level);
    settle(sim);
    run(sim, 30);
    REQUIRE_FALSE(sim.plates()[0].pressed);
    REQUIRE_FALSE(sim.doors()[0].open);

    REQUIRE(has(poundDown(sim), SimEventType::Broke));
    const Events events = run(sim, 60);
    CHECK(has(events, SimEventType::PlatePressed));
    CHECK(has(events, SimEventType::DoorOpened));
    CHECK(sim.plates()[0].pressed);
    CHECK(sim.doors()[0].open);
    CHECK(sim.disabledPlatforms()[sim.levelPlatformCount()]);  // the door's platform is off while open

    // The dog walks away (left): the crate keeps it down.
    run(sim, 60, LEFT);
    CHECK(sim.plates()[0].pressed);
    CHECK(sim.doors()[0].open);
}

// --- Plates and doors ----------------------------------------------------------------------------------------------

TEST_CASE("a door blocks the way; Bolts on its plate opens it, stepping off closes it, Volts is too light") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.plates = {plate(0.0f, "gate")};
    level.doors = {door("gate", 4.0f, 0.9f, 0.4f, 1.6f)};

    SUBCASE("Bolts") {
        Simulation sim = load(level);
        const Events pressed = run(sim, 30);
        CHECK(count(pressed, SimEventType::PlatePressed) == 1);
        CHECK(count(pressed, SimEventType::DoorOpened) == 1);
        CHECK(sim.doors()[0].open);
        const Events left = run(sim, 60, RIGHT);  // off the plate, long before the door
        CHECK(count(left, SimEventType::DoorClosed) == 1);
        CHECK_FALSE(sim.doors()[0].open);
        run(sim, 120, RIGHT);
        CHECK(sim.player().position.x == doctest::Approx(4.0f - 0.2f - 0.25f));  // stopped at its face
    }
    SUBCASE("Volts") {
        Simulation sim = load(level);
        sim.switchCharacter();
        const Events events = run(sim, 60);
        CHECK_FALSE(has(events, SimEventType::PlatePressed));
        CHECK_FALSE(sim.doors()[0].open);
    }
    SUBCASE("a latch plate keeps it open after Bolts leaves") {
        level.plates[0].latch = true;
        Simulation sim = load(level);
        run(sim, 30);
        run(sim, 180, RIGHT);
        CHECK(sim.doors()[0].open);
        CHECK(sim.player().position.x > 6.0f);
    }
}

TEST_CASE("terminals and plates target doors and hazards by id; an unknown id targets nothing") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.terminals = {Terminal{{0.0f, 0.5f}, {0.6f, 0.8f}, "door", false}, Terminal{{2.0f, 0.5f}, {0.6f, 0.8f}, "nothing", false}};
    level.doors = {door("door", 4.0f, 0.9f, 0.4f, 1.6f)};
    level.hazards = {Hazard{"laser", {7.0f, 0.4f}, {0.6f, 0.6f}, 7.0f, 7.0f, 0.0f, true, 1.0f}};
    level.plates = {plate(-3.0f, "laser")};
    Simulation sim = load(level);
    sim.switchCharacter();  // Volts
    run(sim, 30);
    const Events used = tick(sim, ABILITY);
    CHECK(has(used, SimEventType::TerminalUsed));
    CHECK(has(used, SimEventType::DoorOpened));  // at once, on the press
    CHECK(sim.doors()[0].open);
    CHECK(sim.hazards()[0].enabled);

    // The second terminal names no door or hazard: used, nothing else changes.
    run(sim, 40, RIGHT);
    tick(sim, IDLE);
    const Events second = tick(sim, ABILITY);
    CHECK(has(second, SimEventType::TerminalUsed));
    CHECK(sim.hazards()[0].enabled);

    // Bolts on the plate switches the laser off, only while it stands there.
    Simulation bolts = load(level);
    run(bolts, 60, LEFT);
    CHECK(bolts.plates()[0].pressed);
    CHECK_FALSE(bolts.hazards()[0].enabled);
    run(bolts, 60, RIGHT);
    CHECK(bolts.hazards()[0].enabled);
}

// --- Space cats ------------------------------------------------------------------------------------------------------

TEST_CASE("a cat only sees ahead of it; a dog in front makes it crouch, pounce inside its range, land and recover") {
    LevelSpec level = floorLevel({1.0f, 0.6f});
    level.cats = {cat(5.0f, 5.0f, 5.0f, 0.0f, 1.0f)};  // sitting at x = 5, facing right; the dog is behind it

    SUBCASE("behind") {
        Simulation sim = load(level);
        CHECK_FALSE(has(run(sim, 300), SimEventType::CatNoticed));
        CHECK(sim.cats()[0].state == CatState::Patrol);
    }
    SUBCASE("in front") {
        level.cats[0].direction = -1.0f;  // facing the dog, 4 away: out of sight until it steps closer
        Simulation sim = load(level);
        CHECK_FALSE(has(run(sim, 60), SimEventType::CatNoticed));
        bool seen = false;
        for (int i = 0; i < 30 && !seen; ++i) seen = has(tick(sim, RIGHT), SimEventType::CatNoticed);
        REQUIRE(seen);
        CHECK(sim.cats()[0].state == CatState::Notice);

        std::vector<CatState> states{CatState::Notice};
        for (int i = 0; i < 180; ++i) {
            tick(sim, i < 60 ? LEFT : IDLE);  // back off out of reach before it lands
            const Cat& c = sim.cats()[0];
            REQUIRE(c.position.x == 5.0f);  // a pounce never leaves [x0, x1]
            REQUIRE(c.position.y >= 0.35f);
            if (states.empty() || states.back() != c.state) states.push_back(c.state);
        }
        CHECK(states == std::vector<CatState>{CatState::Notice, CatState::Pounce, CatState::Recover, CatState::Patrol});
        CHECK(sim.results().respawns == 0);
    }
}

TEST_CASE("a patrolling cat paces its range, turns, and pounces towards the dog without leaving the range") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.cats = {cat(5.0f, 3.0f, 7.0f, 1.0f, 1.0f)};
    Simulation sim = load(level);
    bool pounced = false;
    float minX = 1e9f;
    for (int i = 0; i < 900; ++i) {
        tick(sim);
        const Cat& c = sim.cats()[0];
        REQUIRE(c.position.x >= 3.0f);
        REQUIRE(c.position.x <= 7.0f);
        minX = std::min(minX, c.position.x);
        if (c.state == CatState::Pounce) {
            pounced = true;
            CHECK(c.velocity.x <= 0.0f);  // towards the dog, on the left
        }
    }
    CHECK(pounced);
    CHECK(minX == 3.0f);
    CHECK(sim.results().respawns == 0);  // the dog was out of reach the whole time
}

TEST_CASE("touching an awake cat respawns the dog and counts the respawn") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.cats = {cat(3.0f, 3.0f, 3.0f, 0.0f, 1.0f)};  // facing away: it never pounces, the dog walks into it
    Simulation sim = load(level);
    const Events events = run(sim, 120, RIGHT);
    CHECK(has(events, SimEventType::Respawned));
    CHECK(sim.results().respawns >= 1);
    CHECK(sim.player().position.x < 3.0f);
}

TEST_CASE("a pound landing next to a cat stuns it: harmless for STUN_TIME, then awake again") {
    LevelSpec level = floorLevel({1.6f, 0.6f});
    level.cats = {cat(3.0f, 3.0f, 3.0f, 0.0f, 1.0f)};  // facing away from the dog
    Simulation sim = load(level);
    settle(sim);
    const Events events = poundDown(sim);
    REQUIRE(has(events, SimEventType::CatStunned));
    CHECK(sim.cats()[0].state == CatState::Stunned);

    // Walk through it and stop on the far side.
    const Events through = run(sim, 60, RIGHT);
    CHECK_FALSE(has(through, SimEventType::Respawned));
    CHECK(sim.player().position.x > 3.5f);
    run(sim, static_cast<int>(CatStats::STUN_TIME / DT));
    CHECK(sim.cats()[0].state != CatState::Stunned);
}

TEST_CASE("a pound coming down onto a cat stuns it instead of the cat catching the dog") {
    // The dog stands on a breakable perch right over the cat, pounds through it and comes down on the cat.
    LevelSpec level = floorLevel({3.0f, 1.6f});
    level.platforms.push_back(breakable(3.0f, 1.0f, 1.0f, 0.2f));
    level.cats = {cat(3.0f, 3.0f, 3.0f, 0.0f, 1.0f)};
    Simulation sim = load(level);
    settle(sim);
    REQUIRE(sim.groundPlatform() == 1);
    const Events events = poundDown(sim);
    CHECK(has(events, SimEventType::Broke));
    CHECK(has(events, SimEventType::CatStunned));
    CHECK_FALSE(has(events, SimEventType::Respawned));
}

TEST_CASE("a hovering Volts is not seen") {
    LevelSpec level = floorLevel({1.0f, 0.9f});
    level.cats = {cat(3.0f, 3.0f, 3.0f, 0.0f, -1.0f)};  // facing the dog, 2 away
    Simulation sim = load(level);
    sim.switchCharacter();
    const Events start = tick(sim, ABILITY);  // in the air at the spawn: hover at once
    REQUIRE(has(start, SimEventType::HoverStarted));
    bool noticed = false;
    for (int i = 0; i < 120; ++i) {
        const Events events = tick(sim);
        noticed = has(events, SimEventType::CatNoticed);
        if (sim.abilityState() != AbilityState::Active) break;  // landed: the hover is over
        REQUIRE_FALSE(noticed);
    }
    CHECK((noticed || has(run(sim, 30), SimEventType::CatNoticed)));  // down on the floor, it is
}

// --- Tag team --------------------------------------------------------------------------------------------------------

TEST_CASE("a partner spawn puts Bolts and Volts on the field; C moves the keys, the other dog stays put") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.partner = Vec2{3.0f, 3.0f};  // in the air
    Simulation sim = load(level);
    REQUIRE(sim.dogs().size() == 2);
    CHECK(sim.dogs()[0].character == CharacterType::Bolts);
    CHECK(sim.dogs()[1].character == CharacterType::Volts);
    CHECK(sim.activeIndex() == 0);

    run(sim, 60, RIGHT);
    CHECK(sim.dogs()[0].body.position.x > 1.0f);
    CHECK(sim.dogs()[1].body.position.x == 3.0f);  // no input...
    CHECK(sim.dogs()[1].body.grounded);           // ...but physics: it fell to the floor
    CHECK(feet(sim.dogs()[1].body) == doctest::Approx(0.1f));

    sim.switchCharacter();
    Events events;
    sim.drainEvents(events);
    CHECK(count(events, SimEventType::ControlSwapped) == 1);
    CHECK_FALSE(has(events, SimEventType::CharacterSwitched));
    CHECK(sim.activeIndex() == 1);
    CHECK(sim.character() == CharacterType::Volts);
    CHECK(sim.dogs()[0].character == CharacterType::Bolts);  // nobody changed character

    const float boltsX = sim.dogs()[0].body.position.x;
    run(sim, 90, LEFT);  // Bolts was walking right: it coasts to a stop and stays there
    CHECK(sim.dogs()[1].body.position.x < 2.0f);
    CHECK(sim.dogs()[0].body.position.x >= boltsX);
    CHECK(sim.dogs()[0].body.velocity.x == 0.0f);
    const float stopped = sim.dogs()[0].body.position.x;
    run(sim, 30, LEFT);
    CHECK(sim.dogs()[0].body.position.x == stopped);

    sim.loadLevel(floorLevel());
    CHECK(sim.dogs().size() == 1);  // a one-dog level after a two-dog one
}

TEST_CASE("tag team: idle Bolts holds the plate while Volts goes through the door") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.partner = Vec2{2.0f, 0.6f};
    level.plates = {plate(0.0f, "door")};
    level.doors = {door("door", 5.0f, 1.1f, 0.4f, 2.0f)};

    SUBCASE("Bolts on the plate") {
        Simulation sim = load(level);
        run(sim, 30);
        REQUIRE(sim.doors()[0].open);
        sim.switchCharacter();
        run(sim, 120, RIGHT);
        CHECK(sim.player().position.x > 6.0f);
        CHECK(sim.doors()[0].open);
    }
    SUBCASE("Bolts walked off it first") {
        Simulation sim = load(level);
        run(sim, 40, LEFT);
        REQUIRE_FALSE(sim.doors()[0].open);
        sim.switchCharacter();
        run(sim, 120, RIGHT);
        CHECK(sim.player().position.x == doctest::Approx(5.0f - 0.2f - 0.25f));
    }
    SUBCASE("the door will not close on Volts standing in the doorway") {
        Simulation sim = load(level);
        run(sim, 30);
        sim.switchCharacter();
        for (int i = 0; i < 240 && sim.player().position.x < 5.0f; ++i) tick(sim, RIGHT);
        REQUIRE(sim.player().position.x == doctest::Approx(5.0f).epsilon(0.05));
        sim.switchCharacter();
        run(sim, 60, LEFT);  // Bolts leaves the plate
        REQUIRE_FALSE(sim.plates()[0].pressed);
        CHECK(sim.doors()[0].open);  // jammed open by Volts
        sim.switchCharacter();
        const Events out = run(sim, 60, RIGHT);
        CHECK(has(out, SimEventType::DoorClosed));  // shut once clear
        CHECK(sim.player().position.x > 5.5f);
    }
}

TEST_CASE("tag team: the payload rides its carrier; the other dog's respawn leaves it; only the carrier delivers") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.partner = Vec2{4.0f, 0.6f};
    level.payload = Payload{{4.0f, 0.3f}, {0.4f, 0.4f}, {0.0f, 0.0f}, false};
    level.hazards = {Hazard{"", {-2.0f, 0.4f}, {0.6f, 0.6f}, -2.0f, -2.0f, 0.0f, true, 1.0f}};
    level.goals = {box(8.0f, 0.6f, 1.0f, 1.0f)};
    Simulation sim = load(level);
    run(sim, 10);
    REQUIRE(sim.payload()->carried);  // Volts stands on it
    const Events hit = run(sim, 60, LEFT);  // Bolts walks into the hazard
    REQUIRE(has(hit, SimEventType::Respawned));
    CHECK(sim.payload()->carried);
    CHECK(sim.payload()->position.x == 4.0f);

    // Bolts (empty-handed) walks through the goal: nothing.
    const Events bolts = run(sim, 240, RIGHT);
    REQUIRE(sim.player().position.x > 9.0f);
    CHECK_FALSE(has(bolts, SimEventType::GoalReached));

    sim.switchCharacter();
    CHECK(has(run(sim, 180, RIGHT), SimEventType::GoalReached));
}

TEST_CASE("tag team: a checkpoint moves both dogs' respawn point, and restoring it puts both there") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.partner = Vec2{-3.0f, 0.6f};
    level.checkpoints = {box(2.0f, 0.6f, 1.0f, 1.0f)};
    Simulation sim = load(level);
    CHECK(has(run(sim, 60, RIGHT), SimEventType::CheckpointReached));
    CHECK(sim.dogs()[1].respawnPoint.x == 2.0f);

    sim.loadLevel(level);
    REQUIRE(sim.restoreCheckpoint(0));
    for (const Dog& dog : sim.dogs()) CHECK(dog.body.position.x == 2.0f);
}

// --- Collectibles, dialogue, mission counters ----------------------------------------------------------------------

TEST_CASE("collectibles count once; the counters stop at the goal") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.collectibles = {Collectible{{2.0f, 0.5f}, {0.4f, 0.4f}, false}, Collectible{{4.0f, 0.5f}, {0.4f, 0.4f}, false},
                          Collectible{{-4.0f, 0.5f}, {0.4f, 0.4f}, false}};
    level.goals = {box(6.0f, 0.6f, 1.0f, 1.0f)};
    Simulation sim = load(level);
    CHECK(sim.results().collectibles == 3);
    int ticks = 0;
    int collected = 0;
    bool reached = false;
    while (!reached) {
        REQUIRE(ticks < 600);
        const Events events = tick(sim, RIGHT);
        ++ticks;
        collected += count(events, SimEventType::Collected);
        reached = has(events, SimEventType::GoalReached);
    }
    CHECK(collected == 2);
    CHECK(sim.completed());
    CHECK(sim.results().collected == 2);
    CHECK(sim.results().ticks == ticks - 1);  // the goal's own tick is not counted
    CHECK(sim.results().respawns == 0);
    run(sim, 60, LEFT);
    CHECK(sim.results().ticks == ticks - 1);
    CHECK(sim.results().collected == 2);
    CHECK(sim.collectibles()[0].collected);
    CHECK_FALSE(sim.collectibles()[2].collected);

    sim.loadLevel(level);
    CHECK(sim.results().ticks == 0);
    CHECK_FALSE(sim.collectibles()[0].collected);
}

TEST_CASE("a dialogue box speaks once, and only to the dog being driven") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.partner = Vec2{-3.0f, 0.6f};
    level.dialogue = {box(2.0f, 0.6f, 1.0f, 1.0f), box(-3.0f, 0.6f, 1.0f, 1.0f)};  // the second under idle Volts
    Simulation sim = load(level);
    const Events first = run(sim, 60, RIGHT);
    REQUIRE(count(first, SimEventType::DialogueTriggered) == 1);
    CHECK(find(first, SimEventType::DialogueTriggered)->index == 0);
    Events again = run(sim, 60, LEFT);  // back out of box 0 and in again: once per level load
    const Events back = run(sim, 60, RIGHT);
    again.insert(again.end(), back.begin(), back.end());
    CHECK_FALSE(has(again, SimEventType::DialogueTriggered));  // nor did idle Volts, standing in box 1 all along

    sim.switchCharacter();  // now Volts is driven, already standing in box 1: it speaks
    const Events swapped = tick(sim);
    REQUIRE(count(swapped, SimEventType::DialogueTriggered) == 1);
    CHECK(find(swapped, SimEventType::DialogueTriggered)->index == 1);
}

// --- The character key is part of the tick -----------------------------------------------------------------------

namespace {
constexpr InputState SWAP{false, false, false, false, true};
constexpr InputState SWAP_RIGHT{false, true, false, false, true};
}  // namespace

TEST_CASE("InputState::swap switches character on its press edge only") {
    Simulation sim = load(floorLevel());
    settle(sim);
    REQUIRE(sim.character() == CharacterType::Bolts);

    const Events first = tick(sim, SWAP);
    CHECK(count(first, SimEventType::CharacterSwitched) == 1);
    CHECK(sim.character() == CharacterType::Volts);

    // Held: no second switch, however long.
    CHECK_FALSE(has(run(sim, 30, SWAP), SimEventType::CharacterSwitched));
    CHECK(sim.character() == CharacterType::Volts);

    // Released and pressed again: back to Bolts.
    tick(sim, IDLE);
    CHECK(count(tick(sim, SWAP), SimEventType::CharacterSwitched) == 1);
    CHECK(sim.character() == CharacterType::Bolts);
}

TEST_CASE("a swap key held through resyncInput is not a press") {
    Simulation sim = load(floorLevel());
    settle(sim);
    sim.resyncInput();
    CHECK_FALSE(has(run(sim, 10, SWAP), SimEventType::CharacterSwitched));
    CHECK(sim.character() == CharacterType::Bolts);
    tick(sim, IDLE);
    CHECK(has(tick(sim, SWAP), SimEventType::CharacterSwitched));
}

TEST_CASE("a swap with a direction held: the rest of that input drives the dog the keys now belong to") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    level.partner = Vec2{-3.0f, 0.6f};
    Simulation sim = load(level);
    settle(sim);
    run(sim, 10);
    const float bolts = sim.player().position.x;

    const Events swapped = tick(sim, SWAP_RIGHT);
    CHECK(count(swapped, SimEventType::ControlSwapped) == 1);
    CHECK(sim.activeIndex() == 1);
    // Volts took this tick's "right"; Bolts got none.
    CHECK(sim.dogs()[1].targetVelocityX > 0.0f);
    CHECK(sim.dogs()[0].targetVelocityX == 0.0f);
    run(sim, 30, RIGHT);
    CHECK(sim.dogs()[0].body.position.x == doctest::Approx(bolts).epsilon(0.01));
    CHECK(sim.player().position.x > -3.0f);
}

TEST_CASE("swap through handleInput runs the same as the direct call just before the tick") {
    LevelSpec level = floorLevel({0.0f, 0.6f});
    Simulation direct = load(level);
    Simulation keyed = load(level);
    settle(direct);
    settle(keyed);
    for (int t = 0; t < 120; ++t) {
        const bool swapNow = t == 20 || t == 70;
        if (swapNow) direct.switchCharacter();
        tick(direct, RIGHT);
        tick(keyed, swapNow ? SWAP_RIGHT : RIGHT);
        CHECK(direct.player().position.x == keyed.player().position.x);
        CHECK(direct.player().velocity.x == keyed.player().velocity.x);
    }
    CHECK(direct.character() == keyed.character());
}
