#!/bin/sh
# Build and run the native simulation tests (tests/native/sim_tests.cpp + cpp/src/sim) with the host C++
# compiler. No emsdk, no browser. Extra arguments go to the doctest binary, e.g.
#   npm run test:sim -- --test-case='*coyote*'
# Pick the compiler with CXX=clang++ (default: c++, then g++, then clang++).
# CXXFLAGS supplies additional whitespace-separated compiler and linker flags.
set -eu
set -f

if [ -z "${CXX:-}" ]; then
  for candidate in c++ g++ clang++; do
    if command -v "$candidate" >/dev/null 2>&1; then
      CXX=$candidate
      break
    fi
  done
fi
if [ -z "${CXX:-}" ]; then
  echo "test:sim needs a host C++17 compiler (g++ or clang++) on PATH, or CXX set." >&2
  exit 1
fi

OUT_DIR=build/native
mkdir -p "$OUT_DIR"

# The simulation sources come from cpp/sim-sources.txt (the one list; `npm run check:sources` compares it with the
# WASM build's response file). `set -f` is on, so the list is read line by line, not globbed.
SIM_SOURCES=$(grep -v '^[[:space:]]*#' cpp/sim-sources.txt | grep -v '^[[:space:]]*$')

# -ffp-contract=off: no fused multiply-add (wasm has none), so the native float math matches the browser build.
# shellcheck disable=SC2086
"$CXX" -std=c++17 -O1 -g -Wall -Wextra -Werror -ffp-contract=off ${CXXFLAGS:-} \
  -Icpp/src -Itests/native -Itests/native/third_party \
  tests/native/sim_tests.cpp tests/native/verbs_tests.cpp tests/native/replay_tests.cpp \
  tests/native/state_tests.cpp tests/native/level_tests.cpp \
  $SIM_SOURCES \
  -o "$OUT_DIR/sim_tests"

exec "$OUT_DIR/sim_tests" "$@"
