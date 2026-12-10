#ifndef NATIVE_BOT_HPP
#define NATIVE_BOT_HPP

// A closed-loop driver for the native simulation, the C++ twin of `Bot` in tests/unit/wasmHarness.ts: every call runs
// ticks (handleInput, then update(1/60), as the game loop does), reads the simulation directly, and records the keys of
// every tick as input bits (replay::LEFT ...). The recording is the replay. Deterministic: the same plan always plays
// out the same way. A Bot is copyable (the simulation is plain data), which is what `hop` uses to look ahead.

#include <cmath>
#include <functional>
#include <stdexcept>
#include <string>
#include <vector>

#include "replay_codec.hpp"
#include "sim/Simulation.hpp"

class Bot {
public:
    explicit Bot(const LevelSpec& level, int maxTicks = 60 * 120) : maxTicks_(maxTicks) {
        // Game::loadLevel: load, drop the events, forget which keys were held.
        sim.loadLevel(level);
        sim.drainEvents(scratch_);
        sim.resyncInput();
    }

    Simulation sim;
    std::vector<int> keys;  // one entry per tick: the input bits
    bool completed = false;
    int completedAtTick = 0;
    int respawns = 0;  // Respawned events seen

    float x() const { return sim.player().position.x; }
    float y() const { return sim.player().position.y; }
    float feet() const { return sim.player().position.y - sim.player().size.y / 2.0f; }
    int ticks() const { return static_cast<int>(keys.size()); }

    // One tick with `bits` held.
    void step(int bits = 0) {
        if (ticks() >= maxTicks_) {
            throw std::runtime_error("plan ran past " + std::to_string(maxTicks_) + " ticks (at x " + std::to_string(x()) + ", y "
                                     + std::to_string(y()) + ")");
        }
        sim.handleInput(replay::inputOf(bits));
        sim.update(replay::STEP);
        keys.push_back(bits);
        sim.drainEvents(scratch_);
        for (const SimEvent& event : scratch_) {
            if (event.type == SimEventType::GoalReached && !completed) {
                completed = true;
                completedAtTick = ticks();
            }
            if (event.type == SimEventType::Respawned) ++respawns;
        }
    }

    Bot& hold(int bits, int count) {
        for (int i = 0; i < count; ++i) step(bits);
        return *this;
    }

    // Hold `bits` until `done` (checked before each tick); throws after `limit` ticks.
    template <typename Done>
    Bot& until(Done done, int bits = 0, int limit = 60 * 20) {
        for (int i = 0; !done(*this); ++i) {
            if (i >= limit) {
                throw std::runtime_error("condition not met in " + std::to_string(limit) + " ticks (at x " + std::to_string(x()) + ", y "
                                         + std::to_string(y()) + ")");
            }
            step(bits);
        }
        return *this;
    }

    // Walk to `x` (within `tolerance`), then let go and settle for a few ticks.
    Bot& walkTo(float target, float tolerance = 0.1f, int extra = 0) {
        const bool right = target > x();
        until([&](const Bot& b) { return right ? b.x() >= target - tolerance : b.x() <= target + tolerance; },
              extra | (right ? replay::RIGHT : replay::LEFT));
        return hold(0, 12);
    }

    // Jump (held for `count` ticks), then let go.
    Bot& jump(int count = 20, int extra = 0) { return hold(extra | replay::JUMP, count); }

    // Press the ability key for one tick (an edge), then release.
    Bot& ability(int extra = 0) {
        step(extra | replay::ABILITY);
        return hold(extra, 1);
    }

    // The character key: Bolts <-> Volts, or on a two-dog level control to the other dog. One tick, like any key.
    Bot& swap(int extra = 0) { return hold(extra | replay::SWAP, 1); }

    replay::Replay toReplay(int simVersion, const std::string& levelId, std::uint64_t levelHash, int checkpoint = -1) const {
        replay::Replay out;
        out.simVersion = simVersion;
        out.levelId = levelId;
        out.levelHash = levelHash;
        out.checkpoint = checkpoint;
        for (const int bits : keys) {
            if (!out.runs.empty() && out.runs.back().bits == bits) ++out.runs.back().length;
            else out.runs.push_back({bits, 1});
        }
        return out;
    }

private:
    int maxTicks_;
    std::vector<SimEvent> scratch_;
};

// --- A local planner for jumps -------------------------------------------------------------------------------

// One candidate jump: wait `delay` ticks, walk towards `dir` until x passes `takeoffX`, hold jump (and the direction)
// for `jumpTicks`, keep the direction for `airTicks` more, then let go and wait for the landing. `abilityAt` presses the
// ability key that many ticks after takeoff (Volts: hover), or -1 for never.
struct HopPlan {
    int delay = 0;
    float takeoffX = 0.0f;
    int dir = replay::RIGHT;
    int jumpTicks = 0;
    int airTicks = 0;
    int abilityAt = -1;
};

// Runs `plan` on `bot` (its own copy, normally). Returns whether the dog lands (grounded again, no respawn on the way)
// and `accept(bot)` agrees with where.
template <typename Accept>
bool runHop(Bot& bot, const HopPlan& plan, Accept accept) {
    const bool right = plan.dir == replay::RIGHT;
    const int respawnsBefore = bot.respawns;
    bot.hold(0, plan.delay);
    for (int i = 0; i < 600 && (right ? bot.x() < plan.takeoffX : bot.x() > plan.takeoffX); ++i) bot.step(plan.dir);
    if (right ? bot.x() < plan.takeoffX : bot.x() > plan.takeoffX) return false;
    for (int t = 0; t < plan.jumpTicks + plan.airTicks; ++t) {
        bot.step(plan.dir | (t < plan.jumpTicks ? replay::JUMP : 0) | (t == plan.abilityAt ? replay::ABILITY : 0));
    }
    for (int i = 0; i < 180; ++i) {
        if (bot.respawns != respawnsBefore) return false;
        if (bot.sim.player().grounded && i > 0) break;
        bot.step(0);
    }
    return bot.respawns == respawnsBefore && bot.sim.player().grounded && accept(bot);
}

struct JumpSearch {
    int dir = replay::RIGHT;
    float reach = 12.0f;  // how far ahead the takeoff point may be
    int maxDelay = 0;     // idle ticks that may come first (steps of 10): for timing a jump against a patrol
};

// Search for a jump from where `bot` stands that ends as `accept` wants, and play the fastest one found (fewest ticks).
// Plain jumps first; a hover (Volts, ability key in the air) only when none of them gets there. Returns false (and
// plays nothing) when no plan in the search space works.
template <typename Accept>
bool searchJump(Bot& bot, Accept accept, const JumpSearch& options = {}) {
    const float sign = options.dir == replay::RIGHT ? 1.0f : -1.0f;
    bool found = false;
    HopPlan best;
    int bestTicks = 0;
    const std::vector<int> abilityTicks = bot.sim.character() == CharacterType::Volts ? std::vector<int>{-1, 4, 10, 16, 24, 32} : std::vector<int>{-1};
    for (std::size_t stage = 0; stage < abilityTicks.size() && !found; ++stage) {
        // The hover needs a ready ability: wait out a cooldown (standing still) before trying it.
        if (stage == 1 && bot.sim.abilityState() != AbilityState::Ready) {
            bot.until([](const Bot& b) { return b.sim.abilityState() == AbilityState::Ready; }, 0, 600);
        }
        for (int delay = 0; delay <= options.maxDelay; delay += 10) {
            for (float offset = 0.0f; offset <= options.reach; offset += 0.15f) {
                for (int jumpTicks = 4; jumpTicks <= 36; jumpTicks += 3) {
                    for (int airTicks = 0; airTicks <= (stage == 0 ? 40 : 90); airTicks += 10) {
                        const HopPlan plan{delay, bot.x() + sign * offset, options.dir, jumpTicks, airTicks, abilityTicks[stage]};
                        Bot trial = bot;
                        if (!runHop(trial, plan, accept)) continue;
                        const int cost = trial.ticks() - bot.ticks();
                        if (!found || cost < bestTicks) {
                            found = true;
                            best = plan;
                            bestTicks = cost;
                        }
                    }
                }
            }
        }
    }
    if (found) runHop(bot, best, accept);
    return found;
}

// Standing on platform `index` of the level's own platforms, with x inside [lo, hi].
struct OnPlatform {
    int platform;
    float lo;
    float hi;
    bool operator()(const Bot& bot) const {
        return bot.sim.groundPlatform() == platform && bot.x() >= lo && bot.x() <= hi;
    }
};

// Platform `index` of `level`, with the landing x kept `margin` inside its ends.
inline OnPlatform onPlatform(const LevelSpec& level, int index, float margin = 0.15f) {
    const Platform& p = level.platforms[static_cast<std::size_t>(index)];
    return {index, p.position.x - p.size.x / 2.0f + margin, p.position.x + p.size.x / 2.0f - margin};
}

// A jump onto `target`, then a moment to settle. Throws when there is none.
inline Bot& hopTo(Bot& bot, const OnPlatform& target, const JumpSearch& options = {}) {
    if (!searchJump(bot, target, options)) {
        throw std::runtime_error("no hop to platform " + std::to_string(target.platform) + " from x " + std::to_string(bot.x()) + ", y "
                                 + std::to_string(bot.y()));
    }
    return bot.hold(0, 12);
}

// A jump that ends beyond `x` (in the direction of travel), for getting over something that patrols the ground.
// Throws when there is none.
inline Bot& hurdleTo(Bot& bot, float x, const JumpSearch& options = {}) {
    const bool right = options.dir == replay::RIGHT;
    const auto beyond = [&](const Bot& b) { return right ? b.x() >= x : b.x() <= x; };
    if (!searchJump(bot, beyond, options)) {
        throw std::runtime_error("no jump past x " + std::to_string(x) + " from x " + std::to_string(bot.x()));
    }
    return bot.hold(0, 12);
}

#endif  // NATIVE_BOT_HPP
