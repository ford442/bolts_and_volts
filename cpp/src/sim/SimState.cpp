#include <cstdint>
#include <cstring>
#include <optional>
#include <string>
#include <type_traits>
#include <vector>

#include "SimState.hpp"
#include "SimVersion.hpp"
#include "Simulation.hpp"
#include "StateFields.hpp"

// Capture, restore and hash of the dynamic state, all three walking the one list in StateFields.hpp. The encoding
// (docs/architecture/replays.md, "State"), little-endian throughout:
//   bool                  1 byte, 0 or 1
//   float                 4 bytes: its bits, never recomputed (so -0, NaNs and denormals survive)
//   int, size_t, index    4 bytes (int32 / uint32): the same on wasm32 and a 64-bit host
//   enum                  4 bytes: its value as int32
//   std::vector           uint32 length, then the elements
//   std::optional         1 byte (0 absent, 1 present), then the value
//   std::string           uint32 length, then the bytes (level fingerprint only: no string is state)
//   a struct              its fields, in list order (only its state fields, unless walking the level)

// The walks are generated per type; their byte-level primitives stay out of line so -O3 -flto does not copy a vector
// insert or a bounds check into every field (inlined, the release WASM was about 10 kB larger).
#if defined(__GNUC__) || defined(__clang__)
#define SIM_STATE_NOINLINE __attribute__((noinline))
#else
#define SIM_STATE_NOINLINE
#endif

namespace simstate {
namespace {

template <class T> struct IsVector : std::false_type {};
template <class T, class A> struct IsVector<std::vector<T, A>> : std::true_type {};
template <class T> struct IsOptional : std::false_type {};
template <class T> struct IsOptional<std::optional<T>> : std::true_type {};

// How many values each enum in the state has (0 .. value-1): a restore rejects anything else. An enum without an entry
// here does not compile into the state.
template <class E> struct EnumCount;
template <> struct EnumCount<CharacterType> { static constexpr int value = 2; };
template <> struct EnumCount<AbilityState> { static constexpr int value = 3; };
template <> struct EnumCount<PlayerState> { static constexpr int value = 4; };
template <> struct EnumCount<CatState> { static constexpr int value = 5; };

constexpr std::uint64_t FNV_OFFSET = 0xcbf29ce484222325ULL;
constexpr std::uint64_t FNV_PRIME = 0x100000001b3ULL;

// Where an Encoder's bytes go: appended to `out`, or (no `out`) folded into an FNV-1a 64 without a buffer. One type
// for both, so the encoder exists once in the binary.
struct Sink {
    std::vector<std::uint8_t>* out = nullptr;
    std::uint64_t hash = FNV_OFFSET;
    SIM_STATE_NOINLINE void put(const std::uint8_t* bytes, std::size_t size) {
        if (out) {
            out->insert(out->end(), bytes, bytes + size);
            return;
        }
        for (std::size_t i = 0; i < size; ++i) {
            hash ^= bytes[i];
            hash *= FNV_PRIME;
        }
    }
};

void storeU32(std::uint8_t* at, std::uint32_t value) {
    for (int i = 0; i < 4; ++i) at[i] = static_cast<std::uint8_t>(value >> (8 * i));
}

std::uint32_t loadU32(const std::uint8_t* at) {
    std::uint32_t value = 0;
    for (int i = 0; i < 4; ++i) value |= static_cast<std::uint32_t>(at[i]) << (8 * i);
    return value;
}

std::uint64_t loadU64(const std::uint8_t* at) {
    return static_cast<std::uint64_t>(loadU32(at)) | (static_cast<std::uint64_t>(loadU32(at + 4)) << 32);
}

// Writes values in the state encoding. `level` false: the state entries only (capture, stateHash). True: every entry,
// state and fixed alike (the level fingerprint).
class Encoder {
public:
    Encoder(Sink& sink, bool level) : sink_(sink), level_(level) {}

    template <class T> void state(const char*, const T& value) { put(value); }
    template <class T> void index(const char*, const T& value, std::size_t) { put(value); }
    template <class T> void fixed(const char*, const T& value) {
        if (level_) put(value);
    }
    void derived(const char*) {}
    void scratch(const char*) {}

    template <class T> void put(const T& value) {
        if constexpr (std::is_same<T, bool>::value) {
            const std::uint8_t byte = value ? 1 : 0;
            sink_.put(&byte, 1);
        } else if constexpr (std::is_same<T, float>::value) {
            static_assert(sizeof(float) == 4, "a float is 4 bytes in the state");
            std::uint32_t bits = 0;
            std::memcpy(&bits, &value, sizeof bits);
            putU32(bits);
        } else if constexpr (std::is_enum<T>::value) {
            static_assert(EnumCount<T>::value > 0, "an enum in the state needs an EnumCount entry");
            putU32(static_cast<std::uint32_t>(static_cast<std::int32_t>(value)));
        } else if constexpr (std::is_integral<T>::value) {
            putU32(static_cast<std::uint32_t>(value));
        } else if constexpr (std::is_same<T, std::string>::value) {
            putU32(static_cast<std::uint32_t>(value.size()));
            sink_.put(reinterpret_cast<const std::uint8_t*>(value.data()), value.size());
        } else if constexpr (IsVector<T>::value) {
            putU32(static_cast<std::uint32_t>(value.size()));
            for (const auto& element : value) put(static_cast<const typename T::value_type&>(element));
        } else if constexpr (IsOptional<T>::value) {
            put(value.has_value());
            if (value) put(*value);
        } else {
            fields(*this, value);
        }
    }

private:
    SIM_STATE_NOINLINE void putU32(std::uint32_t value) {
        std::uint8_t bytes[4];
        storeU32(bytes, value);
        sink_.put(bytes, 4);
    }

    Sink& sink_;
    bool level_;
};

// Reads a body in the state encoding. `apply` false only checks it against the simulation it would land in (every
// length, optional, flag, enum and index as this level has them, and nothing left over); true writes it.
class Decoder {
public:
    Decoder(const std::uint8_t* data, std::size_t size, bool apply) : at_(data), end_(data + size), apply_(apply) {}

    // The whole body was read and every value fit.
    bool complete() const { return ok_ && at_ == end_; }

    template <class T> void state(const char*, T& value) { get(value); }
    template <class T> void index(const char*, T& value, std::size_t count) {
        const std::uint32_t raw = getU32();
        if (!ok_) return;
        if (raw >= count) {
            ok_ = false;
            return;
        }
        if (apply_) value = static_cast<T>(raw);
    }
    template <class T> void fixed(const char*, T&) {}
    void derived(const char*) {}
    void scratch(const char*) {}

private:
    template <class T> void get(T& value) {
        if (!ok_) return;
        if constexpr (std::is_same<T, bool>::value) {
            bool flag = false;
            if (getFlag(flag) && apply_) value = flag;
        } else if constexpr (std::is_same<T, float>::value) {
            const std::uint32_t bits = getU32();
            if (ok_ && apply_) std::memcpy(&value, &bits, sizeof bits);
        } else if constexpr (std::is_enum<T>::value) {
            const std::int32_t raw = static_cast<std::int32_t>(getU32());
            if (!ok_) return;
            if (raw < 0 || raw >= EnumCount<T>::value) {
                ok_ = false;
                return;
            }
            if (apply_) value = static_cast<T>(raw);
        } else if constexpr (std::is_integral<T>::value) {
            const std::uint32_t raw = getU32();
            if (!ok_ || !apply_) return;
            if constexpr (std::is_signed<T>::value) {
                value = static_cast<T>(static_cast<std::int32_t>(raw));
            } else {
                value = static_cast<T>(raw);
            }
        } else if constexpr (std::is_same<T, std::vector<bool>>::value) {
            if (!getLength(value.size())) return;
            for (std::size_t i = 0; i < value.size(); ++i) {
                bool flag = false;
                if (!getFlag(flag)) return;
                if (apply_) value[i] = flag;
            }
        } else if constexpr (IsVector<T>::value) {
            if (!getLength(value.size())) return;
            for (auto& element : value) get(element);
        } else if constexpr (IsOptional<T>::value) {
            bool present = false;
            if (!getFlag(present)) return;
            if (present != value.has_value()) {
                ok_ = false;
                return;
            }
            if (value) get(*value);
        } else {
            fields(*this, value);
        }
    }

    SIM_STATE_NOINLINE std::uint32_t getU32() {
        if (!ok_ || end_ - at_ < 4) {
            ok_ = false;
            return 0;
        }
        const std::uint32_t value = loadU32(at_);
        at_ += 4;
        return value;
    }

    SIM_STATE_NOINLINE bool getFlag(bool& flag) {
        if (!ok_ || at_ == end_ || *at_ > 1) {
            ok_ = false;
            return false;
        }
        flag = *at_++ != 0;
        return true;
    }

    // A vector's length is the level's: anything else is not this level's state.
    SIM_STATE_NOINLINE bool getLength(std::size_t expected) {
        const std::uint32_t length = getU32();
        if (ok_ && length != expected) ok_ = false;
        return ok_;
    }

    const std::uint8_t* at_;
    const std::uint8_t* end_;
    bool apply_;
    bool ok_ = true;
};

}  // namespace
}  // namespace simstate

void Simulation::captureState(SimState& out) const {
    std::vector<std::uint8_t>& bytes = out.bytes;
    bytes.clear();
    bytes.resize(SIM_STATE_HEADER_SIZE);
    simstate::Sink sink;
    sink.out = &bytes;
    simstate::Encoder encoder(sink, false);
    visitMembers(encoder, *this);

    std::uint8_t* header = bytes.data();
    simstate::storeU32(header, SIM_STATE_MAGIC);
    simstate::storeU32(header + 4, SIM_STATE_FORMAT);
    simstate::storeU32(header + 8, static_cast<std::uint32_t>(SIM_VERSION));
    simstate::storeU32(header + 12, static_cast<std::uint32_t>(levelFingerprint_));
    simstate::storeU32(header + 16, static_cast<std::uint32_t>(levelFingerprint_ >> 32));
    simstate::storeU32(header + 20, static_cast<std::uint32_t>(bytes.size() - SIM_STATE_HEADER_SIZE));
}

StateLoad Simulation::restoreState(const std::uint8_t* data, std::size_t size) {
    if (data == nullptr || size < SIM_STATE_HEADER_SIZE) return StateLoad::Damaged;
    if (simstate::loadU32(data) != SIM_STATE_MAGIC) return StateLoad::Damaged;
    if (simstate::loadU32(data + 4) != SIM_STATE_FORMAT) return StateLoad::OtherFormat;
    if (simstate::loadU32(data + 8) != static_cast<std::uint32_t>(SIM_VERSION)) return StateLoad::OtherVersion;
    if (simstate::loadU64(data + 12) != levelFingerprint_) return StateLoad::OtherLevel;
    const std::size_t bodySize = size - SIM_STATE_HEADER_SIZE;
    if (simstate::loadU32(data + 20) != bodySize) return StateLoad::Damaged;

    const std::uint8_t* body = data + SIM_STATE_HEADER_SIZE;
    // Check everything first, so a refused state changes nothing.
    simstate::Decoder check(body, bodySize, false);
    visitMembers(check, *this);
    if (!check.complete()) return StateLoad::Damaged;
    simstate::Decoder apply(body, bodySize, true);
    visitMembers(apply, *this);
    // Undrained events belong to the timeline that was left.
    events_.clear();
    return StateLoad::Ok;
}

std::uint64_t Simulation::stateHash() const {
    simstate::Sink sink;
    simstate::Encoder encoder(sink, false);
    visitMembers(encoder, *this);
    return sink.hash;
}

SIM_STATE_NOINLINE std::uint64_t Simulation::fingerprintLevel(const LevelSpec& level) {
    simstate::Sink sink;
    simstate::Encoder encoder(sink, true);
    encoder.put(level);
    return sink.hash;
}
