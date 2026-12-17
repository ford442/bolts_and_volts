#!/bin/sh
# Rebuild the golden replays: tests/replays/<id>.replay from the scripted solutions in tests/native/solutions.hpp, and
# their state-hash traces, tests/replays/<id>.trace.
# Host C++ compiler only (like test:sim). Run from the repository root, after `npm run gen:replay-levels`. Arguments
# are level ids (default: every level).
#   npm run record:replays
#   npm run record:replays -- courier-3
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
  echo "record:replays needs a host C++17 compiler (g++ or clang++) on PATH, or CXX set." >&2
  exit 1
fi

OUT_DIR=build/native
mkdir -p "$OUT_DIR" tests/replays

# The simulation sources: the one list in cpp/sim-sources.txt (as test-sim.sh reads it).
SIM_SOURCES=$(grep -v '^[[:space:]]*#' cpp/sim-sources.txt | grep -v '^[[:space:]]*$')

# -O2: the jump search plays thousands of trial ticks. -ffp-contract=off as in test-sim.sh: the same float math as wasm.
# shellcheck disable=SC2086
"$CXX" -std=c++17 -O2 -Wall -Wextra -Werror -ffp-contract=off ${CXXFLAGS:-} \
  -Icpp/src -Itests/native \
  tests/native/record_replays.cpp $SIM_SOURCES \
  -o "$OUT_DIR/record_replays"

exec "$OUT_DIR/record_replays" "$@"
