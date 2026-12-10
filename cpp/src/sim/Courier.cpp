#include "Simulation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <utility>

#include "Geometry.hpp"

// Courier rules: hazards (static or patrolling), the one payload, terminals and plates (triggers: strict overlap,
// never solid), and the signals they send: a terminal (for good) or a plate (while pressed) activates the door or
// hazard its `target` id names. A door is open while any of its sources is active; a hazard is off while any is.

// Runtime state from the level's authored values: hazard patrols ordered and clamped, every hazard on, the payload on
// its pad, every terminal unused.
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

// Plate and terminal targets: ids are looked up among the doors, then the hazards (the first with that id wins; the
// validator reports duplicates). An empty or unknown id targets nothing.
void Simulation::resetSignals(const LevelSpec& level) {
    const auto resolve = [this](const std::string& id) {
        SignalTarget target;
        if (id.empty()) return target;
        for (std::size_t i = 0; i < doors_.size(); ++i) {
            if (doors_[i].id == id) return SignalTarget{SignalTarget::Kind::Door, i};
        }
        for (std::size_t i = 0; i < hazards_.size(); ++i) {
            if (hazards_[i].id == id) return SignalTarget{SignalTarget::Kind::Hazard, i};
        }
        return target;
    };
    plates_ = level.plates;
    plateTargets_.clear();
    for (Plate& plate : plates_) {
        plate.pressed = false;
        plateTargets_.push_back(resolve(plate.target));
    }
    terminalTargets_.clear();
    for (const Terminal& terminal : terminals_) terminalTargets_.push_back(resolve(terminal.target));
}

bool Simulation::tryUseTerminal(Dog& dog) {
    if (dog.character != CharacterType::Volts) return false;
    for (Terminal& terminal : terminals_) {
        if (terminal.used) continue;
        if (!touches(dog, terminal.position, terminal.size)) continue;
        terminal.used = true;
        refreshSignals();  // at once: a hazard it switches off is already off for this tick
        emit(dog, SimEventType::TerminalUsed);
        return true;
    }
    return false;
}

// Pressed while an unbroken crate or a Bolts overlaps the plate (Volts is too light), or for good after the first press
// of a `latch` plate.
void Simulation::updatePlates() {
    for (std::size_t i = 0; i < plates_.size(); ++i) {
        Plate& plate = plates_[i];
        if (plate.latch && plate.pressed) continue;
        bool pressed = false;
        for (const Dog& dog : dogs_) {
            if (dog.character == CharacterType::Bolts && touches(dog, plate.position, plate.size)) pressed = true;
        }
        for (const CrateBody& crate : crates_) {
            const std::size_t index = static_cast<std::size_t>(crate.platform);
            if (platformOff_[index]) continue;
            const Platform& box = platforms_[index];
            if (sim::boxesOverlap(box.position, box.size, plate.position, plate.size, 0.0f)) pressed = true;
        }
        if (pressed && !plate.pressed) events_.push_back({SimEventType::PlatePressed, plate.position, {0.0f, 0.0f}, static_cast<int>(i)});
        plate.pressed = pressed;
    }
}

// Doors and hazards from their sources. A door that should close stays open while a dog or a crate is inside it, so
// it never closes on anything; it shuts on the first tick it is clear.
void Simulation::refreshSignals() {
    doorActive_.assign(doors_.size(), 0);
    hazardActive_.assign(hazards_.size(), 0);
    const auto activate = [this](const SignalTarget& target) {
        if (target.kind == SignalTarget::Kind::Door) doorActive_[target.index] = 1;
        if (target.kind == SignalTarget::Kind::Hazard) hazardActive_[target.index] = 1;
    };
    for (std::size_t i = 0; i < plates_.size(); ++i) {
        if (plates_[i].pressed) activate(plateTargets_[i]);
    }
    for (std::size_t i = 0; i < terminals_.size(); ++i) {
        if (terminals_[i].used) activate(terminalTargets_[i]);
    }
    for (std::size_t i = 0; i < hazards_.size(); ++i) hazards_[i].enabled = hazardActive_[i] == 0;
    for (std::size_t i = 0; i < doors_.size(); ++i) {
        Door& door = doors_[i];
        const bool open = doorActive_[i] != 0 || (door.open && doorOccupied(i));
        if (open == door.open) continue;
        door.open = open;
        platformOff_[levelPlatformCount_ + i] = open;
        events_.push_back({open ? SimEventType::DoorOpened : SimEventType::DoorClosed, door.position, {0.0f, 0.0f}, static_cast<int>(i)});
    }
}

bool Simulation::doorOccupied(std::size_t door) const {
    const Platform& box = platforms_[levelPlatformCount_ + door];
    for (const Dog& dog : dogs_) {
        if (overlapsPlatform(dog, box)) return true;
    }
    for (const CrateBody& crate : crates_) {
        const std::size_t index = static_cast<std::size_t>(crate.platform);
        if (platformOff_[index]) continue;
        const Platform& other = platforms_[index];
        if (sim::boxesOverlap(box.position, box.size, other.position, other.size, sim::CONTACT_EPSILON)) return true;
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
    const std::size_t self = static_cast<std::size_t>(&dog - dogs_.data());
    if (!payload.carried && touches(dog, payload.position, payload.size)) {
        payload.carried = true;
        payloadCarrier_ = self;
        emit(dog, SimEventType::PayloadPickedUp);
    }
    if (payload.carried && payloadCarrier_ == self) {
        // Resting on top of the collision box, centred. Cosmetic only: a carried payload collides with nothing.
        payload.position.x = dog.body.position.x;
        payload.position.y = dog.body.position.y + (dog.body.size.y + payload.size.y) * 0.5f;
    }
}
