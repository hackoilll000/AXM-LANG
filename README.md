<p align="center">
  <img src="./public/assets/axm_logo.jpg" alt="AXM Logo" width="112" />
</p>

# AXM-LANG (v3.1)

**Created by AYUSH MONDAL · YouTube: TRB FIREOPS**

**AXM** (`.axm`) is an offline-first, zero-trust omni-domain programming and hardware synthesis toolchain with an interactive browser workbench and a real CLI (`axm`). It compiles `.axm` sources across web UI, native C11, bytecode VM, WGSL compute/shaders, and IEEE 1800-2017 SystemVerilog RTL.

## Verified v3.1.1 Capabilities
- **Balanced-Block Parser & Statement AST (`src/axm/parser.ts`):** Recursive-descent + Pratt expression parser (`..`, `..=`, `|>`, `??`), balanced-brace `comb`/`sync` hardware blocks, multi-line intent blueprints (`vault`, `ui.auto`, `crud`, `auth`, `sync.p2p`), `actor`, `chan`, `async fn`, `await`, `defer`, `break`, `continue`, `match` expressions, closures, struct literals, array literals/indexing, and balanced `on_click={ ... }` view attributes.
- **Zero-Trust Security & Taint Engine (`src/axm/sema.ts`):**
  - Comment/string-aware global capability auditing (prevents comment-masking calls and `@unsafe`).
  - Fixed-point `Secret<T>` taint tracking across `let`, mutable reassignments, string interpolations, and inter-procedural helper returns (with `ct_eq` recognized as a constant-time boolean sanitizer).
  - Per-argument sink checks (prevents sanitizer piggybacking), bidirectional `AXM-SEC-202` constant-time warnings, and `AXM-SEC-203` SQL injection blocking inside `query { ... }` blocks.
  - Per-scope `AXM-TYPE-101` undefined identifier checks, `AXM-ARITH-001` compile-time division/modulo-by-zero checks, and `AXM-RES-001`/`AXM-RES-002` cyclic & missing-import verification.
  - Recursive semantic/capability auditing of expanded blueprint code + constant arithmetic contract proofs (`AXM-SMT-001/002/003`).
- **IR Optimizer (`src/axm/ir.ts`):** Constant folding, E-Graph algebraic rewrites, dead-code elimination, and GPU offload detection.
- **Multi-Target Backends (`src/axm/codegen.ts`, `src/axm/hwSim.ts`):**
  - **C11:** Compiles with `gcc -std=c11 -Wall -Wextra -Werror`, real FIPS 180-4 SHA-256 digest runtime, struct literals, `for..in`/`break`/`continue`, `match` ternaries, fixed arrays, hoisted closures, LIFO `defer`, `"true"`/`"false"` boolean formatting, mutable stack buffers for `Secret<str>` locals and call-site literals, and `AXM-GEN-001` diagnostics for unsupported constructs.
  - **Bytecode VM:** Executes structs/field access, arrays/indexing, `match`, `for..in`/`break`/`continue`, `|>`, `??`, closures, LIFO `defer`, and 2D numeric `Tensor.matmul`.
  - **Reactive Web:** Deduplicated `:root` CSS variables, typed unquoted signals, live `<span data-axm-bind="..."></span>` DOM updates, and compiled `on_click={ ... }` handlers.
  - **SystemVerilog & RTL Simulator:** Inline `lhs = if cond { a } else { b }` ternary lowering, nested `if / else if / else`, braced `match` -> `unique case`/`endcase`, `always_comb`/`always_ff`, plus `simulateChipAst` with IEEE 1364 `.vcd` output.
  - **WGSL & Interop:** Preserves typed WGSL params/return types (attaching `@builtin(global_invocation_id)` only on `@compute`/`@kernel`) and emits runnable FFI wrappers for C, Python, JS, Rust, and SystemVerilog.
- **Ecosystem:** `std/core.axm`, `std/math.axm`, `editors/vscode/axm.tmLanguage.json`, `.github/workflows/ci.yml`, `axm repl`, and `axm dev`.
- **Automated Tests:** 157/157 TypeScript unit & regression tests (`src/axm/tests.ts`) + 21/21 native Rust workspace Phase 1 tests (`axm-lang/`).

## CLI Quickstart
Run via `npm run axm -- <command>` or `npx tsx src/cli/axm.ts <command>`. Every command supports `--format=json` and exits non-zero on errors.

```bash
npm run axm -- check examples/01_futuresafe_app.axm --format=json
npm run axm -- run examples/01_futuresafe_app.axm
npm run axm -- build examples/01_futuresafe_app.axm --target=c11 --out=dist/futuresafe.c
npm run axm -- build examples/01_futuresafe_app.axm --target=web --out=dist/futuresafe.html
npm run axm -- build examples/06_axm_riscv_cpu.axm --target=sv --out=dist/riscv.sv
npm run axm -- fmt examples/01_futuresafe_app.axm
npm run axm -- sim alu8 --format=json
npm run axm -- repl
npm run axm -- dev examples/02_web_fullstack.axm --port=3001
npm run axm -- test
```

## Interactive Workbench
```bash
npm install
npm run dev
```
Open on port `3000` to edit `.axm` examples and `axm.toml`, inspect diagnostics/IR/C11/Web/SV/WGSL outputs, simulate RV32I/Alu8 waveforms, preview UI apps, browse `docs/AXM_SPEC.md`, and run all 146 tests.

## Author & Credits
<p align="left">
  <img src="./public/assets/aistudio/IMG_20260920_231703_8a7f52f4.png" alt="AYUSH MONDAL" width="72" />
</p>

- **Creator:** AYUSH MONDAL
- **YouTube:** TRB FIREOPS

## License
Licensed under the **Apache License, Version 2.0**. See [`LICENSE`](./LICENSE).
