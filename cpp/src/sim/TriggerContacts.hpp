#ifndef SIM_TRIGGER_CONTACTS_HPP
#define SIM_TRIGGER_CONTACTS_HPP

// The "inside / just entered" rule shared by triggers that fire once per entry (checkpoints, launchers): one fires on
// the first check that finds the player overlapping it, and re-arms only after a check finds them outside.

#include <cstddef>
#include <vector>

class TriggerContacts {
public:
    // `count` triggers, none of them occupied.
    void reset(std::size_t count) { inside_.assign(count, false); }

    // Record whether trigger `index` is overlapped now. True when it was not on the previous check: the entry tick.
    bool enter(std::size_t index, bool inside) {
        const bool entered = inside && !inside_[index];
        inside_[index] = inside;
        return entered;
    }

    // Record the overlap without it counting as an entry (after a teleport onto the respawn point).
    void sync(std::size_t index, bool inside) { inside_[index] = inside; }

    // The flags themselves, for SimState (StateFields.hpp).
    std::vector<bool>& inside() { return inside_; }
    const std::vector<bool>& inside() const { return inside_; }

private:
    std::vector<bool> inside_;
};

#endif // SIM_TRIGGER_CONTACTS_HPP
