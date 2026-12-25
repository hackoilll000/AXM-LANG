# Getting Started with AXM-LANG v4.0

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

Welcome to **AXM-LANG**! AXM is a zero-trust, omni-domain programming and hardware synthesis language that compiles to C11 native binaries, reactive Web apps, WGSL shaders, and SystemVerilog RTL, backed by a dual TypeScript compiler workbench and a zero-unsafe Rust workspace (`axm-lang/`).

---

## 1. Prerequisites
- **Node.js** v22+ and **npm** / **bun**
- **C Compiler** (`gcc` or `clang` supporting C11) for native binary builds
- **Rust Stable** (`cargo`, `rustc`) for the native Rust Cargo workspace (`axm-lang/`)

---

## 2. Installation & Setup
Clone or open the repository workspace and install dependencies:
```bash
npm install
```

---

## 3. Launching the Interactive Workbench
Run the development server to launch the browser IDE:
```bash
npm run dev
```
Open `http://localhost:3000` to edit `.axm` files, inspect real-time diagnostics, view formal proof obligations, test C11/Web/SV/WGSL code generation, simulate hardware registers, and execute the test suite.

---

## 4. Using the CLI Toolchain

### TypeScript CLI (`npm run axm -- <command>`)
- **Check source code & generate proof obligations:**
  ```bash
  npm run axm -- check examples/01_futuresafe_app.axm --format=json
  ```
- **Run program on internal VM:**
  ```bash
  npm run axm -- run examples/01_futuresafe_app.axm
  ```
- **Build C11 native binary (--target=native --release):**
  ```bash
  npm run axm -- build examples/01_futuresafe_app.axm --target=native --release --out=futuresafe
  ./futuresafe
  ```
- **Build reactive Web app:**
  ```bash
  npm run axm -- build examples/01_futuresafe_app.axm --target=web --out=index.html
  ```
- **Build SystemVerilog RTL from hardware circuits:**
  ```bash
  npm run axm -- build examples/06_axm_riscv_cpu.axm --target=sv --out=riscv.sv
  ```
- **Run multi-language benchmark suite:**
  ```bash
  npm run axm -- bench
  ```
- **Run test suite:**
  ```bash
  npm run axm -- test
  ```

### Native Rust Toolchain (`axm-lang/`)
```bash
cargo test --manifest-path axm-lang/Cargo.toml --workspace
cargo build --manifest-path axm-lang/Cargo.toml --release --bin axm
./axm-lang/target/release/axm check examples/01_futuresafe_app.axm
```

---

## 5. Next Steps
- Explore flagship examples in `examples/`.
- Review the language specification in [`docs/AXM_SPEC.md`](./AXM_SPEC.md).
- Inspect live measured benchmark performance in [`docs/BENCHMARKS.md`](./BENCHMARKS.md).
