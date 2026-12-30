#include "Simulation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>

#include "Geometry.hpp"

namespace {

constexpr float ANIMATION_FRAME_TIME = 0.25f;
constexpr float RUN_SPEED_THRESHOLD = 0.01f;
constexpr float CAMERA_LOOKAHEAD_SPEED = 0.5f;  // |v| above which the camera leads the player

// The kill plane for a level: its explicit `killY`, else a margin under the camera bounds, else a margin under the
// lowest platform edge (a mover counts at the lower end of its path). No bounds and no platforms: none.
std::optional<float> deriveKillY(const LevelSpec& level, const std::vector<Platform>& platforms,
                                 const std::vector<Mover>& movers) {
    if (level.killY && std::isfinite(*level.killY)) return level.killY;
    if (level.bounds && std::isfinite(level.bounds->min.y)) return level.bounds->min.y - Physics::KILL_MARGIN;
    float lowest = std::numeric_limits<float>::infinity();
    for (const Platform& platform : platforms) {
        const float bottom = platform.position.y - platform.size.y * 0.5f;
        if (std::isfinite(bottom)) lowest = std::min(lowest, bottom);
    }
    for (const Mover& mover : movers) {
        const float halfHeight = platforms[static_cast<std::size_t>(mover.platform)].size.y * 0.5f;
        const float bottom = std::min(mover.from.y, mover.to.y) - halfHeight;
        if (std::isfinite(bottom)) lowest = std::min(lowest, bottom);
    }
    if (!std::isfinite(lowest)) return std::nullopt;
    return lowest - Physics::KILL_MARGIN;
}

float cooldownFor(CharacterType character) {
    return character == CharacterType::Bolts
        ? CharacterStats::BOLTS_GROUND_POUND_COOLDOWN
        : CharacterStats::VOLTS_HOVER_COOLDOWN;
}

} // namespace

void Simulation::loadLevel(const LevelSpec& level) {
    levelHash_ = hashLevel(level);
    platforms_ = level.platforms;
    levelPlatformCount_ = platforms_.size();
    buildMovers();
    // Before doors and crates join the list: the kill plane comes from the level's own platforms.
    killY_ = deriveKillY(level, platforms_, movers_);

    // Doors, then crates, are platforms too (so every resolve sees them), after the level's own. Crates fall, so like
    // movers they stay out of the grid and are merged into each query by index.
    doors_ = level.doors;
    for (Door& door : doors_) {
        door.open = false;
        platforms_.push_back({door.position, door.size});
    }
    crates_.clear();
    for (const Crate& crate : level.crates) {
        Platform box{crate.position, crate.size};
        box.breakable = true;
        crates_.push_back({static_cast<int>(platforms_.size()), 0.0f});
        moverIndices_.push_back(static_cast<int>(platforms_.size()));
        platforms_.push_back(box);
    }
    platformOff_.assign(platforms_.size(), false);
    std::vector<bool> dynamic(platforms_.size(), false);
    for (const int index : moverIndices_) dynamic[static_cast<std::size_t>(index)] = true;
    platformGrid_.build(platforms_, dynamic);

    goals_ = level.goals;
    goalReached_.assign(goals_.size(), false);
    checkpoints_ = level.checkpoints;
    activeCheckpoint_ = -1;
    bounds_ = level.bounds;
    cameraTuning_ = level.camera;
    cameraTuning_.verticalDeadzone = std::max(0.0f, cameraTuning_.verticalDeadzone);

    minPlatformHalfHeight_ = 0.0f;
    minPlatformHalfWidth_ = 0.0f;
    for (std::size_t i = 0; i < platforms_.size(); ++i) {
        const float halfHeight = std::max(0.0f, platforms_[i].size.y * 0.5f);
        const float halfWidth = std::max(0.0f, platforms_[i].size.x * 0.5f);
        minPlatformHalfHeight_ = (i == 0) ? halfHeight : std::min(minPlatformHalfHeight_, halfHeight);
        minPlatformHalfWidth_ = (i == 0) ? halfWidth : std::min(minPlatformHalfWidth_, halfWidth);
    }

    resetCourier(level);
    resetSignals(level);
    resetCats(level);
    launchers_ = level.launchers;
    collectibles_ = level.collectibles;
    for (Collectible& collectible : collectibles_) collectible.collected = false;
    dialogue_ = level.dialogue;
    dialogueFired_.assign(dialogue_.size(), false);
    results_ = MissionResults{};
    results_.collectibles = static_cast<int>(collectibles_.size());
    completed_ = false;
    payloadCarrier_ = 0;

    // One dog: the dog the keys drove keeps its body (a spawn-less level leaves it where it is). Every level starts as
    // Bolts, whoever was driven before: a run (and so a replay, tests/native/replay_tests.cpp) must not depend on what
    // was played earlier. Two: Bolts at the spawn, Volts at the partner spawn, keys on Bolts.
    Dog dog = std::move(dogs_[active_]);
    dogs_.clear();
    dogs_.push_back(std::move(dog));
    active_ = 0;
    dogs_[0].character = CharacterType::Bolts;
    if (level.partner) {
        Dog volts;
        volts.character = CharacterType::Volts;
        volts.body.position = *level.partner;
        dogs_[0].body.velocity = {0.0f, 0.0f};
        dogs_[0].targetVelocityX = 0.0f;
        dogs_.push_back(std::move(volts));
    }
    if (level.spawn) {
        dogs_[0].body.position = *level.spawn;
        dogs_[0].body.velocity = {0.0f, 0.0f};
    }
    for (Dog& d : dogs_) {
        d.abilityState = AbilityState::Ready;
        d.abilityActiveTimer = 0.0f;
        d.abilityCooldownTimer = 0.0f;
        d.respawnPoint = d.body.position;
        // Contact state belongs to the old platforms; the next update re-detects ground.
        d.body.grounded = false;
        d.groundPlatform = -1;
        d.moverGhost.assign(platforms_.size(), false);
        d.checkpointContacts.reset(checkpoints_.size());
        d.launcherContacts.reset(launchers_.size());
        d.coyoteTimer = 0.0f;
        d.jumpBuffered = false;
        d.jumpBufferTimer = 0.0f;
        d.jumpCutArmed = false;
    }

    snapCamera();
}

// Camera on the active dog, no lerp.
void Simulation::snapCamera() {
    const PlayerBody& body = activeDog().body;
    camera_.x = body.position.x;
    camera_.y = cameraTuning_.followY ? body.position.y : 0.0f;
    clampCamera();
}

void Simulation::handleInput(const InputState& input) {
    // Right after resyncInput() a held key only sets its latch: no press, no release.
    const bool edges = !inputResync_;
    inputResync_ = false;

    // The character key goes first: with the keys still held, the dog that is driven from now on takes the rest of
    // this input (the same order as pressing C and then moving on the next tick).
    if (edges && input.swap && !swapKeyHeld_) switchCharacter();
    swapKeyHeld_ = input.swap;

    Dog& dog = driven();
    const float speed = moveSpeed(dog);
    dog.targetVelocityX = 0.0f;
    if (input.left) {
        dog.targetVelocityX = -speed;
        dog.animation.facingLeft = true;
    } else if (input.right) {
        dog.targetVelocityX = speed;
        dog.animation.facingLeft = false;
    }

    // Press: buffer it; update() fires it while grounded or inside the coyote window.

    if (edges && input.jump && !jumpHeld_) {
        dog.jumpBuffered = true;
        dog.jumpBufferTimer = Physics::JUMP_BUFFER_TIME;
    }
    // Release while a jump is rising: shorter hop. Only on the release edge, so it applies once per press. A launch
    // disarms it: letting go of a key held through a launcher does not cut the launch.
    if (edges && !input.jump && jumpHeld_ && dog.jumpCutArmed && dog.body.velocity.y > 0.0f) {
        dog.body.velocity.y *= Physics::JUMP_CUT_MULTIPLIER;
        dog.jumpCutArmed = false;
    }
    jumpHeld_ = input.jump;

    // One key, two uses: a terminal under Volts takes the press (ready or not, grounded or not); anywhere else it
    // is the ability.
    if (edges && input.abilityKey && !abilityKeyHeld_ && !tryUseTerminal(dog)) {
        useAbility(dog);
    }
    abilityKeyHeld_ = input.abilityKey;
}

void Simulation::update(float deltaTime) {
    // The JS loop calls Game::update with a fixed 1/60 step (src/game/loop.ts). The clamp only guards against a
    // caller passing wall-clock time; it should never trigger.
    const float dt = std::min(deltaTime, MAX_STEP);
    if (!(dt > 0.0f)) return;

    // At most two dogs: whether each stood on the ground before its moves.
    bool wasGrounded[2] = {false, false};
    for (std::size_t i = 0; i < dogs_.size(); ++i) {
        Dog& dog = dogs_[i];
        wasGrounded[i] = dog.body.grounded;
        const bool jumped = tryBufferedJump(dog);
        applyHorizontalAcceleration(dog, dt);
        updateAbilityTimers(dog, dt);
        decayJumpBuffer(dog, dt);

        // The takeoff tick moves at full jump strength and gravity starts on the next one; the tuned jump heights
        // assume this.
        if (!jumped) applyGravity(dog, dt);
        moveVertical(dog, dt);
        moveHorizontal(dog, dt);
    }
    moveMovers(dt);
    moveCrates(dt);
    for (std::size_t i = 0; i < dogs_.size(); ++i) {
        updateLaunchers(dogs_[i]);
        updateGroundState(dogs_[i], wasGrounded[i], dt);
    }
    moveHazards(dt);
    updateCats(dt);
    for (Dog& dog : dogs_) {
        stunTouchedCats(dog);
        if (touchingHazard(dog) || touchingCat(dog)) {
            respawn(dog);
        } else if (fellOutOfLevel(dog)) {
            respawn(dog);
            // The camera followed the fall: start from the respawn point instead of sweeping back up.
            if (&dog == &activeDog()) snapCamera();
        }
        updateCheckpoints(dog);
        updateCollectibles(dog);
        updateDialogue(dog);
        updatePayload(dog);
    }
    updatePlates();
    refreshSignals();
    for (Dog& dog : dogs_) updateAnimation(dog, dt);
    updateCamera(dt);
    checkGoals();
    if (!completed_) sim::countUp(results_.ticks);
}

void Simulation::useAbility() {
    useAbility(driven());
}

void Simulation::useAbility(Dog& dog) {
    PlayerBody& body = dog.body;
    if (dog.abilityState != AbilityState::Ready || body.grounded) return;

    dog.abilityState = AbilityState::Active;
    if (dog.character == CharacterType::Bolts) {
        // Ground pound: slam down, killing most horizontal momentum.
        body.velocity.y = CharacterStats::BOLTS_GROUND_POUND_SPEED;
        body.velocity.x *= CharacterStats::BOLTS_GROUND_POUND_KEEP_VX;
        dog.abilityActiveTimer = CharacterStats::BOLTS_GROUND_POUND_DURATION;
        emit(dog, SimEventType::PoundStarted);
    } else {
        // Hover: low gravity for a while (applyGravity); soften an ongoing fall.
        dog.abilityActiveTimer = CharacterStats::VOLTS_HOVER_DURATION;
        if (body.velocity.y < 0.0f) {
            body.velocity.y *= CharacterStats::VOLTS_HOVER_KEEP_FALL;
        }
        emit(dog, SimEventType::HoverStarted);
    }
}

void Simulation::switchCharacter() {
    if (dogs_.size() > 1) {
        // Tag team: the dog left behind gets no more input (a jump still buffered is dropped; momentum it has keeps
        // going and bleeds off as if its keys were released).
        Dog& left = driven();
        left.targetVelocityX = 0.0f;
        left.jumpBuffered = false;
        left.jumpBufferTimer = 0.0f;
        active_ = (active_ + 1) % dogs_.size();
        emit(driven(), SimEventType::ControlSwapped);
        return;
    }
    Dog& dog = driven();
    dog.character = (dog.character == CharacterType::Bolts) ? CharacterType::Volts : CharacterType::Bolts;
    dog.abilityState = AbilityState::Ready;
    dog.abilityActiveTimer = 0.0f;
    dog.abilityCooldownTimer = 0.0f;
    dog.body.velocity.x *= CharacterStats::SWITCH_KEEP_VX;
    emit(dog, SimEventType::CharacterSwitched);
}

bool Simulation::restoreCheckpoint(int index) {
    if (index < 0 || static_cast<std::size_t>(index) >= checkpoints_.size()) return false;
    activeCheckpoint_ = index;
    const Vec2 point = checkpoints_[static_cast<std::size_t>(index)].position;
    for (Dog& dog : dogs_) {
        dog.respawnPoint = point;
        dog.body.position = point;
        dog.body.velocity = {0.0f, 0.0f};
        resetMotion(dog);
        clearContacts(dog);
        syncTriggerContact(dog);  // standing in it already: not an arrival
    }
    snapCamera();
    return true;
}

void Simulation::drainEvents(std::vector<SimEvent>& out) {
    out.clear();
    out.swap(events_);
}

void Simulation::resyncInput() {
    driven().targetVelocityX = 0.0f;
    inputResync_ = true;
}

float Simulation::cooldownPercent(const Dog& dog) {
    if (dog.abilityState == AbilityState::Cooldown) {
        const float maxCooldown = cooldownFor(dog.character);
        return maxCooldown > 0.0f ? dog.abilityCooldownTimer / maxCooldown : 0.0f;
    }
    return dog.abilityState == AbilityState::Active ? 1.0f : 0.0f;
}

float Simulation::moveSpeed(const Dog& dog) {
    return dog.character == CharacterType::Bolts ? CharacterStats::BOLTS_MOVE_SPEED : CharacterStats::VOLTS_MOVE_SPEED;
}

float Simulation::jumpStrength(const Dog& dog) {
    return dog.character == CharacterType::Bolts ? CharacterStats::BOLTS_JUMP_STRENGTH : CharacterStats::VOLTS_JUMP_STRENGTH;
}

void Simulation::emit(const Dog& dog, SimEventType type, int index) {
    events_.push_back({type, dog.body.position, dog.body.velocity, index});
}

// Off the ground, no jump pending or rising: after a teleport (respawn, restored checkpoint).
void Simulation::resetMotion(Dog& dog) {
    dog.body.grounded = false;
    dog.coyoteTimer = 0.0f;
    dog.jumpBuffered = false;
    dog.jumpBufferTimer = 0.0f;
    dog.jumpCutArmed = false;
}

bool Simulation::tryBufferedJump(Dog& dog) {
    if (!dog.jumpBuffered) return false;
    if (!dog.body.grounded && dog.coyoteTimer <= 0.0f) return false;
    dog.body.velocity.y = jumpStrength(dog);
    dog.body.grounded = false;
    dog.coyoteTimer = 0.0f;
    dog.jumpBuffered = false;
    dog.jumpBufferTimer = 0.0f;
    dog.jumpCutArmed = true;
    emit(dog, SimEventType::Jumped);
    return true;
}

void Simulation::applyHorizontalAcceleration(Dog& dog, float dt) {
    const float maxSpeed = moveSpeed(dog);
    const float target = dog.targetVelocityX;
    float& vx = dog.body.velocity.x;
    const float decel = (dog.body.grounded ? Physics::GROUND_DECEL : Physics::AIR_DECEL) * dt;
    if (std::abs(target) > 0.01f) {
        if (std::abs(vx) > maxSpeed && vx * target > 0.0f) {
            // Over move speed in the held direction (a launch, mostly): input adds nothing, but must not throw the
            // momentum away either. It bleeds at the same friction as letting go would, down to move speed and no further.
            vx = std::copysign(std::max(maxSpeed, std::abs(vx) - decel), vx);
            return;
        }
        // No clamp: this moves vx towards a target within +-maxSpeed without overshooting it, so a body inside the
        // limit stays inside, and one over it (pushing the other way) brakes at the acceleration rate.
        const float accel = dog.body.grounded ? Physics::GROUND_ACCEL : Physics::AIR_ACCEL;
        const float diff = target - vx;
        const float change = accel * dt;
        if (std::abs(diff) < change) {
            vx = target;
        } else {
            vx += (diff > 0.0f ? change : -change);
        }
    } else {
        if (std::abs(vx) < decel) {
            vx = 0.0f;
        } else {
            vx -= (vx > 0.0f ? decel : -decel);
        }
    }
}

void Simulation::updateAbilityTimers(Dog& dog, float dt) {
    switch (dog.abilityState) {
        case AbilityState::Active:
            dog.abilityActiveTimer -= dt;
            if (dog.abilityActiveTimer <= 0.0f) startCooldown(dog);
            break;
        case AbilityState::Cooldown:
            dog.abilityCooldownTimer -= dt;
            if (dog.abilityCooldownTimer <= 0.0f) {
                dog.abilityState = AbilityState::Ready;
                dog.abilityCooldownTimer = 0.0f;
            }
            break;
        case AbilityState::Ready:
            break;
    }
}

void Simulation::decayJumpBuffer(Dog& dog, float dt) {
    if (dog.jumpBufferTimer <= 0.0f) return;
    dog.jumpBufferTimer -= dt;
    if (dog.jumpBufferTimer <= 0.0f) dog.jumpBuffered = false;
}

void Simulation::applyGravity(Dog& dog, float dt) {
    PlayerBody& body = dog.body;
    // Apex hang time: lighter gravity near the top of an arc.
    float gravityMult = (std::abs(body.velocity.y) < Physics::APEX_VELOCITY_THRESHOLD)
        ? Physics::APEX_GRAVITY_MULT
        : 1.0f;
    if (!body.grounded && dog.character == CharacterType::Volts && dog.abilityState == AbilityState::Active) {
        gravityMult = CharacterStats::VOLTS_HOVER_GRAVITY_MULT;
        emit(dog, SimEventType::HoverTick);
    }
    // Also applied while grounded: the small step down is what re-detects the floor (or its absence) each tick.
    body.velocity.y += Physics::GRAVITY * gravityMult * dt;
    // Without this a fall off the map keeps accelerating (-220 u/s after 10 s) and the substep count grows with it.
    body.velocity.y = std::max(body.velocity.y, Physics::TERMINAL_FALL_SPEED);
}

void Simulation::updateGroundState(Dog& dog, bool wasGrounded, float dt) {
    if (!dog.body.grounded) {
        if (dog.coyoteTimer > 0.0f) dog.coyoteTimer -= dt;
        return;
    }
    dog.coyoteTimer = Physics::COYOTE_TIME;
    const bool justLanded = !wasGrounded;
    if (justLanded) emit(dog, SimEventType::Landed);
    // Both abilities end on the ground; a pound still active when it lands is an impact.
    if (dog.abilityState == AbilityState::Active) {
        if (justLanded && dog.character == CharacterType::Bolts) {
            emit(dog, SimEventType::PoundImpact);
            stunCatsNear(dog);
        }
        startCooldown(dog);
    }
}

void Simulation::updateAnimation(Dog& dog, float dt) {
    const PlayerBody& body = dog.body;
    AnimationState& animation = dog.animation;
    PlayerState state = PlayerState::Idle;
    if (!body.grounded) {
        state = body.velocity.y > 0.0f ? PlayerState::Jump : PlayerState::Fall;
    } else if (std::abs(body.velocity.x) > RUN_SPEED_THRESHOLD) {
        state = PlayerState::Run;
        emit(dog, SimEventType::Running);
    }

    // Fall may share the jump row; that mapping lives in the renderer.
    if (state != animation.currentState) {
        animation.currentState = state;
        animation.currentFrame = 0;
        dog.animationTimer = 0.0f;
    }
    dog.animationTimer += dt;
    // At most one frame a tick (MAX_STEP is shorter than a frame): a loop would never count down a huge restored timer.
    static_assert(MAX_STEP < ANIMATION_FRAME_TIME, "a tick is shorter than an animation frame");
    if (dog.animationTimer >= ANIMATION_FRAME_TIME) {
        dog.animationTimer -= ANIMATION_FRAME_TIME;
        sim::countUp(animation.currentFrame);
    }
}

void Simulation::updateCamera(float dt) {
    const PlayerBody& body = activeDog().body;
    float lookAheadX = 0.0f;
    if (std::abs(body.velocity.x) > CAMERA_LOOKAHEAD_SPEED) {
        lookAheadX = (body.velocity.x > 0.0f ? 1.0f : -1.0f) * Physics::CAMERA_LOOKAHEAD;
    }
    const float targetX = body.position.x + lookAheadX;
    camera_.x += (targetX - camera_.x) * Physics::CAMERA_LERP_SPEED * dt;

    if (cameraTuning_.followY) {
        float lookAheadY = 0.0f;
        if (std::abs(body.velocity.y) > CAMERA_LOOKAHEAD_SPEED) {
            lookAheadY = (body.velocity.y > 0.0f ? 1.0f : -1.0f) * cameraTuning_.lookAheadY;
        }
        const float desiredY = body.position.y + lookAheadY;
        const float deltaY = desiredY - camera_.y;
        const float deadzone = cameraTuning_.verticalDeadzone;
        const float targetY = (std::abs(deltaY) > deadzone)
            ? desiredY - (deltaY > 0.0f ? deadzone : -deadzone)
            : camera_.y;
        camera_.y += (targetY - camera_.y) * Physics::CAMERA_LERP_SPEED * dt;
    }
    clampCamera();
}

void Simulation::clampCamera() {
    if (!bounds_) return;
    camera_.x = std::min(std::max(camera_.x, bounds_->min.x), bounds_->max.x);
    camera_.y = std::min(std::max(camera_.y, bounds_->min.y), bounds_->max.y);
}

void Simulation::startCooldown(Dog& dog) {
    dog.abilityState = AbilityState::Cooldown;
    dog.abilityCooldownTimer = cooldownFor(dog.character);
}

// Back to its respawn point (its spawn, or the latest checkpoint), at rest, with the payload on its pad if it carried
// it. Hazards, terminals, plates, doors, crates, cats, goals, movers and the checkpoint keep their state; only a level
// load resets those.
void Simulation::respawn(Dog& dog) {
    emit(dog, SimEventType::Respawned);  // where it happened
    sim::countUp(results_.respawns);
    dog.body.position = dog.respawnPoint;
    dog.body.velocity = {0.0f, 0.0f};
    resetMotion(dog);
    dog.abilityState = AbilityState::Ready;
    dog.abilityActiveTimer = 0.0f;
    dog.abilityCooldownTimer = 0.0f;
    // The package goes back to its pad when its carrier is lost (the other dog's respawn leaves it alone).
    if (payload_ && (!payload_->carried || &dogs_[payloadCarrier_] == &dog)) {
        payload_->position = payload_->origin;
        payload_->carried = false;
    }
    clearContacts(dog);
    syncTriggerContact(dog);
}
