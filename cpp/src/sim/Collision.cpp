#include "Simulation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

#include "Geometry.hpp"

// A dog's own moves: vertical (substepped) then horizontal, each followed by a resolve against the platforms the
// broadphase grid offers, walked in ascending index order.

using sim::CONTACT_EPSILON;
using sim::MAX_VERTICAL_SUBSTEPS;
using sim::boxesOverlap;

void Simulation::moveVertical(Dog& dog, float dt) {
    PlayerBody& body = dog.body;
    body.grounded = false;
    dog.groundPlatform = -1;
    const float move = body.velocity.y * dt;
    const int steps = verticalSubsteps(dog, move);
    const float stepMove = move / static_cast<float>(steps);
    for (int i = 0; i < steps; ++i) {
        const float previousBottom = body.position.y - body.size.y * 0.5f;
        body.position.y += stepMove;
        if (resolveVertical(dog, previousBottom, true)) break;  // stopped by a platform: the rest of this tick's move is cancelled
    }
}

// Call `push(index, platform)` for every platform the body overlaps, in ascending index order, exactly as a walk over
// platforms_ would: each push moves the body, and later platforms are tested against the moved box. The grid only
// narrows the walk; movers and crates are not in it, so with `includeMovers` their indices are merged in. A disabled
// platform (broken, or an open door) and one ghosted for this dog are skipped. After a push the old candidates may miss platforms the moved box now reaches, so query again and carry on
// past the index that pushed. `push` returns false when it lets the body through (a one-way it is not landing on);
// that is not a hit. Returns whether anything was hit.
template <typename Push>
bool Simulation::resolvePlatforms(Dog& dog, bool includeMovers, Push push) {
    const PlayerBody& body = dog.body;
    bool hit = false;
    int tested = -1;  // every platform up to this index has had its turn
    for (bool requery = true; requery;) {
        requery = false;
        platformGrid_.query(body.position, body.size, candidates_);
        if (includeMovers && !moverIndices_.empty()) {
            candidates_.insert(candidates_.end(), moverIndices_.begin(), moverIndices_.end());
            std::sort(candidates_.begin(), candidates_.end());
        }
        for (const int index : candidates_) {
            if (index <= tested) continue;
            tested = index;
            if (platformOff_[static_cast<std::size_t>(index)] || dog.moverGhost[static_cast<std::size_t>(index)]) continue;
            const Platform& platform = platforms_[static_cast<std::size_t>(index)];
            if (!boxesOverlap(body.position, body.size, platform.position, platform.size, CONTACT_EPSILON)) continue;
            if (!push(index, platform)) continue;
            hit = true;
            requery = true;
            break;
        }
    }
    return hit;
}

// Push the body out of every platform it overlaps, along Y. `previousBottom` is where its feet were before this move
// (one-ways only stop a body that started at or above their top). With `includeMovers` false only static platforms
// count (a rider being carried). Returns whether anything was hit.
bool Simulation::resolveVertical(Dog& dog, float previousBottom, bool includeMovers) {
    return resolvePlatforms(dog, includeMovers, [this, &dog, previousBottom](int index, const Platform& platform) {
        return pushOutVertical(dog, index, platform, previousBottom);
    });
}

bool Simulation::resolveHorizontal(Dog& dog, bool includeMovers) {
    return resolvePlatforms(dog, includeMovers, [this, &dog](int, const Platform& platform) { return pushOutHorizontal(dog, platform); });
}

// A solid platform pushes the body back towards the side its centre is on; landing on a top sets grounded and the
// platform stood on, unless the body is a pounding Bolts and the platform is breakable (it breaks; returns false). A one-way only has a top, and only for a body that was at or above it and is not rising: from
// anywhere else it lets the body through (returns false).
bool Simulation::pushOutVertical(Dog& dog, int index, const Platform& platform, float previousBottom) {
    PlayerBody& body = dog.body;
    const float reach = (body.size.y + platform.size.y) * 0.5f;
    const bool above = platform.oneWay || body.position.y > platform.position.y;
    if (platform.oneWay) {
        const float top = platform.position.y + platform.size.y * 0.5f;
        if (!(body.velocity.y <= 0.0f && previousBottom >= top - CONTACT_EPSILON)) return false;
    }
    // A ground pound coming down onto a breakable smashes it and keeps going (it may break several on one fall).
    if (platform.breakable && above && body.velocity.y <= 0.0f && pounding(dog)) {
        breakPlatform(dog, index);
        return false;
    }
    if (above) {
        body.position.y = platform.position.y + reach;
        if (body.velocity.y <= 0.0f) {
            body.velocity.y = 0.0f;
            body.grounded = true;
            dog.groundPlatform = index;
        }
    } else {
        body.position.y = platform.position.y - reach;
        if (body.velocity.y > 0.0f) body.velocity.y = 0.0f;
    }
    return true;
}

// Out of the side the body's centre is on. One-ways have no sides.
bool Simulation::pushOutHorizontal(Dog& dog, const Platform& platform) {
    PlayerBody& body = dog.body;
    if (platform.oneWay) return false;
    const float reach = (body.size.x + platform.size.x) * 0.5f;
    body.position.x = (body.position.x > platform.position.x)
        ? platform.position.x + reach
        : platform.position.x - reach;
    body.velocity.x = 0.0f;
    return true;
}

// resolveVertical pushes towards the side of the platform's centre line the body's centre is on. Starting clear
// of a platform, the centre cannot cross that line in a move shorter than (player half-height + platform
// half-height), so we keep each substep under half of that for the thinnest platform. With the current sizes
// that is 0.25 units, i.e. a single step up to 15 u/s (jumps, walking, a ground pound); only long falls split.
int Simulation::verticalSubsteps(const Dog& dog, float move) const {
    const PlayerBody& body = dog.body;
    const float maxMove = 0.5f * (0.5f * body.size.y + minPlatformHalfHeight_);
    const float distance = std::abs(move);
    if (!(distance > maxMove)) return 1;
    return std::min(MAX_VERTICAL_SUBSTEPS, static_cast<int>(std::ceil(distance / maxMove)));
}

void Simulation::moveHorizontal(Dog& dog, float dt) {
    dog.body.position.x += dog.body.velocity.x * dt;
    resolveHorizontal(dog, true);
}

bool Simulation::overlapsPlatform(const Dog& dog, const Platform& platform) const {
    return boxesOverlap(dog.body.position, dog.body.size, platform.position, platform.size, CONTACT_EPSILON);
}

bool Simulation::pounding(const Dog& dog) {
    return dog.character == CharacterType::Bolts && dog.abilityState == AbilityState::Active;
}

// Gone for the rest of this level load: no resolve, crate fall or footing test sees it again. A dog standing on it
// falls on its next move.
void Simulation::breakPlatform(const Dog& dog, int index) {
    platformOff_[static_cast<std::size_t>(index)] = true;
    for (CrateBody& crate : crates_) {
        if (crate.platform == index) crate.velocityY = 0.0f;
    }
    emit(dog, SimEventType::Broke, index);
}
