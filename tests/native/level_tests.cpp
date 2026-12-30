// Level blob tests (built with sim_tests.cpp by scripts/test-sim.sh; run from the repository root): cpp/src/sim/LevelReader
// against docs/architecture/level-blob.md.
//   - coverage: every field of a LevelSpec is in the blob, or is named below as one a level does not carry. A field added to
//     the level structs that the reader forgets fails here (StateFields.hpp lists the fields; state_tests.cpp checks that
//     list against the headers);
//   - one level, one blob: what decodeLevel accepts, encodeLevel writes back byte for byte;
//   - anything else is refused, and a refusal changes nothing.
// tests/unit/levelHash.test.ts checks the TypeScript encoder against the same reader, in the WASM build.

#include <doctest/doctest.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <limits>
#include <map>
#include <optional>
#include <string>
#include <type_traits>
#include <vector>

#include "level_files.hpp"
#include "sim/LevelBlob.hpp"
#include "sim/LevelReader.hpp"
#include "sim/StateFields.hpp"

namespace {

using Blob = std::vector<std::uint8_t>;

template <class T> struct IsVector : std::false_type {};
template <class T> struct IsVector<std::vector<T>> : std::true_type {};
template <class T> struct IsOptional : std::false_type {};
template <class T> struct IsOptional<std::optional<T>> : std::true_type {};

// Walks every value of a level, whatever StateFields.hpp marks it as, with its path ("cats.position.x"; a list and an
// optional are values of their own, then their content is). `Visit` is called as visit(path, value).
template <class Visit>
class Walker {
public:
    explicit Walker(Visit& visit) : visit_(visit) {}

    template <class T> void state(const char* name, T& value) { enter(name, value); }
    template <class T> void index(const char* name, T& value, std::size_t) { enter(name, value); }
    template <class T> void fixed(const char* name, T& value) { enter(name, value); }

private:
    template <class T> void enter(const char* name, T& value) {
        const std::string outer = path_;
        path_ += (path_.empty() ? "" : ".") + std::string(name);
        put(value);
        path_ = outer;
    }
    template <class T> void put(T& value) {
        using U = std::remove_const_t<T>;
        if constexpr (IsVector<U>::value) {
            visit_(path_, value);
            for (auto& element : value) put(element);
        } else if constexpr (IsOptional<U>::value) {
            visit_(path_, value);
            if (value) put(*value);
        } else if constexpr (std::is_arithmetic<U>::value || std::is_enum<U>::value || std::is_same<U, std::string>::value) {
            visit_(path_, value);
        } else {
            simstate::fields(*this, value);
        }
    }

    Visit& visit_;
    std::string path_;
};

template <class Level, class Visit>
void walk(Level& level, Visit visit) {
    Walker<Visit> walker(visit);
    simstate::fields(walker, level);
}

// A level with every list and optional filled and every value distinct, so no field can hide behind another.
LevelSpec fullLevel() {
    LevelSpec level;
    int next = 1;
    walk(level, [&next](const std::string&, auto& value) {
        using T = std::remove_reference_t<decltype(value)>;
        if constexpr (IsVector<T>::value) value.resize(2);
        else if constexpr (IsOptional<T>::value) value.emplace();
        else if constexpr (std::is_same<T, std::string>::value) value = "id-" + std::to_string(next++);
        else if constexpr (std::is_same<T, float>::value) value = 0.375f + static_cast<float>(next++);
        else if constexpr (std::is_same<T, bool>::value) value = true;
    });
    // The one float that is a flag.
    level.cats[0].direction = 1.0f;
    level.cats[1].direction = -1.0f;
    return level;
}

// What a level struct has but a level does not: what the simulation makes of it while it runs, and the platform extras on
// boxes that are only triggers.
const std::vector<std::string> NOT_IN_A_LEVEL = {
    "goals.oneWay", "goals.breakable", "goals.patrol",
    "checkpoints.oneWay", "checkpoints.breakable", "checkpoints.patrol",
    "dialogue.oneWay", "dialogue.breakable", "dialogue.patrol",
    "hazards.enabled", "hazards.direction",
    "payload.origin", "payload.carried",
    "terminals.used", "doors.open", "plates.pressed",
    "cats.baseY", "cats.state", "cats.timer", "cats.velocity",
    "collectibles.collected",
};

// The entry of NOT_IN_A_LEVEL that covers `path`, or "".
std::string runtimeEntry(const std::string& path) {
    for (const std::string& entry : NOT_IN_A_LEVEL) {
        if (path == entry || path.compare(0, entry.size() + 1, entry + ".") == 0) return entry;
    }
    return "";
}

Blob encoded(const LevelSpec& level) {
    Blob out;
    encodeLevel(level, out);
    return out;
}

LevelRead decoded(const Blob& blob, LevelSpec& out) { return decodeLevel(blob.data(), blob.size(), out); }

std::uint32_t u32At(const Blob& blob, std::size_t at) {
    std::uint32_t value = 0;
    for (std::size_t i = 0; i < 4; ++i) value |= static_cast<std::uint32_t>(blob[at + i]) << (8 * i);
    return value;
}

void setU32At(Blob& blob, std::size_t at, std::uint32_t value) {
    for (std::size_t i = 0; i < 4; ++i) blob[at + i] = static_cast<std::uint8_t>(value >> (8 * i));
}

// Every value a level carries, by path and position in the walk, as text that keeps a float's bits.
std::map<std::string, std::string> contents(const LevelSpec& level) {
    std::map<std::string, std::string> out;
    int n = 0;
    walk(level, [&](const std::string& path, const auto& value) {
        using T = std::remove_const_t<std::remove_reference_t<decltype(value)>>;
        if (!runtimeEntry(path).empty()) return;
        std::string text;
        if constexpr (IsVector<T>::value) {
            text = std::to_string(value.size());
        } else if constexpr (IsOptional<T>::value) {
            text = value ? "present" : "absent";
        } else if constexpr (std::is_same<T, std::string>::value) {
            text = value;
        } else if constexpr (std::is_same<T, float>::value) {
            std::uint32_t bits = 0;
            std::memcpy(&bits, &value, sizeof bits);
            text = std::to_string(bits);
        } else {
            text = std::to_string(static_cast<int>(value));
        }
        out[path + "#" + std::to_string(n++)] = text;
    });
    return out;
}

}  // namespace

TEST_CASE("level blob: every field of a level is in it") {
    const LevelSpec level = fullLevel();
    const Blob blob = encoded(level);
    int values = 0;
    walk(level, [&values](const std::string&, const auto&) { ++values; });
    REQUIRE(values > 150);

    std::vector<std::string> skipped;
    for (int target = 0; target < values; ++target) {
        // A copy with only the target-th value of the walk changed.
        LevelSpec changed = level;
        int at = 0;
        std::string where;
        walk(changed, [&](const std::string& path, auto& value) {
            if (at++ != target) return;
            where = path;
            using T = std::remove_reference_t<decltype(value)>;
            if constexpr (IsVector<T>::value) value.pop_back();
            else if constexpr (IsOptional<T>::value) value.reset();
            else if constexpr (std::is_same<T, std::string>::value) value += '\'';
            else if constexpr (std::is_same<T, bool>::value) value = !value;
            else if constexpr (std::is_enum<T>::value) value = static_cast<T>(static_cast<int>(value) + 1);
            else value = -value;
        });
        const std::string entry = runtimeEntry(where);
        if (!entry.empty()) skipped.push_back(entry);
        const bool changes = encoded(changed) != blob;
        CHECK_MESSAGE(changes == entry.empty(),
                      where << (changes ? " is in the blob, but NOT_IN_A_LEVEL says it is not"
                                        : " does not reach the blob: add it to scripts/gen-level-blob.mjs, LevelReader.cpp and "
                                          "src/lib/levelEncoder.ts (or to NOT_IN_A_LEVEL here, if no level sets it)"));
        CHECK((Simulation::hashLevel(changed) != Simulation::hashLevel(level)) == changes);
    }
    for (const std::string& entry : NOT_IN_A_LEVEL) {
        CHECK_MESSAGE(std::count(skipped.begin(), skipped.end(), entry) > 0, "NOT_IN_A_LEVEL names " << entry << ", which no level struct has");
    }
}

TEST_CASE("level blob: a level comes back as it was") {
    std::vector<LevelSpec> levels = {fullLevel(), LevelSpec{}};
    for (const levelfiles::Level& level : levelfiles::all()) levels.push_back(level.spec);
    // Values that text would lose, and repeated and empty ids.
    LevelSpec odd = fullLevel();
    odd.spawn = Vec2{-0.0f, std::numeric_limits<float>::denorm_min()};
    odd.killY = -std::numeric_limits<float>::infinity();
    odd.doors[0].id = odd.plates[0].target = odd.terminals[1].target = std::string("a\0b", 3);
    odd.doors[1].id = "";
    levels.push_back(odd);

    for (const LevelSpec& level : levels) {
        const Blob blob = encoded(level);
        CHECK(blob.size() % 4 == 0);
        LevelSpec back = fullLevel();  // whatever it held is replaced
        REQUIRE(decoded(blob, back) == LevelRead::Ok);
        CHECK(contents(back) == contents(level));
        CHECK(encoded(back) == blob);
    }
}

TEST_CASE("level blob: the shipped levels' files are canonical, and their hash is the hash of the file") {
    const std::vector<levelfiles::Level> levels = levelfiles::all();
    REQUIRE(levels.size() >= 2);
    for (const levelfiles::Level& level : levels) {
        CAPTURE(level.id);
        CHECK(encoded(level.spec) == level.blob);
        std::uint64_t hash = 0xcbf29ce484222325ULL;
        for (const std::uint8_t byte : level.blob) hash = (hash ^ byte) * 0x100000001b3ULL;
        CHECK(Simulation::hashLevel(level.spec) == hash);
        Simulation sim;
        sim.loadLevel(level.spec);
        CHECK(sim.levelHash() == hash);
    }
}

TEST_CASE("level blob: anything but the canonical bytes is refused, and changes nothing") {
    const LevelSpec level = fullLevel();
    const Blob blob = encoded(level);
    LevelSpec kept;
    kept.killY = -123.0f;
    const std::map<std::string, std::string> before = contents(kept);
    const auto refused = [&](const Blob& bad, LevelRead expected, const std::string& why) {
        CHECK_MESSAGE(decoded(bad, kept) == expected, why);
        CHECK_MESSAGE(contents(kept) == before, why);
    };
    const auto patched = [&blob](std::size_t at, std::uint32_t value) {
        Blob bad = blob;
        setU32At(bad, at, value);
        return bad;
    };

    CHECK(decodeLevel(nullptr, 0, kept) == LevelRead::Damaged);
    for (std::size_t size = 0; size < blob.size(); ++size) {
        Blob bad(blob.begin(), blob.begin() + static_cast<std::ptrdiff_t>(size));
        refused(bad, LevelRead::Damaged, "cut to " + std::to_string(size));
        if (size < LevelBlob::H_BYTES) continue;
        setU32At(bad, LevelBlob::H_SIZE, static_cast<std::uint32_t>(size));  // and claiming to be that long
        refused(bad, LevelRead::Damaged, "cut to " + std::to_string(size) + " with a matching size");
    }
    Blob longer = blob;
    longer.resize(blob.size() + 4);
    refused(longer, LevelRead::Damaged, "bytes after the end");
    setU32At(longer, LevelBlob::H_SIZE, static_cast<std::uint32_t>(longer.size()));
    refused(longer, LevelRead::Damaged, "extra bytes with a matching size");
    refused(patched(LevelBlob::H_MAGIC, LevelBlob::MAGIC + 1), LevelRead::Damaged, "magic");
    refused(patched(LevelBlob::H_FORMAT, LevelBlob::FORMAT + 1), LevelRead::OtherFormat, "format");
    refused(patched(LevelBlob::H_FORMAT, 0), LevelRead::OtherFormat, "format 0");
    refused(patched(LevelBlob::H_FLAGS, 0xFFFFFFFFu), LevelRead::Damaged, "unknown level flags");

    // Counts that lie: too many, wrapping when multiplied, one record short.
    std::vector<std::uint32_t> counts = {LevelBlob::H_STRING_COUNT};
    for (const LevelBlob::List& list : LevelBlob::LISTS) counts.push_back(list.countAt);
    for (const std::uint32_t at : counts) {
        const std::uint32_t count = u32At(blob, at);
        REQUIRE(count > 0);
        for (const std::uint32_t lie : {0u, count - 1, count + 1, 0x10000000u, 0x40000000u, 0x80000000u, 0xFFFFFFFFu}) {
            refused(patched(at, lie), LevelRead::Damaged, "count at " + std::to_string(at) + " = " + std::to_string(lie));
        }
    }

    const std::size_t platform = LevelBlob::H_BYTES;  // the first record
    refused(patched(platform + LevelBlob::PLATFORM_FLAGS, 0x80000007u), LevelRead::Damaged, "an unknown platform flag");
    for (const std::uint32_t nan : {0x7FC00000u, 0xFFC00000u, 0x7F800001u}) {
        refused(patched(platform + LevelBlob::BOX_X, nan), LevelRead::Damaged, "NaN");
        refused(patched(LevelBlob::H_SPAWN_X, nan), LevelRead::Damaged, "NaN in the header");
    }

    // The string table: a reference past its end, an unused entry, a repeated one, a length past the end.
    LevelSpec doors;
    doors.doors = {Door{"ab", {0, 0}, {1, 1}, false}, Door{"cd", {2, 0}, {1, 1}, false}};
    const Blob two = encoded(doors);
    const std::size_t firstDoor = LevelBlob::H_BYTES;
    const std::size_t secondDoor = firstDoor + LevelBlob::DOOR_BYTES;
    const std::size_t table = secondDoor + LevelBlob::DOOR_BYTES;
    REQUIRE(two.size() == table + 8 + 4);
    REQUIRE(u32At(two, secondDoor + LevelBlob::DOOR_ID) == 2);
    const auto patchedTwo = [&two](std::size_t at, std::uint32_t value) {
        Blob bad = two;
        setU32At(bad, at, value);
        return bad;
    };
    refused(patchedTwo(secondDoor + LevelBlob::DOOR_ID, 3), LevelRead::Damaged, "a reference past the table");
    refused(patchedTwo(secondDoor + LevelBlob::DOOR_ID, 0xFFFFFFFFu), LevelRead::Damaged, "a huge reference");
    refused(patchedTwo(secondDoor + LevelBlob::DOOR_ID, 1), LevelRead::Damaged, "an unused string");
    refused(patchedTwo(table, 0xFFFFFFFFu), LevelRead::Damaged, "a huge string");
    refused(patchedTwo(table, 0), LevelRead::Damaged, "an empty string in the table");
    refused(patchedTwo(table + 4, 1), LevelRead::Damaged, "text left over");
    Blob repeated = two;
    std::copy_n(repeated.begin() + static_cast<std::ptrdiff_t>(table + 8), 2, repeated.begin() + static_cast<std::ptrdiff_t>(table + 10));
    refused(repeated, LevelRead::Damaged, "the same string twice");
    Blob swapped = two;
    setU32At(swapped, firstDoor + LevelBlob::DOOR_ID, 2);
    setU32At(swapped, secondDoor + LevelBlob::DOOR_ID, 1);
    refused(swapped, LevelRead::Damaged, "strings out of order");
    doors.doors[1].id = "c";
    Blob padded = encoded(doors);
    REQUIRE(padded.back() == 0);
    padded.back() = 1;
    refused(padded, LevelRead::Damaged, "padding that is not zero");
}

TEST_CASE("level blob: any single corrupted byte is refused, or is the blob of another level") {
    std::vector<Blob> blobs = {encoded(fullLevel())};
    for (const levelfiles::Level& level : levelfiles::all()) blobs.push_back(level.blob);
    int accepted = 0;
    int refused = 0;
    for (const Blob& blob : blobs) {
        for (std::size_t at = 0; at < blob.size(); ++at) {
            for (const int value : {0x00, 0x01, 0x02, 0x7F, 0x80, 0xFF}) {
                Blob corrupt = blob;
                corrupt[at] = static_cast<std::uint8_t>(value);
                if (corrupt == blob) continue;
                LevelSpec level;
                if (decoded(corrupt, level) == LevelRead::Ok) {
                    ++accepted;
                    REQUIRE_MESSAGE(encoded(level) == corrupt, "byte " << at << " = " << value);
                } else {
                    ++refused;
                }
            }
        }
    }
    CHECK(accepted > 0);
    CHECK(refused > 0);
}
