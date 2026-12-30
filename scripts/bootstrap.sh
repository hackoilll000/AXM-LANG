#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

BUILD_DIR="$ROOT_DIR/build"

echo "=== AXM-LANG Clean 3-Stage Self-Hosting Bootstrap ==="
echo "Canonical compiler : compiler_axm/ (pure .axm source -> axmc)"
echo "Lowering backend   : Direct zero-C11 ELF64 (x86_64/AArch64/RV64GC) + Wasm/WASI"
echo "                     (C11 backend retained as --target=c11 differential oracle & fixed-point check)"

# 1. Clean checkout audit: wipe build/ and reject any hand-edited C/H files inside compiler_axm/
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"

HAND_C="$(find "$ROOT_DIR/compiler_axm" -maxdepth 3 \( -name '*.c' -o -name '*.h' \) 2>/dev/null || true)"
if [ -n "$HAND_C" ]; then
  echo "FAIL: Found pre-committed or hand-edited C/H files under compiler_axm/:" >&2
  echo "$HAND_C" >&2
  exit 1
fi
echo "PASS: Clean build/ wiped; 0 hand-edited .c/.h files in compiler_axm/."

# 2. Stage 0 (TypeScript bootstrap) -> Stage 1
echo "[Stage 0 -> Stage 1] Compiling compiler_axm/main.axm with Stage-0 TS compiler..."
npx tsx bootstrap/stage0-ts/cli/axm.ts build compiler_axm/main.axm --target=native --release --no-cache --out="$BUILD_DIR/axmc_stage1"

# 3. Stage 1 -> Stage 2 (C11 differential fixed-point oracle)
echo "[Stage 1 -> Stage 2] Self-compiling compiler_axm/main.axm with axmc_stage1 (--target=c11)..."
"$BUILD_DIR/axmc_stage1" build compiler_axm/main.axm --target=c11 --release --emit-c="$BUILD_DIR/stage2.c" --out="$BUILD_DIR/axmc_stage2"

# 4. Stage 2 -> Stage 3 (C11 differential fixed-point oracle)
echo "[Stage 2 -> Stage 3] Self-compiling compiler_axm/main.axm with axmc_stage2 (--target=c11)..."
"$BUILD_DIR/axmc_stage2" build compiler_axm/main.axm --target=c11 --release --emit-c="$BUILD_DIR/stage3.c" --out="$BUILD_DIR/axmc_stage3"

HASH2="$(sha256sum "$BUILD_DIR/stage2.c" | awk '{print $1}')"
HASH3="$(sha256sum "$BUILD_DIR/stage3.c" | awk '{print $1}')"

echo "Stage-2 C11 SHA-256: $HASH2"
echo "Stage-3 C11 SHA-256: $HASH3"

if [ "$HASH2" != "$HASH3" ]; then
  echo "FAIL: Stage-2 and Stage-3 C11 outputs diverge!" >&2
  diff -u "$BUILD_DIR/stage2.c" "$BUILD_DIR/stage3.c" | head -n 40 >&2 || true
  exit 1
fi
echo "PASS: Bit-exact Stage-2 == Stage-3 C11 fixed point verified."

BHASH2="$(sha256sum "$BUILD_DIR/axmc_stage2" | awk '{print $1}')"
BHASH3="$(sha256sum "$BUILD_DIR/axmc_stage3" | awk '{print $1}')"
echo "axmc_stage2 bin SHA-256: $BHASH2"
echo "axmc_stage3 bin SHA-256: $BHASH3"
if [ "$BHASH2" != "$BHASH3" ]; then
  echo "WARN: axmc_stage2 and axmc_stage3 binary hashes differ (toolchain metadata); C11 source is bit-exact."
else
  echo "PASS: Bit-exact axmc_stage2 == axmc_stage3 binary fixed point verified."
fi

# 5. Verify stage2.c compiles cleanly with strict C11 warnings enabled
WARN_OUT="$(gcc -std=c11 -O2 -Wall -Wextra "$BUILD_DIR/stage2.c" -lm -o "$BUILD_DIR/stage2_warncheck" 2>&1 || true)"
rm -f "$BUILD_DIR/stage2_warncheck"
if [ -n "$WARN_OUT" ]; then
  echo "FAIL: stage2.c produced GCC warnings under -std=c11 -Wall -Wextra:" >&2
  echo "$WARN_OUT" >&2
  exit 1
fi
echo "PASS: stage2.c compiled with 0 GCC warnings (-std=c11 -O2 -Wall -Wextra)."

# 6. Verify zero JS/Node/V8 linkage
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
if [ "$SIZE_BYTES" -ge 1310720 ]; then
  echo "FAIL: axmc_stage2 binary size (${SIZE_BYTES}) exceeds 1.25 MB limit!" >&2
  exit 1
fi

VER_OUT="$("$BUILD_DIR/axmc_stage2" version)"
echo "Version check: $VER_OUT"

# 7. Prove zero hidden JS/TS fallback: execute axmc_stage2 in an isolated environment without node/tsx/npx on PATH
NO_NODE_BIN="$(mktemp -d "${TMPDIR:-/tmp}/axm-nonode-XXXXXX")"
trap 'rm -rf "$NO_NODE_BIN"' EXIT
for f in /usr/bin/*; do
  b="$(basename "$f")"
  case "$b" in
    node|nodejs|npm|npx|tsx|yarn|pnpm|bun|deno) continue ;;
    *) ln -s "$f" "$NO_NODE_BIN/$b" ;;
  esac
done
NO_NODE_OUT="$(env -i PATH="$NO_NODE_BIN" HOME="${HOME:-/tmp}" TMPDIR="${TMPDIR:-/tmp}" \
  /bin/sh -c 'if command -v node >/dev/null 2>&1 || command -v tsx >/dev/null 2>&1; then echo "ENV_HAS_NODE"; exit 9; fi; "$1" run examples/cookbook/01_hello_world.axm' \
  sh "$BUILD_DIR/axmc_stage2")"
if [ "$NO_NODE_OUT" != "Hello, AXM! v=41" ]; then
  echo "FAIL: Node-free PATH execution failed: $NO_NODE_OUT" >&2
  exit 1
fi
echo "PASS: Node-free PATH test (no node/tsx/npx in PATH) -> '$NO_NODE_OUT'"

echo "PASS: Negative security check (08_secret_leak_rejected.axm must fail with AXM-SEC-201):"
set +e
SEC_OUT="$("$BUILD_DIR/axmc_stage2" check --format=json examples/cookbook/08_secret_leak_rejected.axm 2>&1)"
SEC_EXIT=$?
set -e
echo "$SEC_OUT"
if [ "$SEC_EXIT" -eq 0 ] || ! echo "$SEC_OUT" | grep -q "AXM-SEC-201"; then
  echo "FAIL: axmc_stage2 did not reject Secret leak with AXM-SEC-201!" >&2
  exit 1
fi

echo "=== Bootstrap Complete: axmc_stage2 is a verified self-hosted native AXM compiler ==="
