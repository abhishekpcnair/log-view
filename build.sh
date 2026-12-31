#!/bin/sh
# Builds dist/log-view.html. Needs Blood 0.0.28, Clang 16+ with wasm-ld, and Python 3.
set -eu
cd "$(dirname "$0")"
mkdir -p dist
blood build log_view.wasm --target wasm32-unknown-unknown --emit cdylib -o dist/core.wasm
python3 tools/bundle.py dist/core.wasm dist/log-view.html
