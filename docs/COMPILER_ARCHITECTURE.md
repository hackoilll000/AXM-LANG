# AXM-LANG Compiler Architecture

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

AXM-LANG features dual, interoperable toolchains:
1. **TypeScript Compiler Workbench (`src/axm/`)**
2. **Native Zero-Unsafe Rust Cargo Workspace (`axm-lang/`, `unsafe_code = "forbid"`)**

---

## Pipeline Stages

```
+-----------------------------------------------------------------+
|                         Source Code (.axm)                      |
+-----------------------------------------------------------------+
                                 |
                                 v
+-----------------------------------------------------------------+
| 1. Lexer & Zero-Copy UTF-8 Stream (`axm-lexer`)                 |
|    - Comments (#, ##...##, ///), arbitrary bit-widths (u1..u4096)|
|    - Domain units (px, rem, dvh, ns, ms, MHz, GHz, deg, KB, GB) |
+-----------------------------------------------------------------+
                                 |
                                 v
+-----------------------------------------------------------------+
| 2. Pratt Expression & Recursive Descent Parser (`axm-parser`)   |
|    - Balanced-brace comb/sync blocks, actor, chan, async/await   |
|    - Pratt infix operators (.., ..=, |>, ??)                    |
+-----------------------------------------------------------------+
                                 |
                                 v
+-----------------------------------------------------------------+
| 3. Semantic Analysis & Taint Engine (`axm-sema`, `sema.ts`)     |
|    - axm.toml capability audit & SHA-256 lockfile verification  |
|    - Fixed-point Secret<T> taint tracking & AXM-SEC-201 audit   |
|    - Scope resolution & AXM-TYPE-101 / AXM-RES-001/002 checks   |
+-----------------------------------------------------------------+
                                 |
                                 v
+-----------------------------------------------------------------+
| 4. Formal Proof Obligation Engine (`src/axm/proofs.ts`)         |
|    - Abstract interpretation interval & sign prover             |
|    - Named goals (PO-XXX) for div/mod-by-zero, array bounds,    |
|      overflow, ensure postconditions, and loop invariants       |
+-----------------------------------------------------------------+
                                 |
                                 v
+-----------------------------------------------------------------+
| 5. IR & E-Graph Superoptimizer (`axm-ir`, `superopt.ts`)        |
|    - SSA basic-block intermediate representation                |
|    - E-Graph equality saturation, CSE, DCE, shift rewrites       |
+-----------------------------------------------------------------+
                                 |
                                 v
+-----------------------------------------------------------------+
| 6. Multi-Target Code Generation & VM (`axm-codegen`, `vm.ts`)   |
|    - C11 backend with restrict, AXM_ASSUME, narrow widths       |
|    - Reactive Web HTML/JS bundle & VM register stack            |
|    - WGSL shader code gen & IEEE 1800-2017 SystemVerilog RTL    |
+-----------------------------------------------------------------+
```

---

## Key Modules
- **`axm-diag`**: Exact line/column source spans, Ariadne-style terminal rendering, and strict JSON diagnostics (`code`, `severity`, `span`, `message`, `security_trace[]`, `auto_fix_patch`).
- **`axm-manifest`**: TOML configuration parser (`[package]`, `[build]`, `[capabilities]`, `[security]`, `[dependencies]`) with FIPS 180-4 SHA-256 `axm.lock` validation.
- **`axm-crypto`**: Pure-Rust constant-time crypto primitives (SHA-256, HMAC, HKDF, ChaCha20-Poly1305 AEAD, `ct_eq`, drop-zeroizing `SecretBytes`).
