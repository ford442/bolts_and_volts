#!/bin/sh
set -eu

if command -v emcc >/dev/null 2>&1; then
  exec "$@"
fi

# Where the Emscripten SDK is: $EMSDK (what emsdk_env.sh itself sets), $EMSDK_PATH (this repo's older name), then the
# usual install folders. The first one holding emsdk_env.sh wins.
EMSDK_DIR=
for candidate in "${EMSDK:-}" "${EMSDK_PATH:-}" "${HOME:-/nonexistent}/emsdk" /root/emsdk; do
  if [ -n "$candidate" ] && [ -f "$candidate/emsdk_env.sh" ]; then
    EMSDK_DIR=$candidate
    break
  fi
done

if [ -z "$EMSDK_DIR" ]; then
  echo "Unable to find emsdk_env.sh: emcc is not on PATH and none of \$EMSDK, \$EMSDK_PATH, ~/emsdk, /root/emsdk holds it." >&2
  echo "Install emsdk (see cpp/README.md, 'Toolchain pin') or set EMSDK_PATH to the Emscripten SDK directory." >&2
  exit 1
fi

PROJECT_DIR=$(pwd)
export EMSDK_QUIET="${EMSDK_QUIET:-1}"

cd "$EMSDK_DIR"
. ./emsdk_env.sh >/dev/null
cd "$PROJECT_DIR"

export EM_CACHE="${EM_CACHE:-$PROJECT_DIR/.emscripten_cache}"
mkdir -p "$EM_CACHE"

if ! command -v emcc >/dev/null 2>&1; then
  echo "emsdk_env.sh did not make emcc available on PATH." >&2
  exit 1
fi

exec "$@"
