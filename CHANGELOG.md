# Changelog

All notable changes to **AXM-LANG** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0-beta.2.html).

---

## [4.1.0] - 2026-12-25
### Added
- **Zero-Guesswork AI Specification:** Added `llms.txt` (<500 tokens), `docs/AXM_LLM_SPEC.md` (<3,500 tokens with Supported vs. Not Yet Supported matrix and Top 15 AI Mistakes table), and formal `docs/axm_grammar.ebnf`. Synced `AGENTS.md` and `docs/AXM_SKILL.md`.
- **Machine-Readable Self-Healing Diagnostics:** Added `axm check <file> --json` returning deterministic `{ ok, file, diagnostics: [{ code, severity, line, column, message, hint, suggested_fix? }] }`, Levenshtein typo suggestions for `AXM-TYPE-101`, deterministic `suggested_fix` for `AXM-SEC-201`/`AXM-SEC-202`/`AXM-ARITH-001`, and caret + `Hint:` human output.
- **Core Standard Library (`std/`):** Added `std/str.axm`, `std/anim.axm`, and `std/buf.axm` with opt-in `compileAxm` module import resolution and tree-shaken C11 shims (`alloc_u8`, `str_*`, `axm_rt_*` math helpers).
- **Verified 20-Example Cookbook (`examples/cookbook/`):** Added 20 runnable `.axm` examples (`01_`–`20_`), including negative security test `08_secret_leak_rejected.axm` (`AXM-SEC-201`).
- **Developer CLI & Drift-Guard:** Added `axm new <project_name>`, `axm fmt --check`, `axm run --native`, conditional `-lm` linking, and `src/cli/ecosystem_checks.ts` (203/203 total passing tests).

## [4.0.0] - 2026-12-25
### Added
- **Native Rust Cargo Workspace (`axm-lang/`)**: 9 zero-unsafe (`unsafe_code = "forbid"`) crates (`axm-diag`, `axm-manifest`, `axm-lexer`, `axm-parser`, `axm-sema`, `axm-ir`, `axm-crypto`, `axm-codegen`, `axm-cli`) with 42/42 tests passing and 0 clippy warnings.
- **Formal Proof Obligation Engine (`src/axm/proofs.ts`, `axm-proofs`)**: Intra-procedural interval abstract interpreter with named `ProofObligation` goals (`PO-XXX`), counterexamples, code-focused `auto_fix_patch`, and `--strict-proofs`.
- **C11 Super-Speed Optimizer**: `restrict` on `@fast` array/pointer parameters, `AXM_ASSUME` preconditions (`__builtin_unreachable`), narrow integer width preservation (`uint8_t`, `int32_t`), and tree-shaken runtime shims.
- **Reproducible Multi-Language Benchmark Arena (`benchmarks/`, `docs/BENCHMARKS.md`)**: Automated benchmark runner comparing AXM (`-O3`), Pure C (`-O3`), and Rust (`-O3`) across `01_loop_sum`, `02_dot_product`, and `03_secret_vault` (20 executed runs median).
- **Professional Ecosystem Infrastructure**: Standardized GitHub workflows, issue templates, pull request template, security policy, code of conduct, contributing guide, support guide, and citation metadata.

### Changed
- Updated package version, manifest edition, and documentation to **v4.0.0**.
- Refined C11 code generator to ensure strict zero-warning compilation under `gcc -std=c11 -Wall -Wextra`.
