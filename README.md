<p align="center">
  <img src="./public/assets/axm_logo.jpg" alt="AXM Logo" width="112" />
</p>

# AXM-LANG (v4.0)

**Created by AYUSH MONDAL · YouTube: TRB FIREOPS**

**AXM** (`.axm`) is an offline-first, zero-trust omni-domain programming and hardware synthesis language featuring dual toolchains:
1. **TypeScript Compiler Workbench & CLI (`src/`)** — 167/167 tests passing, browser IDE, reactive HTML, C11, VM, WGSL, and IEEE 1800-2017 SystemVerilog RTL.
2. **Native Zero-Unsafe Rust Toolchain (`axm-lang/`)** — 9-crate Cargo workspace (`unsafe_code = "forbid"`, zero external crates), 42/42 tests passing, 0 clippy warnings, E-Graph superoptimizer, pure-Rust FIPS 180-4 SHA-256 / RFC 2104 HMAC / RFC 5869 HKDF / RFC 8439 ChaCha20-Poly1305 AEAD, and native `axm` binary.

## Verified v4.0 Capabilities
- **Formal Proof Obligation Engine (`src/axm/proofs.ts`):** Intra-procedural interval abstract interpreter generating named `ProofObligation` goals (`PO-XXX:<kind>@<fn>:L<line>`) with `status: "proven" | "unproven" | "refuted"`, counterexamples, and code-focused `auto_fix_patch`. Enforces `AXM-ARITH-001` (div/mod by zero), `AXM-PROOF-002` (array bounds), `AXM-PROOF-003` (fixed-width non-wrapping overflow vs safe `+%`/`-%`), `AXM-PROOF-004` (`ensure` postconditions), `AXM-PROOF-005` (loop `invariant`), and `--strict-proofs`.
- **AI-Native Contract-First Kit:** [`AGENTS.md`](./AGENTS.md) and [`docs/AXM_SKILL.md`](./docs/AXM_SKILL.md) plus machine-readable `proof_obligations[]` in `axm check --format=json`.
- **Balanced-Block Parser & Statement AST (`src/axm/parser.ts`, `axm-parser`):** Pratt expression parser (`..`, `..=`, `|>`, `??`), balanced-brace `comb`/`sync` hardware blocks, multi-line blueprints (`vault`, `ui.auto`, `crud`, `auth`, `sync.p2p`), `actor`, `chan`, `async fn`, `await`, `defer`, `break`, `continue`, `match`, closures, structs, arrays, and balanced `on_click={ ... }`.
- **Zero-Trust Security & Taint Engine (`src/axm/sema.ts`, `axm-sema`):** Comment/string-aware capability audit, fixed-point `Secret<T>` taint tracking (with `ct_eq` sanitizer), bidirectional `AXM-SEC-202` constant-time warnings, `AXM-SEC-203` SQL injection blocking, `AXM-TYPE-101` undefined identifier checks, and `AXM-RES-001`/`AXM-RES-002` cyclic & missing-import verification.
- **Native Rust IR & Crypto (`axm-ir`, `axm-crypto`):** Basic-block SSA IR with E-Graph equality saturation, CSE, DCE, and constant-time crypto barriers; pure-Rust SHA-256, HMAC-SHA256, HKDF-SHA256, ChaCha20-Poly1305 AEAD, `ct_eq`, and drop-zeroizing `SecretBytes`.
- **Multi-Target Backends (`src/axm/codegen.ts`, `axm-codegen`):** Strict C11 (`gcc -std=c11 -Wall -Wextra`), VM, reactive Web HTML, WGSL shaders, IEEE 1800-2017 SystemVerilog RTL, and runnable interop bridges.
- **Ecosystem:** `std/core.axm`, `std/math.axm`, `editors/vscode/axm.tmLanguage.json`, `.github/workflows/ci.yml`, `axm repl`, `axm dev`, and `axm bench`.

## CLI Quickstart
### TypeScript CLI (`src/cli/axm.ts`)
```bash
npm run axm -- check examples/01_futuresafe_app.axm --format=json
npm run axm -- check examples/01_futuresafe_app.axm --strict-proofs --format=json
npm run axm -- run examples/01_futuresafe_app.axm
npm run axm -- build examples/01_futuresafe_app.axm --target=c11 --out=dist/futuresafe.c
npm run axm -- build examples/01_futuresafe_app.axm --target=web --out=dist/futuresafe.html
npm run axm -- build examples/06_axm_riscv_cpu.axm --target=sv --out=dist/riscv.sv
npm run axm -- sim alu8 --format=json
npm run axm -- test
```

### Native Rust CLI (`axm-lang/`)
```bash
cargo test --manifest-path axm-lang/Cargo.toml --workspace
cargo build --manifest-path axm-lang/Cargo.toml --release --bin axm
./axm-lang/target/release/axm check examples/01_futuresafe_app.axm
./axm-lang/target/release/axm run examples/01_futuresafe_app.axm
./axm-lang/target/release/axm ir examples/04_superopt_crypto_cli.axm --opt=2
./axm-lang/target/release/axm bench
```

## Interactive Workbench
```bash
npm install
npm run dev
```
Open on port `3000` to edit `.axm` examples and `axm.toml`, inspect diagnostics/proofs/IR/C11/Web/SV/WGSL outputs, simulate RV32I/Alu8 waveforms, preview UI apps, and run the full test suite.

## Author & Credits
<p align="left">
  <img src="./public/assets/aistudio/IMG_20260920_231703_8a7f52f4.png" alt="AYUSH MONDAL" width="72" />
</p>

- **Creator:** AYUSH MONDAL
- **YouTube:** TRB FIREOPS

## License
Licensed under the **Apache License, Version 2.0**. See [`LICENSE`](./LICENSE).
