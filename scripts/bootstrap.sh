#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

BUILD_DIR="$ROOT_DIR/build"
mkdir -p "$BUILD_DIR"

echo "=== AXM-LANG v9.0 3-Stage Self-Hosting Bootstrap ==="

echo "[Stage 0 -> Stage 1] Compiling compiler_axm/main.axm with Stage-0 TS compiler..."
npx tsx src/cli/axm.ts build compiler_axm/main.axm --target=native --release --no-cache --out="$BUILD_DIR/axmc_stage1"

echo "[Stage 1 -> Stage 2] Self-compiling compiler_axm/main.axm with axmc_stage1..."
"$BUILD_DIR/axmc_stage1" build compiler_axm/main.axm --release --emit-c="$BUILD_DIR/stage2.c" --out="$BUILD_DIR/axmc_stage2"

echo "[Stage 2 -> Stage 3] Self-compiling compiler_axm/main.axm with axmc_stage2..."
"$BUILD_DIR/axmc_stage2" build compiler_axm/main.axm --release --emit-c="$BUILD_DIR/stage3.c" --out="$BUILD_DIR/axmc_stage3"

HASH2="$(sha256sum "$BUILD_DIR/stage2.c" | awk '{print $1}')"
HASH3="$(sha256sum "$BUILD_DIR/stage3.c" | awk '{print $1}')"

echo "Stage-2 C11 SHA-256: $HASH2"
echo "Stage-3 C11 SHA-256: $HASH3"

if [ "$HASH2" != "$HASH3" ]; then
  echo "FAIL: Stage-2 and Stage-3 C11 outputs diverge!" >&2
  diff -u "$BUILD_DIR/stage2.c" "$BUILD_DIR/stage3.c" | head -n 40 >&2 || true
  exit 1
fi
echo "PASS: Bit-exact Stage-2 == Stage-3 fixed point verified."

if command -v ldd >/dev/null 2>&1; then
  LDD_OUT="$(ldd "$BUILD_DIR/axmc_stage2")"
  if echo "$LDD_OUT" | grep -qiE "node|v8|libuv|tsx|javascript"; then
    echo "FAIL: axmc_stage2 unexpectedly links JS/Node runtime!" >&2
    echo "$LDD_OUT" >&2
    exit 1
  fi
  echo "PASS: Zero Node.js/V8 dependencies verified via ldd."
fi

SIZE_BYTES="$(stat -c%s "$BUILD_DIR/axmc_stage2" 2>/dev/null || wc -c < "$BUILD_DIR/axmc_stage2")"
echo "axmc_stage2 binary size: ${SIZE_BYTES} bytes"
if [ "$SIZE_BYTES" -ge 768000 ]; then
  echo "FAIL: axmc_stage2 binary size (${SIZE_BYTES}) exceeds 750 KB limit!" >&2
  exit 1
fi

VER_OUT="$("$BUILD_DIR/axmc_stage2" version)"
echo "Version check: $VER_OUT"

echo "PASS: Negative security check (08_secret_leak_rejected.axm must fail with AXM-SEC-201):"
set +e
SEC_OUT="$("$BUILD_DIR/axmc_stage2" check examples/cookbook/08_secret_leak_rejected.axm 2>&1)"
SEC_EXIT=$?
set -e
echo "$SEC_OUT"
if [ "$SEC_EXIT" -eq 0 ] || ! echo "$SEC_OUT" | grep -q "AXM-SEC-201"; then
  echo "FAIL: axmc_stage2 did not reject Secret leak with AXM-SEC-201!" >&2
  exit 1
fi

echo "=== Bootstrap Complete: axmc_stage2 is a verified self-hosted native AXM compiler ==="
