#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

AXMC="$ROOT_DIR/build/axmc_stage2"
if [ ! -x "$AXMC" ]; then
  echo "INFO: build/axmc_stage2 not found; running scripts/bootstrap.sh first..."
  bash "$ROOT_DIR/scripts/bootstrap.sh"
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/axm-sec-verify-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "=== AXM-LANG v9.1 Automated Security & Cryptography Proof ==="

# ----------------------------------------------------------------------------
# 1. Negative Secret<T> Taint Check (AXM-SEC-201) on Self-Hosted + Stage-0
# ----------------------------------------------------------------------------
echo "[1/4] Verifying compile-time Secret<T> leak rejection (AXM-SEC-201)..."
set +e
OUT_SH="$("$AXMC" check examples/cookbook/08_secret_leak_rejected.axm 2>&1)"
EC_SH=$?
OUT_S0="$(npx tsx bootstrap/stage0-ts/cli/axm.ts check examples/cookbook/08_secret_leak_rejected.axm 2>&1)"
EC_S0=$?
set -e

if [ "$EC_SH" -eq 0 ] || ! echo "$OUT_SH" | grep -q "ERROR\[AXM-SEC-201\]"; then
  echo "FAIL: Self-hosted axmc did not reject 08_secret_leak_rejected.axm with ERROR[AXM-SEC-201]!" >&2
  echo "$OUT_SH" >&2
  exit 1
fi
if [ "$EC_S0" -eq 0 ] || ! echo "$OUT_S0" | grep -q "ERROR\[AXM-SEC-201\]"; then
  echo "FAIL: Stage-0 TS compiler did not reject 08_secret_leak_rejected.axm with ERROR[AXM-SEC-201]!" >&2
  echo "$OUT_S0" >&2
  exit 1
fi
echo "PASS: Self-hosted: $OUT_SH"
echo "PASS: Stage-0 TS : $(echo "$OUT_S0" | grep 'AXM-SEC-201' | head -n 1)"

# ----------------------------------------------------------------------------
# 2. Assembly Proof: -O3 -march=native retains literal zero-store wipe loop
# ----------------------------------------------------------------------------
echo "[2/4] Verifying -O3 -march=native assembly retains Secret<T> zeroing..."
"$AXMC" build examples/cookbook/07_secret_hash_and_wipe.axm \
  --emit-c="$TMP_DIR/sec07.c" --out="$TMP_DIR/sec07_raw" >/dev/null
gcc -O3 -march=native -std=c11 -Wall -Wextra "$TMP_DIR/sec07.c" -o "$TMP_DIR/sec07"

RUN07="$("$TMP_DIR/sec07")"
if [ "$RUN07" != "verified=true" ]; then
  echo "FAIL: 07_secret_hash_and_wipe produced unexpected output: $RUN07" >&2
  exit 1
fi

ASM_FUNC="$(objdump -d "$TMP_DIR/sec07" | awk '/<axm_seal_secret>:/,/^$/')"
if [ -z "$ASM_FUNC" ]; then
  echo "FAIL: Could not find <axm_seal_secret> symbol in objdump output." >&2
  exit 1
fi

ZERO_LINES="$(echo "$ASM_FUNC" | grep -E 'mov[blq]\s+\$0x0,\(%|stos[bwdq]|vmovdqa.*0x0' || true)"
if [ -z "$ZERO_LINES" ]; then
  echo "FAIL: No literal zero-store instruction found in <axm_seal_secret> under -O3!" >&2
  echo "$ASM_FUNC" | tail -n 30 >&2
  exit 1
fi

# Verify zero-store appears AFTER the SHA-256 hash/strlen sequence
LAST_CALL_LINE="$(echo "$ASM_FUNC" | grep -n 'call.*strlen@plt' | tail -n 1 | cut -d: -f1 || true)"
FIRST_ZERO_AFTER="$(echo "$ASM_FUNC" | awk -v min="${LAST_CALL_LINE:-0}" 'NR > min && /mov[blq][ \t]+\$0x0,\(%|stos[bwdq]/ { print; exit }')"
if [ -z "$FIRST_ZERO_AFTER" ]; then
  echo "FAIL: Zero-store instruction did not appear after strlen@plt inside <axm_seal_secret>!" >&2
  echo "$ASM_FUNC" | tail -n 30 >&2
  exit 1
fi
echo "PASS: 07_secret_hash_and_wipe runtime='$RUN07', -O3 zero-store verified:"
echo "      $FIRST_ZERO_AFTER"

# ----------------------------------------------------------------------------
# 3. Extract Real Emitted Crypto Runtime from Self-Hosted axmc & Run Vectors
# ----------------------------------------------------------------------------
echo "[3/4] Testing self-hosted axmc emitted SHA-256, ct_eq & RFC 8439 ChaCha20-Poly1305 AEAD..."
cat > "$TMP_DIR/probe_crypto.axm" <<'EOF'
pub fn main() -> i32 uses crypto {
  let d = sha256("abc")
  let e = encrypt("hello", "k")
  let p = decrypt(e, "k")
  let ok = ct_eq(p, "hello")
  io.print("{ok}:{d}")
  return 0
}
EOF

"$AXMC" build "$TMP_DIR/probe_crypto.axm" --emit-c="$TMP_DIR/probe_sh.c" --out="$TMP_DIR/probe_sh_bin" >/dev/null
# Strip generated forward declarations & main, keep ONLY the emitted C11 runtime shims
awk '{ idx = index($0, "static int32_t axm_main(void);"); if (idx > 0) { if (idx > 1) print substr($0, 1, idx - 1); exit } print }' "$TMP_DIR/probe_sh.c" > "$TMP_DIR/runtime_sh.h"

cat > "$TMP_DIR/crypto_vectors.c" <<'EOF'
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "runtime_sh.h"

static void from_hex(const char *hex, uint8_t *out, size_t n) {
    for (size_t i = 0; i < n; i++) {
        unsigned int v = 0;
        if (sscanf(hex + i * 2, "%2x", &v) != 1) { fprintf(stderr, "bad hex\n"); exit(2); }
        out[i] = (uint8_t)v;
    }
}

int main(void) {
    /* 1. NIST FIPS 180-4 SHA-256 vectors (also proves no static-buffer aliasing!) */
    const char *h_empty = axm_sha256_hex("");
    const char *h_abc   = axm_sha256_hex("abc");
    assert(strcmp(h_empty, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") == 0);
    assert(strcmp(h_abc,   "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") == 0);
    assert(axm_ct_eq(h_empty, h_abc) == 0);
    assert(axm_ct_eq(axm_sha256_hex("foo"), axm_sha256_hex("bar")) == 0);
    assert(axm_ct_eq(axm_sha256_hex("foo"), axm_sha256_hex("foo")) == 1);
    printf("PASS: NIST FIPS 180-4 SHA-256 (\"\" and \"abc\", zero buffer aliasing)\n");

    /* 2. Constant-time compare (axm_ct_eq) */
    assert(axm_ct_eq("axm-token-123", "axm-token-123") == 1);
    assert(axm_ct_eq("axm-token-123", "axm-token-124") == 0);
    assert(axm_ct_eq("axm-token", "axm-token-123") == 0);
    printf("PASS: Constant-time axm_ct_eq\n");

    /* 3. Official RFC 8439 Section 2.8.2 ChaCha20-Poly1305 AEAD Test Vector */
    uint8_t key[32], nonce[12], aad[12], exp_ct[114], exp_tag[16];
    from_hex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f", key, 32);
    from_hex("070000004041424344454647", nonce, 12);
    from_hex("50515253c0c1c2c3c4c5c6c7", aad, 12);
    const char *sunscreen =
        "Ladies and Gentlemen of the class of '99: If I could offer you "
        "only one tip for the future, sunscreen would be it.";
    from_hex(
        "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d6"
        "3dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b36"
        "92ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc"
        "3ff4def08e4b7a9de576d26586cec64b6116",
        exp_ct, 114
    );
    from_hex("1ae10b594f09e26a7e902ecbd0600691", exp_tag, 16);

    uint8_t ct[114], tag[16], pt[114];
    axm_chacha20_poly1305_seal(ct, tag, (const uint8_t *)sunscreen, 114, aad, 12, key, nonce);
    assert(memcmp(ct, exp_ct, 114) == 0);
    assert(memcmp(tag, exp_tag, 16) == 0);

    int ok = axm_chacha20_poly1305_open(pt, ct, 114, tag, aad, 12, key, nonce);
    assert(ok == 0);
    assert(memcmp(pt, sunscreen, 114) == 0);

    /* Tamper tests: tag flip, ct flip, aad flip, wrong key */
    uint8_t bad_tag[16]; memcpy(bad_tag, tag, 16); bad_tag[0] ^= 0x01;
    memset(pt, 0xAA, sizeof(pt));
    assert(axm_chacha20_poly1305_open(pt, ct, 114, bad_tag, aad, 12, key, nonce) == -1);
    for (size_t i = 0; i < sizeof(pt); i++) assert(pt[i] == 0);

    uint8_t bad_ct[114]; memcpy(bad_ct, ct, 114); bad_ct[17] ^= 0x80;
    assert(axm_chacha20_poly1305_open(pt, bad_ct, 114, tag, aad, 12, key, nonce) == -1);

    uint8_t bad_aad[12]; memcpy(bad_aad, aad, 12); bad_aad[3] ^= 0x02;
    assert(axm_chacha20_poly1305_open(pt, ct, 114, tag, bad_aad, 12, key, nonce) == -1);

    uint8_t bad_key[32]; memcpy(bad_key, key, 32); bad_key[31] ^= 0x01;
    assert(axm_chacha20_poly1305_open(pt, ct, 114, tag, aad, 12, bad_key, nonce) == -1);
    printf("PASS: RFC 8439 Section 2.8.2 ChaCha20-Poly1305 AEAD vector + tamper wipe\n");

    /* 4. High-level axm_encrypt / axm_decrypt with CSPRNG 96-bit nonces */
    const char *msg = "zero-trust payload with authenticated tag";
    const char *s1 = axm_encrypt(msg, "master-key-v1");
    const char *s2 = axm_encrypt(msg, "master-key-v1");
    assert(strncmp(s1, "CHACHA20-POLY1305:", 18) == 0);
    assert(strcmp(s1, s2) != 0); /* Distinct CSPRNG nonces */
    const char *p1 = axm_decrypt(s1, "master-key-v1");
    const char *p2 = axm_decrypt(s2, "master-key-v1");
    const char *pw = axm_decrypt(s1, "wrong-key-v1");
    assert(strcmp(p1, msg) == 0);
    assert(strcmp(p2, msg) == 0);
    assert(strcmp(pw, "") == 0);
    char *tampered = (char *)malloc(strlen(s1) + 1);
    strcpy(tampered, s1);
    size_t slen = strlen(tampered);
    tampered[slen - 1] = (tampered[slen - 1] == '0') ? '1' : '0';
    assert(strcmp(axm_decrypt(tampered, "master-key-v1"), "") == 0);
    free(tampered);
    printf("PASS: axm_encrypt/axm_decrypt CSPRNG nonce uniqueness, roundtrip & tamper rejection\n");
    return 0;
}
EOF

gcc -O2 -std=c11 -Wall -Wextra -I"$TMP_DIR" "$TMP_DIR/crypto_vectors.c" -o "$TMP_DIR/crypto_vectors"
"$TMP_DIR/crypto_vectors"

# ----------------------------------------------------------------------------
# 4. Cross-check Stage-0 TypeScript emitted crypto runtime passes identical vectors
# ----------------------------------------------------------------------------
echo "[4/4] Cross-checking Stage-0 TS emitted C11 crypto runtime..."
npx tsx -e "
import fs from 'node:fs';
import { compileAxm } from './bootstrap/stage0-ts/axm/compiler';
import { DEFAULT_AXM_TOML } from './bootstrap/stage0-ts/axm/manifest';
const src = \`pub fn main() -> i32 uses crypto {
  let d = sha256(\"abc\")
  let e = encrypt(\"hello\", \"k\")
  let p = decrypt(e, \"k\")
  let ok = ct_eq(p, \"hello\")
  io.print(\"{ok}:{d}\")
  return 0
}\`;
const res = compileAxm(src, DEFAULT_AXM_TOML, 'probe_s0.axm');
if (!res.success) { console.error(res.diagnostics); process.exit(1); }
const marker = res.c11.indexOf('static int32_t axm_main(void);');
const rt = marker >= 0 ? res.c11.slice(0, marker) : res.c11;
fs.writeFileSync('$TMP_DIR/runtime_sh.h', rt, 'utf8');
"
gcc -O2 -std=c11 -Wall -Wextra -I"$TMP_DIR" "$TMP_DIR/crypto_vectors.c" -o "$TMP_DIR/crypto_vectors_s0"
"$TMP_DIR/crypto_vectors_s0" >/dev/null
echo "PASS: Stage-0 TS emitted crypto runtime matches RFC 8439 + FIPS 180-4 + ct_eq."

echo "=== ALL SECURITY & CRYPTOGRAPHY PROOFS PASSED ==="
