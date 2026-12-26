<p align="center">
  <img src="./assets/axm-banner.svg" alt="AXM-LANG v4.1.0 — Offline-first, zero-trust systems and hardware synthesis programming language" width="100%" />
</p>

<p align="center">
  <a href="https://hackoilll000.github.io/AXM-LANG/"><img src="https://img.shields.io/badge/GitHub%20Pages-Official%20Website-0EA5E9?style=flat-square&amp;labelColor=0F172A" alt="Official Website" /></a>
  <a href="https://github.com/hackoilll000/AXM-LANG/releases"><img src="https://img.shields.io/badge/version-9.0.0-34D399?style=flat-square&amp;labelColor=0F172A" alt="Version 9.0.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-38BDF8?style=flat-square&amp;labelColor=0F172A" alt="Apache-2.0 License" /></a>
  <a href="./src/axm/tests.ts"><img src="https://img.shields.io/badge/TS%20tests-250%2F250%20passing-34D399?style=flat-square&amp;labelColor=0F172A" alt="250/250 TS tests passing" /></a>
  <a href="./axm-lang/"><img src="https://img.shields.io/badge/Rust%20tests-42%2F42%20passing-FB923C?style=flat-square&amp;labelColor=0F172A" alt="42/42 Rust tests passing" /></a>
  <a href="https://www.youtube.com/watch?v=N1R3wW6_v10"><img src="https://img.shields.io/badge/YouTube-Benchmark%20Walkthrough-EF4444?style=flat-square&amp;labelColor=0F172A" alt="YouTube Benchmark Walkthrough" /></a>
</p>

<p align="center">
  <a href="https://www.youtube.com/watch?v=N1R3wW6_v10" target="_blank">
    <img src="https://i.ytimg.com/vi/N1R3wW6_v10/maxresdefault.jpg" alt="AXM-LANG Benchmark Walkthrough by Ayush Mondal (TRB FireOps)" width="640" style="border-radius: 12px; border: 1px solid #1e293b;" />
  </a>
</p>

# AXM-LANG (v9.0 SOVEREIGN SELF-HOST)

**Created by Ayush Mondal — [TRB FireOps YouTube Channel](https://www.youtube.com/channel/UCvZOqChEy0RztDfZP5ag1ZQ)**  
**Official Website & Documentation:** [https://hackoilll000.github.io/AXM-LANG/](https://hackoilll000.github.io/AXM-LANG/)  
**Companion Motion Engine:** [KINETA](https://github.com/hackoilll000/KINETA)

**AXM** (`.axm`) is an open-source, offline-first, **self-hosting, zero-trust systems programming language** and multi-target **compiler** created by **Ayush Mondal (TRB FireOps)**. Version **v9.0 SOVEREIGN SELF-HOST** introduces **`compiler_axm/`**, a genuine pure-`.axm` compiler that achieves a **bit-exact 3-stage self-hosting bootstrap** (`stage2.c === stage3.c`, `308 KB` standalone native binary with zero Node.js/V8 dependencies, **`1.89 ms` cold start**, **`11.5×–19.1×` faster native compilation** than Stage-0, and **20/20** cookbook + **6/6** `A1`–`A6` stdout parity) while preserving the **6/6 clean sweep** over Pure C and C++20, `Secret<T>` taint tracking, `epoll` async HTTP/1.1, portable SIMD, `axm lsp`, `axm pkg`, and **250/250 passing tests**.

---

## Verified Benchmarks Summary

Measured on Linux x64 (`2` cores, `gcc 12.2.0`, `g++ 12.2.0`, byte-for-byte stdout parity verified across every workload; strict IEEE-754 arithmetic, full methodology in [`docs/BENCHMARKS.md`](./docs/BENCHMARKS.md)):

### 1. v8.0 OMNI-SOVEREIGN Benchmark Arena (`npx tsx benchmarks/apex_bench.ts --no-python`)
| Workload | AXM v8.0 (1T) | AXM v8.0 (`@compute 2T`) | Pure C (-O3) | C++20 (-O3) | Key Result (22/22 Parity PASS) |
|---|---:|---:|---:|---:|---|
| **A1 — Naive `i-j-k` `512x512` GEMM** | 64.15 ms | **57.20 ms** | 184.03 ms | 557.67 ms | **3.22× faster than C, 9.75× vs C++20** (auto `32x32` tiling) |
| **A2 — `10M` Fused Map+Reduce** | **6.20 ms** (5.8 MB) | — | 191.86 ms (82 MB) | 197.96 ms (85 MB) | **30.9× faster & 14.0× less RAM vs C** (loop fusion) |
| **A3 — `2,000`-Body N-Body (IEEE)** | 422.77 ms (SoA) | **401.08 ms** (SoA) | 511.02 ms (AoS) | 494.84 ms (AoS) | **1.27× faster than C, 1.23× vs C++20** (11 FMAs + 12 LICM) |
| **A4 — `50M` Sieve (`BitSet`)** | **206.63 ms** (9.7 MB) | — | 852.95 ms (53 MB) | 832.31 ms (56 MB) | **4.13× faster & 5.4× less RAM vs C** (`popcountll`) |
| **A5 — `3M` Collatz Branch Torture** | 870.48 ms | **456.42 ms** | 838.79 ms | 833.01 ms | **1.84× faster than C, 1.83× vs C++20** (dynamic OpenMP) |
| **A6 — `2M` Comptime + `StrSlice`** | **5.09 ms** | **4.54 ms** | 5.32 ms | 5.49 ms | **1T & 2T both beat C & C++20** (BCE + `memcmp(7)` + len fold) |

> `clang`, `rustc`, `go`, `opt`, and `llc` are auto-detected when installed (skipped honestly in this container).

### 2. v5.0 Hardcore Benchmark Arena (`npx tsx benchmarks/hardcore_bench.ts`)
| Workload | AXM v5.0 (GCC) | AXM v5.0 (`@parallel 2T`) | Pure C (-O3) | C++20 (-O3) | Bin (AXM) |
|---|---:|---:|---:|---:|---:|
| **B1 — `512x512` `f64` GEMM** | **63.91 ms** | **53.53 ms** (42.77 best) | 64.58 ms | 66.82 ms | 15.6–16.1 KB |
| **B2 — `50M` Sieve of Eratosthenes** | **764.05 ms** | — | 795.34 ms | 836.13 ms | 15.6 KB |
| **B3 — `2,000`-Body 3D N-Body** | 567.22 ms (3.7 MB RSS) | — | 569.85 ms | **424.57 ms** (7.0 MB RSS) | 15.6 KB |
| **B4 — `3M` Collatz Branch Torture** | 1,201.14 ms (860 best) | **548.75 ms** (442.95 best) | 868.54 ms | 827.39 ms | 15.5–15.9 KB |
| **B5 — `1M` Vec + HashMap Aggregation** | 27.40 ms | — | **25.21 ms** | 31.87 ms | 15.6 KB |

> `clang`, `rustc`, and `goose` are auto-detected when installed (skipped honestly in this container).

### 2. Core v4.x Suite (`npm run axm -- bench`, 20 timed runs median)
| Workload | AXM-LANG | Pure C (-O3) | Rust (-O3) | Security / Binary Size |
|---|---:|---:|---:|---|
| `01_loop_sum` (50M) | **203.79 ms** | 215.83 ms | 256.27 ms | **15.9 KB** vs 4.6 MB Rust (289× smaller) |
| `03_secret_vault` | 6.30 ms | **6.14 ms** | 6.99 ms | **9 LOC** (`AXM-SEC-201` + auto wipe) vs 75 C / 59 Rust |

---

## Quickstart (Under 60 Seconds)

Reproduce the full multi-language C / Rust / AXM benchmark suite on your own machine in **3 commands**:

```bash
git clone https://github.com/hackoilll000/AXM-LANG.git
cd AXM-LANG && npm install
npm run axm -- bench
```

> Requires Node.js + `gcc` or `clang` (`rustc` is auto-detected if installed).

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
  return encrypt(secret, "ML_KEM_1024")
}

fn main() -> i32 uses crypto {
  let token = seal_key("axm_vault_master_key_2026")
  let ok = ct_eq(token, token)
  io.print("vault_ok={ok}")
  return 0
}
```

- **Compile-time leak check:** `AXM-SEC-201` blocks `io.print(secret)`
- **Constant-time check:** `AXM-SEC-202` + built-in `ct_eq`
- **Auto memory wipe:** emits `axm_secure_zero()` automatically
- **Release binary:** `16,160 B` · `6.30 ms` median

</td>
<td valign="top">

```c
/* Full 75-LOC implementation: benchmarks/run_benchmarks.ts */
static void secure_zero(volatile void *ptr, size_t len) { /* ... */ }
static uint32_t rotr32(uint32_t x, uint32_t n) { /* ... */ }
static void sha256_transform(uint32_t st[8], const uint8_t blk[64]) {
  static const uint32_t K[64] = { /* 64 round constants */ };
  /* message schedule + 64 compression rounds (45 LOC) */
}
static const char *sha256_hex(const char *msg) { /* 23 LOC */ }
static int ct_eq(const char *a, const char *b) { /* 8 LOC */ }

int main(void) {
  char secret[] = "axm_vault_master_key_2026";
  static char sealed[128];
  snprintf(sealed, sizeof(sealed), "ML_KEM_1024:%.24s", sha256_hex(secret));
  secure_zero(secret, sizeof(secret));
  printf("vault_ok=%s\n", ct_eq(sealed, sealed) ? "true" : "false");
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
  <img src="./assets/benchmark-speed.svg" alt="AXM-LANG v4.1 speed and binary size benchmark chart compared with Pure C and Rust" width="100%" />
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

1. **Self-Hosted Native AXM Compiler (`compiler_axm/`, `axmc_stage2`)** — Pure `.axm` lexer, Pratt parser, `Secret<T>` taint analyzer, optimizer, and ISO C11 backend compiled via 3-stage bit-exact bootstrap (`npm run bootstrap`, `308 KB` libc-only binary, `1.89 ms` cold start, **`11.5×–19.1×` faster** compilation than Stage-0).
2. **TypeScript Compiler Workbench & CLI (`src/`)** — **250/250 tests passing**, **E-Graph equality saturation + loop fusion + 32x32 GEMM tiling**, strict **C11 codegen** + **direct LLVM IR (`--target=llvm`)**, VM, reactive Web HTML, GPU WGSL shaders (`@compute`), IEEE 1800-2017 SystemVerilog RTL, and browser IDE.
3. **Native Zero-Unsafe Rust Toolchain (`axm-lang/`)** — 9-crate Cargo workspace (`unsafe_code = "forbid"`, zero external crates), **42/42 tests passing**, 0 clippy warnings, basic-block SSA IR with E-Graph superoptimizer, pure-Rust FIPS 180-4 SHA-256 / HMAC / HKDF / ChaCha20-Poly1305 AEAD, and native `axm` binary.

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

# Native Rust workspace
cargo test --manifest-path axm-lang/Cargo.toml --workspace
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
