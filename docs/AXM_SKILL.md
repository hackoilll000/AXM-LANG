# AXM-LANG v4.1 Skill Guide (`docs/AXM_SKILL.md`)

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

A concise operational skill for AI coding agents working in `.axm` projects.
Read [`llms.txt`](../llms.txt) and [`docs/AXM_LLM_SPEC.md`](./AXM_LLM_SPEC.md) (grammar: [`docs/axm_grammar.ebnf`](./axm_grammar.ebnf)) first before writing `.axm` code.

## 1. Contract-First Authoring Order
1. **Manifest (`axm.toml`)**: Enable only the minimum required capabilities (`crypto`, `fs.read`, `gpu`, etc.). Leave `net = false` and `allow_unsafe = false` unless explicitly required.
2. **Types & Refinements**: Use fixed-width integers (`u8`..`u64`, `i8`..`i64`) and refinement types (`type KeyBits = u16 where self in 256..=1024`).
3. **Contracts**: State `require` preconditions, `ensure` postconditions, and `invariant` loop bounds **before** writing the body.
4. **Implementation**: Write pure, explicit code. Mark secret inputs as `Secret<T>` and compare secrets with `ct_eq(...)` (never `==`/`!=`). Use parameterized `:param` placeholders inside `query { ... }`.

## 2. Iterative Verification Loop
Run after every edit:
```bash
npm run axm -- check <file.axm> --json
npm run axm -- check <file.axm> --strict-proofs --format=json
```
Parse:
- `--json`: `{ ok, file, diagnostics: [{ code, severity, line, column, message, hint, suggested_fix? }] }`
- `--format=json`: adds `proof_obligations[]`, `capabilities_used[]`, `tainted_bindings[]`, `ir_stats`, and `auto_fix_patch`.

## 3. Diagnostic Remediation Table (Fix Code — Never Weaken Contracts)
| Code | Meaning | Correct Fix |
|------|---------|-------------|
| `AXM-ARITH-001` | Division/modulo by zero or unproven divisor | Guard with `require b != 0` or `if b != 0` |
| `AXM-PROOF-002` | Out-of-bounds array index | Constrain index (`require i >= 0 && i < N`) |
| `AXM-PROOF-003` | Fixed-width non-wrapping overflow | Widen integer type, bound inputs, or use explicit `+%` / `-%` |
| `AXM-PROOF-004` | Return value contradicts `ensure` | Fix return logic to satisfy postcondition |
| `AXM-PROOF-005` | Missing/unproven loop `invariant` (`--strict-proofs`) | Add `invariant <expr>` inside loop |
| `AXM-SEC-201` | `Secret<T>` leaked to sink | Sanitize with `encrypt`, `sha256`, `blake3`, `redact`, or `ct_eq` |
| `AXM-SEC-202` | Non-constant-time `==`/`!=` on secret | Replace with `ct_eq(a, b)` |
| `AXM-SEC-203` | SQL injection (`+` or `{expr}` in `query`) | Replace with bound `:param` parameters |
| `AXM-TYPE-101` | Undefined identifier | Declare variable with `let` or pass as parameter |
| `AXM-RES-002` | Missing imported `.axm` file | Fix relative import path or create module |
