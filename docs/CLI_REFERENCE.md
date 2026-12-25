# AXM-LANG CLI Reference

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

The `axm` command-line toolchain supports checks, execution, native C11 compilation, Web/WGSL/SystemVerilog code generation, hardware simulation, benchmarking, formatting, and test execution.

---

## Global Options
- `--format=human` (default) or `--format=json` (machine-readable structured output with exit codes).
- `--strict-proofs`: Enforces strict formal proof obligations (`AXM-PROOF-*`, loop invariants, bounds, division guards).
- `--toml=<file.toml>`: Custom manifest path (defaults to `axm.toml`).

---

## Commands

### 1. `axm check <file.axm>`
Performs lexing, parsing, semantic analysis, taint auditing, and formal proof generation.
```bash
axm check examples/01_futuresafe_app.axm --format=json
```

### 2. `axm run <file.axm>`
Compiles and executes the program on the internal AXM Virtual Machine (`vm.ts`).
```bash
axm run examples/01_futuresafe_app.axm
```

### 3. `axm build <file.axm>`
Generates code for specified targets.
- `--target=c11` (default): Emits standalone C11 source.
- `--target=native`: Compiles C11 source directly via `gcc`/`clang` into a native binary.
  - `--release`: Compiles with `-O3 -march=native -flto -std=c11 -Wall -Wextra`.
- `--target=web`: Emits a reactive standalone HTML/JS application bundle.
- `--target=sv`: Emits IEEE 1800-2017 SystemVerilog RTL.
- `--target=wgsl`: Emits WGSL GPU compute/fragment shaders.
- `--out=<file>`: Destination path for the output artifact.

Examples:
```bash
axm build examples/01_futuresafe_app.axm --target=native --release --out=futuresafe
axm build examples/06_axm_riscv_cpu.axm --target=sv --out=riscv.sv
```

### 4. `axm bench`
Executes the reproducible multi-language benchmark suite (`benchmarks/run_benchmarks.ts`) across AXM, Pure C, and Rust.
```bash
axm bench --format=json
```

### 5. `axm fmt <file.axm>`
Formats `.axm` source code. Use `--write` to update the file in place.
```bash
axm fmt examples/01_futuresafe_app.axm --write
```

### 6. `axm sim`
Simulates hardware circuits or RISC-V / ALU8 microarchitectures.
```bash
axm sim alu8 --cycles=16 --format=json
```

### 7. `axm test`
Runs the internal AXM test suite (171/171 tests).
```bash
axm test
```

### 8. `axm dev <file.axm>`
Starts a live-reloading development server on port 3001 serving compiled web UI bundles.
```bash
axm dev examples/01_futuresafe_app.axm --port=3001
```
