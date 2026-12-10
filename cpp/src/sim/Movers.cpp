#include "Simulation.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

#include "Geometry.hpp"

using sim::CONTACT_EPSILON;
using sim::FOOTING_TOLERANCE;
using sim::MAX_VERTICAL_SUBSTEPS;
using sim::isFinite;

namespace {

// Where a mover is at its current distance along the path; exactly `from` / `to` at the ends.
Vec2 pointOnPath(const Mover& mover) {
    if (mover.distance <= 0.0f) return mover.from;
    if (mover.distance >= mover.length) return mover.to;
    const float t = mover.distance / mover.length;
    return {mover.from.x + (mover.to.x - mover.from.x) * t, mover.from.y + (mover.to.y - mover.from.y) * t};
}

} // namespace

// A patrol with a usable path and speed makes a mover; anything else stays a static platform. Movers stay out of
// the grid (loadLevel builds it) and are merged into every resolve by index.
void Simulation::buildMovers() {
    movers_.clear();
    moverIndices_.clear();
    for (std::size_t i = 0; i < platforms_.size(); ++i) {
        Platform& platform = platforms_[i];
        if (!platform.patrol) continue;
        const PlatformPatrol& patrol = *platform.patrol;
        const float dx = patrol.to.x - patrol.from.x;
        const float dy = patrol.to.y - patrol.from.y;
        const float length = std::sqrt(dx * dx + dy * dy);
        const float speed = std::abs(patrol.speed);
        if (!isFinite(patrol.from) || !isFinite(patrol.to) || !std::isfinite(length) || !(length > 0.0f) ||
            !std::isfinite(speed) || !(speed > 0.0f)) {
            continue;
        }
        // Start at the point of the path nearest the authored centre (the centre itself when it is on the path).
        float t = ((platform.position.x - patrol.from.x) * dx + (platform.position.y - patrol.from.y) * dy) / (length * length);
        t = std::isfinite(t) ? std::min(std::max(t, 0.0f), 1.0f) : 0.0f;
        Mover mover{static_cast<int>(i), patrol.from, patrol.to, length, speed, t * length, 1.0f};
        platform.position = pointOnPath(mover);
        movers_.push_back(mover);
        moverIndices_.push_back(static_cast<int>(i));
    }
}

// The same rule for one tick of a mover, on both axes (half-width + thinnest half-width for x), so neither the
// mover nor a rider it carries can skip across a thin platform or the player.
int Simulation::carrySubsteps(const Vec2& move) const {
    const Vec2& size = dogs_.front().body.size;  // every dog has the same body
    const float maxY = 0.5f * (0.5f * size.y + minPlatformHalfHeight_);
    const float maxX = 0.5f * (0.5f * size.x + minPlatformHalfWidth_);
    const float steps = std::max(maxX > 0.0f ? std::abs(move.x) / maxX : 0.0f,
                                 maxY > 0.0f ? std::abs(move.y) / maxY : 0.0f);
    if (!(steps > 1.0f)) return 1;
    return std::min(MAX_VERTICAL_SUBSTEPS, static_cast<int>(std::ceil(steps)));
}

// Each mover advances along its patrol (turning at both ends) and slides there (slidePlatform).
void Simulation::moveMovers(float dt) {
    for (Mover& mover : movers_) {
        mover.distance += mover.direction * mover.speed * dt;
        if (mover.distance >= mover.length) {
            mover.distance = mover.length;
            mover.direction = -1.0f;
        } else if (mover.distance <= 0.0f) {
            mover.distance = 0.0f;
            mover.direction = 1.0f;
        }
        slidePlatform(static_cast<std::size_t>(mover.platform), pointOnPath(mover));
    }
}

// Move platform `index` to `end` in substeps. A dog grounded on it this tick rides: every substep moves them by the
// same delta, then resolves them against static platforms only, so a wall or ceiling stops them at its surface (that
// axis then stops carrying for the tick). A rider whose feet also rest on a static platform is carried up and down but
// not sideways. Any other dog it runs into is pushed out along its motion (see pushPlayer). A solid platform that ends
// its move still overlapping a dog is ghosted for that dog, so the squeeze is never resolved by popping them across a
// platform: movers and crates do not crush.
void Simulation::slidePlatform(std::size_t index, const Vec2& end) {
    const int platformIndex = static_cast<int>(index);
    const Vec2 start = platforms_[index].position;
    const Vec2 delta{end.x - start.x, end.y - start.y};
    const int steps = carrySubsteps(delta);
    // Per dog (at most two): whether a wall or ceiling has stopped that rider's carry on this axis this tick.
    bool blockedX[2] = {false, false};
    bool blockedY[2] = {false, false};
    for (int i = 1; i <= steps; ++i) {
        const Vec2 previous = platforms_[index].position;
        const float t = static_cast<float>(i) / static_cast<float>(steps);
        platforms_[index].position = (i == steps) ? end : Vec2{start.x + delta.x * t, start.y + delta.y * t};
        const Vec2 step{platforms_[index].position.x - previous.x, platforms_[index].position.y - previous.y};
        for (std::size_t d = 0; d < dogs_.size(); ++d) {
            Dog& dog = dogs_[d];
            if (dog.body.grounded && dog.groundPlatform == platformIndex) {
                carryRider(dog, step, blockedX[d], blockedY[d]);
            } else {
                pushPlayer(dog, platformIndex, previous, step);
            }
        }
    }
    const Platform& platform = platforms_[index];
    for (Dog& dog : dogs_) dog.moverGhost[index] = !platform.oneWay && overlapsPlatform(dog, platform);
}

// Crates fall (gravity, the terminal fall speed) until their bottom meets the top of something under them: a static
// platform (solid or one-way) or door that is not disabled, or another crate. Moving platforms do not hold crates. The
// landing is found exactly over the whole move (no substeps needed for the crate itself), then the crate slides there
// carrying or pushing the dogs like a mover. In index order, so a crate on a crate that falls this tick follows a tick
// later.
void Simulation::moveCrates(float dt) {
    for (CrateBody& crate : crates_) {
        const std::size_t index = static_cast<std::size_t>(crate.platform);
        if (platformOff_[index]) continue;
        const Platform& box = platforms_[index];
        crate.velocityY = std::max(crate.velocityY + Physics::GRAVITY * dt, Physics::TERMINAL_FALL_SPEED);
        float move = crate.velocityY * dt;
        const float bottom = box.position.y - box.size.y * 0.5f;
        // Everything that could be under the crate during the move: the swept box (grid), plus the crates.
        const Vec2 sweptCentre{box.position.x, box.position.y + move * 0.5f};
        const Vec2 sweptSize{box.size.x, box.size.y - move};
        platformGrid_.query(sweptCentre, sweptSize, candidates_);
        for (const CrateBody& other : crates_) candidates_.push_back(other.platform);
        bool landed = false;
        float support = bottom + move;
        for (const int candidate : candidates_) {
            const std::size_t c = static_cast<std::size_t>(candidate);
            if (c == index || platformOff_[c]) continue;  // movers are in neither list
            const Platform& under = platforms_[c];
            const float overlapX = (box.size.x + under.size.x) * 0.5f - std::abs(box.position.x - under.position.x);
            if (!(overlapX > CONTACT_EPSILON)) continue;
            const float top = under.position.y + under.size.y * 0.5f;
            if (top <= bottom + CONTACT_EPSILON && top >= support) {
                support = top;
                landed = true;
            }
        }
        if (landed) {
            move = support - bottom;
            crate.velocityY = 0.0f;
        }
        if (move == 0.0f) continue;
        slidePlatform(index, {box.position.x, box.position.y + move});
    }
}

// Whether the dog's feet also rest on a static platform (solid or one-way): the dock a mover slid into, the end of
// a floor. Such a rider is not dragged sideways by the mover; they are standing on solid ground as well.
bool Simulation::hasStaticFooting(const Dog& dog) {
    const PlayerBody& body = dog.body;
    const float bottom = body.position.y - body.size.y * 0.5f;
    platformGrid_.query(body.position, body.size, candidates_);
    for (const int index : candidates_) {
        if (platformOff_[static_cast<std::size_t>(index)]) continue;
        const Platform& platform = platforms_[static_cast<std::size_t>(index)];
        const float top = platform.position.y + platform.size.y * 0.5f;
        const float overlapX = (body.size.x + platform.size.x) * 0.5f - std::abs(body.position.x - platform.position.x);
        if (overlapX > CONTACT_EPSILON && std::abs(bottom - top) <= FOOTING_TOLERANCE) return true;
    }
    return false;
}

void Simulation::carryRider(Dog& dog, const Vec2& step, bool& blockedX, bool& blockedY) {
    PlayerBody& body = dog.body;
    if (!blockedX && step.x != 0.0f && !hasStaticFooting(dog)) {
        body.position.x += step.x;
        if (resolveHorizontal(dog, false)) blockedX = true;
    }
    if (!blockedY && step.y != 0.0f) {
        const float previousBottom = body.position.y - body.size.y * 0.5f;
        body.position.y += step.y;
        if (resolveVertical(dog, previousBottom, false)) blockedY = true;
    }
}

// Mover `index` just moved by `step` (from `previous`) and may now overlap a player who is not riding it. A solid one
// pushes them out along its larger motion axis (up: onto its top, grounded unless they are rising), then static
// platforms resolve them; whatever overlap is left is the ghost's business. A one-way only picks up a player whose
// feet were at or above its top before this step.
void Simulation::pushPlayer(Dog& dog, int index, const Vec2& previous, const Vec2& step) {
    PlayerBody& body = dog.body;
    const Platform& platform = platforms_[static_cast<std::size_t>(index)];
    if (dog.moverGhost[static_cast<std::size_t>(index)] || !overlapsPlatform(dog, platform)) return;
    if (step.x == 0.0f && step.y == 0.0f) return;
    const float bottom = body.position.y - body.size.y * 0.5f;
    const float reachY = (body.size.y + platform.size.y) * 0.5f;
    const auto putOnTop = [&]() {
        body.position.y = platform.position.y + reachY;
        if (body.velocity.y <= 0.0f) {
            body.velocity.y = 0.0f;
            body.grounded = true;
            dog.groundPlatform = index;
        }
    };
    if (platform.oneWay) {
        const float previousTop = previous.y + platform.size.y * 0.5f;
        if (step.y > 0.0f && bottom >= previousTop - CONTACT_EPSILON) putOnTop();
        return;
    }
    if (std::abs(step.y) >= std::abs(step.x)) {
        if (step.y > 0.0f) {
            putOnTop();
        } else {
            body.position.y = platform.position.y - reachY;
            if (body.velocity.y > 0.0f) body.velocity.y = 0.0f;
        }
        resolveVertical(dog, bottom, false);
    } else {
        const float reachX = (body.size.x + platform.size.x) * 0.5f;
        body.position.x = platform.position.x + (step.x > 0.0f ? reachX : -reachX);
        resolveHorizontal(dog, false);
    }
}
