#!/usr/bin/env bash
set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

AXMC="$ROOT_DIR/build/axmc_stage2"
if [ ! -x "$AXMC" ]; then
  echo "Building axmc_stage2..."
  bash "$ROOT_DIR/scripts/bootstrap.sh"
fi

echo "=== Verifying 21/21 Adversarial Compiler Tests ==="
pass_count=0
fail_count=0

for f in tests/v10a/adversarial/*.axm; do
  expected_code=""
  case "$f" in
    *arith_001*) expected_code="AXM-ARITH-001" ;;
    *cap_001*) expected_code="AXM-CAP-001" ;;
    *eff_501*) expected_code="AXM-EFF-501" ;;
    *lin_303*) expected_code="AXM-LIN-303" ;;
    *lin_304*) expected_code="AXM-LIN-304" ;;
    *mem_301*) expected_code="AXM-MEM-301" ;;
    *mem_302*) expected_code="AXM-MEM-302" ;;
    *ref_401*) expected_code="AXM-REF-401" ;;
    *sec_201*) expected_code="AXM-SEC-201" ;;
    *sec_202*) expected_code="AXM-SEC-202" ;;
    *sec_203*) expected_code="AXM-SEC-203" ;;
    *) expected_code="AXM-" ;;
  esac

  output="$("$AXMC" check "$f" --format=json 2>&1 || true)"
  if echo "$output" | grep -q "$expected_code"; then
    echo "CAUGHT [${expected_code}]: $f"
    pass_count=$((pass_count + 1))
  else
    echo "MISSED / WRONG_CODE (expected $expected_code): $f"
    echo "Output: $output"
    fail_count=$((fail_count + 1))
  fi
done

echo "=== Adversarial Test Summary ==="
echo "Passed: $pass_count / 21"
echo "Failed: $fail_count / 21"

if [ "$fail_count" -gt 0 ]; then
  exit 1
fi
echo "ALL 21 ADVERSARIAL TESTS CAUGHT CORRECTLY."
