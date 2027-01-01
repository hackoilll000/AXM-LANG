# Changelog

All notable changes to **AXM-LANG** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0-beta.2.html).

---

## [0.5.1-beta] - 2026-12-31
### Fixed & Hardened
- **Real `std/http.axm` (`GET`/`POST`/`PUT`/`DELETE` + Headers + Cross-Platform TLS):**
  - Added `net_http_request(method, url, headers, body) -> str` to the C11/AXM runtime (`compiler_axm/codegen_c11.axm` + `bootstrap/stage0-ts/axm/codegen.ts` + `sema.ts`) using `libcurl` (`CURLOPT_CUSTOMREQUEST`, `CURLOPT_HTTPHEADER`, `CURLOPT_POSTFIELDS`, `CURLOPT_POSTFIELDSIZE`, `CURLOPT_FOLLOWLOCATION`).
  - Wired `http.request`, `http.get`, `http.post`, `http.put`, and `http.delete` directly to `net_http_request` so HTTP methods, `Content-Type`, `Content-Length`, custom headers, and request bodies are transmitted verbatim (fixes the `0.5.0-beta` bug where `http.post` ignored `body`/`content_type`).
  - Added cross-platform system TLS library probing (`libssl.so.3`/`libssl.so.1.1`, `libssl.dylib`/`libcrypto.dylib`, `winhttp.dll`/`secur32.dll`) with zero hand-rolled TLS.
- **Hardened `std/sql.axm` (Prepared Statements + Text/JSON Rows + Cross-Platform SQLite3):**
  - Added `query_str`, `query_rows_json`, `stmt_prepare`, `stmt_bind_str`, `stmt_bind_i64`, `stmt_step`, `stmt_col_str`, `stmt_col_i64`, `stmt_finalize`, `last_insert_rowid`, and `changes`.
  - Cross-platform SQLite3 loader probes `sqlite3.dll` (Windows), `libsqlite3.dylib` (macOS), and `libsqlite3.so.0` / `libsqlite3.so` (Linux).
- **Android 11–16 APK Signature Scheme v2:**
  - Upgraded `compiler_axm/packager_apk.axm` to emit a real `APK Sig Block 42` containing block ID `0x7109871a` with 1 MiB chunked SHA-256 digests over ZIP entries, central directory, and EOCD, signed with RSASSA-PKCS1-v1_5 SHA-256 (`0x0103`) reusing the same RSA keypair as v1.
  - Added `X-Android-APK-Signed: 2` to `META-INF/CERT.SF` and updated EOCD `cd_off` while preserving v1 compatibility and 4096-byte page-aligned `STORED` `lib/arm64-v8a/libaxm_app.so`.
  - Added strict standalone binary verifier `scripts/verify_apk_v2.py`.
- **Installers, CI & Repo Hygiene:**
  - Upgraded `install.sh` and `install.ps1` to work from any empty directory with OS/arch detection, GitHub Releases download + `SHA256SUMS.txt` verification, `--dry-run`, `--local-only`, and host-matched local `release/axmc` fallback.
  - Added `.github/workflows/ci-release.yml` for multi-OS CI verification and release artifact publishing.
  - Updated `.gitattributes` to mark `*.sh`, `*.ps1`, `install.sh`, `install.ps1`, and `scripts/**` as `linguist-vendored linguist-detectable=false`.

## [0.3.0-beta] - 2026-12-30
### Added
- **Universal OS, Mobile & Bare-Metal Targets:**
  - Windows x86_64 (`--target=win-x64`, `--emit=exe|dll`): direct PE32+ emitter (`MZ`/`PE\0\0`, `Machine=0x8664`, `Magic=0x20B`) with `KERNEL32.dll` (`VirtualAlloc`, `ExitProcess`, `CreateFileMappingA`) and `WS2_32.dll` (`WSAStartup`) IAT descriptors plus optional `.edata` export directory; `#ifdef _WIN32` shims added to `codegen_c11.axm`.
  - Apple macOS & iOS ARM64 (`--target=macos-arm64`, `--target=ios-arm64`, `--emit=exe|dylib|a`): direct Mach-O 64-bit ARM64 emitter (`0xFEEDFACF`, `LC_BUILD_VERSION`, underscore-prefixed `LC_SYMTAB`) reusing the ARM64 IR encoder, supporting `MH_EXECUTE`, `MH_DYLIB`, and `ar` static `.a` archives.
  - Android Multi-ABI (`--target=android-arm64`, `--target=android-armv7`, `--emit=so`): zero-glibc shared objects including ELF32 `EM_ARM` `ET_DYN` `EF_ARM_EABI_VER5` with zero `DT_NEEDED`.
  - Bare-Metal `no_std` (`--target=bare-arm32`, `--target=bare-rv32`, `--no-std`): Cortex-M vector table + Thumb-2 and RV32I freestanding `_start` ELF32 emitters with `hw.mmio`-gated volatile MMIO (`mmio_read32`/`mmio_write32`/`mmio_read8`/`mmio_write8`) and `AXM-NOSTD-001` effect checks.
  - *Honest verification note:* Host Linux x86_64 binaries were executed directly. Non-Linux target outputs (PE32+, Mach-O 64, Android `.so`, bare-metal ELF32) were verified structurally via binary header/table inspection (`python3`) because Windows/macOS/iOS SDKs and QEMU are not installed in this build container.
- **Monomorphized Generics, Traits, Tagged Enums & Exhaustive `match`:** Added generic `fn`/`struct` monomorphization, `trait`/`impl Trait for Type` bound checking (`AXM-TRAIT-001`), tagged `enum`, `Result<T, E>`/`Option<T>` with `?`, and exhaustive `match` (`AXM-MATCH-001`). Complex AST forms route through the ISO C11 oracle on `axmc run` while pure native builds stay zero-C11.
- **Bidirectional C-ABI FFI:** Added `extern "C" fn` / `extern "C" { ... }` (gated by `ffi = true`), unprefixed `export fn` C-ABI wrappers, `--emit-header`, and `--link=<path>`, verified via live Linux C <-> AXM round-trip execution (`ffi=26`, `c_called=28`).
- **AI-Agent-First DX:** Added `--error-format=json` with `code`, `severity`, `file`, `line`, `col`, `column`, `message`, `span`, `hint`, and `suggested_fix`; built-in `axmc test --fuzz` with `forall x: i64 { ... }` and deterministic seeded binary-search shrinking; `axmc fmt --check`; offline SHA-256 `axmc pkg <init|add|verify|list>` (`axm.lock`); updated Stage-0 LSP (`0.3.0-beta`), CLI (`--error-format=json`), ecosystem checks, and `/skills/axm/SKILL.md`.
- **3-Stage Bit-Exact Fixed-Point Bootstrap:** Verified `stage2.c == stage3.c` (`SHA-256: f49fde8693cd2782ef968ce582c743593f2bb52d7c147fec80253ba542ba1f9f`), `axmc_stage2 == axmc_stage3` (`SHA-256: ed1c92fcdc39018203b56ba1c4a4c200f6dd024b1d627fa9c83fd28d869a3988`, `1,522,040` B — under `2,097,152` B cap), `0` GCC `-std=c11 -O2 -Wall -Wextra` warnings, Node-free execution, `AXM-SEC-201` rejection, and `194/194` Stage-0 unit tests.

## [0.2.0-beta] - 2026-12-30
### Added
- **AI & Math SIMD Intrinsics (`f32x8`, `dot_i8`, `dot_i4_q4_0`):** Added native AVX2+FMA `vfmadd231ps` (`f32x8_fma`), `f32x8_max`, `f32x8_sqrt`, `f32x8_hsum`, and INT8/INT4 GGML Q4_0 dot products (`vpmaddubsw`/`vpmaddwd` with exact `(-128, -128)` fixup and scalar fallback via `g_cpu_caps`) on `native-x64`, ARM64 NEON/`SDOT` lowering on `native-arm64`, matching C11 oracle shims, and `std/simd.axm` wrappers.
- **Zero-Libc Multi-Core `par for`:** Lowered inline threshold from `4096` to `1024` in `codegen_x64_elf.axm` with static zero-`pthread`/zero-`libc` deterministic reductions.
- **Native OS Syscall Intrinsics & Stdlib Wrappers:** Exposed capability-gated `sys_clock_ns`, `sys_mmap`, `sys_munmap`, `sys_open`, `net_socket`, `net_bind_ipv4`, `net_connect_ipv4`, `net_listen`, `net_accept`, `net_read`, `net_write`, and `net_close` as direct `syscall`/`svc #0` on native targets (POSIX shims on `--target=c11`), plus wrappers in `std/sys.axm`, `std/fs.axm`, and `std/net.axm`.
- **Android ARM64 Shared Library Export (`--target=android-arm64 --emit=so --emit-header`):** Added `export fn` / `extern "C" fn` parsing, direct PIC `ET_DYN` `EM_AARCH64` shared object emission (`.hash`, `.dynsym`, `.dynstr`, `.dynamic`, zero `DT_NEEDED` / zero glibc), and C-ABI `.h` header generation.
- **Clean 1-Line Short Syntax:** Added expression-bodied functions (`fn add(a: i64, b: i64) -> i64 = a + b`) alongside type-inferred `let` bindings (`let x = 42`).
- **3-Stage Bit-Exact Bootstrap:** Raised self-hosted `axmc` binary cap to `2,097,152` B (`build/axmc_stage2`: `1,407,352` B). Verified `stage2.c == stage3.c` (`SHA-256: 23c49545d971b2f231c5d0438e08164a1e06c0b200d5e4b1f3da8a7a1a38cf49`), `axmc_stage2 == axmc_stage3` (`SHA-256: c7035456327060ac9351e7e871251d09065c365ff558df89d447a2d0b91bcef1`), `0` GCC `-std=c11 -O2 -Wall -Wextra` warnings, Node-free execution, and `AXM-SEC-201` rejection.

## [10.0.0-alpha] - 2026-12-27
### Added
- **Zero-GC Ownership & Linear Types (Self-Hosted `compiler_axm/`):** Added call-site `mut` / `move` ownership (`AXM-MEM-301`, `AXM-MEM-302`) and linear resource enforcement for `linear struct`, `Fd`, and concurrency `Task` handles across branches and early returns (`AXM-LIN-303`, `AXM-LIN-304`).
- **Refinement Types, Effects & Verification (`tests/v10a/`):** Added `type ... where ...` constraint checking (`AXM-REF-401`), `needs` / `provide` compile-time effects (`AXM-EFF-501`), property-based `test "..." (seed: u64, mut tape: Tape)` runner, and bounded `verify.explore` state-space checker.
- **`@derive(...)` & Safe Redaction (`tests/v10b/pass_derive.axm`):** Added `@derive(SoA, Json, Cli, Eq, Debug)` in `codegen_c11.axm` with `[REDACTED]` formatting for `Secret<*>` fields and constant-time `axm_ct_eq` equality.
- **Structured Concurrency (`tests/v10b/pass_concurrency.axm`):** Added `scope |s|`, `s.spawn`, `.join()`, `.await()`, `race`, `timeout`, `sleep_ms`, and `is_cancelled()` compiled with `-pthread` and verified race-free under GCC `-fsanitize=thread` (TSAN).
- **Incremental Checking & Freestanding WASM:** Added `--incremental` and `--changed` AST hashing cached under `$HOME/.cache/axm`, plus pure-AXM `--target=wasm` binary emitter (`compiler_axm/codegen_wasm.axm`) verified in Node.js `WebAssembly.instantiate`.
- **3-Stage Bit-Exact Bootstrap:** Verified `stage2.c == stage3.c` (`SHA-256: 875cb0df759073f829b4ec8ba21f63e3a9e5f6d26266b95109cf9ee22ff42d30`, `647,000` B `build/axmc_stage2`), `scripts/verify_security.sh`, and `250/250` Stage-0 tests.

## [9.1.0] - 2026-12-26
### Added
- **Self-Hosted 3-Stage Compiler (`compiler_axm/`):** Pure-AXM lexer, Pratt parser, semantic analyzer, taint tracker, and C11 backend (`scripts/bootstrap.sh`).
- **Audit-Verified Security & Fair Benchmarks (`benchmarks/fair_bench.ts`, `scripts/verify_security.sh`):** Added strict two-track benchmarks with identical optimization flags and automated `objdump -d` `-O3` memory-wipe + RFC 8439 ChaCha20-Poly1305 AEAD verification.

## [4.1.0] - 2026-12-25
### Added
- **Zero-Guesswork AI Specification:** Added `llms.txt` (<500 tokens), `docs/AXM_LLM_SPEC.md` (<3,500 tokens with Supported vs. Not Yet Supported matrix and Top 15 AI Mistakes table), and formal `docs/axm_grammar.ebnf`. Synced `AGENTS.md` and `docs/AXM_SKILL.md`.
- **Machine-Readable Self-Healing Diagnostics:** Added `axm check <file> --json` returning deterministic `{ ok, file, diagnostics: [{ code, severity, line, column, message, hint, suggested_fix? }] }`, Levenshtein typo suggestions for `AXM-TYPE-101`, deterministic `suggested_fix` for `AXM-SEC-201`/`AXM-SEC-202`/`AXM-ARITH-001`, and caret + `Hint:` human output.
- **Core Standard Library (`std/`):** Added `std/str.axm`, `std/anim.axm`, and `std/buf.axm` with opt-in `compileAxm` module import resolution and tree-shaken C11 shims (`alloc_u8`, `str_*`, `axm_rt_*` math helpers).
- **Verified 20-Example Cookbook (`examples/cookbook/`):** Added 20 runnable `.axm` examples (`01_`–`20_`), including negative security test `08_secret_leak_rejected.axm` (`AXM-SEC-201`).
- **Developer CLI & Drift-Guard:** Added `axm new <project_name>`, `axm fmt --check`, `axm run --native`, conditional `-lm` linking, and `src/cli/ecosystem_checks.ts` (203/203 total passing tests).

## [4.0.0] - 2026-12-25
### Added
- **Native Rust Cargo Workspace (`axm-lang/`)**: 9 zero-unsafe (`unsafe_code = "forbid"`) crates (`axm-diag`, `axm-manifest`, `axm-lexer`, `axm-parser`, `axm-sema`, `axm-ir`, `axm-crypto`, `axm-codegen`, `axm-cli`) with 42/42 tests passing and 0 clippy warnings.
- **Formal Proof Obligation Engine (`src/axm/proofs.ts`, `axm-proofs`)**: Intra-procedural interval abstract interpreter with named `ProofObligation` goals (`PO-XXX`), counterexamples, code-focused `auto_fix_patch`, and `--strict-proofs`.
- **C11 Super-Speed Optimizer**: `restrict` on `@fast` array/pointer parameters, `AXM_ASSUME` preconditions (`__builtin_unreachable`), narrow integer width preservation (`uint8_t`, `int32_t`), and tree-shaken runtime shims.
- **Reproducible Multi-Language Benchmark Arena (`benchmarks/`, `docs/BENCHMARKS.md`)**: Automated benchmark runner comparing AXM (`-O3`), Pure C (`-O3`), and Rust (`-O3`) across `01_loop_sum`, `02_dot_product`, and `03_secret_vault` (20 executed runs median).
- **Professional Ecosystem Infrastructure**: Standardized GitHub workflows, issue templates, pull request template, security policy, code of conduct, contributing guide, support guide, and citation metadata.

### Changed
- Updated package version, manifest edition, and documentation to **v4.0.0**.
- Refined C11 code generator to ensure strict zero-warning compilation under `gcc -std=c11 -Wall -Wextra`.
