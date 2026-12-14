#!/bin/sh
set -eu
# Keep this launcher POSIX-only and LF-normalized for macOS.
cd "$(dirname "$0")"
node SETUP.mjs
