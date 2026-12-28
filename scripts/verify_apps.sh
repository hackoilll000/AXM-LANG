#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

AXMC="$ROOT_DIR/build/axmc_stage2"
if [ ! -x "$AXMC" ]; then
  echo "Building axmc_stage2..."
  bash "$ROOT_DIR/scripts/bootstrap.sh"
fi

echo "=== Compiling Flagship CLI Apps ==="
"$AXMC" build apps/axmgrep/main.axm --release --out=build/axmgrep
"$AXMC" build apps/axmjq/main.axm --release --out=build/axmjq

TMP_TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/axm-app-test-XXXXXX")"
trap 'rm -rf "$TMP_TEST_DIR"' EXIT

echo "=== Testing axmgrep ==="
cat > "$TMP_TEST_DIR/sample.log" <<'EOF'
INFO Server starting on port 8080
ERROR Database connection failed
DEBUG Loading config from /etc/axm.conf
ERROR Out of memory panic
INFO Shutdown complete
EOF

# Test 1: Pattern matching
./build/axmgrep ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/axm_out.txt"
grep ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/grep_out.txt"
diff -u "$TMP_TEST_DIR/grep_out.txt" "$TMP_TEST_DIR/axm_out.txt"
echo "PASS: axmgrep pattern matching"

# Test 2: Count mode (-c)
./build/axmgrep -c ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/axm_c.txt"
grep -c ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/grep_c.txt"
diff -u "$TMP_TEST_DIR/grep_c.txt" "$TMP_TEST_DIR/axm_c.txt"
echo "PASS: axmgrep count mode (-c)"

# Test 3: No trailing newline file
printf "WARN missing newline 1\nERROR missing newline 2" > "$TMP_TEST_DIR/nonl.log"
./build/axmgrep ERROR "$TMP_TEST_DIR/nonl.log" > "$TMP_TEST_DIR/axm_nonl.txt"
grep ERROR "$TMP_TEST_DIR/nonl.log" > "$TMP_TEST_DIR/grep_nonl.txt"
diff -u "$TMP_TEST_DIR/grep_nonl.txt" "$TMP_TEST_DIR/axm_nonl.txt"
echo "PASS: axmgrep file without trailing newline"

# Test 4: CRLF file
printf "INFO ok\r\nERROR bad crlf 1\r\nERROR bad crlf 2\r\n" > "$TMP_TEST_DIR/crlf.log"
./build/axmgrep ERROR "$TMP_TEST_DIR/crlf.log" > "$TMP_TEST_DIR/axm_crlf.txt"
python3 -c '
with open("'"$TMP_TEST_DIR/crlf.log"'", "rb") as f:
    for line in f.read().decode().splitlines():
        if "ERROR" in line:
            print(line)
' > "$TMP_TEST_DIR/ref_crlf.txt"
diff -u "$TMP_TEST_DIR/ref_crlf.txt" "$TMP_TEST_DIR/axm_crlf.txt"
echo "PASS: axmgrep CRLF line endings"

# Test 5: Empty file
: > "$TMP_TEST_DIR/empty.log"
./build/axmgrep ERROR "$TMP_TEST_DIR/empty.log" > "$TMP_TEST_DIR/axm_empty.txt"
test ! -s "$TMP_TEST_DIR/axm_empty.txt"
./build/axmgrep -c ERROR "$TMP_TEST_DIR/empty.log" > "$TMP_TEST_DIR/axm_empty_c.txt"
test "$(cat "$TMP_TEST_DIR/axm_empty_c.txt")" = "0"
echo "PASS: axmgrep empty file"

# Test 6: Multiple occurrences on same line (-c counts matching lines like grep -c)
printf "ERROR ERROR double\nINFO clean\nERROR single\n" > "$TMP_TEST_DIR/multi.log"
./build/axmgrep -c ERROR "$TMP_TEST_DIR/multi.log" > "$TMP_TEST_DIR/axm_multi_c.txt"
grep -c ERROR "$TMP_TEST_DIR/multi.log" > "$TMP_TEST_DIR/grep_multi_c.txt"
diff -u "$TMP_TEST_DIR/grep_multi_c.txt" "$TMP_TEST_DIR/axm_multi_c.txt"
echo "PASS: axmgrep multiple matches on same line (-c parity)"

# Test 7: Missing file returns non-zero exit code
if ./build/axmgrep ERROR "$TMP_TEST_DIR/does_not_exist.log" >/dev/null 2>&1; then
  echo "FAIL: axmgrep should exit non-zero on missing file" >&2
  exit 1
fi
echo "PASS: axmgrep missing file exit code"

echo "=== Testing axmjq ==="
cat > "$TMP_TEST_DIR/records.jsonl" <<'EOF'
{"id": 1, "role": "admin", "active": true}
{"id":2,"role":"user","active":false}
{"id": 3, "role": "admin", "active": true}
{"id":4,"role":"guest","active":false}
EOF

# Test 8: String matching (spaced + compact JSONL)
./build/axmjq "$TMP_TEST_DIR/records.jsonl" role admin > "$TMP_TEST_DIR/axm_jq_str.txt"
python3 -c '
import json
with open("'"$TMP_TEST_DIR/records.jsonl"'") as f:
    for line in f:
        d = json.loads(line)
        if d.get("role") == "admin":
            print(line.strip())
' > "$TMP_TEST_DIR/ref_jq_str.txt"
diff -u "$TMP_TEST_DIR/ref_jq_str.txt" "$TMP_TEST_DIR/axm_jq_str.txt"
echo "PASS: axmjq string field matching"

# Test 9: Integer & boolean matching (spaced + compact JSONL)
./build/axmjq "$TMP_TEST_DIR/records.jsonl" id 2 > "$TMP_TEST_DIR/axm_jq_int.txt"
python3 -c '
import json
with open("'"$TMP_TEST_DIR/records.jsonl"'") as f:
    for line in f:
        d = json.loads(line)
        if d.get("id") == 2:
            print(line.strip())
' > "$TMP_TEST_DIR/ref_jq_int.txt"
diff -u "$TMP_TEST_DIR/ref_jq_int.txt" "$TMP_TEST_DIR/axm_jq_int.txt"

./build/axmjq "$TMP_TEST_DIR/records.jsonl" active false > "$TMP_TEST_DIR/axm_jq_bool.txt"
python3 -c '
import json
with open("'"$TMP_TEST_DIR/records.jsonl"'") as f:
    for line in f:
        d = json.loads(line)
        if d.get("active") is False:
            print(line.strip())
' > "$TMP_TEST_DIR/ref_jq_bool.txt"
diff -u "$TMP_TEST_DIR/ref_jq_bool.txt" "$TMP_TEST_DIR/axm_jq_bool.txt"
echo "PASS: axmjq numeric and boolean field matching (spaced & compact)"

# Test 10: Non-matching query returns empty output
./build/axmjq "$TMP_TEST_DIR/records.jsonl" role superuser > "$TMP_TEST_DIR/axm_jq_none.txt"
test ! -s "$TMP_TEST_DIR/axm_jq_none.txt"
echo "PASS: axmjq non-matching query"

# Test 11: Empty file + CRLF JSONL + missing file exit code
: > "$TMP_TEST_DIR/empty.jsonl"
./build/axmjq "$TMP_TEST_DIR/empty.jsonl" id 1 > "$TMP_TEST_DIR/axm_jq_empty.txt"
test ! -s "$TMP_TEST_DIR/axm_jq_empty.txt"

printf '{"id": 10, "ok": true}\r\n{"id": 11, "ok": false}' > "$TMP_TEST_DIR/crlf.jsonl"
./build/axmjq "$TMP_TEST_DIR/crlf.jsonl" ok true > "$TMP_TEST_DIR/axm_jq_crlf.txt"
test "$(cat "$TMP_TEST_DIR/axm_jq_crlf.txt")" = '{"id": 10, "ok": true}'

if ./build/axmjq "$TMP_TEST_DIR/does_not_exist.jsonl" id 1 >/dev/null 2>&1; then
  echo "FAIL: axmjq should exit non-zero on missing file" >&2
  exit 1
fi
echo "PASS: axmjq empty, CRLF/no-trailing-newline, and missing file exit code"

echo "ALL APP VERIFICATION TESTS PASSED SUCCESSFULLY."
