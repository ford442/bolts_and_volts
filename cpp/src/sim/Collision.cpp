#include "Simulation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

#include "Geometry.hpp"

// The player's own moves: vertical (substepped) then horizontal, each followed by a resolve against the platforms the
// broadphase grid offers, walked in ascending index order.

using sim::CONTACT_EPSILON;
using sim::MAX_VERTICAL_SUBSTEPS;
using sim::boxesOverlap;

void Simulation::moveVertical(float dt) {
    player_.grounded = false;
    groundPlatform_ = -1;
    const float move = player_.velocity.y * dt;
    const int steps = verticalSubsteps(move);
    const float stepMove = move / static_cast<float>(steps);
    for (int i = 0; i < steps; ++i) {
        const float previousBottom = player_.position.y - player_.size.y * 0.5f;
        player_.position.y += stepMove;
        if (resolveVertical(previousBottom, true)) break;  // stopped by a platform: the rest of this tick's move is cancelled
    }
}

// Call `push(index, platform)` for every platform the body overlaps, in ascending index order, exactly as a walk over
// platforms_ would: each push moves the body, and later platforms are tested against the moved box. The grid only
// narrows the walk; movers are not in it, so with `includeMovers` their indices are merged in (a ghosted mover is
// skipped). After a push the old candidates may miss platforms the moved box now reaches, so query again and carry on
// past the index that pushed. `push` returns false when it lets the body through (a one-way it is not landing on);
// that is not a hit. Returns whether anything was hit.
template <typename Push>
bool Simulation::resolvePlatforms(bool includeMovers, Push push) {
    bool hit = false;
    int tested = -1;  // every platform up to this index has had its turn
    for (bool requery = true; requery;) {
        requery = false;
        platformGrid_.query(player_.position, player_.size, candidates_);
        if (includeMovers && !moverIndices_.empty()) {
            candidates_.insert(candidates_.end(), moverIndices_.begin(), moverIndices_.end());
            std::sort(candidates_.begin(), candidates_.end());
        }
        for (const int index : candidates_) {
            if (index <= tested) continue;
            tested = index;
            if (moverGhost_[static_cast<std::size_t>(index)]) continue;
            const Platform& platform = platforms_[static_cast<std::size_t>(index)];
            if (!boxesOverlap(player_.position, player_.size, platform.position, platform.size, CONTACT_EPSILON)) continue;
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
bool Simulation::resolveVertical(float previousBottom, bool includeMovers) {
    return resolvePlatforms(includeMovers, [this, previousBottom](int index, const Platform& platform) {
        return pushOutVertical(index, platform, previousBottom);
    });
}

bool Simulation::resolveHorizontal(bool includeMovers) {
    return resolvePlatforms(includeMovers, [this](int, const Platform& platform) { return pushOutHorizontal(platform); });
}

// A solid platform pushes the body back towards the side its centre is on; landing on a top sets grounded and the
// platform stood on. A one-way only has a top, and only for a body that was at or above it and is not rising: from
// anywhere else it lets the body through (returns false).
bool Simulation::pushOutVertical(int index, const Platform& platform, float previousBottom) {
    const float reach = (player_.size.y + platform.size.y) * 0.5f;
    const bool above = platform.oneWay || player_.position.y > platform.position.y;
    if (platform.oneWay) {
        const float top = platform.position.y + platform.size.y * 0.5f;
        if (!(player_.velocity.y <= 0.0f && previousBottom >= top - CONTACT_EPSILON)) return false;
    }
    if (above) {
        player_.position.y = platform.position.y + reach;
        if (player_.velocity.y <= 0.0f) {
            player_.velocity.y = 0.0f;
            player_.grounded = true;
            groundPlatform_ = index;
        }
    } else {
        player_.position.y = platform.position.y - reach;
        if (player_.velocity.y > 0.0f) player_.velocity.y = 0.0f;
    }
    return true;
}

// Out of the side the body's centre is on. One-ways have no sides.
bool Simulation::pushOutHorizontal(const Platform& platform) {
    if (platform.oneWay) return false;
    const float reach = (player_.size.x + platform.size.x) * 0.5f;
    player_.position.x = (player_.position.x > platform.position.x)
        ? platform.position.x + reach
        : platform.position.x - reach;
    player_.velocity.x = 0.0f;
    return true;
}

// resolveVertical pushes towards the side of the platform's centre line the body's centre is on. Starting clear
// of a platform, the centre cannot cross that line in a move shorter than (player half-height + platform
// half-height), so we keep each substep under half of that for the thinnest platform. With the current sizes
// that is 0.25 units, i.e. a single step up to 15 u/s (jumps, walking, a ground pound); only long falls split.
int Simulation::verticalSubsteps(float move) const {
    const float maxMove = 0.5f * (0.5f * player_.size.y + minPlatformHalfHeight_);
    const float distance = std::abs(move);
    if (!(distance > maxMove)) return 1;
    return std::min(MAX_VERTICAL_SUBSTEPS, static_cast<int>(std::ceil(distance / maxMove)));
}

void Simulation::moveHorizontal(float dt) {
    player_.position.x += player_.velocity.x * dt;
    resolveHorizontal(true);
}

bool Simulation::overlapsPlatform(const Platform& platform) const {
    return boxesOverlap(player_.position, player_.size, platform.position, platform.size, CONTACT_EPSILON);
}
