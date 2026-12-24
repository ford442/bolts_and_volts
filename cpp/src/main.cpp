#include "Game.hpp"
#include <emscripten/bind.h>

// The TypeScript side of this file is generated: `--emit-tsd` (cpp/emscripten-common.response) writes
// src/wasm/main.d.ts on every WASM build, and src/wasm/loader.ts imports its types. CI fails if the committed copy is stale.
EMSCRIPTEN_BINDINGS(WASM_Venture) {
    emscripten::register_type<SoundCallback>("(soundName: string) => void");
    emscripten::register_type<LevelCompleteCallback>("(results: MissionResults) => void");
    emscripten::register_type<CheckpointCallback>("(index: number) => void");
    emscripten::register_type<DialogueCallback>("(index: number) => void");
    // Narrowed to CoreLevel by src/wasm/loader.ts (the generated file cannot import it).
    emscripten::register_type<LevelValue>("object");

    emscripten::value_object<InputState>("InputState")
        .field("left", &InputState::left)
        .field("right", &InputState::right)
        .field("jump", &InputState::jump)
        .field("abilityKey", &InputState::abilityKey)
        .field("swap", &InputState::swap);

    emscripten::value_object<MissionResults>("MissionResults")
        .field("ticks", &MissionResults::ticks)
        .field("respawns", &MissionResults::respawns)
        .field("collected", &MissionResults::collected)
        .field("collectibles", &MissionResults::collectibles);

    // Per-frame render state crosses the boundary as one float buffer (captureFrame + framePtr,
    // read through HEAPF32), not as embind objects. Layout: FrameLayout in Types.hpp.
    emscripten::class_<Game>("Game")
        .constructor<>()
        .function("update", &Game::update)
        .function("handleInput", &Game::handleInput)
        .function("captureFrame", &Game::captureFrame)
        .function("framePtr", &Game::framePtr)
        .function("getLevelName", &Game::getLevelName)
        .function("getLevelDescription", &Game::getLevelDescription)
        .function("setSoundCallback", &Game::setSoundCallback)
        .function("loadLevel", &Game::loadLevel)
        .function("setLevelCompleteCallback", &Game::setLevelCompleteCallback)
        .function("setCheckpointCallback", &Game::setCheckpointCallback)
        .function("restoreCheckpoint", &Game::restoreCheckpoint)
        .function("setDialogueCallback", &Game::setDialogueCallback)
        .function("getResults", &Game::getResults)
        .function("saveState", &Game::saveState)
        .function("statePtr", &Game::statePtr)
        .function("stateBuffer", &Game::stateBuffer)
        .function("loadState", &Game::loadState)
        .function("stateHash", &Game::stateHash);
}
