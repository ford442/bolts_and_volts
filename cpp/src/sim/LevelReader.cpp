#include "LevelReader.hpp"

#include <cmath>
#include <cstring>
#include <string>
#include <type_traits>
#include <utility>

#include "LevelBlob.hpp"

// Both directions walk the one description of a level below (walkLevel): each value is named once, with the offset
// LevelBlob.hpp gives it. A codec offers, on the record it stands on:
//   number(at, float), flag(at, bit, bool), text(at, std::string)
//   optional(at, bit, std::optional, walk)   the flag says whether it is there; `walk` visits its values
//   list(countAt, bytes, vector, walk)       the count in the header, then one record per element

namespace {

namespace B = LevelBlob;

// The byte-level primitives stay out of line, as in SimState.cpp: inlined into every field they cost kilobytes.
#if defined(__GNUC__) || defined(__clang__)
#define LEVEL_BLOB_NOINLINE __attribute__((noinline))
#else
#define LEVEL_BLOB_NOINLINE
#endif

std::uint32_t loadU32(const std::uint8_t* at) {
    std::uint32_t value = 0;
    for (int i = 0; i < 4; ++i) value |= static_cast<std::uint32_t>(at[i]) << (8 * i);
    return value;
}

void storeU32(std::uint8_t* at, std::uint32_t value) {
    for (int i = 0; i < 4; ++i) at[i] = static_cast<std::uint8_t>(value >> (8 * i));
}

template <class C, class T>
void walkBox(C& c, T& box) {
    c.number(B::BOX_X, box.position.x);
    c.number(B::BOX_Y, box.position.y);
    c.number(B::BOX_W, box.size.x);
    c.number(B::BOX_H, box.size.y);
}

// `S` is LevelSpec (decoding) or const LevelSpec (encoding).
template <class C, class S>
void walkLevel(C& c, S& s) {
    c.optional(B::H_FLAGS, B::LEVEL_HAS_SPAWN, s.spawn, [&c](auto& spawn) {
        c.number(B::H_SPAWN_X, spawn.x);
        c.number(B::H_SPAWN_Y, spawn.y);
    });
    c.optional(B::H_FLAGS, B::LEVEL_HAS_PARTNER, s.partner, [&c](auto& partner) {
        c.number(B::H_PARTNER_X, partner.x);
        c.number(B::H_PARTNER_Y, partner.y);
    });
    c.optional(B::H_FLAGS, B::LEVEL_HAS_PAYLOAD, s.payload, [&c](auto& payload) {
        c.number(B::H_PAYLOAD_X, payload.position.x);
        c.number(B::H_PAYLOAD_Y, payload.position.y);
        c.number(B::H_PAYLOAD_W, payload.size.x);
        c.number(B::H_PAYLOAD_H, payload.size.y);
    });
    c.optional(B::H_FLAGS, B::LEVEL_HAS_BOUNDS, s.bounds, [&c](auto& bounds) {
        c.number(B::H_BOUNDS_MIN_X, bounds.min.x);
        c.number(B::H_BOUNDS_MIN_Y, bounds.min.y);
        c.number(B::H_BOUNDS_MAX_X, bounds.max.x);
        c.number(B::H_BOUNDS_MAX_Y, bounds.max.y);
    });
    c.optional(B::H_FLAGS, B::LEVEL_HAS_KILL_Y, s.killY, [&c](auto& killY) { c.number(B::H_KILL_Y, killY); });
    c.flag(B::H_FLAGS, B::LEVEL_CAMERA_FOLLOW_Y, s.camera.followY);
    c.number(B::H_CAMERA_VERTICAL_DEADZONE, s.camera.verticalDeadzone);
    c.number(B::H_CAMERA_LOOK_AHEAD_Y, s.camera.lookAheadY);

    const auto boxes = [&c](auto& box) { walkBox(c, box); };
    c.list(B::H_PLATFORM_COUNT, B::PLATFORM_BYTES, s.platforms, [&c](auto& platform) {
        walkBox(c, platform);
        c.flag(B::PLATFORM_FLAGS, B::PLATFORM_ONE_WAY, platform.oneWay);
        c.flag(B::PLATFORM_FLAGS, B::PLATFORM_BREAKABLE, platform.breakable);
        c.optional(B::PLATFORM_FLAGS, B::PLATFORM_HAS_PATROL, platform.patrol, [&c](auto& patrol) {
            c.number(B::PLATFORM_X0, patrol.from.x);
            c.number(B::PLATFORM_Y0, patrol.from.y);
            c.number(B::PLATFORM_X1, patrol.to.x);
            c.number(B::PLATFORM_Y1, patrol.to.y);
            c.number(B::PLATFORM_SPEED, patrol.speed);
        });
    });
    c.list(B::H_GOAL_COUNT, B::BOX_BYTES, s.goals, boxes);
    c.list(B::H_CHECKPOINT_COUNT, B::BOX_BYTES, s.checkpoints, boxes);
    c.list(B::H_HAZARD_COUNT, B::HAZARD_BYTES, s.hazards, [&c](auto& hazard) {
        walkBox(c, hazard);
        c.text(B::HAZARD_ID, hazard.id);
        c.number(B::HAZARD_X0, hazard.x0);
        c.number(B::HAZARD_X1, hazard.x1);
        c.number(B::HAZARD_SPEED, hazard.speed);
    });
    c.list(B::H_TERMINAL_COUNT, B::TERMINAL_BYTES, s.terminals, [&c](auto& terminal) {
        walkBox(c, terminal);
        c.text(B::TERMINAL_TARGET, terminal.target);
    });
    c.list(B::H_LAUNCHER_COUNT, B::LAUNCHER_BYTES, s.launchers, [&c](auto& launcher) {
        walkBox(c, launcher);
        c.number(B::LAUNCHER_VX, launcher.velocity.x);
        c.number(B::LAUNCHER_VY, launcher.velocity.y);
    });
    c.list(B::H_DOOR_COUNT, B::DOOR_BYTES, s.doors, [&c](auto& door) {
        walkBox(c, door);
        c.text(B::DOOR_ID, door.id);
    });
    c.list(B::H_CRATE_COUNT, B::BOX_BYTES, s.crates, boxes);
    c.list(B::H_PLATE_COUNT, B::PLATE_BYTES, s.plates, [&c](auto& plate) {
        walkBox(c, plate);
        c.text(B::PLATE_TARGET, plate.target);
        c.flag(B::PLATE_FLAGS, B::PLATE_LATCH, plate.latch);
    });
    c.list(B::H_CAT_COUNT, B::CAT_BYTES, s.cats, [&c](auto& cat) {
        walkBox(c, cat);
        bool faceLeft = cat.direction < 0.0f;
        c.flag(B::CAT_FLAGS, B::CAT_FACE_LEFT, faceLeft);
        if constexpr (!std::is_const<std::remove_reference_t<decltype(cat)>>::value) cat.direction = faceLeft ? -1.0f : 1.0f;
        c.number(B::CAT_X0, cat.x0);
        c.number(B::CAT_X1, cat.x1);
        c.number(B::CAT_SPEED, cat.speed);
    });
    c.list(B::H_COLLECTIBLE_COUNT, B::BOX_BYTES, s.collectibles, boxes);
    c.list(B::H_DIALOGUE_COUNT, B::BOX_BYTES, s.dialogue, boxes);
}

class Writer {
public:
    explicit Writer(std::vector<std::uint8_t>& out) : out_(out) { out_.assign(B::H_BYTES, 0); }

    LEVEL_BLOB_NOINLINE void number(std::uint32_t at, float value) {
        static_assert(sizeof(float) == 4, "a float is 4 bytes in the blob");
        std::uint32_t bits = 0;
        std::memcpy(&bits, &value, sizeof bits);
        storeU32(&out_[record_ + at], bits);
    }
    LEVEL_BLOB_NOINLINE void flag(std::uint32_t at, std::uint32_t bit, bool value) {
        std::uint8_t* word = &out_[record_ + at];
        if (value) storeU32(word, loadU32(word) | bit);
    }
    // 0 for "", else 1 + the string's place in the table, which holds each string once, in order of first use.
    LEVEL_BLOB_NOINLINE void text(std::uint32_t at, const std::string& value) {
        std::size_t ref = 0;
        if (!value.empty()) {
            while (ref < strings_.size() && *strings_[ref] != value) ++ref;
            if (ref == strings_.size()) strings_.push_back(&value);
            ++ref;
        }
        storeU32(&out_[record_ + at], static_cast<std::uint32_t>(ref));
    }
    template <class T, class Walk> void optional(std::uint32_t at, std::uint32_t bit, const std::optional<T>& value, Walk walk) {
        flag(at, bit, value.has_value());
        if (value) walk(*value);
    }
    template <class T, class Walk> void list(std::uint32_t countAt, std::uint32_t bytes, const std::vector<T>& entries, Walk walk) {
        storeU32(&out_[countAt], static_cast<std::uint32_t>(entries.size()));
        for (const T& entry : entries) {
            record_ = out_.size();
            out_.resize(record_ + bytes);
            walk(entry);
        }
    }

    void finish() {
        const auto append = [this](const std::string& bytes) { out_.insert(out_.end(), bytes.begin(), bytes.end()); };
        for (const std::string* text : strings_) {
            const std::size_t at = out_.size();
            out_.resize(at + 4);
            storeU32(&out_[at], static_cast<std::uint32_t>(text->size()));
        }
        for (const std::string* text : strings_) append(*text);
        out_.resize((out_.size() + 3) / 4 * 4);
        storeU32(&out_[B::H_MAGIC], B::MAGIC);
        storeU32(&out_[B::H_FORMAT], B::FORMAT);
        storeU32(&out_[B::H_SIZE], static_cast<std::uint32_t>(out_.size()));
        storeU32(&out_[B::H_STRING_COUNT], static_cast<std::uint32_t>(strings_.size()));
    }

private:
    std::vector<std::uint8_t>& out_;
    std::size_t record_ = 0;  // where the current record starts; 0: the header
    std::vector<const std::string*> strings_;  // of the LevelSpec being written
};

// Checks what it must to stay inside the bytes; decodeLevel compares the rest (stray flag bits, padding, the order of the
// string table) by writing the level back.
class Reader {
public:
    Reader(const std::uint8_t* data, std::size_t size) : data_(data), size_(size) {}

    // The string table is read first, so text() can resolve as it goes. False: the counts do not fit the size.
    bool readStrings() {
        std::uint64_t at = B::H_BYTES;
        // 64 bits: a few counts below 2^32 times a small stride cannot wrap.
        for (const B::List& list : B::LISTS) at += static_cast<std::uint64_t>(loadU32(data_ + list.countAt)) * list.bytes;
        const std::uint64_t count = loadU32(data_ + B::H_STRING_COUNT);
        std::uint64_t text = at + 4 * count;
        if (text > size_) return false;
        strings_.reserve(static_cast<std::size_t>(count));
        for (std::uint64_t i = 0; i < count; ++i) {
            const std::uint32_t length = loadU32(data_ + at + 4 * i);
            if (length > size_ - text) return false;
            strings_.emplace_back(reinterpret_cast<const char*>(data_ + text), length);
            text += length;
        }
        return true;
    }

    LEVEL_BLOB_NOINLINE void number(std::uint32_t at, float& value) {
        const std::uint32_t bits = loadU32(data_ + record_ + at);
        std::memcpy(&value, &bits, sizeof bits);
        if (std::isnan(value)) ok_ = false;
    }
    LEVEL_BLOB_NOINLINE void flag(std::uint32_t at, std::uint32_t bit, bool& value) { value = (loadU32(data_ + record_ + at) & bit) != 0; }
    LEVEL_BLOB_NOINLINE void text(std::uint32_t at, std::string& value) {
        const std::uint32_t ref = loadU32(data_ + record_ + at);
        if (ref > strings_.size()) ok_ = false;
        else if (ref > 0) value = strings_[ref - 1];
    }
    template <class T, class Walk> void optional(std::uint32_t at, std::uint32_t bit, std::optional<T>& value, Walk walk) {
        bool present = false;
        flag(at, bit, present);
        if (!present) return;
        value.emplace(T{});
        walk(*value);
    }
    template <class T, class Walk> void list(std::uint32_t countAt, std::uint32_t bytes, std::vector<T>& entries, Walk walk) {
        const std::uint32_t count = loadU32(data_ + countAt);
        entries.reserve(count);
        for (std::uint32_t i = 0; i < count && ok_; ++i) {
            record_ = next_;
            next_ += bytes;
            entries.push_back(T{});
            walk(entries.back());
        }
    }

    bool ok() const { return ok_; }

private:
    const std::uint8_t* data_;
    std::size_t size_;
    std::size_t record_ = 0;         // where the current record starts; 0: the header
    std::size_t next_ = B::H_BYTES;  // where the next one does
    std::vector<std::string> strings_;
    bool ok_ = true;
};

}  // namespace

LevelRead decodeLevel(const std::uint8_t* data, std::size_t size, LevelSpec& out) {
    if (data == nullptr || size < B::H_BYTES || loadU32(data + B::H_MAGIC) != B::MAGIC) return LevelRead::Damaged;
    if (loadU32(data + B::H_FORMAT) != B::FORMAT) return LevelRead::OtherFormat;
    if (loadU32(data + B::H_SIZE) != size) return LevelRead::Damaged;
    Reader reader(data, size);
    if (!reader.readStrings()) return LevelRead::Damaged;
    LevelSpec level;
    walkLevel(reader, level);
    if (!reader.ok()) return LevelRead::Damaged;

    // One level, one blob: anything the reader skipped over is a difference here.
    std::vector<std::uint8_t> canonical;
    encodeLevel(level, canonical);
    if (canonical.size() != size || std::memcmp(canonical.data(), data, size) != 0) return LevelRead::Damaged;
    out = std::move(level);
    return LevelRead::Ok;
}

void encodeLevel(const LevelSpec& level, std::vector<std::uint8_t>& out) {
    Writer writer(out);
    walkLevel(writer, level);
    writer.finish();
}
