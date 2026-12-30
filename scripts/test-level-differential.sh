#!/bin/sh
# The level blob against the JSON level reader it replaces, over tests/unit/levelCorpus.ts (see tests/native/level_differential.cpp).
set -eu
npx vite-node scripts/write-level-corpus.ts
SIM_SOURCES=$(grep -v '^[[:space:]]*#' cpp/sim-sources.txt | grep -v '^[[:space:]]*$')
# shellcheck disable=SC2086
"${CXX:-c++}" -std=c++17 -O1 -g -Wall -Wextra -Werror -ffp-contract=off ${CXXFLAGS:-} -Icpp/src -Itests/native \
  tests/native/level_differential.cpp $SIM_SOURCES -o build/level_differential
exec build/level_differential
