#ifndef TYPES_HPP
#define TYPES_HPP

#include <optional>
#include <string>
#include <vector>

struct Vec2 { float x; float y; };

// Back and forth between `from` and `to` (any direction, diagonals included) at a constant `speed` in units/s.
struct PlatformPatrol {
    Vec2 from;
    Vec2 to;
    float speed;
};

// A solid box. Goals and checkpoints reuse it as a plain trigger box and ignore the flags and `patrol`.
// `oneWay`: only the top face is solid, and only for a body that was at or above it and is not rising.
// `patrol`: a moving platform; Simulation::loadLevel keeps it static unless the path and speed are usable.
// `breakable`: a ground pound coming down onto it destroys it (and carries on through); nothing else does.
struct Platform {
    Vec2 position;
    Vec2 size;
    bool oneWay = false;
    std::optional<PlatformPatrol> patrol = std::nullopt;
    bool breakable = false;
};

// A door: a solid box addressed by `id` (plates and terminals name it in their `target`). Open while any of its
// sources is active; it closes only once nothing (a dog or a crate) is inside it.
struct Door {
    std::string id;
    Vec2 position;
    Vec2 size;
    bool open = false;
};

// A heavy box that falls until it rests on a platform, a closed door or another crate. Solid for the dogs (they
// stand on it and ride it down), it holds a plate down, and a ground pound breaks it. It never moves sideways and does
// not ride moving platforms.
struct Crate {
    Vec2 position;
    Vec2 size;
};

// A pressure plate: a trigger box that is pressed while a crate or Bolts (Volts is too light) overlaps it. While
// pressed (or forever after its first press, with `latch`) it activates `target`: a door opens, a hazard switches off.
struct Plate {
    Vec2 position;
    Vec2 size;
    std::string target;
    bool latch = false;
    bool pressed = false;
};

// Trigger (strict overlap, never solid). Entering one replaces the player's velocity with `velocity`; it re-arms once
// the player has left.
struct Launcher {
    Vec2 position;
    Vec2 size;
    Vec2 velocity;
};

// Overlap respawns the player at the respawn point (the level spawn, or the latest checkpoint). With speed > 0 it patrols x in [x0, x1] at a constant speed
// (`direction` is +1 or -1); speed 0 is a static hazard (x0 == x1 == position.x). Switched off while a terminal or
// plate that names its `id` is active.
struct Hazard {
    std::string id;
    Vec2 position;
    Vec2 size;
    float x0;
    float x1;
    float speed;
    bool enabled;
    float direction;
};

// The one pickup. Overlap parents it to the player (sitting on top of the collision box); a level with a payload
// only completes while it is carried. Respawn (or a reload) puts it back at `origin`.
struct Payload {
    Vec2 position;
    Vec2 size;
    Vec2 origin;
    bool carried;
};

// Volts pressing the ability key while overlapping an unused terminal activates `target` for good (a door opens, a
// hazard switches off; an empty or unknown id: nothing). One use per level load.
struct Terminal {
    Vec2 position;
    Vec2 size;
    std::string target;
    bool used;
};

enum class CatState {
    Patrol = 0,   // pacing [x0, x1] (or sitting still), looking ahead
    Notice = 1,   // saw a dog: crouched, about to pounce
    Pounce = 2,   // in the air towards it, never leaving [x0, x1]
    Recover = 3,  // landed, catching its breath
    Stunned = 4   // a ground pound got it: harmless for a while
};

// A space cat. Patrols x in [x0, x1] at `speed` (0: sits) on the line y = its authored position. Facing a dog that is
// within reach and level with it (not hovering), it crouches, then pounces in an arc that stays inside [x0, x1].
// Touching it respawns the dog, unless the cat is stunned: a ground pound that lands on it or next to it stuns it.
struct Cat {
    Vec2 position;
    Vec2 size;
    float x0;
    float x1;
    float speed;
    float direction = 1.0f;  // +1 right, -1 left; also where it looks
    float baseY = 0.0f;
    CatState state = CatState::Patrol;
    float timer = 0.0f;
    Vec2 velocity{0.0f, 0.0f};
};

// A trigger box picked up by the first dog to touch it (the mission's collectibles), once per level load.
struct Collectible {
    Vec2 position;
    Vec2 size;
    bool collected = false;
};

// What the keys said for one tick. Everything here is a held state; the simulation finds the edges itself (a press
// of `jump`, `abilityKey` or `swap` is false -> true between two calls). `swap` is the character key: Bolts <-> Volts,
// or on a two-dog level control to the other dog. Being part of the tick's input, it is recorded and replayed with it.
struct InputState { bool left; bool right; bool jump; bool abilityKey; bool swap; };

// Crosses the JS boundary as an int (FrameLayout header slot ANIM_STATE); keep values in sync with
// `AnimState` in src/game/snapshot.ts.
enum class PlayerState {
    Idle = 0,
    Run = 1,
    Jump = 2,
    Fall = 3
};

// Character identity for Bolts & Volts (additive, non-breaking groundwork)
enum class CharacterType {
    Bolts = 0,   // Physical / armored / heavy lifting feel
    Volts = 1    // Tech / hologram / agile feel
};

// Ability state for character-specific moves
enum class AbilityState {
    Ready,       // Ability can be used
    Active,      // Ability is currently in use
    Cooldown     // Ability is on cooldown
};

struct AnimationState {
    PlayerState currentState;
    int currentFrame;
    bool facingLeft;
};

// FrameLayout (the snapshot packed by Game::captureFrame) is generated: see FrameLayout.hpp.
#include "FrameLayout.hpp"

// Physics tuning constants (extracted for clarity and easy iteration)
namespace Physics {
    constexpr float GRAVITY = -9.8f * 2.5f;           // Base gravity
    constexpr float APEX_GRAVITY_MULT = 0.45f;        // Reduced gravity near jump apex for hang time
    constexpr float APEX_VELOCITY_THRESHOLD = 1.8f;   // Y velocity below which apex gravity kicks in
    constexpr float COYOTE_TIME = 0.12f;              // Grace period after leaving platform
    constexpr float JUMP_BUFFER_TIME = 0.10f;         // Input buffer for jump presses
    constexpr float JUMP_CUT_MULTIPLIER = 0.45f;      // Velocity cut when releasing jump early
    constexpr float GROUND_ACCEL = 18.0f;             // Horizontal acceleration on ground
    constexpr float AIR_ACCEL = 12.0f;                // Horizontal acceleration in air
    constexpr float GROUND_DECEL = 22.0f;             // Horizontal deceleration on ground
    constexpr float AIR_DECEL = 4.0f;                 // Horizontal deceleration in air (drift)
    constexpr float TERMINAL_FALL_SPEED = -20.0f;     // Gravity never takes the fall faster than this (units/s, downwards)
    constexpr float KILL_MARGIN = 8.0f;               // Default kill plane: this far below the level's bounds (or lowest platform)
    constexpr float CAMERA_LERP_SPEED = 5.0f;        // Camera follow smoothing
    constexpr float CAMERA_LOOKAHEAD = 1.2f;          // Camera look-ahead distance in move direction
}

// Character-specific tuning
namespace CharacterStats {
    // Bolts: strong, deliberate, physical
    constexpr float BOLTS_MOVE_SPEED = 2.8f;
    constexpr float BOLTS_JUMP_STRENGTH = 6.2f;
    constexpr float BOLTS_GROUND_POUND_SPEED = -12.0f;
    constexpr float BOLTS_GROUND_POUND_COOLDOWN = 0.8f;
    constexpr float BOLTS_GROUND_POUND_DURATION = 0.4f;  // ends earlier on landing
    constexpr float BOLTS_GROUND_POUND_KEEP_VX = 0.2f;   // share of horizontal speed kept when the pound starts

    // Volts: agile, tech-focused, floaty
    constexpr float VOLTS_MOVE_SPEED = 3.2f;
    constexpr float VOLTS_JUMP_STRENGTH = 7.0f;
    constexpr float VOLTS_HOVER_GRAVITY_MULT = 0.15f;
    constexpr float VOLTS_HOVER_DURATION = 1.2f;
    constexpr float VOLTS_HOVER_COOLDOWN = 2.0f;
    constexpr float VOLTS_HOVER_KEEP_FALL = 0.3f;        // share of fall speed kept when hover starts

    constexpr float SWITCH_KEEP_VX = 0.3f;               // share of horizontal speed kept on a character switch
}

// Space cat tuning (see Cat).
namespace CatStats {
    constexpr float SIGHT_RANGE = 3.5f;       // how far ahead it notices a dog (centre to centre, x)
    constexpr float SIGHT_HEIGHT = 1.0f;      // a dog's feet within this of the cat's feet (y) are level with it
    constexpr float NOTICE_TIME = 0.45f;      // crouch before the pounce: the window to back off or pound it
    constexpr float POUNCE_SPEED_X = 4.5f;
    constexpr float POUNCE_SPEED_Y = 5.0f;
    constexpr float RECOVER_TIME = 0.6f;
    constexpr float STUN_TIME = 3.0f;
    constexpr float POUND_STUN_RADIUS = 1.6f; // a pound impact this close (x, and level with it) stuns it
}

#endif // TYPES_HPP
