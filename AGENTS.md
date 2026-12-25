# AGENTS.md — AI-Agent Engineering Guide for AXM-LANG v4.1

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

This repository hosts **AXM-LANG v4.1**, a zero-trust, omni-domain language with formal proof obligations, dual toolchains (TypeScript workbench/CLI in `src/` and native zero-unsafe Rust compiler in `axm-lang/`), and deterministic multi-target compilation (`c11`, `native`, `web`, `wgsl`, `sv`, `ir`).

## Single Source of Truth (Read First — Zero Guesswork)
- Compact index (<500 tokens): [`llms.txt`](./llms.txt)
- Full LLM language spec (<3,500 tokens): [`docs/AXM_LLM_SPEC.md`](./docs/AXM_LLM_SPEC.md)
- Formal EBNF grammar: [`docs/axm_grammar.ebnf`](./docs/axm_grammar.ebnf)
- Verified 20-example cookbook: [`examples/cookbook/README.md`](./examples/cookbook/README.md)
- Remediation skill guide: [`docs/AXM_SKILL.md`](./docs/AXM_SKILL.md)

## Mandatory Contract-First Workflow

When writing or editing `.axm` code:
1. **Declare capabilities and contracts FIRST.**
   - Lock down `[capabilities]` and `[security]` in `axm.toml` before writing implementation code.
   - Add `require`, `ensure`, and loop `invariant` contracts BEFORE function bodies.
2. **Run machine-readable verification after every edit.**
   - Fast self-healing check: `npm run axm -- check <file.axm> --json`
   - Full check with `proof_obligations[]`: `npm run axm -- check <file.axm> --strict-proofs --format=json`
   - Format check: `npm run axm -- fmt <file.axm> --check`
   - Native Rust compiler: `./axm-lang/target/release/axm check <file.axm> --format=json`
3. **Inspect `diagnostics[]` and `proof_obligations[]`.**
   - `--json` returns `{ ok, file, diagnostics: [{ code, severity, line, column, message, hint, suggested_fix? }] }`.
   - Every proof goal carries a deterministic `goal_id`, `kind`, `span`, `status` (`"proven" | "unproven" | "refuted"`), optional `interval`, `counterexample`, and `hint`.
4. **Iron Rule — NEVER weaken contracts or broaden permissions.**
   - Fix the **implementation** when `AXM-ARITH-001`, `AXM-PROOF-002`, `AXM-PROOF-003`, `AXM-PROOF-004`, `AXM-PROOF-005`, `AXM-SEC-201`, `AXM-SEC-202`, or `AXM-SEC-203` fires.
   - **Never** delete/loosen `require`/`ensure`/`invariant`, **never** add `net = true` or `allow_unsafe = true` in `axm.toml` just to silence a failure, and **never** emit stubs or hardcoded hashes.

## Verification Gates Before Finishing Changes

- `npm run lint` (`tsc --noEmit`) — 0 errors
- `npm run axm -- test` — 100% pass (unit tests + 20 cookbook files + `std/` C11 `-Wall -Wextra` + doc drift-guard)
- `npm run axm -- bench` — 0 GCC warnings, identical output parity
- Native Rust workspace: `cargo test --manifest-path axm-lang/Cargo.toml --workspace` and `cargo clippy --manifest-path axm-lang/Cargo.toml --all-targets -- -D warnings`
