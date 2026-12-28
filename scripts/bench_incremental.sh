#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

AXMC="$ROOT_DIR/build/axmc_stage2"
if [ ! -x "$AXMC" ]; then
  echo "Building axmc_stage2 first..."
  bash "$ROOT_DIR/scripts/bootstrap.sh"
fi

TMP_PROJ="$(mktemp -d "${TMPDIR:-/tmp}/axm-bench-inc-XXXXXX")"
TMP_CACHE="$(mktemp -d "${TMPDIR:-/tmp}/axm-bench-cache-XXXXXX")"
trap 'rm -rf "$TMP_PROJ" "$TMP_CACHE"' EXIT

export AXM_CACHE_DIR="$TMP_CACHE"

echo "=== AXM-LANG Incremental & Large-Codebase Benchmark ==="
echo "Generating 50-module multi-file AXM project (~80k lines, 10,000 functions)..."

mkdir -p "$TMP_PROJ/src"
cat > "$TMP_PROJ/axm.toml" <<'EOF'
[package]
name = "large_bench"
version = "1.0.0"
[capabilities]
net = false
fs.read = ["*"]
fs.write = ["*"]
sys.proc = true
EOF

# Generate 50 modules, each with 200 functions
for i in $(seq 1 50); do
  MOD_FILE="$TMP_PROJ/src/mod_${i}.axm"
  echo "/// Module $i" > "$MOD_FILE"
  for f in $(seq 1 200); do
    cat >> "$MOD_FILE" <<EOF
pub fn compute_${i}_${f}(x: i64) -> i64 {
  require x >= 0
  let mut acc: i64 = x
  for k in 0..10 {
    acc = acc + k * ${i}
  }
  return acc
}
EOF
  done
done

# Generate src/main.axm that genuinely imports and calls ALL 50 modules
MAIN_FILE="$TMP_PROJ/src/main.axm"
{
  for i in $(seq 1 50); do
    echo "import \"mod_${i}\""
  done
  echo ""
  echo "pub fn main() -> i32 {"
  echo "  let mut total: i64 = 0"
  for i in $(seq 1 50); do
    echo "  total = total + compute_${i}_1(${i})"
  done
  echo "  io.print(\"total={total}\")"
  echo "  return 0"
  echo "}"
  echo ""
  echo "test \"main_sums_modules\" {"
  echo "  assert_eq(compute_1_1(0), 45)"
  echo "  assert_eq(compute_2_1(1), 91)"
  echo "}"
} > "$MAIN_FILE"

EXPECTED_TOTAL=$(python3 -c 'print(sum(i + 45*i for i in range(1, 51)))')
LINES_TOTAL=$(wc -l "$TMP_PROJ/src/"*.axm | tail -n 1 | awk '{print $1}')
echo "Project generated at $TMP_PROJ (${LINES_TOTAL} lines across 51 files, all 50 modules imported & called)."

measure_ms() {
  python3 -c '
import subprocess, sys, time
t0 = time.perf_counter()
res = subprocess.run(sys.argv[1:], capture_output=True, text=True)
dt = int((time.perf_counter() - t0) * 1000)
if res.returncode != 0:
    sys.stderr.write(res.stdout + res.stderr)
    sys.exit(res.returncode)
out = " | ".join(res.stdout.strip().splitlines())
print(f"{dt}\t{out}")
' "$@"
}

# (a) Cold check (fresh AXM_CACHE_DIR)
COLD_RES="$(measure_ms "$AXMC" check "$MAIN_FILE" --incremental)"
cold_ms="$(echo "$COLD_RES" | cut -f1)"
echo "(a) Cold check       : ${cold_ms}ms | $(echo "$COLD_RES" | cut -f2-)"

# (b) Warm no-op check
WARM_RES="$(measure_ms "$AXMC" check "$MAIN_FILE" --incremental)"
warm_ms="$(echo "$WARM_RES" | cut -f1)"
echo "(b) Warm no-op check : ${warm_ms}ms | $(echo "$WARM_RES" | cut -f2-)"

# (c) Warm 1-line body-only edit in mod_1.axm
python3 -c '
p = "'"$TMP_PROJ/src/mod_1.axm"'"
s = open(p).read()
s2 = s.replace("let mut acc: i64 = x", "let mut acc: i64 = x + 0", 1)
assert s2 != s
open(p, "w").write(s2)
'
BODY_RES="$(measure_ms "$AXMC" check "$MAIN_FILE" --incremental)"
body_ms="$(echo "$BODY_RES" | cut -f1)"
echo "(c) Warm 1-line body : ${body_ms}ms | $(echo "$BODY_RES" | cut -f2-)"

# (d) Warm signature-change edit in mod_1.axm (adds new pub fn)
echo "pub fn extra_patch() -> i64 { return 42 }" >> "$TMP_PROJ/src/mod_1.axm"
SIG_RES="$(measure_ms "$AXMC" check "$MAIN_FILE" --incremental)"
sig_ms="$(echo "$SIG_RES" | cut -f1)"
echo "(d) Warm pub fn add  : ${sig_ms}ms | $(echo "$SIG_RES" | cut -f2-)"

# (e) axmc test --changed (cold then warm)
TEST_COLD_RES="$(measure_ms "$AXMC" test "$MAIN_FILE" --changed)"
test_cold_ms="$(echo "$TEST_COLD_RES" | cut -f1)"
echo "(e1) Test --changed (cold): ${test_cold_ms}ms"

TEST_WARM_RES="$(measure_ms "$AXMC" test "$MAIN_FILE" --changed)"
test_warm_ms="$(echo "$TEST_WARM_RES" | cut -f1)"
echo "(e2) Test --changed (warm): ${test_warm_ms}ms | $(echo "$TEST_WARM_RES" | cut -f2-)"

# (f) Release build & verify runtime output parity
BUILD_RES="$(measure_ms "$AXMC" build "$MAIN_FILE" --release --out="$TMP_PROJ/large_bin")"
build_ms="$(echo "$BUILD_RES" | cut -f1)"
BIN_OUT="$("$TMP_PROJ/large_bin")"
if [ "$BIN_OUT" != "total=${EXPECTED_TOTAL}" ]; then
  echo "FAIL: Built binary printed '$BIN_OUT', expected 'total=${EXPECTED_TOTAL}'" >&2
  exit 1
fi
echo "(f) Release build    : ${build_ms}ms | runtime check: $BIN_OUT (PASS)"

echo "INCREMENTAL_BENCH_RESULTS: lines=${LINES_TOTAL} cold_check=${cold_ms}ms warm_noop=${warm_ms}ms warm_body_edit=${body_ms}ms warm_sig_edit=${sig_ms}ms test_changed_cold=${test_cold_ms}ms test_changed_warm=${test_warm_ms}ms build=${build_ms}ms"
