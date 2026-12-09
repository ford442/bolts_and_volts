#include "Simulation.hpp"

#include <algorithm>
#include <cstddef>

#include "Geometry.hpp"

// Triggers: boxes the player overlaps but never collides with. Checkpoints and launchers fire once per entry
// (TriggerContacts); goals once per level load; the kill plane whenever the whole body is below it.

bool Simulation::touches(const Vec2& position, const Vec2& size) const {
    return sim::boxesOverlap(player_.position, player_.size, position, size, 0.0f);
}

// Entering a launcher replaces the velocity with its own (both axes, whatever was there: a jump, a pound, a hover's
// fall) and leaves the ground, like a jump without the jump cut. It fires again only after the player has left it.
// Several entered on one tick fire in index order, so the last one's velocity stands.
void Simulation::updateLaunchers() {
    for (std::size_t i = 0; i < launchers_.size(); ++i) {
        const Launcher& launcher = launchers_[i];
        if (launcherContacts_.enter(i, touches(launcher.position, launcher.size))) {
            player_.velocity = launcher.velocity;
            player_.grounded = false;
            groundPlatform_ = -1;
            coyoteTimer_ = 0.0f;
            jumpCutArmed_ = false;
            emit(SimEventType::Launched, static_cast<int>(i));
        }
    }
}

void Simulation::checkGoals() {
    if (payload_ && !payload_->carried) return;  // a courier level needs the package delivered
    for (std::size_t i = 0; i < goals_.size(); ++i) {
        if (goalReached_[i]) continue;
        if (touches(goals_[i].position, goals_[i].size)) {
            goalReached_[i] = true;
            emit(SimEventType::GoalReached);
        }
    }
}

// A checkpoint fires when the player starts overlapping it and re-arms once they have left, so standing in one (or
// being respawned onto one) does not repeat. Several entered on one tick fire in index order; the last is the active one.
void Simulation::updateCheckpoints() {
    for (std::size_t i = 0; i < checkpoints_.size(); ++i) {
        if (checkpointContacts_.enter(i, touches(checkpoints_[i].position, checkpoints_[i].size))) {
            activeCheckpoint_ = static_cast<int>(i);
            respawnPoint_ = checkpoints_[i].position;
            emit(SimEventType::CheckpointReached, activeCheckpoint_);
        }
    }
}

// Record which checkpoints and launchers the player overlaps right now without firing anything (after a teleport
// onto the respawn point).
void Simulation::syncTriggerContact() {
    for (std::size_t i = 0; i < checkpoints_.size(); ++i) {
        checkpointContacts_.sync(i, touches(checkpoints_[i].position, checkpoints_[i].size));
    }
    for (std::size_t i = 0; i < launchers_.size(); ++i) {
        launcherContacts_.sync(i, touches(launchers_[i].position, launchers_[i].size));
    }
}

// After a teleport: no platform stood on, no mover ghosted (the next moves re-detect both).
void Simulation::clearContacts() {
    groundPlatform_ = -1;
    std::fill(moverGhost_.begin(), moverGhost_.end(), false);
}

// The whole body is below the kill plane. A respawn point that is itself past the plane (a bad `killY`) never counts as
// falling out: respawning there would just repeat every tick.
bool Simulation::fellOutOfLevel() const {
    if (!killY_) return false;
    const float halfHeight = player_.size.y * 0.5f;
    return player_.position.y + halfHeight < *killY_ && respawnPoint_.y + halfHeight >= *killY_;
}
