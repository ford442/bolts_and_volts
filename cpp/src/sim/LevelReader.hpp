#ifndef LEVEL_READER_HPP
#define LEVEL_READER_HPP

// Level blobs (docs/architecture/level-blob.md; the byte layout is LevelBlob.hpp, generated): the one way a level's bytes
// become a LevelSpec, for the game (Game::loadLevel), the native tests and anything that verifies a run elsewhere. The
// TypeScript encoder is src/lib/levelEncoder.ts.

#include <cstddef>
#include <cstdint>
#include <vector>

#include "Simulation.hpp"

// Why decodeLevel refused a blob.
enum class LevelRead {
    Ok,
    Damaged,      // not a level blob, a length or count that does not fit, a NaN, or not the canonical bytes
    OtherFormat,  // another LevelBlob::FORMAT
};

// Read a blob into `out`. Safe on any bytes: it never reads outside [data, data + size), and allocates no more than a
// small multiple of `size`. Only the canonical bytes are accepted (encodeLevel(out) gives them back), so a level has one
// blob and one hash. A refusal leaves `out` as it was. The values themselves are not judged: the simulation copes with
// any number, infinities included (a double past float range arrives as one).
LevelRead decodeLevel(const std::uint8_t* data, std::size_t size, LevelSpec& out);

// The blob of `level` (replacing what `out` holds). Runtime fields (Door::open, Cat::state, ...) are not in it.
void encodeLevel(const LevelSpec& level, std::vector<std::uint8_t>& out);

#endif // LEVEL_READER_HPP
