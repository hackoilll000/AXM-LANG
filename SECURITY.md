# Security Policy

**Creator & Maintainer:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

## Supported Versions
AXM-LANG v10.0.0-alpha is actively supported with security patches and soundness verification updates.

| Version | Supported          |
| ------- | ------------------ |
| 10.x    | :white_check_mark: |
| < 10.0  | :x:                |

## Verified Security Guarantees
- **Compile-Time `Secret<T>` Taint Tracking (`AXM-SEC-201`):** Rejects any unredacted flow of secret values into logging, console output (`io.print`), files, or network sinks.
- **`-O3` Memory Wiping Barrier (`07_secret_hash_and_wipe.axm`):** Guaranteed literal zero-store instructions (`movb $0x0,(%rdx)`) retained past `-O3 -march=native` compiler optimizations.
- **Constant-Time Comparison (`axm_ct_eq`):** Side-channel resistant timing comparison for cryptographic tags and tokens.

## Known Limitations & Audit Status
- **Pre-1.0 Status:** AXM-LANG is currently in `v10.0.0-alpha`. Internal compiler analyses (`AXM-MEM-301/302`, `AXM-LIN-303/304`) enforce linear ownership and borrow checking, but are continually hardened against adversarial edge cases.
- **Cryptographic Primitives:** The standard library implementations of SHA-256 and ChaCha20-Poly1305 AEAD follow official NIST FIPS 180-4 and RFC 8439 test vectors, but **have NOT undergone an independent third-party cryptographic security audit**. Do not use for high-assurance zero-trust government/financial deployments without external audit review.

## Reporting a Vulnerability
If you discover a security vulnerability or soundness flaw within the compiler, runtime, or standard library, please report it responsibly:
- **Primary Contact:** AYUSH MONDAL
- **Reporting Channel:** Open a confidential security advisory or contact via GitHub.
