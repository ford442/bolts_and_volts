#!/bin/sh
# clang-tidy (checks from .clang-tidy) over the simulation sources. Findings are advisory and exit 0; analysing nothing,
# or a file that does not compile, exits non-zero.
set -eu
cd "$(dirname "$0")/.."

files=$(grep -v '^[[:space:]]*#' cpp/sim-sources.txt | grep -v '^[[:space:]]*$' || true)
if [ -z "$files" ]; then
  echo "clang-tidy: cpp/sim-sources.txt lists no files" >&2
  exit 1
fi

# Files first, compiler flags as --extra-arg: anything after "--" is a flag, not an input (the bare "--" at the end only
# says there is no compilation database).
# shellcheck disable=SC2086
clang-tidy --quiet --extra-arg=-std=c++17 --extra-arg=-Icpp/src $files --
echo "clang-tidy: analysed $(echo "$files" | wc -l) files"
