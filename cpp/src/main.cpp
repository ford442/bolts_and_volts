#include "Game.hpp"
#include <emscripten/bind.h>

EMSCRIPTEN_BINDINGS(WASM_Venture) {
    emscripten::value_object<InputState>("InputState")
        .field("left", &InputState::left)
        .field("right", &InputState::right)
        .field("jump", &InputState::jump)
        .field("abilityKey", &InputState::abilityKey);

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
        .function("switchCharacter", &Game::switchCharacter);
}
