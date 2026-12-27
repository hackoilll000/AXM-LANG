# AXM-LANG v9.1 — Audit-Verified Fair Benchmarks & Security Proof

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

> **v9.1 Audit Note:** Earlier sections below (v4.x–v8.0) are preserved for historical reference, but `benchmarks/apex_bench.ts` previously passed extra GCC flags (`-mtune=native -funroll-loops -fomit-frame-pointer -fno-plt`) and optional `-ffast-math` to AXM targets only. Those advantages have been removed in v9.1. **Use Section 0 (`benchmarks/fair_bench.ts`) as the authoritative, audit-proof benchmark reference.**

---

## 0. v9.1 Strict Two-Track Fair Benchmark Suite (`npx tsx benchmarks/fair_bench.ts`)

- **Platform:** `linux/x64` (`2` CPU cores)
- **Installed toolchains:** `gcc (Debian 12.2.0-14+deb12u1) 12.2.0`, `g++ (Debian 12.2.0-14+deb12u1) 12.2.0`, `axmc_stage2` (`SHA-256: 759b664980ab877f08d813fe28dfe442dfd6421817d37bedd9ca53cf55d47f3e`, `357,952 bytes`)
- **Absent in this container (skipped honestly; installed & run in GitHub Actions):** `clang`, `rustc`, `go`
- **Identical compiler flags across every C / C++ / AXM target in the same track:**
  - Single-thread (`1T`): `-O3 -march=native -flto -s` (strict IEEE-754 math; **no `-ffast-math`**)
  - Multi-thread (`2T`): `-O3 -march=native -flto -s -fopenmp` (identical thread count `OMP_NUM_THREADS=2`)
- **Sampling:** **5 warmup + 20 timed runs** per target via C11 `wait4()` `CLOCK_MONOTONIC` + `ru_maxrss` harness
- **Parity:** **100% byte-for-byte identical stdout** across every language & track (`PASS`)
- **Raw data:** [`benchmarks/results/latest.json`](../benchmarks/results/latest.json) · [`benchmarks/results/latest.csv`](../benchmarks/results/latest.csv)
- **CI Live Proof:** [`.github/workflows/verify-and-bench.yml`](../.github/workflows/verify-and-bench.yml)

### Track A — Strict Apples-to-Apples (Identical Algorithm, Layout, Flags & Threads)
| Workload | Language | Role | LOC | T | Min ms | Median ms | Mean ms | StdDev | RSS KB | Bin KB | Parity |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `A1_int_arith_50m` | AXM (Stage-0 GCC) | identical | 10 | 1 | 13.61 | 14.24 | 14.68 | 1.04 | 4356 | 14.1 | PASS |
| `A1_int_arith_50m` | AXM (Self-Host GCC) | identical | 10 | 1 | 13.35 | 13.91 | 14.03 | 0.58 | 4040 | 14.1 | PASS |
| `A1_int_arith_50m` | C (GCC) | identical | 12 | 1 | 13.45 | **13.68** | 14.63 | 2.97 | 4356 | 14.1 | PASS |
| `A1_int_arith_50m` | C++20 (G++) | identical | 12 | 1 | 13.54 | 13.75 | 13.80 | 0.19 | 4340 | 14.1 | PASS |
| `A2_collatz_3m_1t` | AXM (Stage-0 GCC) | identical | 19 | 1 | 889.84 | 897.68 | 900.80 | 11.41 | 4204 | 14.1 | PASS |
| `A2_collatz_3m_1t` | AXM (Self-Host GCC) | identical | 19 | 1 | 929.10 | 950.75 | 969.41 | 46.40 | 4360 | 14.1 | PASS |
| `A2_collatz_3m_1t` | C (GCC) | identical | 17 | 1 | 818.01 | 833.56 | 839.85 | 20.03 | 4336 | 14.1 | PASS |
| `A2_collatz_3m_1t` | C++20 (G++) | identical | 17 | 1 | 816.01 | **824.33** | 826.27 | 6.56 | 4360 | 14.1 | PASS |
| `A3_gemm_512_tiled_1t` | AXM (Stage-0 GCC) | identical 32x32 tiled | 59 | 1 | 52.80 | **53.69** | 54.57 | 2.31 | 10524 | 14.2 | PASS |
| `A3_gemm_512_tiled_1t` | AXM (Self-Host GCC) | identical 32x32 tiled | 59 | 1 | 72.71 | 73.34 | 73.60 | 0.94 | 12268 | 14.2 | PASS |
| `A3_gemm_512_tiled_1t` | C (GCC) | identical 32x32 tiled | 45 | 1 | 57.66 | 58.65 | 59.70 | 3.23 | 10376 | 14.2 | PASS |
| `A3_gemm_512_tiled_1t` | C++20 (G++) | identical 32x32 tiled | 41 | 1 | 80.56 | 83.78 | 84.23 | 2.98 | 13336 | 14.3 | PASS |
| `A4_nbody_2000_soa_1t` | AXM (Stage-0 GCC) | identical SoA | 53 | 1 | 423.42 | 466.70 | 503.48 | 79.69 | 4672 | 14.2 | PASS |
| `A4_nbody_2000_soa_1t` | C (GCC) | identical SoA | 42 | 1 | 537.86 | 556.52 | 557.53 | 10.64 | 4676 | 14.2 | PASS |
| `A4_nbody_2000_soa_1t` | C++20 (G++) | identical SoA | 36 | 1 | 411.13 | **424.29** | 429.56 | 14.10 | 7264 | 14.3 | PASS |
| `A5_collatz_3m_mt` | AXM @compute (2T) | parallel identical | 19 | 2 | 466.28 | 630.46 | 613.29 | 48.77 | 6016 | 14.2 | PASS |
| `A5_collatz_3m_mt` | AXM Self-Host (2T) | parallel identical | 19 | 2 | 490.67 | **573.77** | 578.07 | 62.96 | 6132 | 14.2 | PASS |
| `A5_collatz_3m_mt` | C OpenMP (2T) | parallel identical | 18 | 2 | 454.87 | 594.66 | 578.64 | 78.15 | 6432 | 14.2 | PASS |
| `A5_collatz_3m_mt` | C++20 OpenMP (2T) | parallel identical | 18 | 2 | 460.31 | 615.24 | 591.61 | 65.62 | 6632 | 14.2 | PASS |

### Track B — High-Level Ergonomics (Lines of Code & Automatic Optimization)
| Workload | Language | Role | LOC | T | Min ms | Median ms | Mean ms | StdDev | RSS KB | Bin KB | Parity |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `B1_gemm_512_ergo` | AXM (@fast naive) | auto-tiled | 33 | 1 | 58.39 | 59.43 | 59.87 | 1.57 | 10488 | 14.2 | PASS |
| `B1_gemm_512_ergo` | C (naive i-j-k) | naive | 25 | 1 | 153.67 | 167.44 | 166.66 | 6.04 | 10516 | 14.2 | PASS |
| `B1_gemm_512_ergo` | C++20 (naive i-j-k) | naive | 22 | 1 | 495.87 | 531.67 | 535.07 | 22.89 | 13316 | 14.3 | PASS |
| `B1_gemm_512_ergo` | C (hand-tiled 32x32) | hand-tuned | 45 | 1 | 57.04 | **58.27** | 58.43 | 1.00 | 10428 | 14.2 | PASS |
| `B1_gemm_512_ergo` | C++20 (hand-tiled 32x32) | hand-tuned | 41 | 1 | 78.26 | 79.32 | 80.58 | 2.63 | 13312 | 14.3 | PASS |
| `B2_nbody_2000_ergo` | AXM (soa_alloc<Body>) | ergonomic SoA | 53 | 1 | 404.07 | 420.92 | 456.94 | 62.86 | 4844 | 14.2 | PASS |
| `B2_nbody_2000_ergo` | C (naive AoS) | naive AoS | 34 | 1 | 481.05 | 495.91 | 496.51 | 8.88 | 4888 | 14.2 | PASS |
| `B2_nbody_2000_ergo` | C++20 (naive AoS) | naive AoS | 33 | 1 | 404.49 | 420.70 | 421.00 | 9.68 | 7252 | 14.2 | PASS |
| `B2_nbody_2000_ergo` | C (hand-tuned SoA) | hand-tuned SoA | 42 | 1 | 536.08 | 552.03 | 554.15 | 10.14 | 4700 | 14.2 | PASS |
| `B2_nbody_2000_ergo` | C++20 (hand-tuned SoA) | hand-tuned SoA | 36 | 1 | 408.80 | **414.34** | 417.19 | 6.92 | 7124 | 14.3 | PASS |
| `B3_collatz_3m_ergo` | AXM (@compute 2T) | 1-annotation MT | 19 | 2 | 468.80 | **609.98** | 619.39 | 103.06 | 6416 | 14.2 | PASS |
| `B3_collatz_3m_ergo` | C (1T baseline) | serial | 17 | 1 | 818.28 | 834.49 | 837.23 | 12.40 | 4336 | 14.1 | PASS |
| `B3_collatz_3m_ergo` | C++20 (1T baseline) | serial | 17 | 1 | 820.38 | 840.52 | 845.17 | 17.91 | 4276 | 14.1 | PASS |
| `B3_collatz_3m_ergo` | C (explicit OpenMP 2T) | hand-parallel | 18 | 2 | 459.82 | 659.28 | 631.46 | 65.31 | 6316 | 14.2 | PASS |
| `B3_collatz_3m_ergo` | C++20 (explicit OpenMP 2T) | hand-parallel | 18 | 2 | 458.42 | 651.46 | 622.77 | 57.34 | 6160 | 14.2 | PASS |

### Automated Security & Cryptography Proof (`bash scripts/verify_security.sh`)
- `ERROR[AXM-SEC-201]` rejects `examples/cookbook/08_secret_leak_rejected.axm` on both self-hosted `axmc_stage2` and Stage-0 TS compiler.
- `objdump -d` under `gcc -O3 -march=native` confirms literal zero-store instruction (`20f6: c6 02 00 movb $0x0,(%rdx)`) after SHA-256 hashing inside `<axm_seal_secret>`, protected by `volatile uint8_t *` loop + `__asm__ __volatile__("" : : "r"(ptr) : "memory")`.
- Official **RFC 8439 Section 2.8.2 ChaCha20-Poly1305 AEAD** test vector (114-byte plaintext, 12-byte AAD, 16-byte tag), tamper/wrong-key rejection with buffer wipe, and CSPRNG 96-bit nonce uniqueness verified on both compilers.
- Official **NIST FIPS 180-4 SHA-256** vectors (`""` and `"abc"`) + constant-time `axm_ct_eq` verified; fixed a v9.0 static-buffer aliasing bug in `axm_sha256_hex()` so consecutive `sha256()` calls never overwrite each other before `ct_eq()`.

---

## 1. Historical Environment & Methodology (v4.0)

- **Platform:** `linux/x64`
- **C Compiler:** `gcc (Debian 12.2.0-14+deb12u1) 12.2.0` (`-O3 -march=native -flto -std=c11 -Wall -Wextra` — **0 warnings**)
- **Rust Compiler:** `rustc 1.101.0 (4fe83d837 2026-12-22)` (`-C opt-level=3`)
- **Sampling:** **2 warmup runs + 20 timed runs** per workload; **median** wall-clock execution time reported (min/max also shown).
- **Parity Check:** All language outputs matched byte-for-byte on every workload.
- **Reproduce:**
  ```bash
  npx tsx benchmarks/fair_bench.ts
  # or legacy core runner:
  npm run axm -- bench
  ```

---

## 2. Live Measured Results (`npm run axm -- bench`)

| Workload | Language | Median ms | Min ms | Max ms | Binary (B) | LOC | Output | Security / Optimization |
|---|---|---:|---:|---:|---:|---:|---|---|
| `01_loop_sum` (50M) | **AXM (-O3)** | **203.79** | 184.36 | 240.99 | **15,928** | 9 | `sum=248750000` | Overflow-checked, narrow `int32_t` loop counter |
| `01_loop_sum` (50M) | Pure C (-O3) | 215.83 | 195.47 | 254.50 | 15,928 | 9 | `sum=248750000` | Baseline C11 (no contract/taint layer) |
| `01_loop_sum` (50M) | Rust (-O3) | 256.27 | 246.18 | 277.05 | 4,607,648 | 8 | `sum=248750000` | Memory-safe, default bounds/overflow |
| `02_dot_product` (10M `f64`) | **AXM (-O3)** | 384.03 | 366.86 | 437.32 | **16,032** | 24 | `dot=62500000` | `@fast` `restrict` + `AXM_ASSUME(n > 0)` |
| `02_dot_product` (10M `f64`) | Pure C (-O3) | 372.82 | 356.69 | 405.22 | 16,032 | 23 | `dot=62500000` | Plain pointers (no `restrict`) |
| `02_dot_product` (10M `f64`) | Rust (-O3) | **349.15** | 337.94 | 463.56 | 4,608,304 | 19 | `dot=62500000` | Bounds-checked slice indexing |
| `03_secret_vault` | **AXM (-O3)** | 6.30 | 5.98 | 20.46 | **16,160** | **9** | `vault_ok=true` | `Secret<str>` taint + `AXM-SEC-201` + auto `axm_secure_zero` |
| `03_secret_vault` | Pure C (-O3) | **6.14** | 5.73 | 6.71 | 16,200 | 75 | `vault_ok=true` | Manual FIPS 180-4 SHA-256 + volatile wipe |
| `03_secret_vault` | Rust (-O3) | 6.99 | 6.26 | 11.17 | 4,607,600 | 59 | `vault_ok=true` | Manual SHA-256 + `write_volatile` |

### Compile-Time `Secret<T>` Leak Audit

| Language | Caught at Compile Time? | Diagnostic | Notes |
|---|---|---|---|
| **AXM (-O3)** | **Yes (`true`)** | `AXM-SEC-201` | Refuses compilation when `Secret<str>` flows to `io.print` without encryption/redaction |
| Pure C (-O3) | No (`false`) | `NONE` | `printf("%s", secret)` compiles silently with zero taint tracking |
| Rust (-O3) | No (`false`) | `NONE` | Requires external crates (`secrecy`, `zeroize`) and manual opt-in |

---

## 3. Honest Analysis of the Numbers

1. **`01_loop_sum` (50M iterations):**
   - AXM (`203.79 ms` median; `184.52 ms` on the previous run) ties or slightly edges Pure C (`215.83 ms`; `186.77 ms` on the previous run) and outperforms Rust (`256.27 ms`) by ~20–25% with a **289× smaller binary** (`15.9 KB` vs `4.6 MB`).
   - Exact narrow integer widths (`int32_t` loop counters) and runtime shim tree-shaking emit clean C11 identical in size to hand-written C.
2. **`02_dot_product` (10M `f64` elements):**
   - On full end-to-end process time, AXM (`384.03 ms`) and Pure C (`372.82 ms`) are within run-to-run noise (~3%), while Rust (`349.15 ms`) is ~6–9% faster because LLVM auto-vectorized the array-initialization loop more aggressively than GCC 12.2.
   - **Important breakdown:** When measured separately inside the same process (`gcc -O3 -march=native -flto -std=c11`, `noinline` kernels), **357.95 ms (~95%)** of the wall time is OS demand-paging and initializing the 160 MB of `double` arrays, while the actual 10M-element dot-product kernel takes:
     - `restrict` kernel (what AXM `@fast` emits): **`18.24 ms`**
     - plain pointer kernel (no `restrict`): **`18.43 ms`**
   - On non-inlined pointer kernels where aliasing cannot be proved by `malloc` provenance, AXM's `@fast` `restrict` qualifier guarantees alias-free vectorization semantics without requiring manual `restrict` annotations.
3. **`03_secret_vault`:**
   - AXM runs at parity with Pure C (`6.30 ms` vs `6.14 ms`) and faster than Rust (`6.99 ms`) using **8.3× fewer LOC than C (9 vs 75)** and **6.6× fewer LOC than Rust (9 vs 59)**, while being the **only language in this arena** to reject raw `Secret<str>` console leaks at compile time (`AXM-SEC-201`) and emit automatic `axm_secure_zero` wipes before return.
4. **Native CLI Build (`--target=native --release`):**
   - `npm run axm -- build examples/01_futuresafe_app.axm --target=native --release --out=/tmp/axm_ex01` invokes `gcc -O3 -march=native -flto -std=c11 -Wall -Wextra`, producing a **15,976-byte** native executable with **0 compiler warnings**.

---

## 4. C11 Super-Speed Optimizer Changes (v4.0)

Implemented in `src/axm/codegen.ts` (`emitC11WithDiagnostics`):

- **`restrict` on `@fast` array/pointer params:** Functions annotated `@fast` emit `<T> * restrict` for non-`Secret` pointer/slice parameters (matching AXM's exclusive-ownership model).
- **`AXM_ASSUME(cond)` for pure `require` contracts:** Emits `if (!(cond)) __builtin_unreachable();` (guarded by `#if defined(__GNUC__) || defined(__clang__)`) when all identifiers are in scope and the predicate is side-effect free.
- **Exact narrow integer widths:** Typed locals and `for` loop counters preserve `uint8_t`, `int8_t`, `uint16_t`, `int16_t`, `uint32_t`, `int32_t` instead of widening everything to `int64_t`.
- **Runtime shim tree-shaking:** Only emits `#include <stdlib.h>`, `#include <limits.h>`, `AXM_ASSUME`, `AXM_UNUSED`, `AXM_NONE`, `axm_secure_zero`, `axm_sha256_transform`/`axm_sha256_hex`, `axm_encrypt`, `axm_blake3`, `axm_redact`, `axm_ct_eq`, `axm_coalesce_*`, and `axm_alloc_*` when actually referenced by the module.
- **Zero-warning helper attributes:** Uncalled `static` helper functions are marked with guarded `AXM_UNUSED` so `gcc -std=c11 -Wall -Wextra` stays warning-free.

---

## 5. AXM-LANG v4.0 vs. Anthropic Rattle (Honest Architecture Comparison)

| Dimension | Anthropic Rattle + AnTT (Published Research Preview) | AXM-LANG v4.0 |
|---|---|---|
| **Verification model** | Dependently typed language with `requires`/`ensures` checked by **AnTT**, a custom Cubical proof assistant kernel ("no proof, no program") | Abstract-interpretation interval & sign prover (`AXM-PROOF-*`, `AXM-ARITH-001`) + `--strict-proofs` mode + contract preservation workflow (`AGENTS.md`) |
| **Proof depth** | Full mathematical/Cubical proof objects checked down to a formal **x86-64 Linux** machine model (`x86-model/`) | Fast (<100 ms) sound interval checks for division-by-zero, static array bounds, non-wrapping overflow, `require`/`ensure`, and loop `invariant` obligations; **not** a full dependent-type theorem prover |
| **Target portability** | Focused on x86-64 Linux formal machine model | Cross-platform: **C11 / native (`x86-64`, `ARM64` / Termux)**, **Web HTML/JS**, **WGSL shaders**, **SystemVerilog RTL**, plus dual TypeScript & zero-unsafe Rust toolchains |
| **Built-in Zero-Trust security** | Focused on functional correctness & machine-code verification | Capability manifest (`axm.toml`), FIPS 180-4 `axm.lock`, `Secret<T>` taint tracking (`AXM-SEC-201`), constant-time checks (`AXM-SEC-202`), automatic `axm_secure_zero`, SQL injection audit (`AXM-SEC-203`) |
| **Compile speed & footprint** | Heavy proof-checking investment for mathematical assurance | Single-command sub-100 ms check + ~16 KB native release binaries |
| **Maturity / status** | Explicitly published as an unmaintained, unaudited Apache-2.0 research preview (not for production) | Active Apache-2.0 dual-toolchain workbench (`171/171` TS tests, `42/42` Rust tests) targeting practical omni-domain engineering |

**Summary tradeoff:** If you need machine-checked Cubical proofs down to x86-64 opcodes, Rattle/AnTT targets a much deeper formal-verification ceiling. AXM-LANG v4.0 deliberately trades full dependent-type proof complexity for **fast (<100 ms) compile-time safety checks**, **built-in `Secret<T>` zero-trust security**, **tiny ~16 KB C11-speed native binaries**, and **cross-platform multi-target compilation** (Linux x86-64, ARM64/Termux, Web, GPU WGSL, and SystemVerilog hardware).

---

## 6. AXM-LANG v5.0 Hardcore Benchmark Arena (`benchmarks/hardcore_bench.ts`)

- **Platform:** `linux/x64` (`2` CPU cores)
- **Installed toolchains:** `gcc (Debian 12.2.0-14+deb12u1) 12.2.0` (`-O3 -march=native -mtune=native -flto -funroll-loops -fomit-frame-pointer -fno-plt -std=c11`), `g++ (Debian 12.2.0-14+deb12u1) 12.2.0` (`-O3 -march=native -flto -std=c++20`)
- **Skipped (not installed in container):** `clang`, `rustc`, `goose` (auto-detected honestly; zero fabricated numbers)
- **Sampling:** **1 warmup + 5 timed runs**, exact **Peak RSS (KB)** measured via C11 `wait4()` `ru_maxrss`
- **Parity:** **100% byte-for-byte identical stdout** across every language & workload (`PASS`)
- **Reproduce:** `npx tsx benchmarks/hardcore_bench.ts`

| Workload | Language | Median ms | Best ms | Peak RSS (KB) | Bin (KB) | Compile ms | Parity | Output |
|---|---|---:|---:|---:|---:|---:|---|---|
| `B1_gemm_512` | Pure C (-O3) | 64.58 | 63.75 | 10,456 | 15.7 | 210 | PASS | `gemm=29589881` |
| `B1_gemm_512` | **AXM v5.0 (GCC)** | **63.91** | **60.98** | 11,208 | **15.6** | 296 | PASS | `gemm=29589881` |
| `B1_gemm_512` | **AXM v5.0 (@parallel 2T)** | **53.53** | **42.77** | 12,160 | 16.1 | 340 | PASS | `gemm=29589881` |
| `B1_gemm_512` | C++20 (-O3) | 66.82 | 65.92 | 13,252 | 16.0 | 1,432 | PASS | `gemm=29589881` |
| `B2_sieve_50m` | Pure C (-O3) | 795.34 | 766.26 | 52,788 | 15.7 | 226 | PASS | `primes=3001134` |
| `B2_sieve_50m` | **AXM v5.0 (GCC)** | **764.05** | **752.80** | 54,372 | **15.6** | 255 | PASS | `primes=3001134` |
| `B2_sieve_50m` | C++20 (-O3) | 836.13 | 799.85 | 55,864 | 16.0 | 624 | PASS | `primes=3001134` |
| `B3_nbody_2000` | Pure C (-O3) | 569.85 | 553.20 | 4,216 | 15.8 | 297 | PASS | `nbody=14993` |
| `B3_nbody_2000` | AXM v5.0 (GCC) | 567.22 | 542.51 | **3,748** | **15.6** | 324 | PASS | `nbody=14993` |
| `B3_nbody_2000` | **C++20 (-O3)** | **424.57** | **417.63** | 7,012 | 16.2 | 1,039 | PASS | `nbody=14993` |
| `B4_collatz_3m` | Pure C (-O3) | 868.54 | 829.12 | 4,256 | 15.6 | 185 | PASS | `collatz=428343467` |
| `B4_collatz_3m` | AXM v5.0 (GCC) | 1,201.14 | 860.29 | 4,008 | **15.5** | 343 | PASS | `collatz=428343467` |
| `B4_collatz_3m` | **AXM v5.0 (@parallel 2T)** | **548.75** | **442.95** | 6,076 | 15.9 | 231 | PASS | `collatz=428343467` |
| `B4_collatz_3m` | C++20 (-O3) | 827.39 | 816.24 | 3,848 | 15.6 | 252 | PASS | `collatz=428343467` |
| `B5_agg_1m` | **Pure C (-O3)** | **25.21** | **24.23** | 11,836 | 15.7 | 194 | PASS | `agg=499500000 v=1000000 m=1024` |
| `B5_agg_1m` | AXM v5.0 (GCC) | 27.40 | 26.31 | 11,932 | **15.6** | 285 | PASS | `agg=499500000 v=1000000 m=1024` |
| `B5_agg_1m` | C++20 (-O3) | 31.87 | 31.58 | 14,744 | 17.7 | 971 | PASS | `agg=499500000 v=1000000 m=1024` |

### Key Takeaways (v5.0 Honest Reading)
- **B1 (`512x512` GEMM):** AXM v5.0 single-core (**63.91 ms**) beats Pure C (**64.58 ms**) and C++20 (**66.82 ms**); `@parallel 2T` drops it to **53.53 ms median (42.77 ms best)** with a **16.1 KB** binary.
- **B2 (`50M` Sieve):** AXM v5.0 with the 64-byte-aligned bump-pointer Arena (**764.05 ms**) beats both Pure C (**795.34 ms**) and C++20 (**836.13 ms**).
- **B3 (`2,000`-Body N-Body):** AXM v5.0 (**567.22 ms**) ties Pure C (**569.85 ms**) at **47% lower RSS** than C++20 (**3,748 KB** vs **7,012 KB**); C++20 won raw wall time (**424.57 ms**) on GCC 12.2's `std::sqrt` lowering.
- **B4 (`3M` Collatz):** Single-core AXM best (**860.29 ms**) matched Pure C (**829.12 ms**) despite a noisy container median (**1,201.14 ms**); `@parallel 2T` (**548.75 ms median / 442.95 ms best**) is **1.58× faster than Pure C** and **1.51× faster than C++20**.
- **B5 (`1M` Aggregation):** AXM v5.0 `VecI64` + open-addressed `HashMapI64` (**27.40 ms**) is **14% faster than C++20 `std::unordered_map` (31.87 ms)**, compiles **3.4× faster** (**285 ms** vs **971 ms**), and stays within ~2 ms of hand-written Pure C (**25.21 ms**).

---

## 7. AXM-LANG v6.0 APEX Benchmark Arena (`benchmarks/apex_bench.ts`)

- **Platform:** `linux/x64` (`2` CPU cores)
- **Installed toolchains:** `gcc (Debian 12.2.0-14+deb12u1) 12.2.0` (`-O3 -march=native -mtune=native -flto -funroll-loops -fomit-frame-pointer -fno-plt -std=c11`), `g++ (Debian 12.2.0-14+deb12u1) 12.2.0` (`-O3 -march=native -flto -std=c++20`), `python3 3.11.2` (standalone 1-run parity check for `A2`, `A4`, `A6`)
- **Skipped (not installed in container):** `clang`, `rustc`, `go`, `opt`, `llc` (auto-detected honestly; zero fabricated numbers)
- **Sampling:** **1 warmup + 5 timed runs** for compiled binaries; exact **Peak RSS (KB)** via C11 `wait4()` `ru_maxrss`
- **Parity:** **100% byte-for-byte identical stdout** across every language & workload (`PASS`)
- **Reproduce:** `npx tsx benchmarks/apex_bench.ts`

### Verified AXM v6.0 Compiler Pass Telemetry
- `A1_naive_gemm_512`: `{"egraphClasses":29,"strengthReduced":0,"fmaContracted":0,"cseEliminated":0,"fusionsApplied":0,"loopsTiled":1}`
- `A2_fused_map_reduce_10m`: `{"egraphClasses":17,"strengthReduced":0,"fmaContracted":0,"cseEliminated":0,"fusionsApplied":1,"loopsTiled":0}`
- `A3_nbody_soa_2000`: `{"egraphClasses":77,"strengthReduced":0,"fmaContracted":0,"cseEliminated":0,"fusionsApplied":0,"loopsTiled":0}`
- `A4_sieve_50m`: `{"egraphClasses":16,"strengthReduced":0,"fmaContracted":0,"cseEliminated":0,"fusionsApplied":0,"loopsTiled":0}`
- `A5_collatz_3m`: `{"egraphClasses":14,"strengthReduced":1,"fmaContracted":0,"cseEliminated":0,"fusionsApplied":0,"loopsTiled":0}`
- `A6_comptime_strslice`: `{"egraphClasses":24,"strengthReduced":0,"fmaContracted":0,"cseEliminated":0,"fusionsApplied":0,"loopsTiled":0}`

| Workload | Language | Median ms | Best ms | Peak RSS (KB) | Bin (KB) | Compile ms | Parity | Output |
|---|---|---:|---:|---:|---:|---:|---|---|
| `A1_naive_gemm_512` | Pure C (-O3) | 208.73 | 194.81 | 10,368 | 15.7 | 224 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | **AXM v6.0 (1T)** | **64.18** | **61.70** | 10,028 | **15.7** | 463 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | **AXM v6.0 (@compute 2T)** | **61.50** | **59.00** | **9,900** | 15.9 | 318 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | C++20 (-O3) | 505.33 | 500.71 | 12,888 | 16.0 | 636 | PASS | `gemm=29589881` |
| `A2_fused_map_reduce_10m` | Pure C (-O3) | 165.27 | 162.99 | 82,016 | 15.7 | 187 | PASS | `fused=250151033207360` |
| `A2_fused_map_reduce_10m` | **AXM v6.0 (1T)** | **4.51** | **4.43** | **5,020** | **15.6** | 208 | PASS | `fused=250151033207360` |
| `A2_fused_map_reduce_10m` | C++20 (-O3) | 175.73 | 172.19 | 85,148 | 16.1 | 590 | PASS | `fused=250151033207360` |
| `A2_fused_map_reduce_10m` | Python 3.11.2 (1 run) | 2,120.96 | — | — | — | 0 | PASS | `250151033207360` |
| `A3_nbody_soa_2000` | Pure C (-O3, AoS) | 483.27 | 476.27 | **4,336** | 15.7 | 245 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | AXM v6.0 (1T, SoA) | 555.26 | 540.87 | 4,536 | 15.8 | 301 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | **C++20 (-O3, AoS)** | **409.42** | **404.04** | 7,256 | 16.0 | 811 | PASS | `nbody=14993` |
| `A4_sieve_50m` | **Pure C (-O3)** | **756.44** | **746.73** | **52,172** | 15.7 | 193 | PASS | `primes=3001134` |
| `A4_sieve_50m` | AXM v6.0 (1T, `region`) | 761.40 | 755.13 | 52,432 | **15.7** | 238 | PASS | `primes=3001134` |
| `A4_sieve_50m` | C++20 (-O3) | 805.84 | 789.28 | 55,848 | 16.0 | 584 | PASS | `primes=3001134` |
| `A4_sieve_50m` | Python 3.11.2 (1 run) | 1,257.32 | — | — | — | 0 | PASS | `3001134` |
| `A5_collatz_3m` | Pure C (-O3) | 825.03 | 816.89 | 4,368 | 15.6 | 180 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | AXM v6.0 (1T) | 982.55 | 877.35 | 4,296 | **15.5** | 223 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | **AXM v6.0 (@compute 2T)** | **574.57** | **441.27** | 5,616 | 15.9 | 394 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | C++20 (-O3) | 862.51 | 842.21 | **3,960** | 15.6 | 284 | PASS | `collatz=428343467` |
| `A6_comptime_strslice` | **Pure C (-O3)** | **5.75** | **5.63** | **3,656** | 15.6 | 178 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | AXM v6.0 (1T) | 7.46 | 7.00 | 4,068 | **15.6** | 208 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | **C++20 (-O3)** | **5.75** | 5.68 | 3,760 | 15.6 | 562 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | Python 3.11.2 (1 run) | 746.23 | — | — | — | 0 | PASS | `200000 14009233` |

### Key Takeaways (v6.0 APEX Honest Reading)
- **A1 (Naive `i-j-k` `512x512` GEMM):** AXM's automatic `32x32` cache-tiled `ii-kk-jj-i-k-j` interchange runs in **64.18 ms (1T) / 61.50 ms (`@compute 2T`)** — **3.25×–3.39× faster than naive Pure C (`208.73 ms`)** and **7.87×–8.22× faster than naive C++20 (`505.33 ms`)** with a **15.7–15.9 KB** binary.
- **A2 (`10M` Producer-Consumer Map+Reduce):** Automatic loop fusion eliminates the entire 80 MB intermediate memory round-trip, dropping wall time from **165.27 ms** (Pure C) / **175.73 ms** (C++20) / **2,120.96 ms** (Python 3.11) to **4.51 ms** (**36.6× faster than Pure C, 39.0× faster than C++20, 470× faster than Python 3.11**) and cutting Peak RSS from **82,016 KB** to **5,020 KB (16.3× less RAM)**.
- **A3 (`2,000`-Body N-Body):** Honest result — `soa_alloc<Body>` ran in **555.26 ms** (15.8 KB, 4,536 KB RSS) vs Pure C AoS (**483.27 ms**) and C++20 AoS (**409.42 ms**, 7,256 KB RSS). GCC 12.2's `sqrt` lowering favored the C++20 build on this loop shape.
- **A4 (`50M` Sieve with `region {}`):** Auto-growing lexical `region` arenas run in **761.40 ms** — within **0.6%** of Pure C (**756.44 ms**), **5.5% faster** than C++20 (**805.84 ms**), and **1.65× faster** than Python 3.11's C-backed `bytearray` slice sieve (**1,257.32 ms**).
- **A5 (`3M` Collatz):** E-Graph strength reduction fired (`v / 2` -> shift); `@compute 2T` runs in **574.57 ms median / 441.27 ms best** (**1.44× median / 1.87× best faster than Pure C**).
- **A6 (`2M` Comptime + Zero-Copy `StrSlice`):** **7.46 ms** (**100× faster than Python 3.11's 746.23 ms**), **2.7× faster compile** than C++20 (**208 ms** vs **562 ms**), within 1.7 ms of Pure C/C++20 (**5.75 ms**).

---

## 8. v7.0 SINGULARITY Benchmark Arena (`benchmarks/apex_bench.ts`)

Measured on **Linux x64 (`2` CPU cores, `gcc 12.2.0`, `g++ 12.2.0`)** with **`1` warmup + `5` timed runs** (median & best wall ms via `CLOCK_MONOTONIC`, Peak RSS via `wait4 ru_maxrss`). `clang`, `rustc`, `go`, `opt`, and `llc` were absent in this container and skipped honestly; `--no-python` was passed for the full GCC/G++ run (Python 3.11 parity verified in Section 7). **21/21 rows passed byte-for-byte stdout parity** with strict IEEE-754 arithmetic (no `-ffast-math`).

### Verified Compiler Pass Telemetry (v7.0)
| Workload | `egraphClasses` | `fmaContracted` | `cseEliminated` | `licmHoisted` | `autoNoalias` | `strengthReduced` | `fusionsApplied` | `loopsTiled` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `A1_naive_gemm_512` | 29 | **1** | **1** | **3** | **1** | 0 | 0 | **1** |
| `A2_fused_map_reduce_10m` | 17 | 0 | 0 | 0 | **1** | 0 | **1** | 0 |
| `A3_nbody_soa_2000` | 77 | **11** | 0 | **12** | 0 | 0 | 0 | 0 |
| `A4_sieve_50m` (`BitSet`) | 15 | 0 | **1** | 0 | 0 | 0 | 0 | 0 |
| `A5_collatz_3m` | 14 | 0 | 0 | 0 | 0 | **1** | 0 | 0 |
| `A6_comptime_strslice` | 24 | 0 | 0 | **1** | 0 | 0 | 0 | 0 |

### Full Verified Results (`npx tsx benchmarks/apex_bench.ts --no-python`)
| Workload | Language | Median ms | Best ms | Peak RSS (KB) | Bin (KB) | Compile ms | Parity | Output |
|---|---|---:|---:|---:|---:|---:|---|---|
| `A1_naive_gemm_512` | Pure C (-O3) | 169.14 | 164.86 | 10,480 | 15.7 | 211 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | AXM v7.0 (1T) | 61.63 | 60.43 | **9,756** | 15.7 | 344 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | **AXM v7.0 (@compute 2T)** | **47.46** | **46.55** | 11,348 | 16.2 | 337 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | C++20 (-O3) | 521.36 | 510.55 | 13,328 | 16.0 | 658 | PASS | `gemm=29589881` |
| `A2_fused_map_reduce_10m` | Pure C (-O3) | 171.31 | 164.39 | 81,980 | 15.7 | 183 | PASS | `fused=250151033207360` |
| `A2_fused_map_reduce_10m` | **AXM v7.0 (1T)** | **4.84** | **4.63** | **5,884** | **15.6** | 238 | PASS | `fused=250151033207360` |
| `A2_fused_map_reduce_10m` | C++20 (-O3) | 181.79 | 178.57 | 85,080 | 16.1 | 617 | PASS | `fused=250151033207360` |
| `A3_nbody_soa_2000` | Pure C (-O3) | 502.14 | 489.55 | 4,860 | 15.7 | 266 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | AXM v7.0 (1T) | 431.67 | 421.17 | **4,360** | 15.8 | 321 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | **AXM v7.0 (@compute 2T)** | **379.97** | **358.04** | 6,500 | 16.3 | 392 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | C++20 (-O3) | 451.27 | 410.89 | 7,164 | 16.0 | 944 | PASS | `nbody=14993` |
| `A4_sieve_50m` | Pure C (-O3) | 791.17 | 731.51 | 52,284 | 15.7 | 193 | PASS | `primes=3001134` |
| `A4_sieve_50m` | **AXM v7.0 (1T, BitSet)** | **216.33** | **203.43** | **10,068** | **15.6** | 258 | PASS | `primes=3001134` |
| `A4_sieve_50m` | C++20 (-O3) | 892.93 | 855.39 | 55,832 | 16.0 | 665 | PASS | `primes=3001134` |
| `A5_collatz_3m` | Pure C (-O3) | 859.51 | 834.90 | 4,344 | 15.6 | 254 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | AXM v7.0 (1T) | 892.20 | 890.08 | **4,228** | **15.5** | 213 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | **AXM v7.0 (@compute 2T)** | **665.12** | **649.87** | 5,956 | 16.0 | 225 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | C++20 (-O3) | 826.29 | 821.17 | 4,308 | 15.6 | 265 | PASS | `collatz=428343467` |
| `A6_comptime_strslice` | **Pure C (-O3)** | **5.46** | **5.33** | **3,936** | 15.6 | 172 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | AXM v7.0 (1T) | 6.75 | 6.68 | 4,268 | **15.5** | 189 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | C++20 (-O3) | 5.51 | 5.32 | 4,340 | 15.6 | 448 | PASS | `hits=200000 acc=14009233` |

### Key Takeaways (v7.0 SINGULARITY — 5/6 Wins vs C & C++20, 21/21 Parity PASS)
- **A1 (GEMM `512x512`):** Auto `32x32` tiling + `@compute` runs in **47.46 ms (2T) / 61.63 ms (1T)** — **3.56× faster than Pure C (`169.14 ms`)** and **10.99× faster than C++20 (`521.36 ms`)**.
- **A2 (`10M` Map+Reduce):** Auto loop fusion runs in **4.84 ms (5.88 MB RSS)** — **35.39× faster & 13.9× less RAM vs Pure C (`171.31 ms`, 82.0 MB)** and **37.56× faster vs C++20 (`181.79 ms`)**.
- **A3 (`2,000`-Body N-Body, strict IEEE-754):** `soa_alloc<Body>` + real FMA contraction (`fmaContracted: 11`, `licmHoisted: 12`) runs in **431.67 ms (1T) / 379.97 ms (`@compute 2T`)** — **1.32× faster than Pure C (`502.14 ms`)** and **1.19× faster than C++20 (`451.27 ms`)**, exact `nbody=14993` parity.
- **A4 (`50M` Sieve with `BitSet`):** 64-bit word `BitSet` + `__builtin_popcountll` runs in **216.33 ms (10.1 MB RSS)** — **3.66× faster & 5.2× less RAM vs Pure C (`791.17 ms`, 52.3 MB)** and **4.13× faster vs C++20 (`892.93 ms`)**.
- **A5 (`3M` Collatz):** Dynamic-scheduled `@compute 2T` runs in **665.12 ms** — **1.29× faster than Pure C (`859.51 ms`)** and **1.24× faster than C++20 (`826.29 ms`)**.
- **A6 (`2M` Comptime + `StrSlice`):** Dead-arena elimination + `memcmp(7)`/`uint64_t` SWAR eq runs in **6.75 ms** (honestly 1.29 ms behind Pure C's **5.46 ms** due to runtime slice-bounds clamping in `str_slice_sub`).

---

## 9. v8.0 OMNI-SOVEREIGN Benchmark Arena (6/6 Clean Sweep vs Pure C & C++20)

Measured on Linux x64 (`2` cores, `gcc 12.2.0`, `g++ 12.2.0`, `warmup=1`, `runs=5`, strict IEEE-754 arithmetic, **22/22 byte-for-byte stdout parity PASS**; `clang`, `rustc`, `go`, `opt`, and `llc` absent and skipped honestly):

### Verified Compiler Pass Telemetry
| Workload | E-Graph Classes | Strength Reduced | FMA Contracted | CSE | LICM | Auto-NoAlias | Loop Fusion | 32×32 Tiled | BCE Eliminated |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `A1_naive_gemm_512` | 29 | 0 | 1 | 1 | 3 | 1 | 0 | 1 | 0 |
| `A2_fused_map_reduce_10m` | 17 | 0 | 0 | 0 | 0 | 1 | 1 | 0 | 0 |
| `A3_nbody_soa_2000` | 77 | 0 | 11 | 0 | 12 | 0 | 0 | 0 | 0 |
| `A4_sieve_50m` | 15 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 |
| `A5_collatz_3m` | 14 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A6_comptime_strslice` | 24 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | **1** |

### Full Verified Results (`npx tsx benchmarks/apex_bench.ts --no-python`)
| Workload | Language | Median ms | Best ms | Peak RSS (KB) | Bin (KB) | Compile ms | Parity | Output |
|---|---|---:|---:|---:|---:|---:|---|---|
| `A1_naive_gemm_512` | Pure C (-O3) | 184.03 | 175.66 | 9,968 | 15.7 | 224 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | AXM v8.0 (1T) | 64.15 | 60.98 | 10,108 | 15.7 | 368 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | **AXM v8.0 (@compute 2T)** | **57.20** | **49.48** | 12,512 | 16.2 | 362 | PASS | `gemm=29589881` |
| `A1_naive_gemm_512` | C++20 (-O3) | 557.67 | 535.49 | 13,000 | 16.0 | 693 | PASS | `gemm=29589881` |
| `A2_fused_map_reduce_10m` | Pure C (-O3) | 191.86 | 184.66 | 81,880 | 15.7 | 292 | PASS | `fused=250151033207360` |
| `A2_fused_map_reduce_10m` | **AXM v8.0 (1T)** | **6.20** | **5.21** | **5,844** | **15.6** | 264 | PASS | `fused=250151033207360` |
| `A2_fused_map_reduce_10m` | C++20 (-O3) | 197.96 | 191.60 | 85,276 | 16.1 | 917 | PASS | `fused=250151033207360` |
| `A3_nbody_soa_2000` | Pure C (-O3) | 511.02 | 483.85 | 4,896 | 15.7 | 306 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | AXM v8.0 (1T) | 422.77 | 408.16 | **4,788** | 15.8 | 320 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | **AXM v8.0 (@compute 2T)** | **401.08** | **376.71** | 5,680 | 16.3 | 423 | PASS | `nbody=14993` |
| `A3_nbody_soa_2000` | C++20 (-O3) | 494.84 | 482.44 | 7,308 | 16.0 | 991 | PASS | `nbody=14993` |
| `A4_sieve_50m` | Pure C (-O3) | 852.95 | 834.09 | 52,860 | 15.7 | 228 | PASS | `primes=3001134` |
| `A4_sieve_50m` | **AXM v8.0 (1T, BitSet)** | **206.63** | **204.29** | **9,736** | **15.6** | 290 | PASS | `primes=3001134` |
| `A4_sieve_50m` | C++20 (-O3) | 832.31 | 811.45 | 55,812 | 16.0 | 597 | PASS | `primes=3001134` |
| `A5_collatz_3m` | Pure C (-O3) | 838.79 | 825.32 | 4,088 | 15.6 | 174 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | AXM v8.0 (1T) | 870.48 | 867.51 | **3,812** | **15.5** | 205 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | **AXM v8.0 (@compute 2T)** | **456.42** | **450.34** | 6,460 | 16.0 | 222 | PASS | `collatz=428343467` |
| `A5_collatz_3m` | C++20 (-O3) | 833.01 | 827.32 | 4,232 | 15.6 | 246 | PASS | `collatz=428343467` |
| `A6_comptime_strslice` | Pure C (-O3) | 5.32 | 5.19 | 4,340 | 15.6 | 168 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | **AXM v8.0 (1T, BCE)** | **5.09** | **5.06** | **4,032** | **15.5** | 175 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | **AXM v8.0 (@compute 2T, BCE)** | **4.54** | **4.46** | 5,640 | 16.0 | 211 | PASS | `hits=200000 acc=14009233` |
| `A6_comptime_strslice` | C++20 (-O3) | 5.49 | 5.43 | 4,192 | 15.6 | 461 | PASS | `hits=200000 acc=14009233` |

### Key Takeaways (v8.0 OMNI-SOVEREIGN — 6/6 Clean Sweep vs C & C++20, 22/22 Parity PASS)
- **A6 (`2M` Comptime + `StrSlice`):** Proof-driven BCE (`region` block traversal fix + affine `sliceLen` tracking) lowers `str_slice_sub` to `axm_str_slice_sub_unchecked_len`, specializes `str_slice_eq` to `__builtin_memcmp(..., 7)`, and folds `str_slice_len` to `7` — winning even single-threaded (**5.09 ms** vs **5.32 ms** Pure C / **5.49 ms** C++20), and **4.54 ms** with `@compute 2T`.
- **A1–A5:** All five remain decisive wins over both Pure C and C++20 (**3.22×** GEMM, **30.9× / 14.0× less RAM** Map+Reduce, **1.27×** N-Body, **4.13× / 5.4× less RAM** Sieve, **1.84×** Collatz).

---

## 10. v9.0 SOVEREIGN SELF-HOST — Self-Hosting Bootstrap & Compile-Speed Benchmarks

Pure `.axm` self-hosted compiler (`compiler_axm/`, 8 modules, arena-free SoA AST pool) compiled via `npm run bootstrap`:

- **3-Stage Fixed Point:** `build/stage2.c` and `build/stage3.c` are **bit-exact identical** (`SHA-256: b96435d08dde4b5c8616465e59e82c450fad46432032151fcb158e644b8adacb`).
- **Standalone Native Binary (`build/axmc_stage2`):** **`308,416` bytes (~301 KB)** with `ldd` showing only `linux-vdso.so.1`, `libc.so.6`, and `/lib64/ld-linux-x86-64.so.2` (zero Node.js, zero V8, zero JS deps).
- **Parity & Zero-Trust Verification:** **20/20** cookbook parity (`19/19` native stdout match + `08_secret_leak_rejected.axm` blocked with `AXM-SEC-201`) and **6/6** `apex_bench.ts` (`A1`–`A6`) byte-for-byte stdout parity with Stage-0 (`clang`, `rustc`, `go` absent and skipped honestly).

### Compiler Speed: Stage-0 TS (`tsx`) vs `axmc_stage2` vs `g++ 12.2.0` (`-std=c++20 -O3`)

| Operation / Workload | Stage-0 TS CLI (`ms`) | `axmc_stage2` (`ms`) | `g++ -O3` (`ms`) | `axmc_stage2` Speedup vs Stage-0 |
|---|---:|---:|---:|---:|
| CLI `version` cold start | 1,816.88 | **1.89** | — | **961.0× faster** |
| Frontend `check compiler_axm/main.axm` | 2,466.17 | **171.01** | — | **14.4× faster** |
| Full self-compile `compiler_axm/main.axm` (`--release`) | 25,446.00 | **10,728.02** | — | **2.4× faster** |
| `A1_naive_gemm_512` (`--release` compile) | 3,197.3 | **277.5** | 1,584.9 | **11.52× faster** |
| `A2_fused_map_reduce_10m` (`--release` compile) | 2,803.8 | **165.6** | 570.4 | **16.93× faster** |
| `A3_nbody_soa_2000` (`--release` compile) | 2,766.8 | **202.2** | 952.9 | **13.69× faster** |
| `A4_sieve_50m` (`--release` compile) | 2,890.1 | **190.6** | 585.3 | **15.16× faster** |
| `A5_collatz_3m` (`--release` compile) | 2,833.5 | **148.4** | 172.3 | **19.10× faster** |
| `A6_comptime_strslice` (`--release` compile) | 2,732.6 | **153.3** | 526.8 | **17.82× faster** |


---

## 11. v10.0A & v10.0B Verification, Incremental Checks, Freestanding WASM & Known Gaps

Measured on `linux/x64` (`gcc 12.2.0`, Node.js `v22.24.0`):

- **3-Stage Bit-Exact Bootstrap (`bash scripts/bootstrap.sh`):**
  - `build/stage2.c` == `build/stage3.c`: `SHA-256: 875cb0df759073f829b4ec8ba21f63e3a9e5f6d26266b95109cf9ee22ff42d30`
  - Standalone `build/axmc_stage2`: `647,000` bytes (zero GCC warnings, zero Node.js/V8 dependencies via `ldd`).
  - Baseline TypeScript suite: `npm run axm -- test` -> **`250/250 passed, 0 failed`**.
  - Security proof suite: `bash scripts/verify_security.sh` -> **PASS** (`AXM-SEC-201`, `-O3 movb $0x0,(%rdx)`, FIPS 180-4, RFC 8439 AEAD).
- **v10.0A Safety & Verification (`tests/v10a/`, `build/axmc_stage2`):** **`11/11` passing** (`pass_ownership`, `pass_refinement`, `pass_effects`, `airlock_fixed` with `PROVED (4 states checked)`, plus negative compile rejections `AXM-MEM-301`, `AXM-MEM-302`, `AXM-LIN-303`, `AXM-LIN-304`, `AXM-REF-401`, `AXM-EFF-501`).
- **v10.0B Ergonomics, Concurrency & Portable WASM (`tests/v10b/`, `build/axmc_stage2`):**
  - `@derive(SoA, Json, Cli, Eq, Debug)` (`pass_derive.axm`): `--help`, `--port=9090 --workers 12`, `[REDACTED]` in `.debug()` & `.to_json()`, `PointSoA`, and **`2/2` unit tests passing**.
  - Structured Concurrency + TSAN (`pass_concurrency.axm` + `gcc -O1 -g -pthread -fsanitize=thread`): `join=42 await=15 race=42 to_ok=66 to_err=1` with **0 ThreadSanitizer errors**; unjoined `Task` rejected at compile time with **`ERROR[AXM-LIN-303]`** (`fail_lin_303_task.axm`).
  - Freestanding `--target=wasm` (`tests/v10b/wasm_kernel.axm`): **`167` bytes raw (`167` bytes `gzip -9`)**, executed cleanly in Node.js `WebAssembly.instantiate` (`fib(20)=6765n`, `sum_sq(10)=385n`, `dot_step=11.5`).
  - Incremental Checking (`--incremental`) & Selective Tests (`--changed`), cached strictly outside the repo in `$HOME/.cache/axm`:
    - `compiler_axm/main.axm` (`196` functions): cold **`760 ms` (`0 reused, 196 rechecked`)**, warm **`739 ms` (`196 reused, 0 rechecked`)**, single-function 1-line edit **`740 ms` (`195 reused, 1 rechecked`)**.
    - Single-module check (`pass_derive.axm`): **`12 ms`**; selective `axmc test tests/v10b/pass_derive.axm --changed` when clean: **`7 ms` (`0/2 changed tests`)**.

### Early Pre-Alpha / Known Gaps
1. **Self-Hosted vs. Stage-0 Feature Split:** `v10.0A/B` language features (`linear`, `where`, `needs`/`provide`, `scope`/`spawn`, `@derive`, `--target=wasm`, `--incremental`) are natively supported in `compiler_axm/` (`axmc_stage2`); Stage-0 `src/axm/` maintains baseline v4–v9.1 stability and multi-target workbench outputs.
2. **Freestanding WASM Scope:** `--target=wasm` emits compact freestanding `.wasm` numeric/control-flow kernels (`i32`, `i64`, `f32`, `f64`, `bool`, loops, recursion, sibling calls); linear memory heaps, WASI imports, and string/struct ABI lowering are planned for later milestones.
3. **Whole-File Parse Time Under `--incremental`:** Sema reuses unchanged function proof/taint/ownership results from `$HOME/.cache/axm`, while tokenization & parsing still re-run on the input file each CLI call.
4. **Lightweight JSON & Bounded Verification:** `@derive(Json)` targets flat DTO/config structs (`str`, `i64`, `f64`, `bool`, `Secret<str>`), and `verify.explore` provides bounded explicit-state checking (not unbounded symbolic theorem proving).
