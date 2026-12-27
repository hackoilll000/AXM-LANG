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
trap 'rm -rf "$TMP_PROJ"' EXIT

echo "=== AXM-LANG Incremental & Large-Codebase Benchmark ==="
echo "Generating 100,000-line multi-file AXM project..."

mkdir -p "$TMP_PROJ/src"
cat > "$TMP_PROJ/axm.toml" <<'EOF'
[package]
name = "large_bench"
version = "1.0.0"
[capabilities]
net = false
fs.read = ["*"]
sys.proc = true
EOF

# Generate 50 modules, each with ~2,000 lines (200 functions)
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

MAIN_FILE="$TMP_PROJ/src/main.axm"
cat > "$MAIN_FILE" <<'EOF'
pub fn main() -> i32 {
  io.print("Large project initialized successfully.")
  return 0
}
EOF

echo "Project generated at $TMP_PROJ (~100k lines across 51 files)."

# Measure (a) Cold check
echo "Measuring (a) Cold check..."
t0=$(python3 -c 'import time; print(int(time.time() * 1000))')
"$AXMC" check "$MAIN_FILE" --incremental >/dev/null
t1=$(python3 -c 'import time; print(int(time.time() * 1000))')
cold_ms=$((t1 - t0))
echo "Cold check: ${cold_ms}ms"

# Measure (b) Incremental check (1-line edit)
echo "Modifying 1 line in mod_1.axm..."
echo "pub fn extra_patch() -> i64 { return 42 }" >> "$TMP_PROJ/src/mod_1.axm"

t0=$(python3 -c 'import time; print(int(time.time() * 1000))')
"$AXMC" check "$MAIN_FILE" --incremental >/dev/null
t1=$(python3 -c 'import time; print(int(time.time() * 1000))')
inc_ms=$((t1 - t0))
echo "Incremental check (1-line edit): ${inc_ms}ms"

# Measure (c) Test --changed
t0=$(python3 -c 'import time; print(int(time.time() * 1000))')
"$AXMC" test "$MAIN_FILE" --changed >/dev/null 2>&1 || true
t1=$(python3 -c 'import time; print(int(time.time() * 1000))')
test_ms=$((t1 - t0))
echo "Test --changed: ${test_ms}ms"

# Measure (d) Build
t0=$(python3 -c 'import time; print(int(time.time() * 1000))')
"$AXMC" build "$MAIN_FILE" --release --out="$TMP_PROJ/large_bin" >/dev/null
t1=$(python3 -c 'import time; print(int(time.time() * 1000))')
build_ms=$((t1 - t0))
echo "Release build: ${build_ms}ms"

echo "INCREMENTAL_BENCH_RESULTS: cold_check=${cold_ms}ms inc_check=${inc_ms}ms test_changed=${test_ms}ms build=${build_ms}ms"
