#ifndef SIMULATION_HPP
#define SIMULATION_HPP

// Deterministic platformer core: player body, platforms (solid, one-way, moving), goals, checkpoints, hazards, payload,
// terminals, launchers, character + ability, camera follow. No emscripten, no RNG, no JSON. Game (cpp/src/Game.cpp) adapts it to embind; tests/native drive it directly.
//
// One class, implemented across files by concern (the tick order lives in Simulation.cpp, update()):
//   Simulation.cpp  level load, input, the tick, abilities, ground state, respawn, animation, camera
//   Collision.cpp   the player's vertical and horizontal moves and the platform resolve (broadphase walk)
//   Movers.cpp      moving platforms: built at load, moved, carrying a rider or pushing the player
//   Triggers.cpp    once-per-entry triggers (checkpoints, launchers), goals, the kill plane
//   Courier.cpp     hazards, the payload and terminals

#include <cstddef>
#include <optional>
#include <vector>

#include "../Types.hpp"
#include "PlatformGrid.hpp"
#include "SimEvent.hpp"
#include "TriggerContacts.hpp"

struct LevelBounds { Vec2 min; Vec2 max; };

struct CameraTuning {
    bool followY = false;           // false: the camera only follows X (y stays 0)
    float verticalDeadzone = 0.75f;
    float lookAheadY = 0.8f;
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

    // Latch the held keys for the next update(): horizontal target and facing, jump press (buffered) and release
    // (jump cut), ability press (immediately: uses a terminal if Volts overlaps an unused one, else useAbility). They
    // drive the active dog only.
    void handleInput(const InputState& input);

    // One fixed tick. Order: buffered/coyote jump, horizontal acceleration, ability and buffer timers, gravity,
    // vertical move + resolve (sets grounded and the platform stood on, subdivided for fast moves), horizontal move +
    // resolve, moving platforms (each moves along its patrol and carries a rider standing on it, or pushes the player
    // it runs into; substepped), launcher overlap (replaces the velocity), landing and coyote bookkeeping, hazard
    // patrol + hazard overlap and the kill plane (respawn), checkpoints, payload pickup/carry, animation, camera, goals.
    // Launchers run after collision so a pad fires from a resolved position, and before hazards so a pad and a
    // hazard in the same box have a defined winner: the launch happens, then the hazard still respawns the player
    // if they still overlap. With two dogs each per-dog step runs for dog 0 then dog 1; world steps run once.
    void update(float deltaTime);

    void useAbility();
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
    bool pushOutHorizontal(Dog& dog, const Platform& platform);
    int verticalSubsteps(const Dog& dog, float move) const;
    int carrySubsteps(const Vec2& move) const;
    void moveHorizontal(Dog& dog, float dt);
    template <typename Push> bool resolvePlatforms(Dog& dog, bool includeMovers, Push push);
    void buildMovers();
    void moveMovers(float dt);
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
    void snapCamera();
    void startCooldown(Dog& dog);
    bool tryUseTerminal(Dog& dog);
    void moveHazards(float dt);
    bool touchingHazard(const Dog& dog) const;
    bool fellOutOfLevel(const Dog& dog) const;
    void respawn(Dog& dog);
    void resetCourier(const LevelSpec& level);
    void updatePayload(Dog& dog);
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
    std::vector<int> moverIndices_;   // movers_[i].platform, ascending: merged into every query that includes movers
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
    bool inputResync_ = false;  // set by resyncInput(): the next handleInput() only records the held keys

    std::vector<SimEvent> events_;
};

#endif // SIMULATION_HPP
