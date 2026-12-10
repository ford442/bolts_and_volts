#ifndef SIM_EVENT_HPP
#define SIM_EVENT_HPP

#include "../Types.hpp"

// Something that happened during a Simulation call. Consumers (particles, sound, the level-complete callback in
// Game) react to these; the simulation never reads them back, so nothing cosmetic can affect collision.
enum class SimEventType {
    Jumped,            // left the ground, or the coyote window, at jump strength
    Landed,            // first tick of ground contact after being airborne
    PoundStarted,      // Bolts ground pound began (airborne only)
    PoundImpact,       // a ground pound still active on landing; same tick as Landed
    HoverStarted,      // Volts hover began (airborne only)
    HoverTick,         // one tick of hover gravity was applied
    Running,           // one grounded tick with horizontal speed
    CharacterSwitched, // one-dog level: the dog switched between Bolts and Volts
    GoalReached,       // first overlap with a goal (while carrying the payload, if the level has one); once per goal per level load
    Respawned,         // touched an enabled hazard or an awake cat, or fell out; position is where, the dog is already back at its respawn point
    PayloadPickedUp,   // first overlap with the payload since it was last on its pad
    TerminalUsed,      // Volts used a terminal (its target hazard, if any, is now disabled)
    CheckpointReached, // entered a checkpoint it was not already inside; `index` says which, and it is now the respawn point
    Launched,          // entered a launcher it was not already inside; `index` says which; velocity is already the launcher's
    Broke,             // a ground pound destroyed a breakable platform or a crate; `index` is its platform index
    PlatePressed,      // a plate went down (a crate or Bolts on it); `index` says which
    DoorOpened,        // `index`: the door (in the level's doors)
    DoorClosed,        // `index`: the door
    CatNoticed,        // a cat saw this dog and is about to pounce; `index`: the cat
    CatStunned,        // a ground pound stunned a cat; `index`: the cat
    Collected,         // first touch of a collectible; `index` says which
    DialogueTriggered, // the active dog entered a dialogue box for the first time this level load; `index` says which
    ControlSwapped,    // two-dog level: the keys now drive the other dog (position: that dog)
};

struct SimEvent {
    SimEventType type;
    Vec2 position;  // player centre when the event happened
    Vec2 velocity;  // player velocity when the event happened
    int index = -1; // which checkpoint, launcher, platform, plate, door, cat, collectible or dialogue box; -1 otherwise
};

#endif // SIM_EVENT_HPP
