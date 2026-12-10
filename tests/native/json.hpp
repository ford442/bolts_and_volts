#ifndef NATIVE_JSON_HPP
#define NATIVE_JSON_HPP

// A tiny JSON reader for the native replay tests: just enough to read tests/replays/levels/<id>.json (the normalized
// level text, see docs/architecture/replays.md). Objects, arrays, numbers, strings (with the usual escapes), booleans
// and null. Throws std::runtime_error with the offset on bad input. A number is read with strtod and stays a double:
// `as<float>()` casts it the way embind's val::as<float>() does (double to float, nothing else).

#include <cstdlib>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

class Json {
public:
    enum class Type { Null, Bool, Number, String, Array, Object };

    Type type = Type::Null;
    bool boolean = false;
    double number = 0.0;
    std::string string;
    std::vector<Json> array;
    std::vector<std::pair<std::string, Json>> object;  // source order

    bool has(const std::string& key) const { return find(key) != nullptr; }

    // `value[key]`; throws when this is not an object or has no such key (the normalized level always has what C++ reads).
    const Json& operator[](const std::string& key) const {
        const Json* found = find(key);
        if (!found) throw std::runtime_error("json: missing key \"" + key + "\"");
        return *found;
    }

    const Json* find(const std::string& key) const {
        if (type != Type::Object) return nullptr;
        for (const auto& entry : object) {
            if (entry.first == key) return &entry.second;
        }
        return nullptr;
    }

    float asFloat() const {
        if (type != Type::Number) throw std::runtime_error("json: expected a number");
        return static_cast<float>(number);
    }
    bool asBool() const {
        if (type != Type::Bool) throw std::runtime_error("json: expected a boolean");
        return boolean;
    }
    const std::string& asString() const {
        if (type != Type::String) throw std::runtime_error("json: expected a string");
        return string;
    }
    bool isTrue() const { return type == Type::Bool && boolean; }
    std::size_t size() const { return array.size(); }
    const Json& at(std::size_t i) const { return array.at(i); }

    static Json parse(const std::string& text) {
        Parser parser{text, 0};
        Json value = parser.value();
        parser.skip();
        if (parser.pos != text.size()) parser.fail("trailing characters");
        return value;
    }

private:
    struct Parser {
        const std::string& text;
        std::size_t pos;

        [[noreturn]] void fail(const std::string& why) const {
            throw std::runtime_error("json: " + why + " at offset " + std::to_string(pos));
        }
        void skip() {
            while (pos < text.size() && (text[pos] == ' ' || text[pos] == '\n' || text[pos] == '\t' || text[pos] == '\r')) ++pos;
        }
        bool eat(char c) {
            skip();
            if (pos < text.size() && text[pos] == c) {
                ++pos;
                return true;
            }
            return false;
        }
        void expect(char c) {
            if (!eat(c)) fail(std::string("expected '") + c + "'");
        }
        void literal(const char* word) {
            for (const char* p = word; *p; ++p, ++pos) {
                if (pos >= text.size() || text[pos] != *p) fail(std::string("expected ") + word);
            }
        }

        Json value() {
            skip();
            if (pos >= text.size()) fail("unexpected end");
            Json out;
            const char c = text[pos];
            if (c == '{') {
                ++pos;
                out.type = Type::Object;
                if (eat('}')) return out;
                do {
                    skip();
                    std::string key = str();
                    expect(':');
                    out.object.emplace_back(std::move(key), value());
                } while (eat(','));
                expect('}');
            } else if (c == '[') {
                ++pos;
                out.type = Type::Array;
                if (eat(']')) return out;
                do {
                    out.array.push_back(value());
                } while (eat(','));
                expect(']');
            } else if (c == '"') {
                out.type = Type::String;
                out.string = str();
            } else if (c == 't') {
                literal("true");
                out.type = Type::Bool;
                out.boolean = true;
            } else if (c == 'f') {
                literal("false");
                out.type = Type::Bool;
            } else if (c == 'n') {
                literal("null");
            } else {
                out.type = Type::Number;
                const char* begin = text.c_str() + pos;
                char* end = nullptr;
                out.number = std::strtod(begin, &end);
                if (end == begin) fail("unexpected character");
                pos += static_cast<std::size_t>(end - begin);
            }
            return out;
        }

        std::string str() {
            if (pos >= text.size() || text[pos] != '"') fail("expected a string");
            ++pos;
            std::string out;
            while (pos < text.size() && text[pos] != '"') {
                char c = text[pos++];
                if (c == '\\') {
                    if (pos >= text.size()) fail("bad escape");
                    c = text[pos++];
                    switch (c) {
                        case 'n': out += '\n'; break;
                        case 't': out += '\t'; break;
                        case 'r': out += '\r'; break;
                        case 'b': out += '\b'; break;
                        case 'f': out += '\f'; break;
                        case '/': case '\\': case '"': out += c; break;
                        case 'u': {
                            if (pos + 4 > text.size()) fail("bad \\u escape");
                            const unsigned code = static_cast<unsigned>(std::strtoul(text.substr(pos, 4).c_str(), nullptr, 16));
                            pos += 4;
                            // Level ids and target ids are ASCII; encode the BMP code point as UTF-8 all the same.
                            if (code < 0x80) {
                                out += static_cast<char>(code);
                            } else if (code < 0x800) {
                                out += static_cast<char>(0xC0 | (code >> 6));
                                out += static_cast<char>(0x80 | (code & 0x3F));
                            } else {
                                out += static_cast<char>(0xE0 | (code >> 12));
                                out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
                                out += static_cast<char>(0x80 | (code & 0x3F));
                            }
                            break;
                        }
                        default: fail("bad escape");
                    }
                } else {
                    out += c;
                }
            }
            if (pos >= text.size()) fail("unterminated string");
            ++pos;
            return out;
        }
    };
};

#endif  // NATIVE_JSON_HPP
