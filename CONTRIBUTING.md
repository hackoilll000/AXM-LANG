# Contributing to AXM-LANG

**Creator & Maintainer:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

Thank you for your interest in contributing to **AXM-LANG**! AXM is a zero-trust, omni-domain programming and hardware synthesis language designed for high velocity, formal safety guarantees, and multi-target compilation.

---

## Code of Conduct
By participating in this project, you agree to abide by our [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

---

## Development Workflow

### 1. Repository Structure
- `src/` — TypeScript compiler workbench, lexer, Pratt parser, semantic analyzer, E-Graph superoptimizer, VM, and multi-target code generators (`codegen.ts`).
- `axm-lang/` — Zero-unsafe (`unsafe_code = "forbid"`) native Rust Cargo workspace (`axm-diag`, `axm-manifest`, `axm-lexer`, `axm-parser`, `axm-sema`, `axm-ir`, `axm-crypto`, `axm-codegen`, `axm-cli`).
- `docs/` — Official documentation and benchmark reports (`BENCHMARKS.md`, `AXM_SPEC.md`).
- `examples/` — Real `.axm` applications and benchmarks.
- `std/` — Standard library (`core.axm`, `math.axm`).

### 2. Setting Up Your Development Environment
- Node.js 22+ & npm / bun
- Rust stable toolchain (`rustc`, `cargo`, `clippy`) for the native workspace.

### 3. Running Verification Gates
Before submitting a pull request, ensure all verification gates pass locally:
```bash
# TypeScript Toolchain
npm run lint          # tsc --noEmit (0 errors required)
npm run axm -- test   # 171/171 tests passing

# Native Rust Workspace
cargo test --manifest-path axm-lang/Cargo.toml --workspace
cargo clippy --manifest-path axm-lang/Cargo.toml --all-targets -- -D warnings
```

---

## Submitting Pull Requests
1. Fork the repository and create your feature branch (`git checkout -b feature/amazing-feature`).
2. Commit your changes with clear, descriptive commit messages following conventional guidelines.
3. Push to your branch and open a Pull Request against `main`.
4. Ensure all CI checks pass successfully.
