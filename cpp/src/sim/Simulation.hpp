#ifndef SIMULATION_HPP
#define SIMULATION_HPP

// Deterministic platformer core: one or two dogs, platforms (solid, one-way, moving, breakable), doors, crates, goals,
// checkpoints, hazards, payload, terminals, plates, launchers, space cats, collectibles, dialogue boxes, character +
// ability, camera follow, mission counters. No emscripten, no RNG, no JSON. Game (cpp/src/Game.cpp) adapts it to
// embind; tests/native drive it directly.
//
// One class, implemented across files by concern (the tick order lives in Simulation.cpp, update()):
//   Simulation.cpp  level load, input, the tick, abilities, ground state, respawn, animation, camera
//   Collision.cpp   a dog's vertical and horizontal moves, the platform resolve (broadphase walk), breaking
//   Movers.cpp      moving platforms and falling crates: carrying a rider or pushing a dog they run into
//   Triggers.cpp    once-per-entry triggers (checkpoints, launchers, dialogue), collectibles, goals, the kill plane
//   Courier.cpp     hazards, the payload, terminals, plates and doors (the signals)
//   Cats.cpp        space cats
//   SimState.cpp    capture, restore and hash of the dynamic state (the field list: StateFields.hpp)

#include <cstddef>
#include <cstdint>
#include <optional>
#include <vector>

#include "../Types.hpp"
#include "LevelBlob.hpp"
#include "PlatformGrid.hpp"
#include "SimEvent.hpp"
#include "SimState.hpp"
#include "TriggerContacts.hpp"

struct LevelBounds { Vec2 min; Vec2 max; };

struct CameraTuning {
    bool followY = false;           // false: the camera only follows X (y stays 0)
    float verticalDeadzone = LevelBlob::DEFAULT_CAMERA_VERTICAL_DEADZONE;
    float lookAheadY = LevelBlob::DEFAULT_CAMERA_LOOK_AHEAD_Y;
};

// A level as already-parsed numbers (JSON stays on the TypeScript side; Game::loadLevel copies these out of the
// embind value).
struct LevelSpec {
    std::optional<Vec2> spawn;      // absent: the player keeps its current position and velocity
    std::vector<Platform> platforms;  // index order is resolve order; `oneWay` / `patrol` per platform
    std::vector<Platform> goals;
    std::vector<Platform> checkpoints;  // triggers: entering one makes its centre the respawn point
    std::optional<LevelBounds> bounds;  // clamps the camera centre
    // World y of the kill plane: a player whose whole body is below it respawns. Absent (or not finite): derived,
    // Physics::KILL_MARGIN under bounds.min.y, else under the lowest platform (patrol paths included). A level with
    // neither has none.
    std::optional<float> killY;
    CameraTuning camera;
    // Runtime fields (enabled, direction, carried, origin, used) are reset by Simulation::loadLevel.
    std::vector<Hazard> hazards;
    std::optional<Payload> payload;     // present: goals only complete while it is carried
    std::vector<Terminal> terminals;
    std::vector<Launcher> launchers;
    // Present: a second dog starts here. The spawn dog is Bolts, this one Volts, and C swaps control between them.
    std::optional<Vec2> partner;
    std::vector<Door> doors;            // solid; ids are shared with hazards (one namespace for targets)
    std::vector<Crate> crates;
    std::vector<Plate> plates;
    std::vector<Cat> cats;              // runtime fields are reset by loadLevel
    std::vector<Collectible> collectibles;
    std::vector<Platform> dialogue;     // trigger boxes; the lines themselves stay on the TypeScript side
};

// What a run of a level came to: ticks (1/60 s each) since loadLevel, respawns, collectibles. Frozen when a goal is
// reached.
struct MissionResults {
    int ticks = 0;
    int respawns = 0;
    int collected = 0;
    int collectibles = 0;
};

// A crate's runtime state. Its live box is platforms()[platform]; broken when disabledPlatforms()[platform].
struct CrateBody {
    int platform;
    float velocityY = 0.0f;
};

// What a plate or terminal's `target` id resolved to at load.
struct SignalTarget {
    enum class Kind { None, Door, Hazard };
    Kind kind = Kind::None;
    std::size_t index = 0;
};

// Runtime state of a platform with a usable patrol (built by loadLevel). Its live box is platforms()[platform].
struct Mover {
    int platform;       // index into the level's platforms
    Vec2 from;
    Vec2 to;
    float length;       // |to - from|, > 0
    float speed;        // > 0
    float distance;     // along the path from `from`, in [0, length]
    float direction;    // +1 towards `to`, -1 back
};

struct PlayerBody {
    Vec2 position{0.0f, 0.0f};
    Vec2 velocity{0.0f, 0.0f};
    Vec2 size{0.5f, 0.8f};
    bool grounded = false;  // the last update's vertical move ended resting on a platform top
};

// One dog: its body and everything the rules keep per body. A level has one (C switches its character) or, with a
// partner spawn, two (C swaps which one the keys drive; the other gets no input and stays where it is, physics on).
struct Dog {
    PlayerBody body;
    CharacterType character = CharacterType::Bolts;
    AbilityState abilityState = AbilityState::Ready;
    float abilityActiveTimer = 0.0f;
    float abilityCooldownTimer = 0.0f;

    float targetVelocityX = 0.0f;  // set by handleInput for the driven dog; always 0 for the idle one
    float coyoteTimer = 0.0f;
    float jumpBufferTimer = 0.0f;
    bool jumpBuffered = false;  // pressed within the last JUMP_BUFFER_TIME and not yet used
    bool jumpCutArmed = false;  // a jump is rising: releasing the key cuts it. A launch disarms it.

    int groundPlatform = -1;  // platform the last vertical resolve landed on, or -1
    // A mover that ended its move still overlapping this dog (it pushed them into something static, or a blocked
    // rider): ignored by this dog's own resolves until the overlap ends, so a squeeze never pops them across a
    // platform. Indexed like the platforms.
    std::vector<bool> moverGhost;
    TriggerContacts checkpointContacts;
    TriggerContacts launcherContacts;
    // The level spawn (or the partner spawn, or where the dog stood when a spawn-less level loaded), then the latest
    // checkpoint.
    Vec2 respawnPoint{0.0f, 0.0f};

    AnimationState animation{PlayerState::Idle, 0, false};
    float animationTimer = 0.0f;
};

class Simulation {
public:
    // Longest step update() will take; the game always passes exactly 1/60 s.
    static constexpr float MAX_STEP = 0.033f;

    void loadLevel(const LevelSpec& level);

    // Latch the held keys for the next update(): character swap (on its press edge, first, so the rest of this input
    // drives the dog the keys now belong to), horizontal target and facing, jump press (buffered) and release (jump
    // cut), ability press (immediately: uses a terminal if Volts overlaps an unused one, else useAbility). They drive
    // the active dog only. This is the only way the keys reach the simulation, so a run is exactly its sequence of
    // (handleInput, update) pairs after loadLevel: that is what a replay records.
    void handleInput(const InputState& input);

    // One fixed tick. Order:
    //   each dog: buffered/coyote jump, horizontal acceleration, ability and buffer timers, gravity, vertical move +
    //     resolve (sets grounded and the platform stood on, subdivided for fast moves; a pound breaks breakables on
    //     the way down), horizontal move + resolve;
    //   moving platforms (each moves along its patrol and carries a dog standing on it, or pushes a dog it runs into;
    //     substepped), then falling crates (the same carry/push);
    //   each dog: launcher overlap (replaces the velocity), landing and coyote bookkeeping (a pound landing stuns
    //     cats next to it);
    //   hazard patrol, cats (patrol, notice, pounce, recover, stun timer);
    //   each dog: a pound stuns the cats it touches; hazard or awake-cat overlap, else the kill plane (respawn);
    //     checkpoints, collectibles, dialogue (active dog only), payload pickup/carry;
    //   plates, then doors and hazards from their sources; each dog's animation; camera; goals; mission counters.
    // Launchers run after collision so a pad fires from a resolved position, and before hazards so a pad and a
    // hazard in the same box have a defined winner: the launch happens, then the hazard still respawns the player
    // if they still overlap. Per-dog steps run for dog 0, then dog 1.
    void update(float deltaTime);

    void useAbility();
    // One dog: Bolts <-> Volts. Two dogs: the keys move to the other dog (the one left behind keeps its place). The
    // game reaches it through InputState::swap; it stays public for tests that set a scene up.
    void switchCharacter();

    // Make checkpoint `index` the respawn point and put the player on it, at rest, with the camera snapped there. For
    // the shell to re-apply a saved checkpoint right after loadLevel (which itself always resets to the spawn).
    // Emits nothing. Returns false and changes nothing when `index` is not a checkpoint of the loaded level.
    bool restoreCheckpoint(int index);

    // Forget which keys the last handleInput() saw: the next call records the held keys without treating them as a
    // press or a release (a jump or ability key still held from before is not a new press). Game calls it on a level
    // load. loadLevel() itself leaves the latches alone.
    void resyncInput();

    // Move the events produced since the last drain into `out` (cleared first). Game drains after every call.
    void drainEvents(std::vector<SimEvent>& out);

    // Dynamic state (SimState.hpp). captureState writes it into `out` (reusing its buffer). restoreState puts back one
    // captured on this level (the same levelHash(), SIM_STATE_FORMAT and SIM_VERSION) and drops the events not yet
    // drained; when it refuses (the reason is returned) it changes nothing. The key latches are state too, so the next
    // handleInput() sees the edges the captured run would have seen. stateHash() is the FNV-1a 64 of the state's body,
    // computed without building it.
    void captureState(SimState& out) const;
    StateLoad restoreState(const std::uint8_t* data, std::size_t size);
    StateLoad restoreState(const SimState& state) { return restoreState(state.bytes.data(), state.bytes.size()); }
    std::uint64_t stateHash() const;
    // The level hash of the LevelSpec last loaded (0 before the first load): FNV-1a 64 of its blob (LevelReader.hpp), the
    // "same level?" check of a restore and of a replay. src/game/replay.ts `levelHash` computes the same value.
    std::uint64_t levelHash() const { return levelHash_; }
    static std::uint64_t hashLevel(const LevelSpec& level);

    // The one list of this class's data members, each marked state, index, derived (rebuilt by loadLevel) or scratch. Defined
    // in StateFields.hpp; public only so that SimState.cpp and the coverage test (tests/native/state_tests.cpp) can walk
    // it. `Self` is Simulation or const Simulation.
    template <class Visitor, class Self> static void visitMembers(Visitor& visitor, Self& self);

    // The active dog (the one the keys drive) and its state.
    const PlayerBody& player() const { return activeDog().body; }
    const AnimationState& animation() const { return activeDog().animation; }
    int groundPlatform() const { return activeDog().groundPlatform; }
    const Vec2& respawnPoint() const { return activeDog().respawnPoint; }
    float coyoteTimer() const { return activeDog().coyoteTimer; }
    CharacterType character() const { return activeDog().character; }
    AbilityState abilityState() const { return activeDog().abilityState; }
    float abilityCooldownPercent() const { return cooldownPercent(activeDog()); }
    float moveSpeed() const { return moveSpeed(activeDog()); }
    float jumpStrength() const { return jumpStrength(activeDog()); }
    static float cooldownPercent(const Dog& dog);  // 0..1 while cooling down, 1 while active, 0 when ready

    const std::vector<Dog>& dogs() const { return dogs_; }  // one, or two with a partner
    std::size_t activeIndex() const { return active_; }
    const Dog& activeDog() const { return dogs_[active_]; }

    const Vec2& camera() const { return camera_; }
    const std::vector<Platform>& platforms() const { return platforms_; }  // movers at their current position
    const std::vector<Mover>& movers() const { return movers_; }            // ascending platform index
    const PlatformGrid& platformGrid() const { return platformGrid_; }
    const std::vector<Platform>& goals() const { return goals_; }
    const std::vector<Platform>& checkpoints() const { return checkpoints_; }
    int activeCheckpoint() const { return activeCheckpoint_; }  // -1: none reached, respawn is the level spawn
    const std::vector<Hazard>& hazards() const { return hazards_; }
    const std::optional<Payload>& payload() const { return payload_; }
    const std::vector<Terminal>& terminals() const { return terminals_; }
    const std::vector<Launcher>& launchers() const { return launchers_; }
    std::optional<float> killY() const { return killY_; }  // the kill plane in force (explicit or derived), if any
    // Indexed like platforms(): a broken breakable or crate, or an open door. Resolves skip these.
    const std::vector<bool>& disabledPlatforms() const { return platformOff_; }
    std::size_t levelPlatformCount() const { return levelPlatformCount_; }  // platforms() past this: doors, then crates
    const std::vector<Door>& doors() const { return doors_; }  // door k is platforms()[levelPlatformCount() + k]
    const std::vector<CrateBody>& crates() const { return crates_; }
    const std::vector<Plate>& plates() const { return plates_; }
    const std::vector<Cat>& cats() const { return cats_; }
    const std::vector<Collectible>& collectibles() const { return collectibles_; }
    const std::vector<Platform>& dialogue() const { return dialogue_; }
    const MissionResults& results() const { return results_; }
    bool completed() const { return completed_; }  // a goal was reached since loadLevel

private:
    Dog& driven() { return dogs_[active_]; }
    static float moveSpeed(const Dog& dog);
    static float jumpStrength(const Dog& dog);
    void emit(const Dog& dog, SimEventType type, int index = -1);
    void useAbility(Dog& dog);
    void resetMotion(Dog& dog);
    bool tryBufferedJump(Dog& dog);
    void applyHorizontalAcceleration(Dog& dog, float dt);
    void updateAbilityTimers(Dog& dog, float dt);
    void decayJumpBuffer(Dog& dog, float dt);
    void applyGravity(Dog& dog, float dt);
    void moveVertical(Dog& dog, float dt);
    bool resolveVertical(Dog& dog, float previousBottom, bool includeMovers);
    bool resolveHorizontal(Dog& dog, bool includeMovers);
    bool pushOutVertical(Dog& dog, int index, const Platform& platform, float previousBottom);
    static bool pounding(const Dog& dog);
    void breakPlatform(const Dog& dog, int index);
    bool pushOutHorizontal(Dog& dog, const Platform& platform);
    int verticalSubsteps(const Dog& dog, float move) const;
    int carrySubsteps(const Vec2& move) const;
    void moveHorizontal(Dog& dog, float dt);
    template <typename Push> bool resolvePlatforms(Dog& dog, bool includeMovers, Push push);
    void buildMovers();
    void moveMovers(float dt);
    void slidePlatform(std::size_t index, const Vec2& end);
    void moveCrates(float dt);
    void carryRider(Dog& dog, const Vec2& step, bool& blockedX, bool& blockedY);
    bool hasStaticFooting(const Dog& dog);
    void pushPlayer(Dog& dog, int index, const Vec2& previousPosition, const Vec2& step);
    bool overlapsPlatform(const Dog& dog, const Platform& platform) const;
    void updateLaunchers(Dog& dog);
    void syncTriggerContact(Dog& dog);
    void clearContacts(Dog& dog);
    void updateGroundState(Dog& dog, bool wasGrounded, float dt);
    void updateAnimation(Dog& dog, float dt);
    void updateCamera(float dt);
    void clampCamera();
    void checkGoals();
    void updateCheckpoints(Dog& dog);
    void updateCollectibles(Dog& dog);
    void updateDialogue(Dog& dog);
    void snapCamera();
    void startCooldown(Dog& dog);
    bool tryUseTerminal(Dog& dog);
    void moveHazards(float dt);
    bool touchingHazard(const Dog& dog) const;
    bool fellOutOfLevel(const Dog& dog) const;
    void respawn(Dog& dog);
    void resetCourier(const LevelSpec& level);
    void resetSignals(const LevelSpec& level);
    void updatePayload(Dog& dog);
    void updatePlates();
    void refreshSignals();
    bool doorOccupied(std::size_t door) const;
    void resetCats(const LevelSpec& level);
    void updateCats(float dt);
    bool catSees(const Cat& cat, const Dog& dog) const;
    void stunCat(const Dog& dog, std::size_t index);
    void stunCatsNear(const Dog& dog);
    void stunTouchedCats(const Dog& dog);
    bool touchingCat(const Dog& dog) const;
    static bool touches(const Dog& dog, const Vec2& position, const Vec2& size);  // strict overlap: the trigger test

    std::vector<Dog> dogs_ = std::vector<Dog>(1);
    std::size_t active_ = 0;

    Vec2 camera_{0.0f, 0.0f};
    CameraTuning cameraTuning_;
    std::optional<LevelBounds> bounds_;
    std::optional<float> killY_;

    std::vector<Platform> platforms_;
    PlatformGrid platformGrid_;       // broadphase over the static platforms_, built in loadLevel (movers left out)
    std::vector<int> candidates_;     // scratch for platformGrid_ queries
    std::vector<Mover> movers_;
    // Movers' and crates' platform indices, ascending: kept out of the grid and merged into every query that includes
    // movers (a crate is a "mover" that only falls).
    std::vector<int> moverIndices_;
    std::vector<bool> platformOff_;   // broken breakables and crates, open doors: skipped by every resolve
    std::size_t levelPlatformCount_ = 0;
    std::vector<Door> doors_;
    std::vector<CrateBody> crates_;
    std::vector<Plate> plates_;
    std::vector<SignalTarget> plateTargets_;     // index-aligned with plates_
    std::vector<SignalTarget> terminalTargets_;  // index-aligned with terminals_
    std::vector<char> doorActive_;               // scratch for refreshSignals
    std::vector<char> hazardActive_;
    std::vector<Cat> cats_;
    std::vector<Collectible> collectibles_;
    std::vector<Platform> dialogue_;
    std::vector<bool> dialogueFired_;
    MissionResults results_;
    bool completed_ = false;
    std::size_t payloadCarrier_ = 0;  // the dog carrying the payload (while it is carried)
    std::vector<Platform> goals_;
    std::vector<bool> goalReached_;
    std::vector<Platform> checkpoints_;
    int activeCheckpoint_ = -1;
    float minPlatformHalfHeight_ = 0.0f;
    float minPlatformHalfWidth_ = 0.0f;
    std::vector<Hazard> hazards_;
    std::optional<Payload> payload_;
    std::vector<Terminal> terminals_;
    std::vector<Launcher> launchers_;

    // Keyboard latches: they belong to the keys, not to a dog.
    bool jumpHeld_ = false;
    bool abilityKeyHeld_ = false;
    bool swapKeyHeld_ = false;
    bool inputResync_ = false;  // set by resyncInput(): the next handleInput() only records the held keys

    std::vector<SimEvent> events_;
    std::uint64_t levelHash_ = 0;  // hashLevel() of the loaded level
};

#endif // SIMULATION_HPP
