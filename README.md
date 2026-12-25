<p align="center">
  <img src="./public/assets/axm_logo.jpg" alt="AXM Logo" width="112" />
</p>

# AXM-LANG (v3.1)

**Created by AYUSH MONDAL · YouTube: TRB FIREOPS**

**AXM** (`.axm`) is an offline-first, zero-trust omni-domain programming and hardware synthesis toolchain with an interactive browser workbench and a real CLI (`axm`). It compiles `.axm` sources across web UI, native C11, bytecode VM, WGSL compute/shaders, and IEEE 1800-2017 SystemVerilog RTL.

## Verified v3.1 Capabilities
- **Balanced-Block Parser & Statement AST (`src/axm/parser.ts`):** Recursive-descent + Pratt expression parser (including range operators `..` / `..=`), balanced-brace `comb`/`sync` hardware blocks, multi-line intent blueprints (`vault`, `ui.auto`, `crud`, `auth`, `sync.p2p`), and structured `fn`, `view`, and `api` AST nodes.
- **Zero-Trust Security & Taint Engine (`src/axm/sema.ts`):**
  - Comment/string-aware global capability auditing (prevents comment-masking calls and `@unsafe`).
  - Fixed-point `Secret<T>` taint tracking across `let`, mutable reassignments, string interpolations, and inter-procedural helper returns.
  - Per-argument sink checks (prevents sanitizer piggybacking).
  - Recursive semantic/capability auditing of expanded blueprint code.
  - Safe constant arithmetic contract proofs (`AXM-SMT-001` proof, `AXM-SMT-002` error, `AXM-SMT-003` runtime guard).
- **IR Optimizer (`src/axm/ir.ts`):** Constant folding, E-Graph algebraic rewrites, dead-code elimination, and GPU offload detection.
- **Multi-Target Backends (`src/axm/codegen.ts`, `src/axm/hwSim.ts`):**
  - **C11:** IR-aware C11 emitter compiling with `gcc -std=c11 -Wall -Wextra`, using mutable stack buffers (`char name[] = "...";`) and volatile `axm_secure_zero(...)` wipes for `Secret<str>` locals initialized from string literals.
  - **Bytecode VM:** Executes user-defined function calls, parameter binding, `if/else`, `while`, and `for` range loops.
  - **Reactive Web:** Emits CSS custom properties, scoped CSS, view DOM, and zero-dependency `axmSignal` JS reactivity.
  - **SystemVerilog & RTL Simulator:** Block-stack lowering for nested `if / else if / else` and braced `match` -> `unique case`/`endcase`, `always_comb`/`always_ff`, plus `simulateChipAst` with IEEE 1364 `.vcd` output.
  - **WGSL:** Emits shader/compute kernels for `@shader` and `@kernel` declarations.
- **Automated Tests (`src/axm/tests.ts`):** 146 executable unit & regression tests.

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
