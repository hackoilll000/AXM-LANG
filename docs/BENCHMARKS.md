# AXM-LANG v4.0 — Benchmarks & Architecture Comparison

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

Every number in this document comes from **real compiled binaries executed on this machine** via `npm run axm -- bench` (or `npx tsx benchmarks/run_benchmarks.ts`). Zero mocks, zero estimates, zero hardcoded timings.

---

## 1. Environment & Methodology

- **Platform:** `linux/x64`
- **C Compiler:** `gcc (Debian 12.2.0-14+deb12u1) 12.2.0` (`-O3 -march=native -flto -std=c11 -Wall -Wextra` — **0 warnings**)
- **Rust Compiler:** `rustc 1.101.0 (4fe83d837 2026-12-22)` (`-C opt-level=3`)
- **Sampling:** **2 warmup runs + 20 timed runs** per workload; **median** wall-clock execution time reported (min/max also shown).
- **Parity Check:** All language outputs matched byte-for-byte on every workload.
- **Reproduce:**
  ```bash
  npm run axm -- bench
  # or machine-readable JSON:
  npm run axm -- bench --format=json
  # direct standalone runner:
  npx tsx benchmarks/run_benchmarks.ts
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
