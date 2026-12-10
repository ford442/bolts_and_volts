#ifndef NATIVE_SOLUTIONS_HPP
#define NATIVE_SOLUTIONS_HPP

// One scripted solution per shipped level, run by tests/native/record_replays.cpp to write tests/replays/<id>.replay.
// Each is closed-loop (it reads the simulation, like the TypeScript plans in tests/unit/levelSolutions.test.ts) and
// every key it presses is recorded by the Bot. After an intended change in simulation behaviour a plan may need a
// tweak: run `npm run record:replays` and read the failure (tests/replays/README.md).

#include <vector>

#include "bot.hpp"

namespace solutions {

using replay::ABILITY;
using replay::JUMP;
using replay::LEFT;
using replay::RIGHT;

inline void settle(Bot& bot) {
    bot.until([](const Bot& b) { return b.sim.player().grounded; });
    bot.hold(0, 12);
}

// Hop through `platforms` in order (each an index into the level's own platforms), then walk on right until the goal.
inline void hopAlong(Bot& bot, const LevelSpec& level, const std::vector<int>& platforms) {
    settle(bot);
    for (const int index : platforms) {
        // Bolts first; some steps are Volts's (a higher jump), and from there on Volts stays.
        try {
            hopTo(bot, onPlatform(level, index));
        } catch (const std::runtime_error&) {
            if (bot.sim.character() == CharacterType::Volts) throw;
            bot.swap().hold(0, 12);
            hopTo(bot, onPlatform(level, index));
        }
    }
    bot.until([](const Bot& b) { return b.completed; }, RIGHT, 600);
}

inline void testOne(Bot& bot, const LevelSpec& level) {
    hopAlong(bot, level, {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19});
}

inline void demoDecor(Bot& bot, const LevelSpec& level) {
    hopAlong(bot, level, {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11});
}

inline void demoPano(Bot& bot, const LevelSpec& level) {
    hopAlong(bot, level, {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11});
}

// Pick the payload up (Bolts), then hand over to Volts: only Volts opens the laser gate. Hop the first patrol, open the
// gate at the terminal, hop the second patrol and deliver.
inline void courierOne(Bot& bot, const LevelSpec& level) {
    settle(bot);
    bot.walkTo(3.0f, 0.1f);
    bot.until([](const Bot& b) { return b.sim.payload()->carried; }, RIGHT, 120);
    bot.swap().hold(0, 12);
    JumpSearch timed;
    timed.reach = 6.0f;
    timed.maxDelay = 120;
    // The first patrol walks x 8..12 on the floor.
    bot.walkTo(6.0f, 0.1f);
    hurdleTo(bot, 13.0f, timed);
    bot.walkTo(17.0f, 0.05f);
    bot.ability();
    bot.hold(0, 12);
    bot.walkTo(21.5f, 0.1f);
    // The second walks x 23..27, faster.
    bot.walkTo(22.0f, 0.1f);
    hurdleTo(bot, 28.0f, timed);
    hopTo(bot, onPlatform(level, 1));
    bot.until([](const Bot& b) { return b.completed; }, RIGHT, 600);
}

// Up through the one-way hatch (via the crate-sized step), over to the tram, ride it across the live rail, step off onto
// the block and let the launcher throw the dog up to the drop-off.
inline void courierTwo(Bot& bot, const LevelSpec& level) {
    settle(bot);
    const auto standingOn = [](int index) { return [index](const Bot& b) { return b.sim.groundPlatform() == index; }; };
    bot.walkTo(3.0f, 0.1f);
    hopTo(bot, onPlatform(level, 3));
    hopTo(bot, onPlatform(level, 5));
    bot.walkTo(5.6f, 0.1f);
    JumpSearch timed;
    timed.reach = 3.0f;
    timed.maxDelay = 240;
    // Clear of the static platform beside it (a dog over both is not carried), on a tram that is heading for the far end.
    const auto ridingTram = [](const Bot& b) {
        return b.sim.groundPlatform() == 7 && b.x() > 7.6f && !b.sim.movers().empty() && b.sim.movers()[0].direction > 0.0f;
    };
    if (!searchJump(bot, ridingTram, timed)) throw std::runtime_error("no jump onto the tram");
    bot.hold(0, 2);
    // The tram turns at the far end of its path.
    bot.until([](const Bot& b) { return b.sim.platforms()[7].position.x >= 16.4f; }, 0, 60 * 30);
    JumpSearch off;
    off.reach = 1.0f;
    if (!searchJump(bot, standingOn(9), off)) throw std::runtime_error("no jump off the tram: x " + std::to_string(bot.x()) + " y " + std::to_string(bot.y()) + " ground " + std::to_string(bot.sim.groundPlatform()) + " tram " + std::to_string(bot.sim.platforms()[7].position.x));
    bot.hold(0, 6);
    bot.walkTo(22.0f, 0.1f);
    bot.until([](const Bot& b) { return b.completed; }, 0, 60 * 10);
}

inline bool catIs(const Bot& bot, std::size_t index, CatState state) { return bot.sim.cats()[index].state == state; }

// Bait the pounce from the doorway, then pound while the cat shakes it off.
inline void stunCat(Bot& bot, std::size_t cat) {
    bot.until([cat](const Bot& b) { return catIs(b, cat, CatState::Recover); });
    bot.hold(0, 10).jump(6).ability().hold(0, 10);
}

// Port of the plan in tests/unit/levelSolutions.test.ts: upper room (collectible), pound through the cracked floor
// beside the crate (it falls on the plate, the door opens), lower-room collectible, over the crate to the tunnel
// doorway, stun the cat, out through the goal.
inline void courierThree(Bot& bot, const LevelSpec&) {
    bot.walkTo(3.0f).jump(30).hold(0, 30).walkTo(6.5f).jump(12).ability().hold(0, 60);
    bot.walkTo(-1.4f);
    bot.walkTo(6.6f).jump(8, RIGHT).walkTo(10.4f).walkTo(11.8f);
    stunCat(bot, 0);
    bot.walkTo(17.5f).hold(RIGHT, 120);
}

// Port of the plan in tests/unit/levelSolutions.test.ts: Bolts onto the plate (door open), then drive Volts (high
// collectible, hover over the pit, poke the terminal), hand back to Bolts (the terminal holds the door), down, over the
// hazard, stun the cat, goal.
inline void courierFour(Bot& bot, const LevelSpec&) {
    bot.hold(0, 10).walkTo(2.0f).swap().walkTo(4.5f).jump(30).hold(0, 20).walkTo(7.5f);
    bot.until([](const Bot& b) { return b.x() >= 7.95f; }, RIGHT);
    for (int i = 0; i < 20; ++i) bot.step(RIGHT | JUMP | (i == 6 ? ABILITY : 0));
    bot.until([](const Bot& b) { return b.x() >= 13.0f || b.y() < -3.5f; }, RIGHT, 300).hold(0, 40);
    bot.walkTo(13.8f).ability().jump(30).hold(0, 30);
    bot.swap().hold(0, 30);
    bot.walkTo(7.7f);
    bot.until([](const Bot& b) { return b.y() < -3.5f; }, RIGHT, 300).hold(0, 20).walkTo(9.5f).walkTo(14.6f);
    bot.until([](const Bot& b) { return b.x() >= 15.1f; }, RIGHT).jump(20, RIGHT).walkTo(18.8f);
    stunCat(bot, 0);
    bot.walkTo(25.5f);
    bot.until([](const Bot& b) { return b.completed; }, RIGHT, 300);
}

struct Solution {
    const char* id;
    void (*solve)(Bot&, const LevelSpec&);
};

inline const std::vector<Solution>& all() {
    static const std::vector<Solution> table = {
        {"test-1", testOne},
        {"demo-decor", demoDecor},
        {"demo-pano", demoPano},
        {"courier-1", courierOne},
        {"courier-2", courierTwo},
        {"courier-3", courierThree},
        {"courier-4", courierFour},
    };
    return table;
}

}  // namespace solutions

#endif  // NATIVE_SOLUTIONS_HPP
