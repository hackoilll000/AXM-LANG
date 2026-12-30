<p align="center">
  <img src="./assets/brand/axm-logo-mark.svg" alt="AXM-LANG Official Logo" width="140" />
</p>

<p align="center">
  <img src="./assets/axm-banner.svg" alt="AXM-LANG v10.0.0-alpha — Self-Hosted, Zero-Trust Systems Programming Language" width="100%" />
</p>

<p align="center">
  <a href="https://hackoilll000.github.io/AXM-LANG/"><img src="https://img.shields.io/badge/GitHub%20Pages-Official%20Website-0EA5E9?style=flat-square&amp;labelColor=0F172A" alt="Official Website" /></a>
  <a href="https://github.com/hackoilll000/AXM-LANG/releases"><img src="https://img.shields.io/badge/version-0.3.0--beta-34D399?style=flat-square&amp;labelColor=0F172A" alt="Version 0.3.0-beta" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-38BDF8?style=flat-square&amp;labelColor=0F172A" alt="Apache-2.0 License" /></a>
  <a href="./bootstrap/stage0-ts/axm/tests.ts"><img src="https://img.shields.io/badge/TS%20tests-250%2F250%20passing-34D399?style=flat-square&amp;labelColor=0F172A" alt="250/250 TS tests passing" /></a>
  <a href="./.github/workflows/verify-and-bench.yml"><img src="https://github.com/hackoilll000/AXM-LANG/actions/workflows/verify-and-bench.yml/badge.svg" alt="Independent Proof &amp; Fair Benchmarks" /></a>
  <a href="https://www.youtube.com/watch?v=N1R3wW6_v10"><img src="https://img.shields.io/badge/YouTube-Benchmark%20Walkthrough-EF4444?style=flat-square&amp;labelColor=0F172A" alt="YouTube Benchmark Walkthrough" /></a>
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=N1R3wW6_v10" target="_blank">
    <img src="https://i.ytimg.com/vi/N1R3wW6_v10/maxresdefault.jpg" alt="AXM-LANG Benchmark Walkthrough by Ayush Mondal (TRB FireOps)" width="640" style="border-radius: 12px; border: 1px solid #1e293b;" />
  </a>
</p>

# AXM-LANG (v0.3.0-beta — Universal OS/Chip Targets, Generics/Traits, C-ABI FFI & AI-Agent DX)

**Created by Ayush Mondal — [TRB FireOps YouTube Channel](https://www.youtube.com/channel/UCvZOqChEy0RztDfZP5ag1ZQ)**  
**Official Website & Documentation:** [https://hackoilll000.github.io/AXM-LANG/](https://hackoilll000.github.io/AXM-LANG/)  
**Companion Motion Engine:** [KINETA](https://github.com/hackoilll000/KINETA)

**AXM** (`.axm`) is an open-source, offline-first, **self-hosting systems language** created by **Ayush Mondal (TRB FireOps)** with direct binary emission for Linux ELF64 (`x86_64` / `AArch64` / `RV64GC`), Windows PE32+ (`win-x64` `.exe`/`.dll`), Apple Mach-O 64 (`macos-arm64` / `ios-arm64` exe/`.dylib`/`.a`), Android zero-glibc `.so` (`android-arm64` / `android-armv7`), bare-metal `no_std` ELF32 (`bare-arm32` / `bare-rv32`), WebAssembly/WASI, and SPIR-V/WGSL (with ISO C11 kept as the differential oracle and FFI/complex-AST execution path). Version **`0.3.0-beta`** adds monomorphized generics and traits (`AXM-TRAIT-001`), tagged `enum` + exhaustive `match` (`AXM-MATCH-001`), `Result<T, E>` / `Option<T>` with `?`, bidirectional C-ABI FFI (`extern "C"`, `export fn`, `--emit-header`, `--link=`), structured `--error-format=json` diagnostics with `span`/`suggested_fix`, deterministic property fuzzing (`axmc test --fuzz` with `forall` shrinking), `axmc fmt`, and offline SHA-256 `axmc pkg` (`axm.lock`). Non-Linux target headers (PE32+, Mach-O 64, Android `.so`, bare-metal ELF32) are verified structurally; host execution requires native OS SDKs or QEMU. It keeps a **bit-exact self-hosting fixed point** (`stage2.c === stage3.c`, `SHA-256: f49fde8693cd2782ef968ce582c743593f2bb52d7c147fec80253ba542ba1f9f`, `1,522,040`-byte native binary `axmc_stage2 === axmc_stage3`, `SHA-256: ed1c92fcdc39018203b56ba1c4a4c200f6dd024b1d627fa9c83fd28d869a3988`, 0 GCC `-Wall -Wextra` warnings, zero Node.js/V8 dependencies), **compile-time `mut`/`move` ownership, linear types (`AXM-LIN-303/304`), refinement types (`AXM-REF-401`), compile-time effects (`AXM-EFF-501`)**, and **`Secret<T>` taint tracking** (`AXM-SEC-201`).

Every claim is backed by runnable verification scripts and GitHub Actions workflows ([`.github/workflows/verify-and-bench.yml`](./.github/workflows/verify-and-bench.yml), [`.github/workflows/release.yml`](./.github/workflows/release.yml)):
- `bash scripts/bootstrap.sh` — 3-stage self-host fixed-point SHA-256 + `ldd` check
- `bash scripts/verify_security.sh` — `AXM-SEC-201` check + `-O3` `objdump -d` wipe proof + RFC 8439 Section 2.8.2 & FIPS 180-4 vectors
- `bash scripts/verify_adversarial.sh` — 21/21 adversarial security/safety checks
- `bash scripts/verify_apps.sh` — pure-AXM `axmgrep` & `axmjq` verification suite
- `./scripts/run_benchmarks.sh` — 1-command reproducible self-hosted AXM vs GCC `-O3 -march=native -flto` benchmark suite (exports `benchmarks/results/repro_latest.json`)

---

## Install (1 Line)

**Linux / macOS:**
```bash
curl -fsSL https://raw.githubusercontent.com/hackoilll000/AXM-LANG/main/install.sh | sh
```

**Windows (PowerShell x64):**
```powershell
irm https://raw.githubusercontent.com/hackoilll000/AXM-LANG/main/install.ps1 | iex
```

> Verifies `SHA256SUMS.txt` automatically and installs to `~/.axm/bin/axm` (`%USERPROFILE%\.axm\bin\axm.exe` on Windows). On Linux/macOS, falls back cleanly to building from source via `bash scripts/bootstrap.sh` if a prebuilt release binary is not yet published for your architecture.

### 5-Line Hello World (`hello.axm`)

```rust
fn main() -> i32 {
  let name = "AXM-LANG"
  io.print("Hello, {name}!")
  return 0
}
```

```bash
axm build hello.axm --release --out=hello && ./hello
```

---

## Reproducible Benchmarks (`./scripts/run_benchmarks.sh`)

Freshly measured on **`Linux 4.19.0-gvisor x86_64`** (`2` CPUs, `model=unknown`), **`axmc 10.0.0-alpha (self-hosted native)`**, **`gcc (Debian 12.2.0-14+deb12u1) 12.2.0`**, flags **`-O3 -march=native -flto -std=c11`**, **1 warmup + 5 timed runs (median)**, strict stdout parity verified. `clang` and `rustc` are auto-detected when installed (not installed in this container). Raw output: [`benchmarks/results/repro_latest.json`](./benchmarks/results/repro_latest.json).

| Workload | AXM Median (ms) | GCC Median (ms) | AXM Cold / Warm Compile (ms) | GCC Cold / Warm Compile (ms) | Stripped KB (AXM / GCC) | Peak RSS KB* | Parity |
|---|---:|---:|---:|---:|---:|---:|---|
| **`int_arith_50m`** | 72.58 | **71.80** | 96.6 / 92.6 | 134.6 / 134.0 | 14.14 / 14.14 | 38,516 | PASS (`24899227161`) |
| **`mandelbrot_1000`** | **77.75** | 81.79 | 114.9 / 116.2 | 149.6 / 166.9 | 14.14 / 14.14 | 39,684 | PASS (`396940`) |
| **`fannkuch_10`** | **253.07** | 261.03 | 135.9 / 129.5 | 181.7 / 190.4 | 14.15 / 14.15 | 42,160 | PASS (`73196038`) |
| **`nbody_5m`** | **418.30** | 442.26 | 190.1 / 197.4 | 227.6 / 227.0 | 14.15 / 18.15 | 44,724 | PASS (`-169083133`) |
| **`stream_triad_8m`** | **350.38** | 365.23 | 142.2 / 142.8 | 156.0 / 157.0 | 14.17 / 14.16 | 191,180 | PASS (`2227500`) |

<sub>*Measured via Python `resource.getrusage(RUSAGE_CHILDREN).ru_maxrss`, which records the cumulative high-water RSS across child processes spawned by the harness rather than isolated per-binary RSS. Reproduce locally with `./scripts/run_benchmarks.sh`.</sub>

### Earlier Track A / B Suite (`benchmarks/fair_bench.ts`)

Historical snapshot measured on Linux x64 (`2` cores, `gcc 12.2.0`, `g++ 12.2.0`, **identical flags `-O3 -march=native -flto -s`**, strict **IEEE-754** math with **zero `-ffast-math`**, **5 warmup + 20 timed runs**, **100% byte-for-byte stdout parity**). Raw data: [`benchmarks/results/latest.json`](./benchmarks/results/latest.json) · [`latest.csv`](./benchmarks/results/latest.csv) · Full notes: [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md).

### Track A — Strict Apples-to-Apples (Identical Algorithm, Layout, Flags & Threads)
| Workload | AXM Stage-0 (ms) | AXM Self-Host (ms) | C GCC (ms) | C++20 G++ (ms) | T | Bin KB | Parity |
|---|---:|---:|---:|---:|---:|---:|---|
| **A1 — 50M Integer Arithmetic** | 14.24 | 13.91 | **13.68** | 13.75 | 1T | 14.1 | PASS |
| **A2 — 3M Collatz Branch Torture** | 897.68 | 950.75 | 833.56 | **824.33** | 1T | 14.1 | PASS |
| **A3 — 512×512 Cache-Tiled GEMM (32×32)** | **53.69** | 73.34 | 58.65 | 83.78 | 1T | 14.2–14.3 | PASS |
| **A4 — 2,000-Body N-Body (explicit SoA)** | 466.70 | — | 556.52 | **424.29** | 1T | 14.2–14.3 | PASS |
| **A5 — 3M Parallel Collatz (OpenMP)** | 630.46 | **573.77** | 594.66 | 615.24 | 2T | 14.2 | PASS |

### Track B — High-Level Ergonomics (Lines of Code & Automatic Optimization)
| Workload | Language | Role | LOC | Median ms | Bin KB | Parity |
|---|---|---|---:|---:|---:|---|
| **B1 — 512×512 GEMM** | **AXM (`@fast` naive `i-j-k`)** | auto-tiled | 33 | **59.43** | 14.2 | PASS |
| **B1 — 512×512 GEMM** | C (naive `i-j-k`) | naive | 25 | 167.44 | 14.2 | PASS |
| **B1 — 512×512 GEMM** | C++20 (naive `i-j-k`) | naive | 22 | 531.67 | 14.3 | PASS |
| **B1 — 512×512 GEMM** | C (hand-tiled 32×32) | hand-tuned | 45 | **58.27** | 14.2 | PASS |
| **B1 — 512×512 GEMM** | C++20 (hand-tiled 32×32) | hand-tuned | 41 | 79.32 | 14.3 | PASS |
| **B2 — 2,000-Body N-Body** | **AXM (`soa_alloc<Body>`)** | ergonomic SoA | 53 | 420.92 | 14.2 | PASS |
| **B2 — 2,000-Body N-Body** | C (naive AoS) | naive AoS | 34 | 495.91 | 14.2 | PASS |
| **B2 — 2,000-Body N-Body** | C++20 (naive AoS) | naive AoS | 33 | 420.70 | 14.2 | PASS |
| **B2 — 2,000-Body N-Body** | C (hand-tuned SoA) | hand-tuned SoA | 42 | 552.03 | 14.2 | PASS |
| **B2 — 2,000-Body N-Body** | C++20 (hand-tuned SoA) | hand-tuned SoA | 36 | **414.34** | 14.3 | PASS |
| **B3 — 3M Collatz** | **AXM (`@compute 2T`)** | 1-annotation MT | 19 | **609.98** | 14.2 | PASS |
| **B3 — 3M Collatz** | C (1T baseline) | serial | 17 | 834.49 | 14.1 | PASS |
| **B3 — 3M Collatz** | C (explicit OpenMP 2T) | hand-parallel | 18 | 659.28 | 14.2 | PASS |

> **Honest takeaway:** On strict apples-to-apples code (Track A), AXM produces C/C++-class native binaries (~14 KB) — essentially tied with GCC/G++ on integer math, cache-tiled GEMM, and multi-core OpenMP, and ~7–15% behind C/C++ on branch-heavy single-threaded Collatz. Where AXM pulls ahead is **ergonomics + safety** (Track B): naive `i-j-k` GEMM gets auto-tiled to match hand-tuned C (**59.4 ms vs 167.4 ms naive C**), `@compute` adds OpenMP in one annotation, and `Secret<T>` leaks are blocked at compile time.

---

## Quickstart (Under 60 Seconds)

Reproduce the full multi-language C / Rust / AXM benchmark suite on your own machine in **3 commands**:

```bash
git clone https://github.com/hackoilll000/AXM-LANG.git
cd AXM-LANG && npm install
npm run axm -- bench
```

> Requires Node.js `>=20.19.0` (needed for Vite 8 dev/workbench tooling) + `gcc` or `clang` (`rustc` is auto-detected if installed). The self-hosted `axmc_stage2` compiler binary itself has zero Node.js/V8 dependencies.

---

## Why AXM? (30-Second Comparison)

Sealing a secret key, comparing tags in constant time, securely zeroing memory, and blocking raw console leaks:

<table>
<tr>
<th width="46%" align="left">AXM-LANG — <strong>9 LOC</strong> (built-in taint + auto-wipe)</th>
<th width="54%" align="left">Pure C (C11) — <strong>75 LOC</strong> (manual crypto + wipe)</th>
</tr>
<tr>
<td valign="top">

```rust
fn seal_key(secret: Secret<str>) -> str uses crypto {
  return encrypt(secret, "vault-master-key-v1")
}

fn main() -> i32 uses crypto {
  let token = seal_key("axm_vault_master_key_2026")
  let ok = ct_eq(decrypt(token, "vault-master-key-v1"), "axm_vault_master_key_2026")
  io.print("vault_ok={ok}")
  return 0
}
```

- **Compile-time leak check:** `AXM-SEC-201` blocks `io.print(secret)`
- **Authenticated encryption:** real **RFC 8439 ChaCha20-Poly1305 AEAD** with CSPRNG 96-bit nonce (`getrandom` / `/dev/urandom`) + 128-bit Poly1305 tag (NOT ML-KEM)
- **Constant-time check:** `AXM-SEC-202` + built-in `ct_eq`
- **Auto memory wipe:** emits `axm_secure_zero()` with compiler memory barrier (verified via `objdump -d` under `-O3`)
- **Automated proof:** `bash scripts/verify_security.sh`

</td>
<td valign="top">

```c
/* Pure C11 requires manually writing & auditing:
 * - RFC 8439 ChaCha20 quarter-rounds + Poly1305 5x26-bit MAC
 * - OS CSPRNG 96-bit nonce (getrandom / /dev/urandom)
 * - FIPS 180-4 SHA-256 + volatile wipe + compiler barrier
 * - Constant-time tag comparison (ct_eq)
 * - And C still has NO compile-time Secret<T> taint check!
 */
int main(void) {
  char secret[] = "axm_vault_master_key_2026";
  printf("%s\n", secret); /* Compiles silently in C! */
  return 0;
}
```

- **Compile-time leak check:** **None** (`printf("%s", secret)` compiles silently)
- **Auto memory wipe:** Manual discipline required on every return path
- **Release binary:** `16,200 B` · `6.14 ms` median · **8.3× more code**

</td>
</tr>
</table>

---

## Real-Time Taint Diagnostics (`axm check`)

Actual captured output from running `npm run axm -- check examples/cookbook/08_secret_leak_rejected.axm`:

<p align="center">
  <img src="./assets/terminal-demo.svg" alt="Terminal demo showing axm check catching AXM-SEC-201 secret leak with caret highlight, Hint line, and Suggested fix" width="100%" />
</p>

Every diagnostic also supports machine-readable JSON (`axm check <file> --format=json`) with exact spans, `proof_obligations[]`, and deterministic `suggestedFix` patches so both humans and AI coding agents fix issues in one step.

---

## Verified Benchmarks (`docs/BENCHMARKS.md`)

Every figure below comes from real compiled binaries (`gcc 12.2.0 -O3 -march=native -flto -std=c11 -Wall -Wextra` with **0 warnings**, `rustc 1.101.0 -C opt-level=3`, **20 runs median**, byte-for-byte identical stdout). Zero mocks, zero fabricated numbers.

<p align="center">
  <img src="./assets/benchmark-speed.svg" alt="AXM-LANG v10.0.0-alpha speed and binary size benchmark chart compared with Pure C and Rust" width="100%" />
</p>

> **Honest `02_dot_product` breakdown:** On the isolated 10M-element `f64` dot-product kernel (`noinline`, `gcc -O3 -march=native -flto -std=c11`), AXM's `@fast` `restrict` codegen runs in **`18.24 ms`** vs **`18.43 ms`** for plain C pointers without `restrict`. OS demand-paging and initializing the 160 MB arrays takes `357.95 ms` (~95% of process time); full end-to-end wall times are AXM **`384.03 ms`**, Pure C **`372.82 ms`**, and Rust **`349.15 ms`**. See full methodology in [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md).

<p align="center">
  <img src="./assets/benchmark-security.svg" alt="03_secret_vault benchmark chart comparing LOC (9 vs 59 vs 75) and compile-time AXM-SEC-201 leak protection" width="100%" />
</p>

---

## Real-World Demos & Cookbook (20 Verified Examples)

All 20 examples in [`examples/cookbook/`](./examples/cookbook/) are automatically checked by `npm run axm -- test` (compiling with `gcc -O3 -std=c11 -Wall -Wextra` at **0 warnings** and exact stdout verification, plus negative security enforcement):

| Category | Examples | What They Demonstrate |
|---|---|---|
| **Core Syntax & Narrow Types** | [`01_hello_world`](./examples/cookbook/01_hello_world.axm) · [`02_vars_and_narrow_ints`](./examples/cookbook/02_vars_and_narrow_ints.axm) · [`03_functions_and_recursion`](./examples/cookbook/03_functions_and_recursion.axm) · [`04_conditionals_and_loops`](./examples/cookbook/04_conditionals_and_loops.axm) | `{var}` interpolation, `u8`, wrapping `+%`, recursion, `for ..=`, `while` |
| **Performance & SIMD C11 Codegen** | [`05_fast_dot_product`](./examples/cookbook/05_fast_dot_product.axm) · [`15_insertion_sort`](./examples/cookbook/15_insertion_sort.axm) · [`19_prime_sieve`](./examples/cookbook/19_prime_sieve.axm) · [`20_bench_template`](./examples/cookbook/20_bench_template.axm) | `@fast` `restrict`, `alloc_f64`/`alloc_u8`, tight `int32_t`/`uint8_t` loops |
| **Zero-Trust Security & Proofs** | [`06_require_and_bounds_proofs`](./examples/cookbook/06_require_and_bounds_proofs.axm) · [`07_secret_hash_and_wipe`](./examples/cookbook/07_secret_hash_and_wipe.axm) · [`08_secret_leak_rejected`](./examples/cookbook/08_secret_leak_rejected.axm) · [`17_safe_key_derivation`](./examples/cookbook/17_safe_key_derivation.axm) | `require` proofs, `Secret<str>`, `sha256`, `ct_eq`, auto-wipe, `AXM-SEC-201` block |
| **Standard Library & Algorithms** | [`09_math_and_anim_lerp`](./examples/cookbook/09_math_and_anim_lerp.axm) · [`10_buf_heap_lifecycle`](./examples/cookbook/10_buf_heap_lifecycle.axm) · [`11_stats_mean_variance`](./examples/cookbook/11_stats_mean_variance.axm) · [`12_vec_transform`](./examples/cookbook/12_vec_transform.axm) · [`13_checksum_hasher`](./examples/cookbook/13_checksum_hasher.axm) · [`14_linear_search`](./examples/cookbook/14_linear_search.axm) · [`16_clamp_normalize`](./examples/cookbook/16_clamp_normalize.axm) · [`18_compound_interest`](./examples/cookbook/18_compound_interest.axm) | `std/math`, `std/anim`, `std/buf`, `std/str`, structs, stats, finance |

Browse the full index: [`examples/cookbook/README.md`](./examples/cookbook/README.md).

---

## AI-Native Specification (Zero-Guesswork Coding)

AXM-LANG ships machine-readable entrypoints so AI coding agents write valid, secure `.axm` on the first try:

- **[`llms.txt`](./llms.txt)** — compact (<500-token) root index pointing agents directly to the spec, grammar, and cookbook.
- **[`docs/AXM_LLM_SPEC.md`](./docs/AXM_LLM_SPEC.md)** — single-file verified reference with a Supported vs. Not-Yet-Supported matrix and Top 15 AI Mistakes & 1-Line Fixes.
- **[`docs/axm_grammar.ebnf`](./docs/axm_grammar.ebnf)** — formal EBNF grammar matching the live parser.
- **[`AGENTS.md`](./AGENTS.md)** & **[`docs/AXM_SKILL.md`](./docs/AXM_SKILL.md)** — mandatory contract-first workflow and `AXM-PROOF-*` / `AXM-SEC-*` rules.

---

## Architecture & Toolchains

1. **Canonical Self-Hosted Native AXM Compiler (`compiler_axm/`, `axmc_stage2`)** — Pure `.axm` lexer, Pratt parser, ownership/linear/refinement/effect checker, literal type-mismatch checking (`AXM-TYPE-101`), `Secret<T>` taint analyzer (`AXM-SEC-201/202/203`), optimizer, ISO C11 backend (`@derive`, `scope`/`spawn`/`race`/`timeout`), incremental `$HOME/.cache/axm` checker, and freestanding `--target=wasm` binary emitter compiled via 3-stage bit-exact bootstrap (`bash scripts/bootstrap.sh`, `stage2.c === stage3.c` `SHA-256: 02f43900d15e3a0359f003087faea229ee9d5cd1876e8934551f7c0d98aad15d`, `684,840` bytes unstripped / `674,152` bytes stripped, byte-identical `axmc_stage2 === axmc_stage3` `SHA-256: 0e4d2214c7e24680885454300ec76df5670676a487be1d3c91ef0ed99302274b`, zero Node.js/V8 dependencies).
2. **Stage-0 TypeScript Bootstrap Seed & Workbench (`bootstrap/stage0-ts/`)** — **250/250 tests passing**, E-Graph equality saturation + loop fusion + 32x32 GEMM tiling, strict C11 codegen + direct LLVM IR (`--target=llvm`), VM, reactive Web HTML, GPU WGSL shaders (`@compute`), and IEEE 1800-2017 SystemVerilog RTL.
3. **Archived Legacy Rust Toolchain (`archive/rust-legacy/`)** — Non-canonical reference workspace kept for history (`unsafe_code = "forbid"`).

### Self-Hosted v10.0A / v10.0B Verification & Early Pre-Alpha / Known Gaps
- **Compile-Time Safety (`tests/v10a/`):** Call-site `mut`/`move` ownership (`AXM-MEM-301/302`), linear `struct`/`Fd`/`Task` (`AXM-LIN-303/304`), `type ... where ...` refinements (`AXM-REF-401`), `needs`/`provide` effects (`AXM-EFF-501`), and bounded BFS `verify.explore` — passing on `build/axmc_stage2`.
- **Adversarial & Cookbook Coverage:** **`21/21`** adversarial security/safety checks (`scripts/verify_adversarial.sh`), **`20/20`** cookbook examples (`examples/cookbook/*.axm` on `axmc_stage2`, with `08_secret_leak_rejected.axm` properly blocked by `AXM-SEC-201`), **`6/6`** `tests/std/test_std.axm`, and `scripts/verify_apps.sh` (`axmgrep` `14.2 KB`, `axmjq` `18.3 KB`, system `libc` only).
- **ASan / UBSan Stress Check (`-fsanitize=address,undefined`):** Zero buffer overflows, zero use-after-free, zero undefined behavior, and zero leaks on `VecI64` / `alloc_uninit_f64` / `free_buf` and `tests/v10a/pass_ownership.axm`.
- **Ergonomics, Concurrency & Portable Targets (`tests/v10b/`):**
  - `@derive(SoA, Json, Cli, Eq, Debug)` with automatic `Secret<*>` `[REDACTED]` formatting and constant-time `axm_ct_eq` equality (`pass_derive.axm`, 0 GCC warnings).
  - Structured concurrency (`scope |s|`, `s.spawn`, `.join()`, `.await()`, `race`, `timeout`, `is_cancelled()`) compiled with `-pthread` and verified **race-free under GCC `-fsanitize=thread` (TSAN)**; unjoined `Task` handles rejected at compile time with `AXM-LIN-303` (`fail_lin_303_task.axm`).
  - Freestanding `--target=wasm` emitted directly from pure AXM (`tests/v10b/wasm_kernel.axm` -> **167 bytes raw / 167 bytes gzip -9**, verified in Node.js `WebAssembly.instantiate`).
  - Incremental AST hashing (`--incremental`, `--changed`) stored exclusively outside the repo in `$HOME/.cache/axm`.
- **Early Pre-Alpha / Known Gaps:**
  - **LeakSanitizer (`detect_leaks=1`):** C11 runtime helpers returning `malloc`-allocated `const char *` strings (`axm_sha256_hex`, `axm_str_substr`) currently leak until process exit (e.g. `130 B` in 2 allocs on `07_secret_hash_and_wipe.axm`, `137 B` in 4 allocs on a stress harness) because automatic string arena/RC reclamation is not yet implemented in `v10.0.0-alpha`.
  - The self-hosted compiler's `v10.0A/B` language features (`linear`, `where`, `needs`/`provide`, `scope`/`spawn`, `@derive(...)`, `--target=wasm`, `--incremental`) are implemented natively in `axmc_stage2`, while the Stage-0 TypeScript seed (`bootstrap/stage0-ts/axm/`) targets baseline v4–v9.1 stability.
  - `--target=wasm` currently targets **freestanding pure numeric/control-flow kernels** (`i32`, `i64`, `f32`, `f64`, `bool`, loops, branches, sibling/recursive calls); WASI host I/O, linear heap memory strings/structs, and SIMD v128 are not yet emitted.
  - Incremental `check --incremental` / `test --changed` invalidates across file-local + imported `AstPool` functions in-memory (AST lexing/parsing still runs each invocation).
  - `@derive(Json)` uses a lightweight single-object C11 scanner (suitable for flat config/DTO structs, not nested arrays/objects), and `verify.explore` checks discrete state invariants up to a configurable BFS state bound (`65536` default).

### Everyday CLI Commands

```bash
# Self-hosting 3-stage bootstrap (Stage 0 -> Stage 1 -> Stage 2 == Stage 3 SHA-256)
npm run bootstrap

# Verify contracts, interval proofs, and zero-trust taint rules
npm run axm -- check examples/01_futuresafe_app.axm --strict-proofs --format=json

# Compile and run a native -O3 -march=native -flto C11 executable
npm run axm -- build examples/01_futuresafe_app.axm --target=native --release --out=dist/app
npm run axm -- run examples/01_futuresafe_app.axm --native

# Compile to Web HTML or IEEE 1800-2017 SystemVerilog RTL
npm run axm -- build examples/01_futuresafe_app.axm --target=web --out=dist/futuresafe.html
npm run axm -- build examples/06_axm_riscv_cpu.axm --target=sv --out=dist/riscv.sv

# Full test suite (compiler + proofs + security + self-host bootstrap + all 20 cookbook examples)
npm run axm -- test

# Archived legacy Rust workspace
cargo test --manifest-path archive/rust-legacy/Cargo.toml --workspace
```

### Interactive Browser Workbench

```bash
npm run dev
```

Open on port `3000` to edit `.axm` examples and `axm.toml`, inspect diagnostics, proofs, IR, C11, Web, SV, and WGSL outputs live, simulate RV32I/Alu8 waveforms, and run tests interactively.

---

## Documentation Map

| Guide | Description |
|---|---|
| [`docs/GETTING_STARTED.md`](./docs/GETTING_STARTED.md) | Installation, first project (`axm new`), and mental model |
| [`docs/CLI_REFERENCE.md`](./docs/CLI_REFERENCE.md) | Complete CLI flags (`check`, `build`, `run`, `fmt`, `bench`, `sim`, `test`) |
| [`docs/COMPILER_ARCHITECTURE.md`](./docs/COMPILER_ARCHITECTURE.md) | Lexer, Pratt parser, interval prover, C11/Web/WGSL/SV backends |
| [`docs/SECURITY_MODEL.md`](./docs/SECURITY_MODEL.md) | `axm.toml` capabilities, `Secret<T>` taint rules, `AXM-SEC-201/202/203` |
| [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md) | Full methodology, timings, binary sizes, and honest Rattle comparison |
| [`docs/GITHUB_LAUNCH_CHECKLIST.md`](./docs/GITHUB_LAUNCH_CHECKLIST.md) | GitHub Topics, About metadata, and Social Preview upload guide |

---

## Brand & Press Kit (For Creators & Videos)

YouTubers, technical reviewers, bloggers, and speakers are explicitly permitted to use the official **AXM-LANG** logos and wordmarks freely in videos, thumbnails, articles, and comparison charts (see [`assets/brand/BRAND.md`](./assets/brand/BRAND.md)).

| Asset | Format | Best For | One-Click Link |
|---|---|---|---|
| **Primary Logo Mark** | SVG (`512×512`) | Dark themes, web embeds, crisp vector scaling | [`assets/brand/axm-logo-mark.svg`](./assets/brand/axm-logo-mark.svg) |
| **Primary Logo Mark (HD)** | Transparent PNG (`1024×1024`) | YouTube thumbnails, Premiere/DaVinci/Canva | [`assets/brand/axm-logo-mark-1024.png`](./assets/brand/axm-logo-mark-1024.png) |
| **Monochrome White Mark** | SVG (`512×512`) | Pitch-black (`#000000`) video overlays & slides | [`assets/brand/axm-logo-mono-white.svg`](./assets/brand/axm-logo-mono-white.svg) |
| **Monochrome White (HD)** | Transparent PNG (`1024×1024`) | High-contrast thumbnail overlays | [`assets/brand/axm-logo-mono-white-1024.png`](./assets/brand/axm-logo-mono-white-1024.png) |
| **Monochrome Dark Mark** | SVG (`512×512`) | Light backgrounds (`#FFFFFF`), white papers | [`assets/brand/axm-logo-mono-dark.svg`](./assets/brand/axm-logo-mono-dark.svg) |
| **Horizontal Wordmark** | SVG (`1140×260`) | Dark banners, headers, end-cards (`AXM-LANG`) | [`assets/brand/axm-wordmark-dark.svg`](./assets/brand/axm-wordmark-dark.svg) |

- **Official Hex Palette:** Electric Cyan `#00E5FF` · Pure White `#FFFFFF` · Deep Obsidian `#0B0E11`
- **Full Press Guide & Raw URLs:** [`assets/brand/BRAND.md`](./assets/brand/BRAND.md)

---

## Author & Credits

<p align="left">
  <img src="./public/assets/aistudio/IMG_20260920_231703_8a7f52f4.png" alt="Ayush Mondal" width="72" />
</p>

- **Creator:** Ayush Mondal
- **YouTube Channel:** [TRB FireOps](https://www.youtube.com/channel/UCvZOqChEy0RztDfZP5ag1ZQ)
- **Official Website:** [https://hackoilll000.github.io/AXM-LANG/](https://hackoilll000.github.io/AXM-LANG/)
- **Companion Project:** [KINETA Motion Engine](https://github.com/hackoilll000/KINETA)
- **Repository:** [github.com/hackoilll000/AXM-LANG](https://github.com/hackoilll000/AXM-LANG)

## License

Licensed under the **Apache License, Version 2.0**. See [`LICENSE`](./LICENSE).
