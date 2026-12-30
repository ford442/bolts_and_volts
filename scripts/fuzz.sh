#!/bin/sh
# Fuzz the C++ that reads bytes (tests/native/fuzz): level blobs and saved states, both at once, under ASan and UBSan.
#   npm run fuzz                 60 seconds each
#   npm run fuzz -- 300          300 seconds each
#   npm run fuzz -- 60 state     one target
# Needs clang++ with libFuzzer (CXX picks another one). Starts from tests/replays (every shipped level, and states of the
# golden replays) and what earlier runs found (build/fuzz/<target>/corpus). A crash leaves its input in
# build/fuzz/<target>/; fix it and add it to the native tests, minimised (cpp/README.md, "Fuzzing").
set -eu

SECONDS_EACH=${1:-60}
TARGETS=${2:-level state}
CXX=${CXX:-clang++}
OUT=build/fuzz
mkdir -p "$OUT"
rm -rf "$OUT/seeds"

SIM_SOURCES=$(grep -v '^[[:space:]]*#' cpp/sim-sources.txt | grep -v '^[[:space:]]*$')
# As test-sim.sh: -ffp-contract=off, the float math of the WASM build.
FLAGS="-std=c++17 -O1 -g -Wall -Wextra -Werror -ffp-contract=off -Icpp/src -Itests/native"

# Built side by side; each `wait` below takes one exit code.
# shellcheck disable=SC2086
"$CXX" $FLAGS tests/native/fuzz/write_seeds.cpp $SIM_SOURCES -o "$OUT/write_seeds" & SEEDS=$!
BUILDS=
for target in $TARGETS; do
  # shellcheck disable=SC2086
  "$CXX" $FLAGS -fsanitize=fuzzer,address,undefined -fno-sanitize-recover=all \
    "tests/native/fuzz/fuzz_$target.cpp" $SIM_SOURCES -o "$OUT/fuzz_$target" & BUILDS="$BUILDS $!"
done
wait "$SEEDS"
for pid in $BUILDS; do wait "$pid"; done
"$OUT/write_seeds" "$OUT/seeds"

RUNS=
for target in $TARGETS; do
  mkdir -p "$OUT/$target/corpus"
  # -timeout: an input that takes 10 s is a finding too.
  "$OUT/fuzz_$target" -max_total_time="$SECONDS_EACH" -max_len=4096 -timeout=10 -rss_limit_mb=2048 -print_final_stats=1 \
    -artifact_prefix="$OUT/$target/" "$OUT/$target/corpus" "$OUT/seeds/$target" > "$OUT/$target.log" 2>&1 & RUNS="$RUNS $target:$!"
done
STATUS=0
for run in $RUNS; do
  target=${run%%:*}
  if wait "${run#*:}"; then
    echo "fuzz_$target: clean ($(grep -c . "$OUT/$target.log") log lines, $(sed -n 's/^stat::number_of_executed_units: *//p' "$OUT/$target.log") inputs)"
  else
    STATUS=1
    echo "fuzz_$target FAILED ($OUT/$target.log):"
    grep -v '^#' "$OUT/$target.log" | tail -n 60
  fi
done
exit $STATUS
