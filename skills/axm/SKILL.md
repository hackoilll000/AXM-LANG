---
name: axm
description: >-
  AXM-LANG v0.3.0-beta development, syntax, zero-trust contracts, generics/traits,
  tagged enums, C-ABI FFI, property testing, bare-metal MMIO, and universal OS/chip targets.
---

# AXM-LANG Agent Skill Guide (`v0.3.0-beta`)

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

AXM (`.axm`) is an offline-first, zero-trust systems programming language with a bit-exact 3-stage self-hosting compiler (`compiler_axm/` -> `axmc`), compile-time linear/ownership typing, refinement types, monomorphized generics & traits, tagged enums with exhaustive `match`, bidirectional C-ABI FFI, deterministic property fuzzing, and multi-target binary emission.

## Key Rules for Coding Agents
1. **Contract-First Workflow:** Declare capabilities (`[capabilities]`, `[security]`) in `axm.toml` and write `require`, `ensure`, and loop `invariant` contracts before function bodies.
2. **Memory Ownership & Linear Types:**
   - `f(x)` = read-only borrow, `f(mut x)` = exclusive mutable borrow, `f(move x)` = ownership transfer (`AXM-MEM-301`, `AXM-MEM-302`).
   - `linear struct` values must be consumed on every control path (`AXM-LIN-303`, `AXM-LIN-304`).
3. **Generics, Traits, Enums & Match:**
   - Monomorphized generics & trait bounds (`fn id<T: Trait>(x: T) -> T`, `struct Box<T>`, `trait`, `impl Trait for Type`; violations emit `AXM-TRAIT-001`).
   - Tagged `enum`, `Result<T, E>`, `Option<T>` with `?`, and exhaustive `match` (`AXM-MATCH-001`).
4. **C-ABI FFI & Bare-Metal `no_std`:**
   - `extern "C" fn ...;` requires `ffi = true` in `axm.toml`; `export fn` emits unprefixed C wrappers with `--emit-header`.
   - `mmio_read32`/`mmio_write32`/`mmio_read8`/`mmio_write8` require `hw.mmio = true` and `uses hw.mmio`.
5. **Zero-Trust Taint Tracking (`Secret<T>`):**
   - `AXM-SEC-201`: Tainted secrets cannot flow into `io.print`, logs, files, or network without `sha256`, `encrypt`, `redact`, or `ct_eq`.
6. **AI-Agent-First Verification:**
   - Structured diagnostics: `axmc check <file.axm> --error-format=json` (includes `code`, `severity`, `file`, `line`, `col`, `message`, `span`, `hint`, `suggested_fix`).
   - Property testing: `axmc test <file.axm> --fuzz` with `forall x: i64 { ... }` and deterministic binary-search shrinking.
   - Formatting & offline lockfile: `axmc fmt <file.axm> --check` and `axmc pkg <init|add|verify|list>`.
   - Targets: `native-x64`, `native-arm64`, `native-rv64`, `win-x64` (`--emit=exe|dll`), `macos-arm64`, `ios-arm64` (`--emit=exe|dylib|a`), `android-arm64`, `android-armv7` (`--emit=so`), `bare-arm32`, `bare-rv32` (`--no-std`), `wasm`, `c11`.
