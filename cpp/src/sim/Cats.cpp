#include "Simulation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <utility>

// Space cats: triggers (strict overlap, never solid) with a small state machine and no randomness. A cat paces its
// patrol (or sits), looks the way it faces, and pounces at a dog it sees; a ground pound stuns it.
//
//   Patrol  --sees a dog-->  Notice (NOTICE_TIME)  -->  Pounce (an arc inside [x0, x1])  --lands-->  Recover  --> Patrol
//   any state  --a pound lands on it or next to it-->  Stunned (STUN_TIME, harmless)  -->  Patrol
//
// A dog touching a cat that is not stunned respawns. A hovering Volts is not seen, and its height carries it over.

// Patrols ordered and clamped like hazards; every cat on its line, patrolling, facing its authored direction.
void Simulation::resetCats(const LevelSpec& level) {
    cats_ = level.cats;
    for (Cat& cat : cats_) {
        if (cat.x0 > cat.x1) std::swap(cat.x0, cat.x1);
        cat.speed = std::abs(cat.speed);
        cat.position.x = std::min(std::max(cat.position.x, cat.x0), cat.x1);
        cat.direction = cat.direction < 0.0f ? -1.0f : 1.0f;
        cat.baseY = cat.position.y;
        cat.state = CatState::Patrol;
        cat.timer = 0.0f;
        cat.velocity = {0.0f, 0.0f};
    }
}

// In front of the cat (the way it faces), within SIGHT_RANGE, with its feet level with the cat's, and not hovering.
bool Simulation::catSees(const Cat& cat, const Dog& dog) const {
    if (dog.character == CharacterType::Volts && dog.abilityState == AbilityState::Active) return false;
    const float ahead = (dog.body.position.x - cat.position.x) * cat.direction;
    if (!(ahead > 0.0f && ahead <= CatStats::SIGHT_RANGE)) return false;
    const float dogFeet = dog.body.position.y - dog.body.size.y * 0.5f;
    const float catFeet = cat.position.y - cat.size.y * 0.5f;
    return std::abs(dogFeet - catFeet) <= CatStats::SIGHT_HEIGHT;
}

void Simulation::updateCats(float dt) {
    for (std::size_t i = 0; i < cats_.size(); ++i) {
        Cat& cat = cats_[i];
        switch (cat.state) {
            case CatState::Patrol: {
                if (cat.speed > 0.0f) {
                    cat.position.x += cat.direction * cat.speed * dt;
                    if (cat.position.x >= cat.x1) {
                        cat.position.x = cat.x1;
                        cat.direction = -1.0f;
                    } else if (cat.position.x <= cat.x0) {
                        cat.position.x = cat.x0;
                        cat.direction = 1.0f;
                    }
                }
                for (const Dog& dog : dogs_) {
                    if (!catSees(cat, dog)) continue;
                    cat.state = CatState::Notice;
                    cat.timer = CatStats::NOTICE_TIME;
                    events_.push_back({SimEventType::CatNoticed, cat.position, {0.0f, 0.0f}, static_cast<int>(i)});
                    break;
                }
                break;
            }
            case CatState::Notice:
                cat.timer -= dt;
                if (cat.timer <= 0.0f) {
                    cat.state = CatState::Pounce;
                    cat.velocity = {cat.direction * CatStats::POUNCE_SPEED_X, CatStats::POUNCE_SPEED_Y};
                }
                break;
            case CatState::Pounce:
                cat.velocity.y += Physics::GRAVITY * dt;
                cat.position.x = std::min(std::max(cat.position.x + cat.velocity.x * dt, cat.x0), cat.x1);
                cat.position.y += cat.velocity.y * dt;
                if (cat.velocity.y < 0.0f && cat.position.y <= cat.baseY) {
                    cat.position.y = cat.baseY;
                    cat.velocity = {0.0f, 0.0f};
                    cat.state = CatState::Recover;
                    cat.timer = CatStats::RECOVER_TIME;
                }
                break;
            case CatState::Recover:
            case CatState::Stunned:
                cat.timer -= dt;
                if (cat.timer <= 0.0f) {
                    cat.state = CatState::Patrol;
                    cat.timer = 0.0f;
                }
                break;
        }
    }
}

// Flat on its line and harmless for STUN_TIME (a second stun restarts the clock).
void Simulation::stunCat(const Dog& dog, std::size_t index) {
    Cat& cat = cats_[index];
    cat.state = CatState::Stunned;
    cat.timer = CatStats::STUN_TIME;
    cat.position.y = cat.baseY;
    cat.velocity = {0.0f, 0.0f};
    emit(dog, SimEventType::CatStunned, static_cast<int>(index));
}

// A pound that lands within POUND_STUN_RADIUS of a cat (x, centre to nearest edge) with its feet level with the cat's.
void Simulation::stunCatsNear(const Dog& dog) {
    const float dogFeet = dog.body.position.y - dog.body.size.y * 0.5f;
    for (std::size_t i = 0; i < cats_.size(); ++i) {
        const Cat& cat = cats_[i];
        if (cat.state == CatState::Stunned) continue;
        const float gap = std::abs(dog.body.position.x - cat.position.x) - cat.size.x * 0.5f;
        const float catFeet = cat.position.y - cat.size.y * 0.5f;
        if (gap <= CatStats::POUND_STUN_RADIUS && std::abs(dogFeet - catFeet) <= CatStats::SIGHT_HEIGHT) stunCat(dog, i);
    }
}

// A pound in progress that touches a cat stuns it instead of the cat catching the dog.
void Simulation::stunTouchedCats(const Dog& dog) {
    if (!pounding(dog)) return;
    for (std::size_t i = 0; i < cats_.size(); ++i) {
        if (cats_[i].state != CatState::Stunned && touches(dog, cats_[i].position, cats_[i].size)) stunCat(dog, i);
    }
}

bool Simulation::touchingCat(const Dog& dog) const {
    for (const Cat& cat : cats_) {
        if (cat.state != CatState::Stunned && touches(dog, cat.position, cat.size)) return true;
    }
    return false;
}
