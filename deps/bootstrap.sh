#!/usr/bin/env bash
set -euo pipefail
command -v node >/dev/null 2>&1 || { echo "Node.js >= 20 is required to run tests." >&2; exit 1; }
echo "PixelShield has zero external npm dependencies. Run: node --test tests/shield-core.test.mjs"
