#!/bin/bash
# Build the Orderflow preview into OUT_DIR (see preview/build.py).  bash preview/build.sh OUT_DIR
set -euo pipefail
cd "$(dirname "$0")/.."
python3 preview/build.py "${1:-preview/dist}"
