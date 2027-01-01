#ifndef GAME_HPP
#define GAME_HPP

#include <vector>
#include <string>
#include <cstdint>
#include <emscripten/val.h>
#include <emscripten/wire.h>
#include "Types.hpp"
#include "ParticleSystem.hpp"
#include "sim/Simulation.hpp"


// Typed `val`s: main.cpp registers a TypeScript type for each, so the generated src/wasm/main.d.ts is precise.
EMSCRIPTEN_DECLARE_VAL_TYPE(SoundCallback);          // (soundName: string) => void
EMSCRIPTEN_DECLARE_VAL_TYPE(LevelCompleteCallback);  // (results: MissionResults) => void
EMSCRIPTEN_DECLARE_VAL_TYPE(CheckpointCallback);     // (index: number) => void
EMSCRIPTEN_DECLARE_VAL_TYPE(DialogueCallback);       // (index: number) => void

// embind adapter around Simulation (cpp/src/sim): hands it level blobs, input and fixed ticks, turns simulation events
// into particles, sounds and the level-complete callback, and packs the frame snapshot. Gameplay rules live in the simulation, not here.
class Game {
public:
    Game();
    void update(float deltaTime);
    void handleInput(const InputState& input);
    void setSoundCallback(SoundCallback callback);
    // Load a level blob (docs/architecture/level-blob.md; src/lib/levelEncoder.ts writes it). levelBuffer(size) returns the
    // address of a buffer of `size` bytes to write the blob into (memory may grow in this call: read HEAPU8 after it), then
    // loadLevel(address, size) reads it: true when it did, false (and nothing changed) for bytes that are not a level blob
    // of this format. A load is a pure reset. src/game/simLevel.ts is the TypeScript side.
    uintptr_t levelBuffer(int size);
    bool loadLevel(uintptr_t address, int size);
    // Simulation::levelHash() as 16 lowercase hex digits: equal to `levelHash` in src/game/replay.ts.
    std::string levelHash() const;
    void setLevelCompleteCallback(LevelCompleteCallback callback);
    // Called with the checkpoint's index each time the player enters one (see SimEventType::CheckpointReached).
    void setCheckpointCallback(CheckpointCallback callback);
    // Re-apply a saved checkpoint after loadLevel (which always resets to the spawn). False: no such checkpoint.
    bool restoreCheckpoint(int index);
    // Called with the box's index the first time the driven dog enters a dialogue box (once per level load).
    void setDialogueCallback(DialogueCallback callback);
    // The run so far (frozen once a goal is reached); the level-complete callback also receives it.
    MissionResults getResults() const;

    // Pack this frame's render state into `frameBuffer` (layout: FrameLayout in Types.hpp) and return
    // its length in floats. framePtr() is its byte address in the wasm heap; valid until the next call.
    int captureFrame();
    uintptr_t framePtr() const;

    // The simulation's dynamic state (cpp/src/sim/SimState.hpp; docs/architecture/replays.md, "State"). saveState()
    // captures it into a buffer and returns its length in bytes; statePtr() is that buffer's address in the heap, valid
    // until the next saveState(). To restore, stateBuffer(size) returns the address of a buffer of `size` bytes to write
    // a saved state into (memory may grow in this call: read HEAPU8 after it), then loadState(address, size) restores
    // it: true when it did, false (and nothing changed) for a state of another level, simulation version or format, or
    // a damaged one. A restore drops undelivered events and the particles, as loadLevel does; the replay recorder is the
    // shell's to invalidate (a restored run is no longer a pure input stream).
    int saveState();
    uintptr_t statePtr() const;
    uintptr_t stateBuffer(int size);
    bool loadState(uintptr_t address, int size);
    // Simulation::stateHash() as 16 lowercase hex digits (no BigInt across the boundary).
    std::string stateHash() const;

    // The character key (Bolts <-> Volts, or on a two-dog level control to the other dog) and the ability key are
    // fields of handleInput's InputState, so they are part of the tick like every other key. Character, ability state
    // and cooldown reach JS in the snapshot.

private:
    void dispatchEvents();
    // Something teleported: the renderer must not interpolate from the frame before (FrameLayout::DISCONTINUITY).
    // Shell-side only, not simulation state: it is never saved or hashed.
    void markDiscontinuity() { discontinuity = (discontinuity + 1) & 0xFFFFFFu; }  // stays exact as a float
    void playSound(const std::string& soundName);

    Simulation sim;
    ParticleSystem particleSystem;
    std::vector<SimEvent> pendingEvents;  // reused by dispatchEvents
    emscripten::val soundCallback = emscripten::val::null();
    emscripten::val levelCompleteCallback = emscripten::val::null();
    emscripten::val checkpointCallback = emscripten::val::null();
    emscripten::val dialogueCallback = emscripten::val::null();
    std::vector<std::uint8_t> levelInput;  // levelBuffer's
    std::vector<float> frameBuffer;
    std::uint32_t discontinuity = 0;
    SimState savedState;                   // saveState's output
    std::vector<std::uint8_t> stateInput;  // stateBuffer's
};


#endif // GAME_HPP
