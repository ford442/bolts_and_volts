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
    platforms_ = level.platforms;
    buildMovers();
    moverGhost_.assign(platforms_.size(), false);
    groundPlatform_ = -1;
    goals_ = level.goals;
    goalReached_.assign(goals_.size(), false);
    checkpoints_ = level.checkpoints;
    checkpointContacts_.reset(checkpoints_.size());
    activeCheckpoint_ = -1;
    bounds_ = level.bounds;
    killY_ = deriveKillY(level, platforms_, movers_);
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
    launchers_ = level.launchers;
    launcherContacts_.reset(launchers_.size());

    abilityState_ = AbilityState::Ready;
    abilityActiveTimer_ = 0.0f;
    abilityCooldownTimer_ = 0.0f;

    if (level.spawn) {
        player_.position = *level.spawn;
        player_.velocity = {0.0f, 0.0f};
    }
    respawnPoint_ = player_.position;
    // Contact state belongs to the old platforms; the next update re-detects ground.
    player_.grounded = false;
    coyoteTimer_ = 0.0f;
    jumpBuffered_ = false;
    jumpBufferTimer_ = 0.0f;
    jumpCutArmed_ = false;

    snapCamera();
}

// Camera on the player, no lerp.
void Simulation::snapCamera() {
    camera_.x = player_.position.x;
    camera_.y = cameraTuning_.followY ? player_.position.y : 0.0f;
    clampCamera();
}

void Simulation::handleInput(const InputState& input) {
    const float speed = moveSpeed();
    targetVelocityX_ = 0.0f;
    if (input.left) {
        targetVelocityX_ = -speed;
        animation_.facingLeft = true;
    } else if (input.right) {
        targetVelocityX_ = speed;
        animation_.facingLeft = false;
    }

    // Press: buffer it; update() fires it while grounded or inside the coyote window.
    // Right after resyncInput() a held key only sets its latch: no press, no release.
    const bool edges = !inputResync_;
    inputResync_ = false;

    if (edges && input.jump && !jumpHeld_) {
        jumpBuffered_ = true;
        jumpBufferTimer_ = Physics::JUMP_BUFFER_TIME;
    }
    // Release while a jump is rising: shorter hop. Only on the release edge, so it applies once per press. A launch
    // disarms it: letting go of a key held through a launcher does not cut the launch.
    if (edges && !input.jump && jumpHeld_ && jumpCutArmed_ && player_.velocity.y > 0.0f) {
        player_.velocity.y *= Physics::JUMP_CUT_MULTIPLIER;
        jumpCutArmed_ = false;
    }
    jumpHeld_ = input.jump;

    // One key, two uses: a terminal under Volts takes the press (ready or not, grounded or not); anywhere else it
    // is the ability.
    if (edges && input.abilityKey && !abilityKeyHeld_ && !tryUseTerminal()) {
        useAbility();
    }
    abilityKeyHeld_ = input.abilityKey;
}

void Simulation::update(float deltaTime) {
    // The JS loop calls Game::update with a fixed 1/60 step (src/game/loop.ts). The clamp only guards against a
    // caller passing wall-clock time; it should never trigger.
    const float dt = std::min(deltaTime, MAX_STEP);
    if (!(dt > 0.0f)) return;

    const bool wasGrounded = player_.grounded;
    const bool jumped = tryBufferedJump();
    applyHorizontalAcceleration(dt);
    updateAbilityTimers(dt);
    decayJumpBuffer(dt);

    // The takeoff tick moves at full jump strength and gravity starts on the next one; the tuned jump heights
    // assume this.
    if (!jumped) applyGravity(dt);
    moveVertical(dt);
    moveHorizontal(dt);
    moveMovers(dt);
    updateLaunchers();
    updateGroundState(wasGrounded, dt);
    moveHazards(dt);
    if (touchingHazard()) {
        respawn();
    } else if (fellOutOfLevel()) {
        respawn();
        snapCamera();  // the camera followed the fall: start from the respawn point instead of sweeping back up
    }
    updateCheckpoints();
    updatePayload();
    updateAnimation(dt);
    updateCamera(dt);
    checkGoals();
}

void Simulation::useAbility() {
    if (abilityState_ != AbilityState::Ready || player_.grounded) return;

    abilityState_ = AbilityState::Active;
    if (character_ == CharacterType::Bolts) {
        // Ground pound: slam down, killing most horizontal momentum.
        player_.velocity.y = CharacterStats::BOLTS_GROUND_POUND_SPEED;
        player_.velocity.x *= CharacterStats::BOLTS_GROUND_POUND_KEEP_VX;
        abilityActiveTimer_ = CharacterStats::BOLTS_GROUND_POUND_DURATION;
        emit(SimEventType::PoundStarted);
    } else {
        // Hover: low gravity for a while (applyGravity); soften an ongoing fall.
        abilityActiveTimer_ = CharacterStats::VOLTS_HOVER_DURATION;
        if (player_.velocity.y < 0.0f) {
            player_.velocity.y *= CharacterStats::VOLTS_HOVER_KEEP_FALL;
        }
        emit(SimEventType::HoverStarted);
    }
}

void Simulation::switchCharacter() {
    character_ = (character_ == CharacterType::Bolts) ? CharacterType::Volts : CharacterType::Bolts;
    abilityState_ = AbilityState::Ready;
    abilityActiveTimer_ = 0.0f;
    abilityCooldownTimer_ = 0.0f;
    player_.velocity.x *= CharacterStats::SWITCH_KEEP_VX;
    emit(SimEventType::CharacterSwitched);
}

bool Simulation::restoreCheckpoint(int index) {
    if (index < 0 || static_cast<std::size_t>(index) >= checkpoints_.size()) return false;
    activeCheckpoint_ = index;
    respawnPoint_ = checkpoints_[static_cast<std::size_t>(index)].position;
    player_.position = respawnPoint_;
    player_.velocity = {0.0f, 0.0f};
    player_.grounded = false;
    coyoteTimer_ = 0.0f;
    jumpBuffered_ = false;
    jumpBufferTimer_ = 0.0f;
    jumpCutArmed_ = false;
    clearContacts();
    syncTriggerContact();  // standing in it already: not an arrival
    snapCamera();
    return true;
}

void Simulation::drainEvents(std::vector<SimEvent>& out) {
    out.clear();
    out.swap(events_);
}

void Simulation::resyncInput() {
    targetVelocityX_ = 0.0f;
    inputResync_ = true;
}

float Simulation::abilityCooldownPercent() const {
    if (abilityState_ == AbilityState::Cooldown) {
        const float maxCooldown = cooldownFor(character_);
        return maxCooldown > 0.0f ? abilityCooldownTimer_ / maxCooldown : 0.0f;
    }
    return abilityState_ == AbilityState::Active ? 1.0f : 0.0f;
}

float Simulation::moveSpeed() const {
    return character_ == CharacterType::Bolts ? CharacterStats::BOLTS_MOVE_SPEED : CharacterStats::VOLTS_MOVE_SPEED;
}

float Simulation::jumpStrength() const {
    return character_ == CharacterType::Bolts ? CharacterStats::BOLTS_JUMP_STRENGTH : CharacterStats::VOLTS_JUMP_STRENGTH;
}

void Simulation::emit(SimEventType type, int index) {
    events_.push_back({type, player_.position, player_.velocity, index});
}

bool Simulation::tryBufferedJump() {
    if (!jumpBuffered_) return false;
    if (!player_.grounded && coyoteTimer_ <= 0.0f) return false;
    player_.velocity.y = jumpStrength();
    player_.grounded = false;
    coyoteTimer_ = 0.0f;
    jumpBuffered_ = false;
    jumpBufferTimer_ = 0.0f;
    jumpCutArmed_ = true;
    emit(SimEventType::Jumped);
    return true;
}

void Simulation::applyHorizontalAcceleration(float dt) {
    const float maxSpeed = moveSpeed();
    float& vx = player_.velocity.x;
    const float decel = (player_.grounded ? Physics::GROUND_DECEL : Physics::AIR_DECEL) * dt;
    if (std::abs(targetVelocityX_) > 0.01f) {
        if (std::abs(vx) > maxSpeed && vx * targetVelocityX_ > 0.0f) {
            // Over move speed in the held direction (a launch, mostly): input adds nothing, but must not throw the
            // momentum away either. It bleeds at the same friction as letting go would, down to move speed and no further.
            vx = std::copysign(std::max(maxSpeed, std::abs(vx) - decel), vx);
            return;
        }
        // No clamp: this moves vx towards a target within +-maxSpeed without overshooting it, so a body inside the
        // limit stays inside, and one over it (pushing the other way) brakes at the acceleration rate.
        const float accel = player_.grounded ? Physics::GROUND_ACCEL : Physics::AIR_ACCEL;
        const float diff = targetVelocityX_ - vx;
        const float change = accel * dt;
        if (std::abs(diff) < change) {
            vx = targetVelocityX_;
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

void Simulation::updateAbilityTimers(float dt) {
    switch (abilityState_) {
        case AbilityState::Active:
            abilityActiveTimer_ -= dt;
            if (abilityActiveTimer_ <= 0.0f) startCooldown();
            break;
        case AbilityState::Cooldown:
            abilityCooldownTimer_ -= dt;
            if (abilityCooldownTimer_ <= 0.0f) {
                abilityState_ = AbilityState::Ready;
                abilityCooldownTimer_ = 0.0f;
            }
            break;
        case AbilityState::Ready:
            break;
    }
}

void Simulation::decayJumpBuffer(float dt) {
    if (jumpBufferTimer_ <= 0.0f) return;
    jumpBufferTimer_ -= dt;
    if (jumpBufferTimer_ <= 0.0f) jumpBuffered_ = false;
}

void Simulation::applyGravity(float dt) {
    // Apex hang time: lighter gravity near the top of an arc.
    float gravityMult = (std::abs(player_.velocity.y) < Physics::APEX_VELOCITY_THRESHOLD)
        ? Physics::APEX_GRAVITY_MULT
        : 1.0f;
    if (!player_.grounded && character_ == CharacterType::Volts && abilityState_ == AbilityState::Active) {
        gravityMult = CharacterStats::VOLTS_HOVER_GRAVITY_MULT;
        emit(SimEventType::HoverTick);
    }
    // Also applied while grounded: the small step down is what re-detects the floor (or its absence) each tick.
    player_.velocity.y += Physics::GRAVITY * gravityMult * dt;
    // Without this a fall off the map keeps accelerating (-220 u/s after 10 s) and the substep count grows with it.
    player_.velocity.y = std::max(player_.velocity.y, Physics::TERMINAL_FALL_SPEED);
}

void Simulation::updateGroundState(bool wasGrounded, float dt) {
    if (!player_.grounded) {
        if (coyoteTimer_ > 0.0f) coyoteTimer_ -= dt;
        return;
    }
    coyoteTimer_ = Physics::COYOTE_TIME;
    const bool justLanded = !wasGrounded;
    if (justLanded) emit(SimEventType::Landed);
    // Both abilities end on the ground; a pound still active when it lands is an impact.
    if (abilityState_ == AbilityState::Active) {
        if (justLanded && character_ == CharacterType::Bolts) emit(SimEventType::PoundImpact);
        startCooldown();
    }
}

void Simulation::updateAnimation(float dt) {
    PlayerState state = PlayerState::Idle;
    if (!player_.grounded) {
        state = player_.velocity.y > 0.0f ? PlayerState::Jump : PlayerState::Fall;
    } else if (std::abs(player_.velocity.x) > RUN_SPEED_THRESHOLD) {
        state = PlayerState::Run;
        emit(SimEventType::Running);
    }

    // Fall may share the jump row; that mapping lives in the renderer.
    if (state != animation_.currentState) {
        animation_.currentState = state;
        animation_.currentFrame = 0;
        animationTimer_ = 0.0f;
    }
    animationTimer_ += dt;
    while (animationTimer_ >= ANIMATION_FRAME_TIME) {
        animationTimer_ -= ANIMATION_FRAME_TIME;
        ++animation_.currentFrame;
    }
}

void Simulation::updateCamera(float dt) {
    float lookAheadX = 0.0f;
    if (std::abs(player_.velocity.x) > CAMERA_LOOKAHEAD_SPEED) {
        lookAheadX = (player_.velocity.x > 0.0f ? 1.0f : -1.0f) * Physics::CAMERA_LOOKAHEAD;
    }
    const float targetX = player_.position.x + lookAheadX;
    camera_.x += (targetX - camera_.x) * Physics::CAMERA_LERP_SPEED * dt;

    if (cameraTuning_.followY) {
        float lookAheadY = 0.0f;
        if (std::abs(player_.velocity.y) > CAMERA_LOOKAHEAD_SPEED) {
            lookAheadY = (player_.velocity.y > 0.0f ? 1.0f : -1.0f) * cameraTuning_.lookAheadY;
        }
        const float desiredY = player_.position.y + lookAheadY;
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

void Simulation::startCooldown() {
    abilityState_ = AbilityState::Cooldown;
    abilityCooldownTimer_ = cooldownFor(character_);
}

// Back to the respawn point (the level spawn, or the latest checkpoint), at rest, with the payload on its pad. Hazards,
// terminals, goals, movers and the checkpoint keep their state; only a level load resets those.
void Simulation::respawn() {
    emit(SimEventType::Respawned);  // where it happened
    player_.position = respawnPoint_;
    player_.velocity = {0.0f, 0.0f};
    player_.grounded = false;
    coyoteTimer_ = 0.0f;
    jumpBuffered_ = false;
    jumpBufferTimer_ = 0.0f;
    jumpCutArmed_ = false;
    abilityState_ = AbilityState::Ready;
    abilityActiveTimer_ = 0.0f;
    abilityCooldownTimer_ = 0.0f;
    if (payload_) {
        payload_->position = payload_->origin;
        payload_->carried = false;
    }
    clearContacts();
    syncTriggerContact();
}
