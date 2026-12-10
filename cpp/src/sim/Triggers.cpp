#include "Simulation.hpp"

#include <algorithm>
#include <cstddef>

#include "Geometry.hpp"

// Triggers: boxes the player overlaps but never collides with. Checkpoints and launchers fire once per entry
// (TriggerContacts); goals once per level load; the kill plane whenever the whole body is below it.

bool Simulation::touches(const Dog& dog, const Vec2& position, const Vec2& size) {
    return sim::boxesOverlap(dog.body.position, dog.body.size, position, size, 0.0f);
}

// Entering a launcher replaces the velocity with its own (both axes, whatever was there: a jump, a pound, a hover's
// fall) and leaves the ground, like a jump without the jump cut. It fires again only after the player has left it.
// Several entered on one tick fire in index order, so the last one's velocity stands.
void Simulation::updateLaunchers(Dog& dog) {
    for (std::size_t i = 0; i < launchers_.size(); ++i) {
        const Launcher& launcher = launchers_[i];
        if (dog.launcherContacts.enter(i, touches(dog, launcher.position, launcher.size))) {
            dog.body.velocity = launcher.velocity;
            dog.body.grounded = false;
            dog.groundPlatform = -1;
            dog.coyoteTimer = 0.0f;
            dog.jumpCutArmed = false;
            emit(dog, SimEventType::Launched, static_cast<int>(i));
        }
    }
}

void Simulation::checkGoals() {
    if (payload_ && !payload_->carried) return;  // a courier level needs the package delivered
    for (std::size_t i = 0; i < goals_.size(); ++i) {
        if (goalReached_[i]) continue;
        for (const Dog& dog : dogs_) {
            if (!touches(dog, goals_[i].position, goals_[i].size)) continue;
            goalReached_[i] = true;
            emit(dog, SimEventType::GoalReached);
            break;
        }
    }
}

// A checkpoint fires when the player starts overlapping it and re-arms once they have left, so standing in one (or
// being respawned onto one) does not repeat. Several entered on one tick fire in index order; the last is the active one.
void Simulation::updateCheckpoints(Dog& dog) {
    for (std::size_t i = 0; i < checkpoints_.size(); ++i) {
        if (dog.checkpointContacts.enter(i, touches(dog, checkpoints_[i].position, checkpoints_[i].size))) {
            activeCheckpoint_ = static_cast<int>(i);
            for (Dog& each : dogs_) each.respawnPoint = checkpoints_[i].position;  // the team respawns together
            emit(dog, SimEventType::CheckpointReached, activeCheckpoint_);
        }
    }
}

// Record which checkpoints and launchers the player overlaps right now without firing anything (after a teleport
// onto the respawn point).
void Simulation::syncTriggerContact(Dog& dog) {
    for (std::size_t i = 0; i < checkpoints_.size(); ++i) {
        dog.checkpointContacts.sync(i, touches(dog, checkpoints_[i].position, checkpoints_[i].size));
    }
    for (std::size_t i = 0; i < launchers_.size(); ++i) {
        dog.launcherContacts.sync(i, touches(dog, launchers_[i].position, launchers_[i].size));
    }
}

// After a teleport: no platform stood on, no mover ghosted (the next moves re-detect both).
void Simulation::clearContacts(Dog& dog) {
    dog.groundPlatform = -1;
    std::fill(dog.moverGhost.begin(), dog.moverGhost.end(), false);
}

// The whole body is below the kill plane. A respawn point that is itself past the plane (a bad `killY`) never counts as
// falling out: respawning there would just repeat every tick.
bool Simulation::fellOutOfLevel(const Dog& dog) const {
    if (!killY_) return false;
    const float halfHeight = dog.body.size.y * 0.5f;
    return dog.body.position.y + halfHeight < *killY_ && dog.respawnPoint.y + halfHeight >= *killY_;
}
