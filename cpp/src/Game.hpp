#ifndef GAME_HPP
#define GAME_HPP

#include <vector>
#include <string>
#include <cstdint>
#include <emscripten/val.h>
#include "Types.hpp"
#include "ParticleSystem.hpp"
#include "sim/Simulation.hpp"


// embind adapter around Simulation (cpp/src/sim): parses level values into a LevelSpec, forwards input and fixed
// ticks, turns simulation events into particles, sounds and the level-complete callback, and packs the frame
// snapshot. Gameplay rules live in the simulation, not here.
class Game {
public:
    Game();
    void update(float deltaTime);
    void handleInput(const InputState& input);
    void setSoundCallback(emscripten::val callback);
    void loadLevel(const emscripten::val& level);
    void setLevelCompleteCallback(emscripten::val callback);
    // Called with the checkpoint's index each time the player enters one (see SimEventType::CheckpointReached).
    void setCheckpointCallback(emscripten::val callback);
    // Re-apply a saved checkpoint after loadLevel (which always resets to the spawn). False: no such checkpoint.
    bool restoreCheckpoint(int index);
    std::string getLevelName() const;
    std::string getLevelDescription() const;

    // Pack this frame's render state into `frameBuffer` (layout: FrameLayout in Types.hpp) and return
    // its length in floats. framePtr() is its byte address in the wasm heap; valid until the next call.
    int captureFrame();
    uintptr_t framePtr() const;

    // Bolts <-> Volts (the C hotkey). The ability itself is the abilityKey of handleInput; character, ability state and
    // cooldown reach JS in the snapshot.
    void switchCharacter();

private:
    void dispatchEvents();
    void playSound(const std::string& soundName);

    Simulation sim;
    ParticleSystem particleSystem;
    std::vector<SimEvent> pendingEvents;  // reused by dispatchEvents
    emscripten::val soundCallback = emscripten::val::null();
    emscripten::val levelCompleteCallback = emscripten::val::null();
    emscripten::val checkpointCallback = emscripten::val::null();
    std::string levelName = "test-1";
    std::string levelDescription;
    std::vector<float> frameBuffer;
};


#endif // GAME_HPP
