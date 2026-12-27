# `axm-lang/` — Experimental Archival Rust Workspace (v4.0)

> **Status: `experimental/` (Archival — NOT the canonical AXM compiler)**

The single canonical AXM-LANG compiler is **`compiler_axm/`** (`axmc`, self-hosted in AXM, emitting ISO C11 via `gcc`/`clang` plus an experimental freestanding `.wasm` numeric kernel emitter).

This Rust Cargo workspace (`axm-lang/`) is an earlier v4.0 native compiler experiment kept for historical/archival study. It is **not** synchronized with v10.0-alpha features (ownership/linear checks, `where` refinements, `needs`/`provide` effects, ChaCha20-Poly1305 crypto shims, `@compute`, etc.).

For canonical compilation, use:
- `build/axmc_stage2` (built cleanly via `bash scripts/bootstrap.sh`)
- Language grammar & spec: [`../docs/axm_grammar.ebnf`](../docs/axm_grammar.ebnf) and [`../docs/AXM_LLM_SPEC.md`](../docs/AXM_LLM_SPEC.md)
