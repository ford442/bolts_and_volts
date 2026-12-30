// Native tests for the platformer core (cpp/src/sim). `npm run test:sim` builds this file plus
// cpp/src/sim/Simulation.cpp with the host compiler (scripts/test-sim.sh): no emsdk, no browser, no particles.
// Each tick drives the simulation the way src/game/loop.ts drives Game: handleInput(keys), then update(1/60).

#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest/doctest.h>

#include <algorithm>
#include <cmath>
#include <string>
#include <utility>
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
    return static_cast<int>(std::count_if(events.begin(), events.end(),
                                          [type](const SimEvent& e) { return e.type == type; }));
}

bool has(const Events& events, SimEventType type) { return count(events, type) > 0; }

Events drain(Simulation& sim) {
    Events events;
    sim.drainEvents(events);
    return events;
}

// One fixed tick, as the game loop runs it. Returns the events it produced.
Events tick(Simulation& sim, const InputState& input = IDLE) {
    sim.handleInput(input);
    sim.update(DT);
    return drain(sim);
}

Platform box(float x, float y, float w, float h) { return {{x, y}, {w, h}}; }

float topOf(const Platform& p) { return p.position.y + p.size.y * 0.5f; }

float feet(const Simulation& sim) { return sim.player().position.y - sim.player().size.y * 0.5f; }

// Change in vy over one tick that is not hovering: the apex rule in Types.hpp, then the terminal fall speed.
float plainGravityStep(float vyBefore) {
    const float mult = std::abs(vyBefore) < Physics::APEX_VELOCITY_THRESHOLD ? Physics::APEX_GRAVITY_MULT : 1.0f;
    return std::max(vyBefore + Physics::GRAVITY * mult * DT, Physics::TERMINAL_FALL_SPEED) - vyBefore;
}

// A 40-wide floor, 0.2 thick, top at y = 0.1. Default spawn is 0.1 above it.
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

// On a ledge spanning x in [-5, 5] (top 0.1): walk right off the end and stay airborne for `airborneTicks` ticks.
Simulation walkedOff(int airborneTicks) {
    LevelSpec level;
    level.spawn = Vec2{4.0f, 0.6f};
    level.platforms = {box(0.0f, 0.0f, 10.0f, 0.2f)};
    Simulation sim = load(level);
    settle(sim);
    for (int guard = 0; sim.player().grounded; ++guard) {
        REQUIRE(guard < 120);
        tick(sim, RIGHT);
    }
    for (int i = 1; i < airborneTicks; ++i) tick(sim, RIGHT);
    REQUIRE_FALSE(sim.player().grounded);
    return sim;
}

// Number of ticks (1-based) until the Landed event, for a dry run of `sim`.
int ticksUntilLanding(Simulation sim) {
    for (int t = 1; t <= 600; ++t) {
        if (has(tick(sim), SimEventType::Landed)) return t;
    }
    FAIL("never landed");
    return -1;
}

// Rise from standing with jump held; returns the highest feet position above the takeoff point.
float apexAboveTakeoff(bool volts) {
    Simulation sim = load(floorLevel());
    if (volts) sim.switchCharacter();
    settle(sim);
    const float start = feet(sim);
    float best = start;
    tick(sim, JUMP);
    while (!sim.player().grounded) {
        best = std::max(best, feet(sim));
        tick(sim, JUMP);
    }
    return best - start;
}

} // namespace

TEST_CASE("standing on a platform does not sink or float") {
    Simulation sim = load(floorLevel());
    const float floorTop = topOf(sim.platforms()[0]);
    int landings = 0;
    for (int i = 0; i < 30 && !sim.player().grounded; ++i) landings += count(tick(sim), SimEventType::Landed);
    REQUIRE(sim.player().grounded);
    CHECK(landings == 1);

    for (int i = 0; i < 600; ++i) {
        CAPTURE(i);
        const Events events = tick(sim);
        REQUIRE(sim.player().grounded);
        REQUIRE_FALSE(has(events, SimEventType::Landed));
        REQUIRE(feet(sim) == doctest::Approx(floorTop));
        REQUIRE(sim.player().velocity.y == 0.0f);
    }
}

TEST_CASE("walking off a ledge starts coyote time, then falls") {
    Simulation sim = walkedOff(1);
    const PlayerBody& body = sim.player();
    CHECK(body.position.x - body.size.x * 0.5f > 5.0f - 1e-3f);  // the body has cleared the edge
    CHECK(sim.coyoteTimer() == doctest::Approx(Physics::COYOTE_TIME - DT));  // counting down from the first airborne tick

    float lastY = body.position.y;
    float lastCoyote = sim.coyoteTimer();
    for (int i = 0; i < 30; ++i) {
        CAPTURE(i);
        tick(sim);
        REQUIRE_FALSE(body.grounded);
        REQUIRE(body.velocity.y < 0.0f);
        REQUIRE(body.position.y < lastY);
        if (lastCoyote > 0.0f) REQUIRE(sim.coyoteTimer() < lastCoyote);
        lastY = body.position.y;
        lastCoyote = sim.coyoteTimer();
    }
    CHECK(sim.coyoteTimer() <= 0.0f);
    CHECK(feet(sim) < 0.1f - 1.0f);
}

TEST_CASE("coyote time") {
    SUBCASE("a jump inside the window still leaves the ground") {
        Simulation sim = walkedOff(3);  // 0.05 s after leaving, COYOTE_TIME is 0.12 s
        REQUIRE(sim.coyoteTimer() > 0.0f);
        const float y = sim.player().position.y;
        const Events events = tick(sim, JUMP);
        CHECK(count(events, SimEventType::Jumped) == 1);
        CHECK(sim.player().velocity.y == doctest::Approx(sim.jumpStrength()));
        CHECK(sim.player().position.y > y);
        CHECK(sim.coyoteTimer() == 0.0f);
    }
    SUBCASE("a jump after the window does nothing") {
        Simulation sim = walkedOff(12);  // 0.2 s
        REQUIRE(sim.coyoteTimer() <= 0.0f);
        const Events events = tick(sim, JUMP);
        CHECK_FALSE(has(events, SimEventType::Jumped));
        CHECK(sim.player().velocity.y < 0.0f);
    }
}

TEST_CASE("a takeoff is not a landing and grants no coyote time") {
    Simulation sim = load(floorLevel());
    settle(sim);
    const Events takeoff = tick(sim, JUMP);
    CHECK(count(takeoff, SimEventType::Jumped) == 1);
    CHECK_FALSE(has(takeoff, SimEventType::Landed));
    CHECK_FALSE(sim.player().grounded);
    CHECK(sim.coyoteTimer() == 0.0f);

    // Release and press again while still rising: no second jump.
    tick(sim, IDLE);
    REQUIRE(sim.player().velocity.y > 0.0f);
    CHECK_FALSE(has(tick(sim, JUMP), SimEventType::Jumped));
}

TEST_CASE("after resyncInput a key that is still held is not a press, and its release is not a jump cut") {
    Simulation sim = load(floorLevel());
    settle(sim);
    SUBCASE("jump held through it does not jump; release and press again does") {
        sim.resyncInput();
        for (int i = 0; i < 10; ++i) REQUIRE_FALSE(has(tick(sim, JUMP), SimEventType::Jumped));
        CHECK(sim.player().grounded);
        tick(sim, IDLE);
        CHECK(count(tick(sim, JUMP), SimEventType::Jumped) == 1);
    }
    SUBCASE("ability key held through it does not start the ability") {
        sim.switchCharacter();
        tick(sim, JUMP);
        REQUIRE_FALSE(sim.player().grounded);
        sim.resyncInput();
        CHECK_FALSE(has(tick(sim, InputState{false, false, true, true, false}), SimEventType::HoverStarted));
        CHECK(sim.abilityState() == AbilityState::Ready);
        tick(sim, JUMP);
        CHECK(has(tick(sim, InputState{false, false, true, true, false}), SimEventType::HoverStarted));
    }
    SUBCASE("letting go of a jump right after it does not cut the rise") {
        tick(sim, JUMP);
        const float vy = sim.player().velocity.y;
        REQUIRE(vy > 0.0f);
        sim.resyncInput();
        tick(sim, IDLE);
        CHECK(sim.player().velocity.y > vy * Physics::JUMP_CUT_MULTIPLIER + 0.5f);
    }
    SUBCASE("a held direction still steers on the first tick") {
        sim.resyncInput();
        tick(sim, RIGHT);
        CHECK(sim.player().velocity.x > 0.0f);
    }
}

TEST_CASE("jump pressed just before landing fires on the first grounded tick") {
    const LevelSpec level = floorLevel({0.0f, 2.0f});
    const int landingTick = ticksUntilLanding(load(level));  // the simulation is deterministic
    REQUIRE(landingTick > 15);

    SUBCASE("inside JUMP_BUFFER_TIME") {
        const int lead = 3;  // pressed 0.05 s before contact; the buffer is 0.1 s
        Simulation sim = load(level);
        for (int t = 1; t < landingTick - lead; ++t) tick(sim);
        for (int t = landingTick - lead; t < landingTick; ++t) REQUIRE_FALSE(has(tick(sim, JUMP), SimEventType::Jumped));
        const Events contact = tick(sim, JUMP);
        REQUIRE(has(contact, SimEventType::Landed));
        const Events next = tick(sim, JUMP);
        CHECK(count(next, SimEventType::Jumped) == 1);
        CHECK(sim.player().velocity.y == doctest::Approx(sim.jumpStrength()));
        CHECK_FALSE(sim.player().grounded);
    }
    SUBCASE("too early is dropped") {
        const int lead = 12;  // 0.2 s
        Simulation sim = load(level);
        for (int t = 1; t < landingTick - lead; ++t) tick(sim);
        for (int t = landingTick - lead; t < landingTick; ++t) tick(sim, JUMP);
        REQUIRE(has(tick(sim, JUMP), SimEventType::Landed));
        for (int i = 0; i < 10; ++i) {
            CAPTURE(i);
            REQUIRE_FALSE(has(tick(sim, JUMP), SimEventType::Jumped));
            REQUIRE(sim.player().grounded);
        }
    }
}

TEST_CASE("releasing jump while rising scales vy by JUMP_CUT_MULTIPLIER once") {
    Simulation sim = load(floorLevel());
    settle(sim);
    for (int i = 0; i < 5; ++i) tick(sim, JUMP);
    const float rising = sim.player().velocity.y;
    REQUIRE(rising > 0.0f);

    SUBCASE("cut on release, then only gravity") {
        sim.handleInput(IDLE);
        CHECK(sim.player().velocity.y == doctest::Approx(rising * Physics::JUMP_CUT_MULTIPLIER));
        sim.update(DT);
        for (int i = 0; i < 20 && !sim.player().grounded; ++i) {
            CAPTURE(i);
            const float before = sim.player().velocity.y;
            sim.handleInput(IDLE);
            REQUIRE(sim.player().velocity.y == before);
            sim.update(DT);
        }
    }
    SUBCASE("no cut when released while falling") {
        while (sim.player().velocity.y > 0.0f) tick(sim, JUMP);
        const float falling = sim.player().velocity.y;
        sim.handleInput(IDLE);
        CHECK(sim.player().velocity.y == falling);
    }
}

TEST_CASE("Bolts ground pound") {
    SUBCASE("in the air it sets vy to BOLTS_GROUND_POUND_SPEED, and lands as an impact") {
        Simulation sim = load(floorLevel({0.0f, 3.0f}));
        REQUIRE(sim.character() == CharacterType::Bolts);
        tick(sim);
        tick(sim);
        REQUIRE_FALSE(sim.player().grounded);

        sim.handleInput(ABILITY);
        CHECK(sim.player().velocity.y == CharacterStats::BOLTS_GROUND_POUND_SPEED);
        CHECK(sim.abilityState() == AbilityState::Active);
        CHECK(count(drain(sim), SimEventType::PoundStarted) == 1);
        sim.update(DT);
        drain(sim);

        Events landing;
        for (int i = 0; i < 60 && !has(landing, SimEventType::Landed); ++i) landing = tick(sim);
        REQUIRE(has(landing, SimEventType::Landed));
        CHECK(count(landing, SimEventType::PoundImpact) == 1);
        CHECK(sim.abilityState() == AbilityState::Cooldown);
        CHECK(feet(sim) == doctest::Approx(topOf(sim.platforms()[0])));
    }
    SUBCASE("on the ground it does nothing") {
        Simulation sim = load(floorLevel());
        settle(sim);
        sim.handleInput(ABILITY);
        CHECK(sim.player().velocity.y == 0.0f);
        CHECK(sim.abilityState() == AbilityState::Ready);
        CHECK_FALSE(has(drain(sim), SimEventType::PoundStarted));
        sim.update(DT);
        CHECK(sim.player().grounded);
    }
    SUBCASE("jump and ability on the same grounded tick only jumps") {
        Simulation sim = load(floorLevel());
        settle(sim);
        const Events events = tick(sim, InputState{false, false, true, true, false});
        CHECK(count(events, SimEventType::Jumped) == 1);
        CHECK_FALSE(has(events, SimEventType::PoundStarted));
        CHECK(sim.abilityState() == AbilityState::Ready);
        CHECK(sim.player().velocity.y == doctest::Approx(sim.jumpStrength()));
    }
}

TEST_CASE("Volts hover multiplies gravity by VOLTS_HOVER_GRAVITY_MULT only while active and airborne") {
    SUBCASE("in the air, for the hover duration") {
        Simulation sim = load(floorLevel({0.0f, 30.0f}));
        sim.switchCharacter();
        drain(sim);
        REQUIRE(sim.character() == CharacterType::Volts);
        for (int i = 0; i < 5; ++i) tick(sim);

        sim.handleInput(ABILITY);
        REQUIRE(sim.abilityState() == AbilityState::Active);
        REQUIRE(count(drain(sim), SimEventType::HoverStarted) == 1);

        // Gravity is the hover gravity on exactly the ticks that report HoverTick, and plain gravity otherwise.
        int hoverTicks = 0;
        int plainTicks = 0;
        for (int i = 0; i < 120; ++i) {
            CAPTURE(i);
            const float before = sim.player().velocity.y;
            if (i > 0) sim.handleInput(IDLE);
            sim.update(DT);
            const Events events = drain(sim);
            REQUIRE_FALSE(sim.player().grounded);
            const float step = sim.player().velocity.y - before;
            if (has(events, SimEventType::HoverTick)) {
                ++hoverTicks;
                REQUIRE(plainTicks == 0);  // one contiguous hover window
                REQUIRE(step == doctest::Approx(Physics::GRAVITY * CharacterStats::VOLTS_HOVER_GRAVITY_MULT * DT));
            } else {
                ++plainTicks;
                REQUIRE(step == doctest::Approx(plainGravityStep(before)));
            }
        }
        CHECK(std::abs(hoverTicks - static_cast<int>(CharacterStats::VOLTS_HOVER_DURATION / DT)) <= 1);
        CHECK(sim.abilityState() == AbilityState::Cooldown);
    }
    SUBCASE("landing ends it") {
        Simulation sim = load(floorLevel({0.0f, 1.5f}));
        sim.switchCharacter();
        tick(sim);
        tick(sim);
        tick(sim, ABILITY);
        REQUIRE(sim.abilityState() == AbilityState::Active);
        Events landing;
        for (int i = 0; i < 120 && !has(landing, SimEventType::Landed); ++i) landing = tick(sim);
        REQUIRE(has(landing, SimEventType::Landed));
        CHECK(sim.abilityState() == AbilityState::Cooldown);
        CHECK_FALSE(has(tick(sim), SimEventType::HoverTick));
    }
    SUBCASE("on the ground it does nothing") {
        Simulation sim = load(floorLevel());
        sim.switchCharacter();
        settle(sim);
        const Events events = tick(sim, ABILITY);
        CHECK(sim.abilityState() == AbilityState::Ready);
        CHECK_FALSE(has(events, SimEventType::HoverStarted));
        CHECK_FALSE(has(events, SimEventType::HoverTick));
    }
}

TEST_CASE("overlapping a goal fires the complete signal once") {
    LevelSpec level = floorLevel();
    level.goals = {box(3.0f, 0.6f, 1.0f, 1.0f)};  // x in [2.5, 3.5], resting player height
    Simulation sim = load(level);
    settle(sim);

    int signals = 0;
    float maxX = sim.player().position.x;
    for (int i = 0; i < 120; ++i) {
        signals += count(tick(sim, RIGHT), SimEventType::GoalReached);
        maxX = std::max(maxX, sim.player().position.x);
    }
    for (int i = 0; i < 120; ++i) signals += count(tick(sim, LEFT), SimEventType::GoalReached);
    REQUIRE(maxX > 4.0f);                       // walked through the goal...
    REQUIRE(sim.player().position.x < 2.0f);    // ...and back through it
    CHECK(signals == 1);

    sim.loadLevel(level);  // a reload re-arms it
    settle(sim);
    signals = 0;
    for (int i = 0; i < 120; ++i) signals += count(tick(sim, RIGHT), SimEventType::GoalReached);
    CHECK(signals == 1);
}

TEST_CASE("camera x stays inside bounds when follow runs past the edge") {
    LevelSpec level = floorLevel();
    level.bounds = LevelBounds{{-3.0f, -5.0f}, {4.0f, 5.0f}};
    Simulation sim = load(level);
    settle(sim);

    for (int i = 0; i < 300; ++i) {
        CAPTURE(i);
        tick(sim, RIGHT);
        REQUIRE(sim.camera().x <= 4.0f);
        REQUIRE(sim.camera().x >= -3.0f);
    }
    CHECK(sim.player().position.x > 8.0f);
    CHECK(sim.camera().x == 4.0f);  // pinned to the edge, not just lagging behind

    for (int i = 0; i < 600; ++i) {
        CAPTURE(i);
        tick(sim, LEFT);
        REQUIRE(sim.camera().x <= 4.0f);
        REQUIRE(sim.camera().x >= -3.0f);
    }
    CHECK(sim.player().position.x < -7.0f);
    CHECK(sim.camera().x == -3.0f);
}

TEST_CASE("switching character resets the ability to ready") {
    Simulation sim = load(floorLevel({0.0f, 3.0f}));
    tick(sim);
    tick(sim, ABILITY);
    REQUIRE(sim.abilityState() == AbilityState::Active);

    SUBCASE("from active") {
        sim.switchCharacter();
        CHECK(sim.character() == CharacterType::Volts);
        CHECK(sim.abilityState() == AbilityState::Ready);
        CHECK(sim.abilityCooldownPercent() == 0.0f);
        CHECK(count(drain(sim), SimEventType::CharacterSwitched) == 1);
    }
    SUBCASE("from cooldown") {
        settle(sim);
        REQUIRE(sim.abilityState() == AbilityState::Cooldown);
        REQUIRE(sim.abilityCooldownPercent() > 0.0f);
        sim.switchCharacter();
        CHECK(sim.abilityState() == AbilityState::Ready);
        CHECK(sim.abilityCooldownPercent() == 0.0f);
    }
}

TEST_CASE("a long fall onto a 0.2-thick platform lands on it, on the tick of contact") {
    for (const float drop : {3.0f, 10.0f, 30.0f, 60.0f, 100.0f}) {
        for (const bool pound : {false, true}) {
            CAPTURE(drop);
            CAPTURE(pound);
            Simulation sim = load(floorLevel({0.0f, 0.5f + drop}));  // feet `drop` above the top
            const float floorTop = topOf(sim.platforms()[0]);
            if (pound) {
                tick(sim);
                tick(sim, ABILITY);
                REQUIRE(sim.abilityState() == AbilityState::Active);
            }

            float lastFeet = feet(sim);
            bool landed = false;
            for (int i = 0; i < 600 && !landed; ++i) {
                // A pound lasts BOLTS_GROUND_POUND_DURATION (~6.8 units of fall), so long drops land after it expired.
                const bool poundActive = sim.abilityState() == AbilityState::Active;
                const Events events = tick(sim);
                if (has(events, SimEventType::Landed)) {
                    landed = true;
                    CHECK(lastFeet > floorTop + 1e-4f);  // still in the air at the end of the previous tick
                    CHECK(feet(sim) == doctest::Approx(floorTop));
                    CHECK(has(events, SimEventType::PoundImpact) == poundActive);
                }
                lastFeet = feet(sim);
            }
            REQUIRE(landed);
            for (int i = 0; i < 30; ++i) {
                tick(sim);
                REQUIRE(sim.player().grounded);
                REQUIRE(feet(sim) == doctest::Approx(floorTop));
            }
        }
    }
}

TEST_CASE("resting contact is not a collision") {
    // After landing, `feet == top` only up to float rounding. Without a contact tolerance, at some heights the
    // horizontal pass sees the floor as overlapping and shoves the player to its nearest edge.
    SUBCASE("standing and walking on floors at many heights") {
        for (int i = 0; i < 400; ++i) {
            for (const float thickness : {0.2f, 0.22f, 0.25f}) {
                const float y = -3.0f + static_cast<float>(i) * 0.0173f;
                CAPTURE(y);
                CAPTURE(thickness);
                LevelSpec level;
                level.spawn = Vec2{-19.5f, y + thickness * 0.5f + 0.45f};
                level.platforms = {box(30.0f, y, 110.0f, thickness)};  // x in [-25, 85], like the real levels
                Simulation sim = load(level);
                settle(sim);
                for (int t = 0; t < 30; ++t) {
                    const float x = sim.player().position.x;
                    tick(sim, RIGHT);
                    REQUIRE(sim.player().grounded);
                    REQUIRE(sim.player().position.x > x);
                    REQUIRE(sim.player().position.x - x < 0.1f);
                }
            }
        }
    }
    SUBCASE("landing on test-1's spawn floor, plain or pounding, stays put") {
        // public/levels/test-1.json: floor at y = -3, 0.4 thick, spawn (-2, -1.5). Its resting height rounds the
        // wrong way, and the pound landing used to eject the player to the platform edge (old AGENTS.md issue).
        for (const bool pound : {false, true}) {
            CAPTURE(pound);
            LevelSpec level;
            level.spawn = Vec2{-2.0f, -1.5f};
            level.platforms = {box(0.0f, -3.0f, 12.0f, 0.4f)};
            Simulation sim = load(level);
            if (pound) {
                tick(sim);
                tick(sim, ABILITY);
                REQUIRE(sim.abilityState() == AbilityState::Active);
            }
            settle(sim);
            for (int t = 0; t < 60; ++t) {
                tick(sim);
                REQUIRE(sim.player().grounded);
                REQUIRE(sim.player().position.x == -2.0f);
            }
        }
    }
    SUBCASE("walking across a seam between two platforms does not snag") {
        LevelSpec level;
        level.spawn = Vec2{-2.0f, 0.6f};
        level.platforms = {box(-5.0f, 0.0f, 10.0f, 0.2f), box(5.0f, 0.0f, 10.0f, 0.2f)};  // meet at x = 0
        Simulation sim = load(level);
        settle(sim);
        for (int i = 0; i < 30; ++i) tick(sim, RIGHT);  // up to speed
        while (sim.player().position.x < 2.0f) {
            const float x = sim.player().position.x;
            tick(sim, RIGHT);
            REQUIRE(sim.player().grounded);
            REQUIRE(sim.player().velocity.x == doctest::Approx(sim.moveSpeed()));
            REQUIRE(sim.player().position.x > x);
        }
    }
    SUBCASE("pushing into a wall keeps the player on the floor beside it") {
        LevelSpec level = floorLevel();
        level.platforms.push_back(box(2.0f, 1.1f, 1.0f, 2.0f));  // wall from x = 1.5, standing on the floor
        Simulation sim = load(level);
        settle(sim);
        const float floorTop = topOf(sim.platforms()[0]);
        for (int i = 0; i < 120; ++i) tick(sim, RIGHT);
        for (int i = 0; i < 60; ++i) {
            CAPTURE(i);
            tick(sim, RIGHT);
            REQUIRE(sim.player().grounded);
            REQUIRE(feet(sim) == doctest::Approx(floorTop));
            REQUIRE(sim.player().position.x + sim.player().size.x * 0.5f == doctest::Approx(1.5f));
        }
    }
}

TEST_CASE("jump apex heights match the tuned feel") {
    // Highest feet position above the takeoff point with jump held, from a standing start. The values are what the
    // integrator produced before the sim split (same takeoff and flight); the levels are built around them.
    // Update them only when retuning on purpose.
    CHECK(apexAboveTakeoff(false) == doctest::Approx(0.909271f).epsilon(1e-4));
    CHECK(apexAboveTakeoff(true) == doctest::Approx(1.129966f).epsilon(1e-4));
}

TEST_CASE("the same inputs replay to the same state") {
    LevelSpec level = floorLevel({-6.0f, 0.6f});
    level.platforms.push_back(box(0.0f, 1.2f, 2.0f, 0.2f));
    level.goals = {box(1.5f, 0.6f, 1.0f, 1.0f)};
    level.bounds = LevelBounds{{-5.0f, -5.0f}, {6.0f, 5.0f}};

    // Back and forth over the floor (x stays within about [-6, 3]), jumping, pounding / hovering, switching.
    const auto run = [&level](Events& log) {
        Simulation sim = load(level);
        for (int t = 0; t < 900; ++t) {
            const int phase = t % 150;
            InputState in = (t / 200) % 2 == 0 ? RIGHT : LEFT;
            in.jump = phase >= 20 && phase < 32;
            in.abilityKey = phase == 45;
            if (t == 300 || t == 600) sim.switchCharacter();
            const Events events = tick(sim, in);
            log.insert(log.end(), events.begin(), events.end());
        }
        return sim;
    };

    Events logA;
    Events logB;
    const Simulation a = run(logA);
    const Simulation b = run(logB);
    REQUIRE(logA.size() == logB.size());
    for (std::size_t i = 0; i < logA.size(); ++i) {
        CAPTURE(i);
        REQUIRE(logA[i].type == logB[i].type);
        REQUIRE(logA[i].position.x == logB[i].position.x);
        REQUIRE(logA[i].position.y == logB[i].position.y);
    }
    CHECK(a.player().position.x == b.player().position.x);
    CHECK(a.player().position.y == b.player().position.y);
    CHECK(a.camera().x == b.camera().x);
    // The script really exercised the mechanics.
    CHECK(count(logA, SimEventType::Jumped) >= 5);
    CHECK(count(logA, SimEventType::PoundStarted) >= 1);
    CHECK(count(logA, SimEventType::HoverStarted) >= 1);
    CHECK(count(logA, SimEventType::GoalReached) == 1);
}

// --- Courier entities: hazards, payload, terminals -------------------------------------------------------------

namespace {

Hazard staticHazard(float x, float y, float w, float h, std::string id = "") {
    return Hazard{std::move(id), {x, y}, {w, h}, x, x, 0.0f, true, 1.0f};
}

Hazard patrolHazard(float x, float y, float w, float h, float x0, float x1, float speed) {
    return Hazard{"", {x, y}, {w, h}, x0, x1, speed, true, 1.0f};
}

// Sitting on floorLevel's floor (top 0.1).
Payload payloadAt(float x) { return Payload{{x, 0.3f}, {0.4f, 0.4f}, {0.0f, 0.0f}, false}; }

Terminal terminalAt(float x, std::string target) { return Terminal{{x, 0.5f}, {0.6f, 0.8f}, std::move(target), false}; }

// Walk right (or left) until `type` fires; returns that tick's events. Fails after `limit` ticks.
Events walkUntil(Simulation& sim, SimEventType type, const InputState& input = RIGHT, int limit = 600) {
    for (int i = 0; i < limit; ++i) {
        Events events = tick(sim, input);
        if (has(events, type)) return events;
    }
    FAIL("event never fired");
    return {};
}

void requireCarriedOnTop(const Simulation& sim) {
    REQUIRE(sim.payload().has_value());
    const Payload& payload = *sim.payload();
    const PlayerBody& body = sim.player();
    REQUIRE(payload.carried);
    REQUIRE(payload.position.x == body.position.x);
    REQUIRE(payload.position.y == doctest::Approx(body.position.y + (body.size.y + payload.size.y) * 0.5f));
}

} // namespace

TEST_CASE("touching a hazard puts the player back at spawn, at rest") {
    LevelSpec level = floorLevel();
    level.hazards = {staticHazard(3.0f, 0.4f, 0.6f, 0.6f)};
    Simulation sim = load(level);
    settle(sim);

    const Events events = walkUntil(sim, SimEventType::Respawned);
    CHECK(count(events, SimEventType::Respawned) == 1);
    const SimEvent hit = *std::find_if(events.begin(), events.end(), [](const SimEvent& e) { return e.type == SimEventType::Respawned; });
    CHECK(hit.position.x > 3.0f - 0.6f);  // reported where it happened...
    CHECK(sim.player().position.x == 0.0f);  // ...but the player is already back
    CHECK(sim.player().position.y == 0.6f);
    CHECK(sim.player().velocity.x == 0.0f);
    CHECK(sim.player().velocity.y == 0.0f);
    CHECK(sim.hazards()[0].enabled);  // hazards keep their state

    settle(sim);  // and it plays on from there
    CHECK(sim.player().position.x == 0.0f);
}

TEST_CASE("a static hazard (speed 0) does not move, a patrol stays inside [x0, x1] and turns at both ends") {
    LevelSpec level = floorLevel({-15.0f, 0.6f});
    level.hazards = {
        staticHazard(8.0f, 0.4f, 0.8f, 0.6f),
        patrolHazard(3.0f, 0.4f, 0.8f, 0.6f, 2.0f, 4.0f, 1.5f),
        patrolHazard(9.0f, 0.4f, 0.8f, 0.6f, 12.0f, 10.0f, -2.0f),  // reversed endpoints, negative speed, start outside
    };
    Simulation sim = load(level);
    CHECK(sim.hazards()[2].x0 == 10.0f);
    CHECK(sim.hazards()[2].x1 == 12.0f);
    CHECK(sim.hazards()[2].position.x == 10.0f);  // clamped into the range

    float minX = 1e9f;
    float maxX = -1e9f;
    for (int i = 0; i < 600; ++i) {
        CAPTURE(i);
        tick(sim);
        REQUIRE(sim.hazards()[0].position.x == 8.0f);
        for (std::size_t h = 1; h < 3; ++h) {
            const Hazard& hazard = sim.hazards()[h];
            REQUIRE(hazard.position.x >= hazard.x0);
            REQUIRE(hazard.position.x <= hazard.x1);
            REQUIRE(hazard.position.y == 0.4f);
        }
        minX = std::min(minX, sim.hazards()[1].position.x);
        maxX = std::max(maxX, sim.hazards()[1].position.x);
    }
    CHECK(minX == 2.0f);
    CHECK(maxX == 4.0f);
}

TEST_CASE("the payload is picked up on overlap and rides on top of the player, through a jump") {
    LevelSpec level = floorLevel();
    level.payload = payloadAt(2.0f);
    Simulation sim = load(level);
    settle(sim);
    REQUIRE_FALSE(sim.payload()->carried);
    CHECK(sim.payload()->origin.x == 2.0f);

    const Events pickup = walkUntil(sim, SimEventType::PayloadPickedUp);
    CHECK(count(pickup, SimEventType::PayloadPickedUp) == 1);
    requireCarriedOnTop(sim);

    tick(sim, JUMP);
    REQUIRE_FALSE(sim.player().grounded);
    float highest = sim.player().position.y;
    int ticks = 0;
    while (!sim.player().grounded) {
        REQUIRE(++ticks < 120);
        const Events events = tick(sim, InputState{false, true, true, false, false});
        CHECK_FALSE(has(events, SimEventType::PayloadPickedUp));  // never dropped and picked up again
        requireCarriedOnTop(sim);
        highest = std::max(highest, sim.player().position.y);
    }
    CHECK(highest > 0.5f + 0.5f);
    for (int i = 0; i < 30; ++i) {
        tick(sim, LEFT);
        requireCarriedOnTop(sim);
    }
}

TEST_CASE("with a payload in the level, the goal fires only while it is carried, and once") {
    LevelSpec level = floorLevel();
    level.goals = {box(3.0f, 0.6f, 1.0f, 1.0f)};  // x in [2.5, 3.5]
    level.payload = payloadAt(6.0f);
    Simulation sim = load(level);
    settle(sim);

    int signals = 0;
    bool pickedUp = false;
    while (!pickedUp) {
        const Events events = tick(sim, RIGHT);
        signals += count(events, SimEventType::GoalReached);
        pickedUp = has(events, SimEventType::PayloadPickedUp);
        REQUIRE(sim.player().position.x < 8.0f);
    }
    REQUIRE(sim.player().position.x > 4.0f);  // walked through the goal empty-handed
    CHECK(signals == 0);

    for (int i = 0; i < 240; ++i) signals += count(tick(sim, LEFT), SimEventType::GoalReached);
    REQUIRE(sim.player().position.x < 2.0f);  // back through it, carrying
    CHECK(signals == 1);
    for (int i = 0; i < 240; ++i) signals += count(tick(sim, RIGHT), SimEventType::GoalReached);
    CHECK(signals == 1);
}

TEST_CASE("respawning drops the payload back on its pad") {
    LevelSpec level = floorLevel();
    level.payload = payloadAt(2.0f);
    level.hazards = {staticHazard(5.0f, 0.4f, 0.6f, 0.6f)};
    Simulation sim = load(level);
    settle(sim);

    walkUntil(sim, SimEventType::PayloadPickedUp);
    REQUIRE(sim.payload()->carried);
    walkUntil(sim, SimEventType::Respawned);
    CHECK_FALSE(sim.payload()->carried);
    CHECK(sim.payload()->position.x == 2.0f);
    CHECK(sim.payload()->position.y == 0.3f);

    // Not carried until touched again: standing at spawn leaves it on the pad.
    for (int i = 0; i < 60; ++i) {
        tick(sim);
        REQUIRE_FALSE(sim.payload()->carried);
        REQUIRE(sim.payload()->position.x == 2.0f);
    }
    walkUntil(sim, SimEventType::PayloadPickedUp);
    CHECK(sim.payload()->carried);

    sim.loadLevel(level);  // a reload resets it too
    CHECK_FALSE(sim.payload()->carried);
    CHECK(sim.payload()->position.x == 2.0f);
}

TEST_CASE("a terminal under Volts disables its hazard; under Bolts it does nothing") {
    LevelSpec level = floorLevel({2.0f, 0.6f});  // standing on the terminal
    level.terminals = {terminalAt(2.0f, "right")};
    level.hazards = {staticHazard(-6.0f, 0.4f, 0.6f, 0.6f, "left"), staticHazard(6.0f, 0.4f, 0.6f, 0.6f, "right")};

    SUBCASE("Bolts: nothing, and a grounded Bolts press is not a pound either") {
        Simulation sim = load(level);
        settle(sim);
        const Events events = tick(sim, ABILITY);
        CHECK_FALSE(has(events, SimEventType::TerminalUsed));
        CHECK_FALSE(sim.terminals()[0].used);
        CHECK(sim.hazards()[1].enabled);
        CHECK(sim.abilityState() == AbilityState::Ready);
        CHECK(has(walkUntil(sim, SimEventType::Respawned), SimEventType::Respawned));  // the hazard still bites
    }
    SUBCASE("Volts: the targeted hazard goes off, the ability is untouched, the way is clear") {
        Simulation sim = load(level);
        sim.switchCharacter();
        settle(sim);
        const Events events = tick(sim, ABILITY);
        CHECK(count(events, SimEventType::TerminalUsed) == 1);
        CHECK_FALSE(has(events, SimEventType::HoverStarted));
        CHECK(sim.terminals()[0].used);
        CHECK_FALSE(sim.hazards()[1].enabled);
        CHECK(sim.hazards()[0].enabled);  // only the target
        CHECK(sim.abilityState() == AbilityState::Ready);

        for (int i = 0; i < 240; ++i) REQUIRE_FALSE(has(tick(sim, RIGHT), SimEventType::Respawned));
        CHECK(sim.player().position.x > 8.0f);
    }
    SUBCASE("Volts in the air over it: the press is the terminal's, not a hover") {
        Simulation sim = load(level);
        sim.switchCharacter();
        settle(sim);
        tick(sim, JUMP);
        tick(sim, IDLE);
        tick(sim, IDLE);
        REQUIRE_FALSE(sim.player().grounded);
        const Events events = tick(sim, ABILITY);
        CHECK(count(events, SimEventType::TerminalUsed) == 1);
        CHECK_FALSE(has(events, SimEventType::HoverStarted));
        CHECK(sim.abilityState() == AbilityState::Ready);
        CHECK_FALSE(sim.hazards()[1].enabled);
    }
}

TEST_CASE("the terminal shares the ability key without stealing it") {
    LevelSpec level = floorLevel({-2.0f, 0.6f});
    level.terminals = {terminalAt(0.0f, "gate")};  // x in [-0.3, 0.3]
    level.hazards = {staticHazard(6.0f, 0.4f, 0.6f, 0.6f, "gate")};
    Simulation sim = load(level);
    sim.switchCharacter();
    settle(sim);

    // Airborne away from the terminal, E is still hover.
    tick(sim, JUMP);
    for (int i = 0; i < 5; ++i) tick(sim, IDLE);
    const Events hover = tick(sim, ABILITY);
    CHECK(count(hover, SimEventType::HoverStarted) == 1);
    CHECK_FALSE(has(hover, SimEventType::TerminalUsed));
    CHECK_FALSE(sim.terminals()[0].used);
    settle(sim);
    REQUIRE(sim.abilityState() == AbilityState::Cooldown);

    // Walk onto the terminal while hover is still cooling down: the terminal works anyway.
    while (sim.player().position.x < -0.1f) tick(sim, RIGHT);
    for (int i = 0; i < 10; ++i) tick(sim, IDLE);
    REQUIRE(std::abs(sim.player().position.x) < 0.5f);
    REQUIRE(sim.abilityState() == AbilityState::Cooldown);
    CHECK(count(tick(sim, ABILITY), SimEventType::TerminalUsed) == 1);
    CHECK_FALSE(sim.hazards()[0].enabled);
    CHECK(sim.abilityState() == AbilityState::Cooldown);  // not reset, not consumed

    // A used terminal hands the key back to the ability.
    for (int i = 0; i < 150 && sim.abilityState() != AbilityState::Ready; ++i) tick(sim, IDLE);
    REQUIRE(sim.abilityState() == AbilityState::Ready);
    tick(sim, JUMP);
    tick(sim, IDLE);
    const Events again = tick(sim, ABILITY);
    CHECK(count(again, SimEventType::HoverStarted) == 1);
    CHECK_FALSE(has(again, SimEventType::TerminalUsed));
}

// --- Broadphase: the platform grid only narrows the walk ------------------------------------------------------

TEST_CASE("a short fall onto a thin platform lands the same with hundreds of distant platforms in the level") {
    // Feet 1 unit above a 0.2-thick platform (top 0.1). The crowd is 0.2 thick or more, so the thinnest platform
    // (and with it the substep count) is the same in both levels, and none of it is within 10 units of the fall.
    LevelSpec solo;
    solo.spawn = Vec2{0.0f, 1.5f};
    solo.platforms = {box(0.0f, 0.0f, 2.0f, 0.2f)};
    LevelSpec crowded = solo;
    for (int i = 0; i < 300; ++i) {
        const float x = (i % 2 == 0 ? 12.0f : -312.0f) + static_cast<float>((i / 2) % 50) * 6.0f;
        const float y = -40.0f + static_cast<float>(i / 100) * 30.0f + static_cast<float>(i % 7) * 1.5f;
        crowded.platforms.push_back(box(x, y, 1.0f + static_cast<float>(i % 5) * 0.5f, 0.2f + static_cast<float>(i % 3) * 0.3f));
    }
    REQUIRE(crowded.platforms.size() == 301);

    Simulation a = load(solo);
    Simulation b = load(crowded);
    // The grid is what keeps the crowd out of the resolve: at the spawn, only the floor is a candidate.
    std::vector<int> candidates;
    b.platformGrid().query(b.player().position, b.player().size, candidates);
    CHECK(candidates.size() < 5);

    int landedA = -1;
    int landedB = -1;
    for (int t = 1; t <= 120; ++t) {
        CAPTURE(t);
        if (has(tick(a), SimEventType::Landed) && landedA < 0) landedA = t;
        if (has(tick(b), SimEventType::Landed) && landedB < 0) landedB = t;
        REQUIRE(a.player().position.x == b.player().position.x);
        REQUIRE(a.player().position.y == b.player().position.y);
        REQUIRE(a.player().velocity.y == b.player().velocity.y);
        REQUIRE(a.player().grounded == b.player().grounded);
    }
    REQUIRE(landedA > 1);
    CHECK(landedB == landedA);
    CHECK(feet(b) == doctest::Approx(0.1f));
}

TEST_CASE("overlapping platforms push the player out in ascending index order, like a walk over the list") {
    // `tall` (top 2.0) pushes a body whose centre is above its own up; `ceiling` pushes one whose centre is below
    // its own down. Which one acts first decides where the body ends up. First tick from rest: gravity moves the
    // spawn down by ~0.003, too little to change any of the overlaps below.
    const Platform tall = box(0.0f, 0.0f, 2.0f, 4.0f);
    const float halfH = 0.4f;  // PlayerBody height 0.8
    const auto run = [](const Platform& first, const Platform& second, float spawnY) {
        LevelSpec level;
        level.spawn = Vec2{0.0f, spawnY};
        level.platforms = {first, second};
        Simulation sim = load(level);
        tick(sim);
        return sim;
    };
    const auto above = [halfH](const Platform& p) { return p.position.y + (2.0f * halfH + p.size.y) * 0.5f; };
    const auto below = [halfH](const Platform& p) { return p.position.y - (2.0f * halfH + p.size.y) * 0.5f; };
    const float sideX = -(0.5f + tall.size.x) * 0.5f;  // flush left of either platform (both 2 wide, centred on 0)

    SUBCASE("both overlapping from the start") {
        const Platform ceiling = box(0.0f, 2.3f, 2.0f, 0.2f);  // y in [2.2, 2.4]
        const float spawnY = 1.85f;                            // y in [1.45, 2.25]: inside both
        {
            // tall: up to 2.4, now centred above the ceiling's centre, so the ceiling pushes it up again, to rest.
            const Simulation sim = run(tall, ceiling, spawnY);
            CHECK(sim.player().position.y == above(ceiling));
            CHECK(sim.player().position.x == 0.0f);
            CHECK(sim.player().grounded);
        }
        {
            // ceiling: down to 1.8, then tall: up to 2.4, under the ceiling, which the horizontal pass then resolves.
            const Simulation sim = run(ceiling, tall, spawnY);
            CHECK(sim.player().position.y == above(tall));
            CHECK(sim.player().position.x == sideX);
        }
    }
    SUBCASE("a push carries the body into a platform it did not touch before, in another grid cell") {
        const Platform ceiling = box(0.0f, 2.5f, 2.0f, 0.2f);  // y in [2.4, 2.6]
        const float spawnY = 1.5f;                             // y in [1.1, 1.9]: inside tall only
        {
            // The first query cannot see the ceiling: it is only reached after tall's push, so the walk must look again.
            Simulation probe;
            LevelSpec level;
            level.spawn = Vec2{0.0f, spawnY};
            level.platforms = {tall, ceiling};
            probe.loadLevel(level);
            std::vector<int> candidates;
            probe.platformGrid().query(probe.player().position, probe.player().size, candidates);
            REQUIRE(candidates == std::vector<int>{0});
        }
        {
            // tall: up to 2.4, into the ceiling (centre below its centre), which pushes it down to 2.0; the horizontal
            // pass then finds tall overlapping and moves the body off its side.
            const Simulation sim = run(tall, ceiling, spawnY);
            CHECK(sim.player().position.y == below(ceiling));
            CHECK(sim.player().position.x == sideX);
        }
        {
            // ceiling first: not touched yet, so its turn has passed; tall then pushes the body up to 2.4, into the
            // ceiling, and the vertical pass stops there. The horizontal pass finds the ceiling and moves the body aside.
            const Simulation sim = run(ceiling, tall, spawnY);
            CHECK(sim.player().position.y == above(tall));
            CHECK(sim.player().position.x == sideX);
        }
    }
}

// --- Checkpoints -----------------------------------------------------------------------------------------------

namespace {

// A trigger the player's resting centre height (0.5 on floorLevel) sits in the middle of. Walking in from x = 0 enters it
// at x ~ 2.25; the player (0.5 wide) has left it again once x > 3.75.
Platform checkpointAt(float x) { return box(x, 0.5f, 1.0f, 1.0f); }

int checkpointEvents(const Events& events) { return count(events, SimEventType::CheckpointReached); }

// Floor, checkpoint 0 at x = 3 and a static hazard at x = 6 (the player is clear of it until x > 5.45).
LevelSpec checkpointLevel() {
    LevelSpec level = floorLevel();
    level.checkpoints = {checkpointAt(3.0f)};
    level.hazards = {staticHazard(6.0f, 0.4f, 0.6f, 0.6f)};
    return level;
}

} // namespace

TEST_CASE("overlapping a checkpoint moves the respawn point to its centre and says which one") {
    LevelSpec level = floorLevel();
    level.checkpoints = {checkpointAt(3.0f), checkpointAt(8.0f)};
    Simulation sim = load(level);
    settle(sim);
    CHECK(sim.respawnPoint().x == 0.0f);
    CHECK(sim.activeCheckpoint() == -1);

    const Events events = walkUntil(sim, SimEventType::CheckpointReached);
    REQUIRE(checkpointEvents(events) == 1);
    const SimEvent reached = *std::find_if(events.begin(), events.end(), [](const SimEvent& e) { return e.type == SimEventType::CheckpointReached; });
    CHECK(reached.index == 0);
    CHECK(sim.activeCheckpoint() == 0);
    CHECK(sim.respawnPoint().x == 3.0f);
    CHECK(sim.respawnPoint().y == 0.5f);

    // Only checkpoints entered count: the later one takes over, the earlier is not restored by walking back.
    const Events second = walkUntil(sim, SimEventType::CheckpointReached);
    REQUIRE(checkpointEvents(second) == 1);
    CHECK(second.front().index == 1);
    CHECK(sim.activeCheckpoint() == 1);
    CHECK(sim.respawnPoint().x == 8.0f);
}

TEST_CASE("a checkpoint fires once while the player stays in it, and again after they leave and come back") {
    Simulation sim = load(checkpointLevel());
    settle(sim);

    int fired = checkpointEvents(walkUntil(sim, SimEventType::CheckpointReached));
    REQUIRE(fired == 1);
    // Keep touching it: coast to a stop and stand still, then step about inside it.
    for (int i = 0; i < 60; ++i) fired += checkpointEvents(tick(sim));
    for (int i = 0; i < 6; ++i) fired += checkpointEvents(tick(sim, LEFT));
    for (int i = 0; i < 6; ++i) fired += checkpointEvents(tick(sim, RIGHT));
    REQUIRE(sim.player().position.x > 2.5f - 0.25f);
    REQUIRE(sim.player().position.x < 3.5f + 0.25f);
    CHECK(fired == 1);

    // Out the right side (hazard is further on), then back in: re-armed.
    for (int i = 0; i < 400 && sim.player().position.x <= 4.2f; ++i) fired += checkpointEvents(tick(sim, RIGHT));
    REQUIRE(sim.player().position.x > 4.2f);
    for (int i = 0; i < 20; ++i) fired += checkpointEvents(tick(sim));
    CHECK(fired == 1);
    fired += checkpointEvents(walkUntil(sim, SimEventType::CheckpointReached, LEFT));
    CHECK(fired == 2);
}

TEST_CASE("a hazard hit respawns at the latest checkpoint, at rest, without re-announcing it") {
    Simulation sim = load(checkpointLevel());
    settle(sim);
    walkUntil(sim, SimEventType::CheckpointReached);

    const Events events = walkUntil(sim, SimEventType::Respawned);
    CHECK(checkpointEvents(events) == 0);
    CHECK(sim.player().position.x == 3.0f);
    CHECK(sim.player().position.y == 0.5f);
    CHECK(sim.player().velocity.x == 0.0f);
    CHECK(sim.player().velocity.y == 0.0f);
    CHECK(sim.activeCheckpoint() == 0);

    // Standing on the point it put the player back at is not a new arrival; and it can happen again.
    int fired = 0;
    for (int i = 0; i < 30; ++i) fired += checkpointEvents(tick(sim));
    CHECK(fired == 0);
    walkUntil(sim, SimEventType::Respawned);
    CHECK(sim.player().position.x == 3.0f);
    CHECK(sim.hazards()[0].enabled);  // a respawn still resets nothing but the player (and payload)
}

TEST_CASE("without checkpoints a hazard hit still respawns at the level spawn") {
    LevelSpec level = floorLevel();
    level.hazards = {staticHazard(6.0f, 0.4f, 0.6f, 0.6f)};
    Simulation sim = load(level);
    settle(sim);
    CHECK(sim.checkpoints().empty());
    CHECK(sim.activeCheckpoint() == -1);

    walkUntil(sim, SimEventType::Respawned);
    CHECK(sim.player().position.x == 0.0f);
    CHECK(sim.player().position.y == 0.6f);
    CHECK(sim.activeCheckpoint() == -1);
    CHECK(sim.respawnPoint().x == 0.0f);
}

TEST_CASE("a respawn at a checkpoint still puts the payload back on its pad and keeps the carry rule") {
    LevelSpec level = checkpointLevel();
    level.payload = payloadAt(1.0f);                // behind the checkpoint
    level.goals = {box(7.5f, 0.6f, 1.0f, 1.0f)};    // beyond the hazard at x = 6
    Simulation sim = load(level);
    settle(sim);

    walkUntil(sim, SimEventType::PayloadPickedUp);
    walkUntil(sim, SimEventType::CheckpointReached);
    requireCarriedOnTop(sim);
    walkUntil(sim, SimEventType::Respawned);

    CHECK(sim.player().position.x == 3.0f);
    REQUIRE(sim.payload().has_value());
    CHECK_FALSE(sim.payload()->carried);
    CHECK(sim.payload()->position.x == 1.0f);

    // Nothing carried, so the goal is inert; walking back over the pad picks the payload up again.
    int goals = 0;
    for (int i = 0; i < 60; ++i) goals += count(tick(sim, LEFT), SimEventType::GoalReached);
    CHECK(sim.payload()->carried);
    CHECK(goals == 0);
}

TEST_CASE("loadLevel forgets the checkpoint; restoreCheckpoint re-applies a saved one") {
    LevelSpec level = checkpointLevel();
    Simulation sim = load(level);
    settle(sim);
    walkUntil(sim, SimEventType::CheckpointReached);
    REQUIRE(sim.activeCheckpoint() == 0);

    sim.loadLevel(level);  // a pure reset
    CHECK(sim.activeCheckpoint() == -1);
    CHECK(sim.respawnPoint().x == 0.0f);
    CHECK(sim.player().position.x == 0.0f);

    SUBCASE("a valid index puts the player on it, at rest, camera included, and fires nothing") {
        REQUIRE(sim.restoreCheckpoint(0));
        CHECK(sim.activeCheckpoint() == 0);
        CHECK(sim.respawnPoint().x == 3.0f);
        CHECK(sim.player().position.x == 3.0f);
        CHECK(sim.player().position.y == 0.5f);
        CHECK(sim.player().velocity.x == 0.0f);
        CHECK(sim.camera().x == 3.0f);
        CHECK(drain(sim).empty());

        int fired = 0;
        for (int i = 0; i < 30; ++i) fired += checkpointEvents(tick(sim));
        CHECK(fired == 0);  // already standing in it
        walkUntil(sim, SimEventType::Respawned);
        CHECK(sim.player().position.x == 3.0f);  // and the hazard sends it back there, not to the spawn
    }

    SUBCASE("an index the level does not have changes nothing") {
        CHECK_FALSE(sim.restoreCheckpoint(1));
        CHECK_FALSE(sim.restoreCheckpoint(-1));
        CHECK(sim.activeCheckpoint() == -1);
        CHECK(sim.respawnPoint().x == 0.0f);
        CHECK(sim.player().position.x == 0.0f);
    }
}

// --- Traversal verbs: one-way floors, moving platforms, launchers ------------------------------------------------

namespace {

Platform oneWay(Platform platform) {
    platform.oneWay = true;
    return platform;
}

Platform patrolling(Platform platform, Vec2 from, Vec2 to, float speed) {
    platform.patrol = PlatformPatrol{from, to, speed};
    return platform;
}

Launcher launcherAt(float x, float y, float w, float h, Vec2 velocity) { return Launcher{{x, y}, {w, h}, velocity}; }

bool boxesOverlapForTest(const Simulation& sim, const Launcher& launcher) {
    const PlayerBody& body = sim.player();
    return std::abs(body.position.x - launcher.position.x) < (body.size.x + launcher.size.x) * 0.5f &&
           std::abs(body.position.y - launcher.position.y) < (body.size.y + launcher.size.y) * 0.5f;
}

const SimEvent& first(const Events& events, SimEventType type) {
    const auto it = std::find_if(events.begin(), events.end(), [type](const SimEvent& e) { return e.type == type; });
    REQUIRE(it != events.end());
    return *it;
}

// Highest feet position above the launch point, idle from the launch on (no jump key, so nothing can cut it).
float apexAfterLaunch(float vy) {
    LevelSpec level = floorLevel();
    level.launchers = {launcherAt(2.0f, 0.3f, 1.0f, 0.4f, {0.0f, vy})};  // low, so falling back into it comes late
    Simulation sim = load(level);
    settle(sim);
    walkUntil(sim, SimEventType::Launched);
    REQUIRE(sim.player().velocity.y == vy);
    const float start = feet(sim);
    float best = start;
    for (int i = 0; i < 600 && sim.player().velocity.y > -1.0f; ++i) {
        tick(sim);
        best = std::max(best, feet(sim));
    }
    return best - start;
}

// The same flight integrated by hand: after a launch, every tick applies gravity and then moves (no takeoff tick).
float integratedApex(float vy) {
    float y = 0.0f;
    float best = 0.0f;
    for (int i = 0; i < 600 && vy > -1.0f; ++i) {
        vy += plainGravityStep(vy);
        y += vy * DT;
        best = std::max(best, y);
    }
    return best;
}

} // namespace

TEST_CASE("platforms without the new fields stay solid and static") {
    LevelSpec level = floorLevel();
    level.platforms.push_back(box(0.0f, 1.0f, 4.0f, 0.2f));
    level.platforms.push_back(patrolling(box(6.0f, 1.0f, 2.0f, 0.2f), {6.0f, 1.0f}, {9.0f, 1.0f}, 0.0f));  // speed 0
    level.platforms.push_back(patrolling(box(12.0f, 1.0f, 2.0f, 0.2f), {12.0f, 1.0f}, {12.0f, 1.0f}, 2.0f));  // no path
    Simulation sim = load(level);
    CHECK(sim.movers().empty());
    for (int i = 0; i < 120; ++i) tick(sim);
    CHECK(sim.platforms()[2].position.x == 6.0f);
    CHECK(sim.platforms()[3].position.x == 12.0f);

    // A jump under the solid ledge stops at its underside.
    settle(sim);
    tick(sim, JUMP);
    float highestHead = 0.0f;
    for (int i = 0; i < 60; ++i) {
        tick(sim, JUMP);
        highestHead = std::max(highestHead, sim.player().position.y + sim.player().size.y * 0.5f);
    }
    CHECK(highestHead == doctest::Approx(0.9f));  // ledge bottom
}

TEST_CASE("a one-way floor lets a rising body through and catches it from above") {
    // Floor top 0.1; a one-way ledge with its top at 1.1. Standing, the head is at 0.9, just under it. Volts' jump
    // puts the feet at 1.23, above the top.
    LevelSpec level = floorLevel();
    level.platforms.push_back(oneWay(box(0.0f, 1.0f, 4.0f, 0.2f)));
    Simulation sim = load(level);
    sim.switchCharacter();
    settle(sim);
    const float ledgeTop = topOf(sim.platforms()[1]);

    tick(sim, JUMP);
    bool passedThrough = false;
    int landings = 0;
    for (int i = 0; i < 120; ++i) {
        CAPTURE(i);
        const Events events = tick(sim, JUMP);
        landings += count(events, SimEventType::Landed);
        // A solid ledge would hold the head at 0.9 (its underside).
        if (sim.player().position.y + sim.player().size.y * 0.5f > 0.9f + 1e-3f) passedThrough = true;
        if (sim.player().grounded) break;
    }
    CHECK(passedThrough);
    REQUIRE(sim.player().grounded);
    CHECK(landings == 1);
    CHECK(sim.groundPlatform() == 1);
    CHECK(feet(sim) == doctest::Approx(ledgeTop));

    // It holds the player like any floor.
    for (int i = 0; i < 120; ++i) {
        tick(sim);
        REQUIRE(sim.player().grounded);
        REQUIRE(feet(sim) == doctest::Approx(ledgeTop));
    }

    SUBCASE("walking off its edge starts coyote time") {
        for (int guard = 0; sim.player().grounded; ++guard) {
            REQUIRE(guard < 240);
            tick(sim, RIGHT);
        }
        CHECK(sim.coyoteTimer() > 0.0f);
    }
}

TEST_CASE("a one-way has no sides: walking into one at body height does not stop the player") {
    LevelSpec level = floorLevel();
    level.platforms.push_back(oneWay(box(2.0f, 0.5f, 0.6f, 0.6f)));
    Simulation sim = load(level);
    settle(sim);
    for (int i = 0; i < 120; ++i) {
        tick(sim, RIGHT);
        REQUIRE(sim.player().grounded);
        REQUIRE(feet(sim) == doctest::Approx(0.1f));
    }
    CHECK(sim.player().position.x > 3.0f);
}

TEST_CASE("a horizontal mover carries a rider standing on it") {
    // Mover 2 wide, top at 1.1, patrolling x in [0, 4] at 1 u/s. The player starts on it.
    LevelSpec level = floorLevel({0.0f, 1.6f});
    level.platforms.push_back(patrolling(box(0.0f, 1.0f, 2.0f, 0.2f), {0.0f, 1.0f}, {4.0f, 1.0f}, 1.0f));
    Simulation sim = load(level);
    REQUIRE(sim.movers().size() == 1);
    settle(sim);
    REQUIRE(sim.groundPlatform() == 1);

    const Platform& mover = sim.platforms()[1];
    const float startX = mover.position.x;
    const float offset = sim.player().position.x - mover.position.x;
    for (int i = 0; i < 60; ++i) {
        CAPTURE(i);
        const Events events = tick(sim);
        REQUIRE(sim.player().grounded);
        REQUIRE_FALSE(has(events, SimEventType::Landed));
        REQUIRE(feet(sim) == doctest::Approx(topOf(mover)));
    }
    CHECK(mover.position.x - startX == doctest::Approx(1.0f).epsilon(1e-3));
    CHECK(sim.player().position.x - mover.position.x == doctest::Approx(offset).epsilon(1e-4));
    CHECK(sim.player().velocity.x == 0.0f);  // carried, not walking

    // Through both turnarounds (and back), still on it at the same offset.
    for (int i = 0; i < 480; ++i) {
        tick(sim);
        REQUIRE(sim.player().grounded);
        REQUIRE(sim.platforms()[1].position.x >= 0.0f);
        REQUIRE(sim.platforms()[1].position.x <= 4.0f);
    }
    CHECK(sim.player().position.x - mover.position.x == doctest::Approx(offset).epsilon(1e-3));
}

TEST_CASE("a vertical mover lifts a rider without a jump, and lowers them again") {
    LevelSpec level = floorLevel({6.0f, 0.6f});
    level.platforms.push_back(patrolling(box(6.0f, 0.3f, 2.0f, 0.2f), {6.0f, 0.3f}, {6.0f, 3.0f}, 1.5f));
    Simulation sim = load(level);
    settle(sim);
    REQUIRE(sim.groundPlatform() == 1);

    const Platform& lift = sim.platforms()[1];
    float highest = feet(sim);
    int jumps = 0;
    int landings = 0;
    // 2.7 units at 1.5 u/s is 1.8 s up and 1.8 s down.
    for (int i = 0; i < 216; ++i) {
        CAPTURE(i);
        const Events events = tick(sim);
        jumps += count(events, SimEventType::Jumped);
        landings += count(events, SimEventType::Landed);
        REQUIRE(sim.player().grounded);
        REQUIRE(feet(sim) == doctest::Approx(topOf(lift)).epsilon(1e-4));
        highest = std::max(highest, feet(sim));
    }
    CHECK(jumps == 0);
    CHECK(landings == 0);
    CHECK(highest == doctest::Approx(3.1f).epsilon(1e-3));  // carried to the top of the path
    CHECK(feet(sim) < 0.5f);                                // and back down
}

TEST_CASE("a fast mover substeps: it cannot carry its rider through a thin floor") {
    // 60 u/s is a whole unit per tick, four times the half-thickness step. The mover itself goes through the floor
    // (movers follow their path); the rider is stopped on top of it.
    LevelSpec level = floorLevel({0.0f, 3.6f});
    level.platforms.push_back(patrolling(box(0.0f, 3.0f, 2.0f, 0.2f), {0.0f, 3.0f}, {0.0f, -6.0f}, 60.0f));
    Simulation sim = load(level);
    settle(sim);
    REQUIRE(sim.groundPlatform() == 1);
    for (int i = 0; i < 9; ++i) {
        tick(sim);
        REQUIRE(feet(sim) > 0.1f - 1e-3f);
    }
    REQUIRE(sim.platforms()[1].position.y == -6.0f);  // at the far end, well under the floor
    CHECK(sim.player().grounded);
    CHECK(sim.groundPlatform() == 0);
    CHECK(feet(sim) == doctest::Approx(0.1f));
}

TEST_CASE("movers push the player they run into, but never crush them against a static platform") {
    SUBCASE("descending onto a standing player: it passes through, the player stays on the floor") {
        LevelSpec level = floorLevel();
        level.platforms.push_back(patrolling(box(0.0f, 2.0f, 2.0f, 0.2f), {0.0f, 2.0f}, {0.0f, -1.0f}, 2.0f));
        Simulation sim = load(level);
        settle(sim);
        // 3 units at 2 u/s: 90 ticks down.
        for (int i = 0; i < 88; ++i) {
            CAPTURE(i);
            const Events events = tick(sim);
            REQUIRE_FALSE(has(events, SimEventType::Respawned));
            REQUIRE(sim.player().position.x == 0.0f);
            REQUIRE(feet(sim) == doctest::Approx(0.1f).epsilon(1e-3));
        }
        CHECK(sim.platforms()[1].position.y < -0.5f);
    }

    SUBCASE("sideways into a standing player: pushed along, then left at the wall while it passes") {
        LevelSpec level = floorLevel();
        level.platforms.push_back(box(3.0f, 1.0f, 0.4f, 2.0f));  // wall, its left face at 2.8
        level.platforms.push_back(patrolling(box(-3.0f, 0.4f, 0.6f, 0.6f), {-3.0f, 0.4f}, {5.0f, 0.4f}, 2.0f));
        Simulation sim = load(level);
        settle(sim);
        const float wallStop = 2.8f - sim.player().size.x * 0.5f;
        float furthest = 0.0f;
        for (int i = 0; sim.platforms()[2].position.x < 5.0f; ++i) {  // until it is well past the wall
            CAPTURE(i);
            REQUIRE(i < 300);
            const Events events = tick(sim);
            REQUIRE_FALSE(has(events, SimEventType::Respawned));
            REQUIRE(sim.player().position.x <= wallStop + 1e-4f);
            REQUIRE(feet(sim) > 0.1f - 1e-3f);
            furthest = std::max(furthest, sim.player().position.x);
        }
        CHECK(furthest == doctest::Approx(wallStop));
        CHECK(sim.player().position.x == doctest::Approx(wallStop));
    }

    SUBCASE("a one-way lift rising under a player picks them up") {
        LevelSpec level = floorLevel();
        level.platforms.push_back(oneWay(patrolling(box(0.0f, -0.5f, 2.0f, 0.2f), {0.0f, -0.5f}, {0.0f, 2.0f}, 1.0f)));
        Simulation sim = load(level);
        settle(sim);
        int landings = 0;
        for (int i = 0; i < 120; ++i) {
            landings += count(tick(sim), SimEventType::Landed);
            REQUIRE(sim.player().grounded);  // from the floor straight onto the lift: never airborne
        }
        CHECK(landings == 0);
        CHECK(sim.groundPlatform() == 1);
        CHECK(feet(sim) == doctest::Approx(topOf(sim.platforms()[1])));
        CHECK(feet(sim) > 1.0f);
    }
}

TEST_CASE("a launcher sets the authored velocity on the tick of overlap and fires once per entry") {
    LevelSpec level = floorLevel();
    level.launchers = {launcherAt(2.0f, 0.5f, 1.0f, 0.8f, {0.5f, 8.0f})};
    Simulation sim = load(level);
    settle(sim);

    const Events events = walkUntil(sim, SimEventType::Launched);
    CHECK(count(events, SimEventType::Launched) == 1);
    CHECK(first(events, SimEventType::Launched).index == 0);
    CHECK_FALSE(has(events, SimEventType::Landed));
    CHECK(sim.player().velocity.x == 0.5f);
    CHECK(sim.player().velocity.y == 8.0f);
    CHECK_FALSE(sim.player().grounded);
    CHECK(sim.coyoteTimer() <= 0.0f);  // no jump out of a launch

    // Still inside on the next tick: no second launch.
    const Events next = tick(sim);
    REQUIRE(boxesOverlapForTest(sim, sim.launchers()[0]));
    CHECK_FALSE(has(next, SimEventType::Launched));

    // Straight up and back down into it: it re-armed when the player left, so it fires again.
    int launches = 0;
    for (int i = 0; i < 240; ++i) launches += count(tick(sim), SimEventType::Launched);
    CHECK(launches >= 1);
}

TEST_CASE("launch apex follows the same gravity as the jump-apex cases") {
    CHECK(apexAfterLaunch(8.0f) == doctest::Approx(integratedApex(8.0f)).epsilon(1e-4));
    // A jump at the same speed rises the same, plus its takeoff tick (which moves before gravity starts).
    CHECK(apexAfterLaunch(CharacterStats::BOLTS_JUMP_STRENGTH) ==
          doctest::Approx(0.909271f - CharacterStats::BOLTS_JUMP_STRENGTH * DT).epsilon(1e-4));
}

TEST_CASE("letting go of jump does not cut a launch") {
    LevelSpec level = floorLevel();
    level.launchers = {launcherAt(0.0f, 1.6f, 2.0f, 0.4f, {0.0f, 8.0f})};  // over the spawn, entered on the way up
    Simulation sim = load(level);
    settle(sim);
    tick(sim, JUMP);
    walkUntil(sim, SimEventType::Launched, JUMP, 60);
    const float vy = sim.player().velocity.y;
    REQUIRE(vy == 8.0f);
    tick(sim, IDLE);  // the release edge
    CHECK(sim.player().velocity.y == doctest::Approx(vy + plainGravityStep(vy)));
}

TEST_CASE("a launcher replaces a ground pound's velocity without ending the pound") {
    LevelSpec level = floorLevel({0.0f, 5.0f});
    level.launchers = {launcherAt(0.0f, 2.0f, 2.0f, 0.4f, {0.0f, 6.0f})};
    Simulation sim = load(level);
    tick(sim);
    REQUIRE(has(tick(sim, ABILITY), SimEventType::PoundStarted));
    const Events events = walkUntil(sim, SimEventType::Launched, IDLE, 60);
    CHECK(sim.player().velocity.y == 6.0f);
    CHECK(sim.player().velocity.x == 0.0f);
    CHECK(sim.abilityState() == AbilityState::Active);
    CHECK_FALSE(has(events, SimEventType::PoundImpact));
}

TEST_CASE("a launcher and a hazard in the same box: the launch fires, then the hazard still respawns") {
    LevelSpec level = floorLevel();
    level.launchers = {launcherAt(2.0f, 0.5f, 1.0f, 0.8f, {0.0f, 8.0f})};
    level.hazards = {staticHazard(2.0f, 0.5f, 1.0f, 0.8f)};
    Simulation sim = load(level);
    settle(sim);
    const Events events = walkUntil(sim, SimEventType::Launched);
    REQUIRE(has(events, SimEventType::Respawned));
    const auto order = [&events](SimEventType type) {
        return std::find_if(events.begin(), events.end(), [type](const SimEvent& e) { return e.type == type; }) - events.begin();
    };
    CHECK(order(SimEventType::Launched) < order(SimEventType::Respawned));
    CHECK(sim.player().position.x == 0.0f);
    CHECK(sim.player().velocity.y == 0.0f);
}

TEST_CASE("a rider who also stands on a static platform is not dragged sideways by the mover") {
    // The mover slides 0.5 into a static dock at the same height (the mover is index 0, so it is the platform the
    // vertical resolve lands on). Standing over both, the player stays put while it pulls away; fully on it, they ride.
    LevelSpec level;
    level.spawn = Vec2{-0.2f, 0.6f};
    level.platforms = {
        patrolling(box(0.5f, 0.0f, 2.0f, 0.2f), {0.5f, 0.0f}, {5.0f, 0.0f}, 2.0f),
        box(-2.0f, 0.0f, 4.0f, 0.2f),
    };
    Simulation sim = load(level);
    settle(sim);
    REQUIRE(sim.groundPlatform() == 0);
    for (int i = 0; i < 60; ++i) {
        tick(sim);
        REQUIRE(sim.player().grounded);
    }
    CHECK(sim.player().position.x == -0.2f);
    CHECK(sim.platforms()[0].position.x > 2.0f);
}

// --- Kill plane and terminal fall speed ---------------------------------------------------------------------------

namespace {

// A ledge spanning x in [-5, 5] (top 0.1) with camera bounds down to y = -8, like test-1's gaps: walking right falls off.
LevelSpec ledgeLevel() {
    LevelSpec level;
    level.spawn = Vec2{4.0f, 0.6f};
    level.platforms = {box(0.0f, 0.0f, 10.0f, 0.2f)};
    level.bounds = LevelBounds{{-4.0f, -8.0f}, {52.0f, 8.0f}};
    return level;
}

// Walk right off the ledge of `level` and fall for up to `ticks` ticks. Returns the lowest centre height seen, the
// fastest fall seen, and every event.
struct FallTrace { float lowestY; float fastestVy; Events events; };
FallTrace fallOffLedge(Simulation& sim, int ticks) {
    FallTrace trace{sim.player().position.y, 0.0f, {}};
    for (int i = 0; i < ticks; ++i) {
        const Events events = tick(sim, i < 90 ? RIGHT : IDLE);
        trace.events.insert(trace.events.end(), events.begin(), events.end());
        trace.lowestY = std::min(trace.lowestY, sim.player().position.y);
        trace.fastestVy = std::min(trace.fastestVy, sim.player().velocity.y);
    }
    return trace;
}

}  // namespace

TEST_CASE("falling out of a level respawns the player, and the fall never gets deeper than the kill plane allows") {
    Simulation sim = load(ledgeLevel());
    settle(sim);
    REQUIRE(sim.killY().has_value());
    CHECK(*sim.killY() == doctest::Approx(-8.0f - Physics::KILL_MARGIN));

    const FallTrace trace = fallOffLedge(sim, 600);  // 10 s: the audit's probe reached y = -992 here
    CHECK(count(trace.events, SimEventType::Respawned) >= 1);
    // One tick below the plane at most terminal speed: a bounded overshoot, not a runaway fall.
    CHECK(trace.lowestY > *sim.killY() - 1.0f);
    CHECK(trace.fastestVy >= Physics::TERMINAL_FALL_SPEED);

    // The respawn is the ordinary one: at the spawn, at rest, in the air or on the ground, then settled again.
    const SimEvent& respawned = first(trace.events, SimEventType::Respawned);
    CHECK(respawned.position.y < *sim.killY());  // reported where it happened
    CHECK(sim.player().position.x == doctest::Approx(4.0f).epsilon(0.5));  // no longer off the ledge
    CHECK(sim.player().position.y > 0.0f);
}

TEST_CASE("a fall respawn snaps the camera to the respawn point and hands the player the usual respawn state") {
    LevelSpec level = ledgeLevel();
    level.camera.followY = true;
    Simulation sim = load(level);
    settle(sim);
    for (int i = 0; i < 400 && !has(tick(sim, RIGHT), SimEventType::Respawned); ++i) {}
    // Straight after the respawn tick the camera is at the spawn, not still down where the player fell.
    CHECK(sim.camera().x == doctest::Approx(4.0f).epsilon(0.01));
    CHECK(sim.player().velocity.x == 0.0f);
    CHECK(sim.player().velocity.y == 0.0f);
    CHECK(sim.abilityState() == AbilityState::Ready);
}

TEST_CASE("a fall respawns at the latest checkpoint, and puts a carried payload back on its pad") {
    LevelSpec level = ledgeLevel();
    level.spawn = Vec2{-4.0f, 0.6f};
    level.checkpoints = {checkpointAt(3.0f)};
    level.payload = Payload{{-4.0f, 0.6f}, {0.4f, 0.4f}, {-4.0f, 0.6f}, false};
    level.goals = {box(40.0f, 0.5f, 1.0f, 1.0f)};
    Simulation sim = load(level);
    settle(sim);
    tick(sim);
    REQUIRE(sim.payload()->carried);  // picked up on the spawn pad
    for (int i = 0; i < 400 && sim.activeCheckpoint() < 0; ++i) tick(sim, RIGHT);
    REQUIRE(sim.activeCheckpoint() == 0);

    const FallTrace trace = fallOffLedge(sim, 400);
    CHECK(count(trace.events, SimEventType::Respawned) >= 1);
    CHECK(sim.respawnPoint().x == doctest::Approx(3.0f));
    CHECK_FALSE(sim.payload()->carried);
}

TEST_CASE("an explicit killY replaces the default derived from bounds") {
    LevelSpec level = ledgeLevel();
    level.killY = -3.0f;
    Simulation sim = load(level);
    settle(sim);
    REQUIRE(sim.killY().has_value());
    CHECK(*sim.killY() == -3.0f);
    const FallTrace trace = fallOffLedge(sim, 300);
    CHECK(count(trace.events, SimEventType::Respawned) >= 1);
    CHECK(trace.lowestY > -3.0f - 1.0f);
}

TEST_CASE("without bounds the kill plane sits under the lowest platform, a mover counted at the low end of its path") {
    LevelSpec level;
    level.spawn = Vec2{0.0f, 0.6f};
    level.platforms = {box(0.0f, 0.0f, 10.0f, 0.2f)};
    CHECK(*load(level).killY() == doctest::Approx(-0.1f - Physics::KILL_MARGIN));

    level.platforms.push_back(patrolling(box(20.0f, -4.0f, 2.0f, 0.4f), {20.0f, -4.0f}, {20.0f, 3.0f}, 1.0f));
    CHECK(*load(level).killY() == doctest::Approx(-4.2f - Physics::KILL_MARGIN));  // its bottom at the path's low end

    level.platforms.clear();
    level.bounds.reset();
    CHECK_FALSE(load(level).killY().has_value());  // nothing to derive it from

    level.killY = -50.0f;
    CHECK(*load(level).killY() == -50.0f);  // explicit wins even with nothing else
}

TEST_CASE("a killY that is not a number falls back to the derived plane") {
    LevelSpec level = ledgeLevel();
    level.killY = std::nanf("");
    CHECK(*load(level).killY() == doctest::Approx(-8.0f - Physics::KILL_MARGIN));
}

TEST_CASE("a killY above the respawn point does not make the player respawn every tick") {
    LevelSpec level = floorLevel();
    level.killY = 5.0f;  // authoring mistake: the spawn is already below it
    Simulation sim = load(level);
    int respawns = 0;
    for (int i = 0; i < 120; ++i) respawns += count(tick(sim), SimEventType::Respawned);
    CHECK(respawns == 0);
    CHECK(sim.player().grounded);
}

TEST_CASE("standing on the ground never trips the kill plane, even when it sits just under the floor") {
    LevelSpec level = floorLevel();
    level.killY = 0.0f;  // the floor's top is at 0.1: the body (0.8 tall) is wholly above this
    Simulation sim = load(level);
    int respawns = 0;
    for (int i = 0; i < 120; ++i) respawns += count(tick(sim), SimEventType::Respawned);
    CHECK(respawns == 0);
}

TEST_CASE("gravity stops accelerating a fall at the terminal speed, and never slows an authored faster one") {
    LevelSpec level;  // nothing to land on, no bounds: no kill plane either
    level.spawn = Vec2{0.0f, 0.0f};
    Simulation sim = load(level);
    REQUIRE_FALSE(sim.killY().has_value());
    float vyBefore = 0.0f;
    for (int i = 0; i < 600; ++i) {
        tick(sim);
        REQUIRE(sim.player().velocity.y >= Physics::TERMINAL_FALL_SPEED);
        REQUIRE(sim.player().velocity.y <= vyBefore);  // still falling, never slowed
        vyBefore = sim.player().velocity.y;
    }
    CHECK(sim.player().velocity.y == Physics::TERMINAL_FALL_SPEED);
    // 10 s at a capped speed: about 200 units, not the ~2,400 an uncapped fall covers.
    CHECK(sim.player().position.y > -250.0f);
    CHECK(sim.player().position.y < -150.0f);
}

TEST_CASE("terminal speed does not change the arc of an ordinary jump or the ground pound") {
    Simulation sim = load(floorLevel({0.0f, 40.0f}));
    tick(sim);
    tick(sim, ABILITY);  // Bolts' pound
    CHECK(sim.player().velocity.y == CharacterStats::BOLTS_GROUND_POUND_SPEED + plainGravityStep(CharacterStats::BOLTS_GROUND_POUND_SPEED));
    CHECK(CharacterStats::BOLTS_GROUND_POUND_SPEED > Physics::TERMINAL_FALL_SPEED);
}

// --- Over-speed (launches) vs. held direction --------------------------------------------------------------------

namespace {

// High above a floor, a launcher around the spawn sends the player sideways at `vx` (no vertical speed). Long fall:
// the player is airborne for several seconds, long enough to watch the over-speed decay.
Simulation launchedSideways(float vx) {
    LevelSpec level = floorLevel({0.0f, 150.0f});
    level.launchers = {launcherAt(0.0f, 150.0f, 2.0f, 2.0f, {vx, 0.0f})};
    Simulation sim = load(level);
    const Events events = tick(sim);
    REQUIRE(has(events, SimEventType::Launched));
    REQUIRE_FALSE(sim.player().grounded);
    return sim;
}

}  // namespace

TEST_CASE("holding the launch direction keeps the over-speed and bleeds it exactly like letting go would") {
    Simulation held = launchedSideways(12.0f);
    Simulation coasting = launchedSideways(12.0f);
    const float start = held.player().velocity.x;
    REQUIRE(start == doctest::Approx(12.0f).epsilon(0.01));
    for (int i = 0; i < 60; ++i) {
        tick(held, RIGHT);
        tick(coasting, IDLE);
        REQUIRE(held.player().velocity.x == coasting.player().velocity.x);  // bit for bit
        REQUIRE_FALSE(held.player().grounded);
    }
    // The audit's probe: the next tick used to read 2.80 with the key held. A second in, it is still well over.
    CHECK(held.player().velocity.x > start - Physics::AIR_DECEL * 1.0f - 0.2f);
    CHECK(held.player().velocity.x > held.moveSpeed() + 5.0f);
}

TEST_CASE("an over-speed held in its own direction bleeds down to move speed and stays there") {
    Simulation sim = launchedSideways(12.0f);
    REQUIRE(sim.player().velocity.x > sim.moveSpeed());
    float previous = sim.player().velocity.x;
    int ticks = 0;
    while (sim.player().velocity.x > sim.moveSpeed() && ticks < 600) {
        tick(sim, RIGHT);
        REQUIRE(sim.player().velocity.x <= previous);  // only ever decays
        REQUIRE(sim.player().velocity.x >= sim.moveSpeed());  // and never undershoots it
        previous = sim.player().velocity.x;
        ++ticks;
    }
    REQUIRE(ticks < 600);
    // About (12 - 2.8) / AIR_DECEL seconds.
    CHECK(ticks == doctest::Approx((12.0f - sim.moveSpeed()) / Physics::AIR_DECEL / DT).epsilon(0.03));
    CHECK(sim.player().velocity.x == sim.moveSpeed());
    for (int i = 0; i < 30; ++i) {
        tick(sim, RIGHT);
        REQUIRE(sim.player().velocity.x == sim.moveSpeed());
    }
}

TEST_CASE("launched to the left, holding left does the same") {
    Simulation held = launchedSideways(-12.0f);
    Simulation coasting = launchedSideways(-12.0f);
    for (int i = 0; i < 60; ++i) {
        tick(held, LEFT);
        tick(coasting, IDLE);
        REQUIRE(held.player().velocity.x == coasting.player().velocity.x);
    }
    CHECK(held.player().velocity.x < -(held.moveSpeed() + 5.0f));
}

TEST_CASE("pushing against an over-speed brakes at the acceleration rate and can reverse it") {
    Simulation braking = launchedSideways(12.0f);
    Simulation coasting = launchedSideways(12.0f);
    for (int i = 0; i < 30; ++i) {
        tick(braking, LEFT);
        tick(coasting, IDLE);
    }
    CHECK(braking.player().velocity.x < coasting.player().velocity.x);  // steering against it takes speed off faster
    CHECK(braking.player().velocity.x == doctest::Approx(12.0f - Physics::AIR_ACCEL * 0.5f).epsilon(0.01));
    for (int i = 0; i < 600 && braking.player().velocity.x > -braking.moveSpeed(); ++i) tick(braking, LEFT);
    CHECK(braking.player().velocity.x == -braking.moveSpeed());  // ends at the ordinary limit the other way
}

TEST_CASE("walking still tops out at exactly the move speed, both ways") {
    Simulation sim = load(floorLevel());
    settle(sim);
    for (int i = 0; i < 120; ++i) tick(sim, RIGHT);
    CHECK(sim.player().velocity.x == sim.moveSpeed());
    for (int i = 0; i < 120; ++i) tick(sim, LEFT);
    CHECK(sim.player().velocity.x == -sim.moveSpeed());
}

// --- Numbers past any real level (found by tests/native/fuzz) ------------------------------------------------------
// A move that needs more substeps than an int holds takes the most there are, natively as in WASM (whose float to int
// conversion saturates; on x86 it gave INT_MIN, so no substep ran and the body stood still).

TEST_CASE("an absurdly fast launch moves the dog, like any other") {
    for (const float vy : {1e12f, 1e30f}) {
        CAPTURE(vy);
        LevelSpec level = floorLevel();
        level.launchers = {{{0.0f, 0.6f}, {2.0f, 1.0f}, {0.0f, vy}}};
        Simulation sim = load(level);
        for (int i = 0; i < 3; ++i) tick(sim);
        CHECK(sim.player().position.y > vy * DT * 0.5f);
    }
}

TEST_CASE("an absurdly fast mover moves, like any other") {
    LevelSpec level = floorLevel();
    Platform lift = box(0.0f, 100.0f, 2.0f, 0.2f);
    lift.patrol = PlatformPatrol{{0.0f, 100.0f}, {0.0f, 1e14f}, 1e13f};
    level.platforms.push_back(lift);
    Simulation sim = load(level);
    tick(sim);
    CHECK(sim.platforms()[1].position.y > 1e11f);
}
