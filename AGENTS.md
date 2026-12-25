# AGENTS.md — AI-Agent Engineering Guide for AXM-LANG v4.0

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

This repository hosts **AXM-LANG v4.0**, a zero-trust, omni-domain language with formal proof obligations, dual toolchains (TypeScript workbench/CLI in `src/` and native zero-unsafe Rust compiler in `axm-lang/`), and deterministic multi-target compilation (`c11`, `web`, `wgsl`, `sv`, `ir`).

## Mandatory Contract-First Workflow

When writing or editing `.axm` code:
1. **Declare capabilities and contracts FIRST.**
   - Lock down `[capabilities]` and `[security]` in `axm.toml` before writing implementation code.
   - Add `require`, `ensure`, and loop `invariant` contracts BEFORE function bodies.
2. **Run machine-readable verification after every edit.**
   - Default check: `npm run axm -- check <file.axm> --format=json`
   - Strict formal proof mode: `npm run axm -- check <file.axm> --strict-proofs --format=json`
   - Native Rust compiler: `./axm-lang/target/release/axm check <file.axm> --format=json`
3. **Inspect `proof_obligations[]` and `diagnostics[]`.**
   - Every proof goal carries a deterministic `goal_id`, `kind`, `span`, `status` (`"proven" | "unproven" | "refuted"`), optional `interval`, `counterexample`, and `hint`.
4. **Iron Rule — NEVER weaken contracts or broaden permissions.**
   - Fix the **implementation** when `AXM-ARITH-001`, `AXM-PROOF-002`, `AXM-PROOF-003`, `AXM-PROOF-004`, `AXM-PROOF-005`, `AXM-SEC-201`, `AXM-SEC-202`, or `AXM-SEC-203` fires.
   - **Never** delete/loosen `require`/`ensure`/`invariant`, **never** add `net = true` or `allow_unsafe = true` in `axm.toml` just to silence a failure, and **never** emit stubs or hardcoded hashes.

## Verification Gates Before Finishing Changes

- `npm run lint` (`tsc --noEmit`) — 0 errors
- `npm run axm -- test` — 100% pass
- Native Rust workspace: `cargo test --manifest-path axm-lang/Cargo.toml --workspace` and `cargo clippy --manifest-path axm-lang/Cargo.toml --all-targets -- -D warnings`
