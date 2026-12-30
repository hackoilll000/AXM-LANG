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
strip build/axmgrep build/axmjq 2>/dev/null || true

GREP_SZ=$(stat -c%s build/axmgrep)
JQ_SZ=$(stat -c%s build/axmjq)
echo "Stripped binary sizes: axmgrep=${GREP_SZ}B ($(awk "BEGIN{printf \"%.1f\", $GREP_SZ/1024}") KB), axmjq=${JQ_SZ}B ($(awk "BEGIN{printf \"%.1f\", $JQ_SZ/1024}") KB)"

if command -v ldd >/dev/null 2>&1; then
  for b in build/axmgrep build/axmjq; do
    LDD_OUT="$(ldd "$b")"
    if echo "$LDD_OUT" | grep -qiE "node|v8|libuv|llvm|tsx"; then
      echo "FAIL: $b links unexpected runtime!" >&2
      echo "$LDD_OUT" >&2
      exit 1
    fi
  done
  echo "PASS: axmgrep and axmjq link only system libc."
fi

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

# Test 2: Count mode (-c) and line numbers (-n)
./build/axmgrep -c ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/axm_c.txt"
grep -c ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/grep_c.txt"
diff -u "$TMP_TEST_DIR/grep_c.txt" "$TMP_TEST_DIR/axm_c.txt"

./build/axmgrep -n ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/axm_n.txt"
grep -n ERROR "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/grep_n.txt"
diff -u "$TMP_TEST_DIR/grep_n.txt" "$TMP_TEST_DIR/axm_n.txt"
echo "PASS: axmgrep count mode (-c) and line numbers (-n)"

# Test 3: Flag edge cases (-- for leading dash pattern, unknown flag rejected)
printf "normal\n-flag match\n" > "$TMP_TEST_DIR/dash.log"
./build/axmgrep -- -flag "$TMP_TEST_DIR/dash.log" > "$TMP_TEST_DIR/axm_dash.txt"
test "$(cat "$TMP_TEST_DIR/axm_dash.txt")" = "-flag match"
set +e
./build/axmgrep -z ERROR "$TMP_TEST_DIR/sample.log" >/dev/null 2>&1
UNK_RC=$?
set -e
test "$UNK_RC" -eq 2
echo "PASS: axmgrep flag edge cases (-- and unknown flag exit 2)"

# Test 4: No trailing newline & CRLF
printf "WARN missing newline 1\nERROR missing newline 2" > "$TMP_TEST_DIR/nonl.log"
./build/axmgrep ERROR "$TMP_TEST_DIR/nonl.log" > "$TMP_TEST_DIR/axm_nonl.txt"
grep ERROR "$TMP_TEST_DIR/nonl.log" > "$TMP_TEST_DIR/grep_nonl.txt"
diff -u "$TMP_TEST_DIR/grep_nonl.txt" "$TMP_TEST_DIR/axm_nonl.txt"

printf "INFO ok\r\nERROR bad crlf 1\r\nERROR bad crlf 2\r\n" > "$TMP_TEST_DIR/crlf.log"
./build/axmgrep ERROR "$TMP_TEST_DIR/crlf.log" > "$TMP_TEST_DIR/axm_crlf.txt"
python3 -c '
with open("'"$TMP_TEST_DIR/crlf.log"'", "rb") as f:
    for line in f.read().decode().splitlines():
        if "ERROR" in line:
            print(line)
' > "$TMP_TEST_DIR/ref_crlf.txt"
diff -u "$TMP_TEST_DIR/ref_crlf.txt" "$TMP_TEST_DIR/axm_crlf.txt"
echo "PASS: axmgrep CRLF and missing trailing newline"

# Test 5: Empty file & no-match return exit code 1 (POSIX grep parity)
: > "$TMP_TEST_DIR/empty.log"
set +e
./build/axmgrep ERROR "$TMP_TEST_DIR/empty.log" > "$TMP_TEST_DIR/axm_empty.txt"
EMPTY_RC=$?
./build/axmgrep -c ERROR "$TMP_TEST_DIR/empty.log" > "$TMP_TEST_DIR/axm_empty_c.txt"
EMPTY_C_RC=$?
./build/axmgrep NO_SUCH_TOKEN "$TMP_TEST_DIR/sample.log" > "$TMP_TEST_DIR/axm_nomatch.txt"
NOMATCH_RC=$?
set -e
test "$EMPTY_RC" -eq 1 && test ! -s "$TMP_TEST_DIR/axm_empty.txt"
test "$EMPTY_C_RC" -eq 1 && test "$(cat "$TMP_TEST_DIR/axm_empty_c.txt")" = "0"
test "$NOMATCH_RC" -eq 1 && test ! -s "$TMP_TEST_DIR/axm_nomatch.txt"
echo "PASS: axmgrep empty file and no-match exit 1 (POSIX parity)"

# Test 6: Large file (50,000 lines) counting parity
python3 -c '
with open("'"$TMP_TEST_DIR/big.log"'", "w") as f:
    for i in range(50000):
        lvl = "ERROR" if i % 10 == 0 else "INFO"
        f.write(f"{lvl} req={i} payload=abcdef0123456789\n")
'
./build/axmgrep -c ERROR "$TMP_TEST_DIR/big.log" > "$TMP_TEST_DIR/axm_big_c.txt"
grep -c ERROR "$TMP_TEST_DIR/big.log" > "$TMP_TEST_DIR/grep_big_c.txt"
diff -u "$TMP_TEST_DIR/grep_big_c.txt" "$TMP_TEST_DIR/axm_big_c.txt"
echo "PASS: axmgrep 50,000-line file count ($(cat "$TMP_TEST_DIR/axm_big_c.txt") matches)"

# Test 7: Missing file returns exit 2
set +e
./build/axmgrep ERROR "$TMP_TEST_DIR/does_not_exist.log" >/dev/null 2>&1
MISS_RC=$?
set -e
test "$MISS_RC" -eq 2
echo "PASS: axmgrep missing file exit code (2)"

echo "=== Testing axmjq ==="
cat > "$TMP_TEST_DIR/records.jsonl" <<'EOF'
{"id": 1, "role": "admin", "active": true, "user": {"name": "alice", "tier": 3}, "items": ["x", "y"]}
{"id":2,"role":"user","active":false,"user":{"name":"bob","tier":1},"items":["z"]}
{"id": 3, "role": "admin", "active": true, "user": {"name": "carol", "tier": 2}, "users": [{"name": "u0"}, {"name": "target"}]}
{"id":4,"role":"guest","active":false,"meta":null}
EOF

# Test 8: String, integer, boolean, null matching (spaced + compact)
./build/axmjq "$TMP_TEST_DIR/records.jsonl" role admin > "$TMP_TEST_DIR/axm_jq_str.txt"
test "$(wc -l < "$TMP_TEST_DIR/axm_jq_str.txt")" -eq 2

./build/axmjq "$TMP_TEST_DIR/records.jsonl" id 2 > "$TMP_TEST_DIR/axm_jq_int.txt"
grep -F '"id":2' "$TMP_TEST_DIR/records.jsonl" > "$TMP_TEST_DIR/ref_jq_int.txt"
diff -u "$TMP_TEST_DIR/ref_jq_int.txt" "$TMP_TEST_DIR/axm_jq_int.txt"

./build/axmjq "$TMP_TEST_DIR/records.jsonl" active false > "$TMP_TEST_DIR/axm_jq_bool.txt"
test "$(wc -l < "$TMP_TEST_DIR/axm_jq_bool.txt")" -eq 2

./build/axmjq "$TMP_TEST_DIR/records.jsonl" meta null > "$TMP_TEST_DIR/axm_jq_null.txt"
grep -F '"meta":null' "$TMP_TEST_DIR/records.jsonl" > "$TMP_TEST_DIR/ref_jq_null.txt"
diff -u "$TMP_TEST_DIR/ref_jq_null.txt" "$TMP_TEST_DIR/axm_jq_null.txt"
echo "PASS: axmjq string/int/bool/null matching (spaced & compact)"

# Test 9: Nested object path & array index extraction
./build/axmjq "$TMP_TEST_DIR/records.jsonl" user.name alice > "$TMP_TEST_DIR/axm_jq_nested.txt"
grep -F '"alice"' "$TMP_TEST_DIR/records.jsonl" > "$TMP_TEST_DIR/ref_jq_nested.txt"
diff -u "$TMP_TEST_DIR/ref_jq_nested.txt" "$TMP_TEST_DIR/axm_jq_nested.txt"

./build/axmjq "$TMP_TEST_DIR/records.jsonl" items[1] y > "$TMP_TEST_DIR/axm_jq_arr.txt"
grep -F '"alice"' "$TMP_TEST_DIR/records.jsonl" > "$TMP_TEST_DIR/ref_jq_arr.txt"
diff -u "$TMP_TEST_DIR/ref_jq_arr.txt" "$TMP_TEST_DIR/axm_jq_arr.txt"

./build/axmjq "$TMP_TEST_DIR/records.jsonl" users[1].name target > "$TMP_TEST_DIR/axm_jq_arr_obj.txt"
grep -F '"target"' "$TMP_TEST_DIR/records.jsonl" > "$TMP_TEST_DIR/ref_jq_arr_obj.txt"
diff -u "$TMP_TEST_DIR/ref_jq_arr_obj.txt" "$TMP_TEST_DIR/axm_jq_arr_obj.txt"
echo "PASS: axmjq nested fields (user.name) and arrays (items[1], users[1].name)"

# Test 10: Malformed JSON error handling (clean stderr error, exit 2, no crash)
printf '{"id": 1}\n{bad json\n{"id": 2}\n' > "$TMP_TEST_DIR/bad.jsonl"
set +e
./build/axmjq "$TMP_TEST_DIR/bad.jsonl" id 2 > "$TMP_TEST_DIR/bad_out.txt" 2> "$TMP_TEST_DIR/bad_err.txt"
BAD_RC=$?
set -e
test "$BAD_RC" -eq 2
grep -qi "malformed JSON on line 2" "$TMP_TEST_DIR/bad_err.txt"
test "$(cat "$TMP_TEST_DIR/bad_out.txt")" = '{"id": 2}'
echo "PASS: axmjq malformed JSON error handling (exit 2, clean stderr, no crash)"

# Test 11: Non-matching query, empty file, CRLF, missing file
./build/axmjq "$TMP_TEST_DIR/records.jsonl" role superuser > "$TMP_TEST_DIR/axm_jq_none.txt"
test ! -s "$TMP_TEST_DIR/axm_jq_none.txt"
: > "$TMP_TEST_DIR/empty.jsonl"
./build/axmjq "$TMP_TEST_DIR/empty.jsonl" id 1 > "$TMP_TEST_DIR/axm_jq_empty.txt"
test ! -s "$TMP_TEST_DIR/axm_jq_empty.txt"
printf '{"id": 10, "ok": true}\r\n{"id": 11, "ok": false}' > "$TMP_TEST_DIR/crlf.jsonl"
./build/axmjq "$TMP_TEST_DIR/crlf.jsonl" ok true > "$TMP_TEST_DIR/axm_jq_crlf.txt"
test "$(cat "$TMP_TEST_DIR/axm_jq_crlf.txt")" = '{"id": 10, "ok": true}'
set +e
./build/axmjq "$TMP_TEST_DIR/does_not_exist.jsonl" id 1 >/dev/null 2>&1
JQ_MISS_RC=$?
set -e
test "$JQ_MISS_RC" -eq 2
echo "PASS: axmjq non-matching, empty, CRLF/no-newline, and missing file exit 2"

# Test 12: axmjq -c count mode and standard JSON array ([...]) support
./build/axmjq -c "$TMP_TEST_DIR/records.jsonl" role admin > "$TMP_TEST_DIR/axm_jq_c.txt"
test "$(cat "$TMP_TEST_DIR/axm_jq_c.txt")" = "2"
./build/axmjq -c "$TMP_TEST_DIR/empty.jsonl" role admin > "$TMP_TEST_DIR/axm_jq_empty_c.txt"
test "$(cat "$TMP_TEST_DIR/axm_jq_empty_c.txt")" = "0"

cat > "$TMP_TEST_DIR/records.json" <<'EOF'
[
  {"id": 1, "role": "admin", "active": true},
  {"id": 2, "role": "user", "active": false},
  {"id": 3, "role": "admin", "active": true}
]
EOF
./build/axmjq -c "$TMP_TEST_DIR/records.json" role admin > "$TMP_TEST_DIR/axm_arr_c.txt"
test "$(cat "$TMP_TEST_DIR/axm_arr_c.txt")" = "2"
./build/axmjq "$TMP_TEST_DIR/records.json" role admin > "$TMP_TEST_DIR/axm_arr_out.txt"
test "$(wc -l < "$TMP_TEST_DIR/axm_arr_out.txt")" -eq 2
printf "  []  \n" > "$TMP_TEST_DIR/empty_arr.json"
./build/axmjq -c "$TMP_TEST_DIR/empty_arr.json" role admin > "$TMP_TEST_DIR/axm_empty_arr_c.txt"
test "$(cat "$TMP_TEST_DIR/axm_empty_arr_c.txt")" = "0"

printf '[\n  {"id": 1},\n  {bad json}\n]\n' > "$TMP_TEST_DIR/bad_arr.json"
set +e
./build/axmjq "$TMP_TEST_DIR/bad_arr.json" id 1 >/dev/null 2>"$TMP_TEST_DIR/bad_arr_err.txt"
BAD_ARR_RC=$?
set -e
test "$BAD_ARR_RC" -eq 2
grep -qi "malformed JSON on line 3" "$TMP_TEST_DIR/bad_arr_err.txt"

# Test 13: axmgrep multiple matches on same line counted once + empty pattern
printf "ERROR one ERROR two\nINFO ok\n" > "$TMP_TEST_DIR/multi.log"
./build/axmgrep -c ERROR "$TMP_TEST_DIR/multi.log" > "$TMP_TEST_DIR/axm_multi_c.txt"
test "$(cat "$TMP_TEST_DIR/axm_multi_c.txt")" = "1"
./build/axmgrep -c "" "$TMP_TEST_DIR/multi.log" > "$TMP_TEST_DIR/axm_emptypat_c.txt"
test "$(cat "$TMP_TEST_DIR/axm_emptypat_c.txt")" = "2"
echo "PASS: axmjq (-c & JSON arrays) and axmgrep (multi-match/empty pattern)"

echo "ALL APP VERIFICATION TESTS PASSED SUCCESSFULLY."
