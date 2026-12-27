---
name: axm
description: >-
  AXM-LANG v10.0-alpha development, syntax, zero-trust contracts, memory ownership,
  and native compilation reference for coding agents.
---

# AXM-LANG Agent Skill Guide

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

AXM (`.axm`) is an offline-first, zero-trust systems programming language with a bit-exact 3-stage self-hosting compiler (`compiler_axm/` -> `axmc`), compile-time linear/ownership typing, refinement types, compile-time effect gating (`needs`/`provide`), and zero Node.js/V8 runtime dependencies.

## Key Rules for Coding Agents
1. **Contract-First Workflow:** Declare capabilities (`[capabilities]`, `[security]`) in `axm.toml` and write `require`, `ensure`, and loop `invariant` contracts before function bodies.
2. **Memory Ownership & Linear Types:**
   - `f(x)` = read-only borrow.
   - `f(mut x)` = exclusive mutable borrow.
   - `f(move x)` = ownership transfer (`AXM-MEM-301` use-after-move, `AXM-MEM-302` aliasing violation).
   - `linear struct` values must be consumed on every control path (`AXM-LIN-303` dropped without consumption, `AXM-LIN-304` consumed twice).
3. **Zero-Trust Taint Tracking (`Secret<T>`):**
   - `AXM-SEC-201`: Tainted secrets cannot flow into `io.print`, logs, files, or network without `sha256`, `encrypt`, `redact`, or `ct_eq`.
4. **Machine-Readable Checks:**
   - Run compilation & verification via `axmc check <file.axm> --format=json` or `axmc test`.
   - Single Source of Truth: `docs/AXM_LLM_SPEC.md`, `docs/axm_grammar.ebnf`, and `llms.txt`.
