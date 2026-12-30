#include "Simulation.hpp"

#include <algorithm>
#include <cstddef>

#include "Geometry.hpp"

// Triggers: boxes a dog overlaps but never collides with. Checkpoints and launchers fire once per entry
// (TriggerContacts); goals, collectibles and dialogue once per level load; the kill plane whenever the whole body is
// below it.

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

// A goal completes the level on the first touch: by any dog, or with a payload in the level, by the dog carrying it.
// The mission counters stop there.
void Simulation::checkGoals() {
    if (payload_ && !payload_->carried) return;  // a courier level needs the package delivered
    for (std::size_t i = 0; i < goals_.size(); ++i) {
        if (goalReached_[i]) continue;
        for (std::size_t d = 0; d < dogs_.size(); ++d) {
            const Dog& dog = dogs_[d];
            if (payload_ && d != payloadCarrier_) continue;
            if (!touches(dog, goals_[i].position, goals_[i].size)) continue;
            goalReached_[i] = true;
            completed_ = true;
            emit(dog, SimEventType::GoalReached);
            break;
        }
    }
}

void Simulation::updateCollectibles(Dog& dog) {
    for (std::size_t i = 0; i < collectibles_.size(); ++i) {
        Collectible& collectible = collectibles_[i];
        if (collectible.collected || !touches(dog, collectible.position, collectible.size)) continue;
        collectible.collected = true;
        if (!completed_) sim::countUp(results_.collected);
        emit(dog, SimEventType::Collected, static_cast<int>(i));
    }
}

// Dialogue boxes speak once per level load, to the dog the player is driving (an idle dog standing in one says
// nothing).
void Simulation::updateDialogue(Dog& dog) {
    if (&dog != &activeDog()) return;
    for (std::size_t i = 0; i < dialogue_.size(); ++i) {
        if (dialogueFired_[i] || !touches(dog, dialogue_[i].position, dialogue_[i].size)) continue;
        dialogueFired_[i] = true;
        emit(dog, SimEventType::DialogueTriggered, static_cast<int>(i));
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
