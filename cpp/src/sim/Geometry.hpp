#ifndef SIM_GEOMETRY_HPP
#define SIM_GEOMETRY_HPP

// Small shared rules of the simulation's collision and trigger code. Internal to cpp/src/sim.

#include <cmath>

#include "../Types.hpp"

namespace sim {

// Overlap of at most this much on an axis is contact, not penetration. A body resting exactly on a floor (or
// flush against a wall) can otherwise test as inside it after float rounding, and the other axis's resolution
// would shove it sideways or onto the wall's top. Float spacing stays below this for coordinates under ~1000.
constexpr float CONTACT_EPSILON = 1e-4f;

// A rider's feet within this of a static platform's top (and over it) are standing on it too: see hasStaticFooting().
constexpr float FOOTING_TOLERANCE = 1e-3f;

// Cap for verticalSubsteps() and carrySubsteps(). At the minimum safe substep (0.2 units) this covers falls up to
// ~380 u/s.
constexpr int MAX_VERTICAL_SUBSTEPS = 32;

// `margin` 0 is a strict overlap test (triggers: goals, checkpoints, launchers, hazards, payload, terminals);
// CONTACT_EPSILON for solid platforms.
inline bool boxesOverlap(const Vec2& posA, const Vec2& sizeA, const Vec2& posB, const Vec2& sizeB, float margin) {
    const float overlapX = (sizeA.x + sizeB.x) * 0.5f - std::abs(posA.x - posB.x);
    const float overlapY = (sizeA.y + sizeB.y) * 0.5f - std::abs(posA.y - posB.y);
    return overlapX > margin && overlapY > margin;
}

inline bool isFinite(const Vec2& v) { return std::isfinite(v.x) && std::isfinite(v.y); }

} // namespace sim

#endif // SIM_GEOMETRY_HPP
