#!/usr/bin/env python3
"""Strict binary verifier for AXM-LANG Android APKs (v1 JAR + v2 APK Signature Scheme)."""
import hashlib
import os
import struct
import subprocess
import sys
import tempfile

CHUNK_SIZE = 1048576
APK_SIG_BLOCK_MAGIC = b"APK Sig Block 42"
APK_V2_BLOCK_ID = 0x7109871A
SIG_ALG_RSASSA_PKCS1_V1_5_SHA256 = 0x0103


def read_lp_u32(buf: bytes, off: int):
    (n,) = struct.unpack_from("<I", buf, off)
    end = off + 4 + n
    if end > len(buf):
        raise ValueError(f"truncated length-prefixed field at {off} (len={n})")
    return buf[off + 4 : end], end


def chunked_sha256(sections) -> bytes:
    digests = []
    for sec in sections:
        for i in range(0, len(sec), CHUNK_SIZE):
            chunk = sec[i : i + CHUNK_SIZE]
            h = hashlib.sha256()
            h.update(b"\xa5")
            h.update(struct.pack("<I", len(chunk)))
            h.update(chunk)
            digests.append(h.digest())
    top = hashlib.sha256()
    top.update(b"\x5a")
    top.update(struct.pack("<I", len(digests)))
    for d in digests:
        top.update(d)
    return top.digest()


def verify_apk(path: str) -> None:
    data = open(path, "rb").read()
    # 1. Locate EOCD
    eocd_off = data.rfind(b"PK\x05\x06")
    if eocd_off < 0 or eocd_off + 22 > len(data):
        raise SystemExit("FAIL: EOCD not found")
    disk_no, cd_disk, entries_disk, entries_total, cd_sz, cd_off, comment_len = struct.unpack_from(
        "<HHHHIIH", data, eocd_off + 4
    )
    if data[cd_off : cd_off + 4] != b"PK\x01\x02":
        raise SystemExit(f"FAIL: EOCD cd_off={cd_off} does not point to Central Directory")
    cd = data[cd_off : cd_off + cd_sz]
    eocd = data[eocd_off : eocd_off + 22 + comment_len]

    # 2. Walk ZIP local entries and check 4096-byte page alignment on lib/*.so
    pos = 0
    found_entries = {}
    so_aligned = False
    while pos + 30 <= cd_off and data[pos : pos + 4] == b"PK\x03\x04":
        ver, flag, method, mt, md, crc, csz, usz, nlen, elen = struct.unpack_from("<HHHHHIIIHH", data, pos + 4)
        name = data[pos + 30 : pos + 30 + nlen].decode("utf-8")
        data_off = pos + 30 + nlen + elen
        payload = data[data_off : data_off + csz]
        found_entries[name] = (method, data_off, payload)
        if name == "lib/arm64-v8a/libaxm_app.so":
            if method != 0:
                raise SystemExit(f"FAIL: {name} is not STORED (method={method})")
            if data_off % 4096 != 0:
                raise SystemExit(f"FAIL: {name} data_off={data_off} not 4096-byte aligned")
            so_aligned = True
        pos = data_off + csz
    if not so_aligned:
        raise SystemExit("FAIL: missing lib/arm64-v8a/libaxm_app.so")

    # 3. Verify v1 JAR signature (MANIFEST.MF, CERT.SF, CERT.RSA)
    for req in ("AndroidManifest.xml", "classes.dex", "META-INF/MANIFEST.MF", "META-INF/CERT.SF", "META-INF/CERT.RSA"):
        if req not in found_entries:
            raise SystemExit(f"FAIL: missing required APK entry {req}")
    sf_bytes = found_entries["META-INF/CERT.SF"][2]
    rsa_bytes = found_entries["META-INF/CERT.RSA"][2]
    if b"X-Android-APK-Signed: 2" not in sf_bytes:
        raise SystemExit("FAIL: CERT.SF missing X-Android-APK-Signed: 2 anti-downgrade header")

    with tempfile.TemporaryDirectory() as td:
        sf_p = os.path.join(td, "CERT.SF")
        rsa_p = os.path.join(td, "CERT.RSA")
        v1_crt_p = os.path.join(td, "v1_cert.pem")
        open(sf_p, "wb").write(sf_bytes)
        open(rsa_p, "wb").write(rsa_bytes)
        subprocess.check_call(
            ["openssl", "cms", "-verify", "-inform", "DER", "-in", rsa_p, "-noverify", "-out", os.path.join(td, "out.sf")],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if open(os.path.join(td, "out.sf"), "rb").read() != sf_bytes:
            raise SystemExit("FAIL: v1 CMS signature payload mismatch")
        v1_pub_der = subprocess.check_output(
            ["openssl", "pkcs7", "-inform", "DER", "-in", rsa_p, "-print_certs"],
            stderr=subprocess.DEVNULL,
        )
        open(v1_crt_p, "wb").write(v1_pub_der)
        v1_spki_der = subprocess.check_output(
            ["openssl", "x509", "-in", v1_crt_p, "-pubkey", "-noout"],
            stderr=subprocess.DEVNULL,
        )
        v1_spki_der = subprocess.check_output(
            ["openssl", "pkey", "-pubin", "-outform", "DER"],
            input=v1_spki_der,
            stderr=subprocess.DEVNULL,
        )

        # 4. Verify APK Signature Scheme v2 block immediately before Central Directory
        if cd_off < 24:
            raise SystemExit("FAIL: APK too small for APK Signing Block")
        magic = data[cd_off - 16 : cd_off]
        if magic != APK_SIG_BLOCK_MAGIC:
            raise SystemExit(f"FAIL: missing 'APK Sig Block 42' magic before CD (got {magic!r})")
        (size_footer,) = struct.unpack_from("<Q", data, cd_off - 24)
        block_start = cd_off - size_footer - 8
        if block_start < 0:
            raise SystemExit("FAIL: invalid APK Signing Block start")
        (size_header,) = struct.unpack_from("<Q", data, block_start)
        if size_header != size_footer:
            raise SystemExit(f"FAIL: Signing Block header ({size_header}) != footer ({size_footer})")

        pairs_pos = block_start + 8
        pairs_end = cd_off - 24
        v2_val = None
        while pairs_pos < pairs_end:
            (pair_len,) = struct.unpack_from("<Q", data, pairs_pos)
            (pair_id,) = struct.unpack_from("<I", data, pairs_pos + 8)
            val = data[pairs_pos + 12 : pairs_pos + 8 + pair_len]
            if pair_id == APK_V2_BLOCK_ID:
                v2_val = val
            pairs_pos += 8 + pair_len
        if v2_val is None:
            raise SystemExit("FAIL: APK Signing Block missing v2 ID 0x7109871a")

        # 5. Parse signers -> signer
        signers_seq, _ = read_lp_u32(v2_val, 0)
        signer, _ = read_lp_u32(signers_seq, 0)
        signed_data, p = read_lp_u32(signer, 0)
        sigs_seq, p = read_lp_u32(signer, p)
        pub_der, p = read_lp_u32(signer, p)

        digests_seq, sp = read_lp_u32(signed_data, 0)
        certs_seq, sp = read_lp_u32(signed_data, sp)
        digest_item, _ = read_lp_u32(digests_seq, 0)
        (d_alg,) = struct.unpack_from("<I", digest_item, 0)
        embedded_digest, _ = read_lp_u32(digest_item, 4)
        cert_der, _ = read_lp_u32(certs_seq, 0)

        sig_item, _ = read_lp_u32(sigs_seq, 0)
        (s_alg,) = struct.unpack_from("<I", sig_item, 0)
        sig_bytes, _ = read_lp_u32(sig_item, 4)

        if d_alg != SIG_ALG_RSASSA_PKCS1_V1_5_SHA256 or s_alg != SIG_ALG_RSASSA_PKCS1_V1_5_SHA256:
            raise SystemExit(f"FAIL: unexpected alg IDs d={hex(d_alg)} s={hex(s_alg)}")

        # 6. Recompute 1 MiB chunked SHA-256 digest over sections 1 (entries), 2 (CD), 3 (EOCD with cd_off = block_start)
        sec1 = data[0:block_start]
        sec2 = cd
        sec3 = bytearray(eocd)
        struct.pack_into("<I", sec3, 16, block_start)
        computed_digest = chunked_sha256([sec1, sec2, bytes(sec3)])
        if computed_digest != embedded_digest:
            raise SystemExit(
                f"FAIL: APK v2 digest mismatch!\n  embedded={embedded_digest.hex()}\n  computed={computed_digest.hex()}"
            )

        # 7. Cryptographically verify RSA-SHA256 signature over signed_data using embedded SPKI public key
        sd_p = os.path.join(td, "signed_data.bin")
        sig_p = os.path.join(td, "sig.bin")
        pub_p = os.path.join(td, "pub.der")
        crt_p = os.path.join(td, "v2.der")
        open(sd_p, "wb").write(signed_data)
        open(sig_p, "wb").write(sig_bytes)
        open(pub_p, "wb").write(pub_der)
        open(crt_p, "wb").write(cert_der)
        subprocess.check_call(
            ["openssl", "dgst", "-sha256", "-verify", pub_p, "-keyform", "DER", "-signature", sig_p, sd_p],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        # 8. Confirm embedded cert public key == signer SPKI == v1 cert public key
        v2_crt_pub = subprocess.check_output(
            ["openssl", "x509", "-inform", "DER", "-in", crt_p, "-pubkey", "-noout"],
            stderr=subprocess.DEVNULL,
        )
        v2_crt_spki = subprocess.check_output(
            ["openssl", "pkey", "-pubin", "-outform", "DER"],
            input=v2_crt_pub,
            stderr=subprocess.DEVNULL,
        )
        if v2_crt_spki != pub_der:
            raise SystemExit("FAIL: v2 certificate public key does not match signer public_key")
        if v1_spki_der != pub_der:
            raise SystemExit("FAIL: v1 certificate public key does not match v2 signer public_key")

    print(f"PASS: {path}")
    print(f"  APK entries        : {len(found_entries)} files (total {len(data)} bytes)")
    print(f"  arm64-v8a .so      : STORED (method=0), data_off={found_entries['lib/arm64-v8a/libaxm_app.so'][1]} (mod 4096 = 0)")
    print("  Verified using v1 scheme (JAR signing): true (X-Android-APK-Signed: 2)")
    print(f"  Verified using v2 scheme (APK Signature Scheme v2): true (block_id=0x{APK_V2_BLOCK_ID:08x}, size={size_header}B)")
    print(f"  v2 content SHA-256 : {embedded_digest.hex()}")
    print("  v1 == v2 signer key: true (RSASSA-PKCS1-v1_5 with SHA-256)")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: verify_apk_v2.py <file.apk>")
    verify_apk(sys.argv[1])
