#include "Simulation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <utility>

// Courier rules: hazards (static or patrolling, disabled by terminals), the one payload, and terminals. All three are
// triggers: strict overlap, never solid.

// Runtime state from the level's authored values: hazard patrols ordered and clamped, the payload on its pad, every
// terminal unused.
void Simulation::resetCourier(const LevelSpec& level) {
    hazards_ = level.hazards;
    for (Hazard& hazard : hazards_) {
        if (hazard.x0 > hazard.x1) std::swap(hazard.x0, hazard.x1);
        hazard.speed = std::abs(hazard.speed);
        if (hazard.speed > 0.0f) {
            hazard.position.x = std::min(std::max(hazard.position.x, hazard.x0), hazard.x1);
        } else {
            hazard.x0 = hazard.x1 = hazard.position.x;
        }
        hazard.enabled = true;
        hazard.direction = 1.0f;
    }
    payload_ = level.payload;
    if (payload_) {
        payload_->origin = payload_->position;
        payload_->carried = false;
    }
    terminals_ = level.terminals;
    for (Terminal& terminal : terminals_) terminal.used = false;
}

bool Simulation::tryUseTerminal(Dog& dog) {
    if (dog.character != CharacterType::Volts) return false;
    for (Terminal& terminal : terminals_) {
        if (terminal.used) continue;
        if (!touches(dog, terminal.position, terminal.size)) continue;
        terminal.used = true;
        if (terminal.targetHazard >= 0 && static_cast<std::size_t>(terminal.targetHazard) < hazards_.size()) {
            hazards_[static_cast<std::size_t>(terminal.targetHazard)].enabled = false;
        }
        emit(dog, SimEventType::TerminalUsed);
        return true;
    }
    return false;
}

// Patrols run at a constant speed and turn around at x0 / x1. A disabled hazard stops where it is.
void Simulation::moveHazards(float dt) {
    for (Hazard& hazard : hazards_) {
        if (!hazard.enabled || !(hazard.speed > 0.0f)) continue;
        hazard.position.x += hazard.direction * hazard.speed * dt;
        if (hazard.position.x >= hazard.x1) {
            hazard.position.x = hazard.x1;
            hazard.direction = -1.0f;
        } else if (hazard.position.x <= hazard.x0) {
            hazard.position.x = hazard.x0;
            hazard.direction = 1.0f;
        }
    }
}

bool Simulation::touchingHazard(const Dog& dog) const {
    for (const Hazard& hazard : hazards_) {
        if (hazard.enabled && touches(dog, hazard.position, hazard.size)) return true;
    }
    return false;
}

void Simulation::updatePayload(Dog& dog) {
    if (!payload_) return;
    Payload& payload = *payload_;
    if (!payload.carried && touches(dog, payload.position, payload.size)) {
        payload.carried = true;
        emit(dog, SimEventType::PayloadPickedUp);
    }
    if (payload.carried) {
        // Resting on top of the collision box, centred. Cosmetic only: a carried payload collides with nothing.
        payload.position.x = dog.body.position.x;
        payload.position.y = dog.body.position.y + (dog.body.size.y + payload.size.y) * 0.5f;
    }
}
