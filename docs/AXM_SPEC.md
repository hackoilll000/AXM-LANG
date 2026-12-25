# AXM Language Specification (v4.0 — Verified Implementation)

AXM (`.axm`) is an omni-domain, offline-first, zero-trust programming and hardware synthesis language unifying web UI, backend APIs, systems programming, GPU compute, AI tensors, and synthesizable RTL silicon under one canonical syntax.

## 1. Core Principles
- Single canonical syntax per concept for deterministic human and agent authoring.
- Zero nulls (`T?` with `?.`, `??`, exhaustive `match`) and explicit errors (`T ! Err`).
- Offline-first reproducible builds with SHA-256 lockfile verification (`axm.lock`).
- Zero-trust capability sandbox enforced transitively at compile time, including expanded blueprints.

## 2. Verified Grammar (Parser v3.1)

```ebnf
Module        = { Attribute } [ "pub" ] Declaration ;
Declaration   = AppDecl | SiteDecl | FnDecl | StructDecl | EnumDecl | TraitDecl
              | TypeDecl | ConstDecl | ImportDecl | ExternDecl
              | ViewDecl | StyleDecl | ThemeDecl | I18nDecl | RouteDecl
              | ServerDecl | ApiDecl | QueryDecl
              | GameDecl | ComponentDecl | SystemDecl
              | ChipDecl | CircuitDecl ;

Attribute     = "@" Ident [ "(" ArgList ")" ] ;
AppDecl       = ( "app" | "site" ) Ident { Attribute } "{" { BlueprintItem } "}" ;
BlueprintItem = VaultDecl | UiAutoCall | SyncP2pCall | CrudCall | AuthCall | Statement ;
VaultDecl     = "vault" Ident "{" FieldList "}" ;         (* single- or multi-line *)
UiAutoCall    = "ui.auto" "(" ArgList ")" ;               (* single- or multi-line *)
SyncP2pCall   = "sync.p2p" "(" ArgList ")" ;              (* single- or multi-line *)
CrudCall      = "crud" "(" ArgList ")" ;                  (* single- or multi-line *)
AuthCall      = "auth" "(" ArgList ")" ;                  (* single- or multi-line *)

FnDecl        = "fn" Ident "(" [ ParamList ] ")" [ "->" Type ]
                [ "uses" CapList ] { Contract } Block ;
Stmt          = LetStmt | AssignStmt | IfStmt | WhileStmt | ForStmt
              | ReturnStmt | ContractStmt | ExprStmt ;
LetStmt       = "let" [ "mut" ] Ident [ ":" Type ] "=" Expr ;
AssignStmt    = Ident ( "=" | "+=" | "-=" | "*=" | "/=" ) Expr ;
IfStmt        = "if" Expr Block [ "else" ( IfStmt | Block ) ] ;
WhileStmt     = "while" Expr Block ;
ForStmt       = ( "for" | "par_for" ) Ident "in" Expr Block ;
ReturnStmt    = "return" [ Expr ] ;
Contract      = ( "require" | "ensure" | "invariant" | "prove" ) Expr ;

ViewDecl      = "view" Ident "{" { ViewNode } "}" ;
ViewNode      = StateBinding | HeadingNode | TextNode | InputNode
              | ButtonNode | ListNode | LayoutNode | GateNode ;

ApiDecl       = "api" Ident "{" { ApiRoute } "}" ;
ApiRoute      = ( "GET" | "POST" | "PUT" | "DELETE" | "PATCH" ) StringLit [ "->" Ident ] ;

ChipDecl      = ( "chip" | "circuit" ) Ident { Attribute } "{" { HwItem } "}" ;
HwItem        = PortDecl | CombBlock | SyncBlock | FsmBlock | MemDecl ;
PortDecl      = ( "in" | "out" | "inout" | "wire" | "reg" | "mem" ) IdentList ":" BitType ;
CombBlock     = "comb" BalancedBlock ;                    (* nested if/else & match *)
SyncBlock     = "sync" "(" Ident [ "," ( "posedge" | "negedge" ) ] ")" BalancedBlock ;

BitType       = ( "u" | "i" ) Integer(1..=4096) ;
Type          = BitType | "f16" | "bf16" | "f32" | "f64" | "str" | "bytes" | "bool"
              | "Secret<" Type ">" | "Tensor<" Type ">" | Type "?" | Type "!" Type ;
```

## 3. Domain Literals
- Colors: `#121214`, `#181B20CC`, `oklch(...)`
- UI Units: `16px`, `1.5rem`, `100%`, `100dvh`, `2fr`
- Silicon Time & Frequency: `10ns`, `16ms`, `2s`, `100MHz`, `3.2GHz`
- Angles & Data: `45deg`, `3.14rad`, `64KB`, `4GB`
- Raw / Binary / Regex Strings: `r"..."`, `b"..."`, `re"..."`, interpolated `"{expr}"`

## 4. Intent Blueprint Expansion Rules
All blueprints parse cleanly on one line or across multiple lines and have their expanded code recursively parsed and audited by the semantic/security engine (`isExpandedAudit: true`):
1. `vault Name { field: Type, ... }` emits `NameRecord`, `@lock_ram(true) pub fn save_name(...) uses crypto, fs.write`, and `encrypt(field, ML_KEM_1024)` wrapping for `Secret<T>` fields.
2. `ui.auto(Target, ...)` emits scoped `theme` tokens and accessible `view` bindings.
3. `sync.p2p(...)`, `crud(...)`, and `auth(...)` expand into deterministic sealed transport, storage, and authentication stubs audited against `axm.toml` capabilities.

## 5. Capability Matrix, Taint Flow & Security Guarantees (v3.1)
- **Capabilities (`axm.toml`):** `crypto`, `fs.read`, `fs.write`, `net`, `sys.settings`, `hw.mmio`, `gpu`, `ffi` (plus granular sub-capabilities in `ALL_AXM_CAPABILITIES`). Dotted capability lists inside `uses` clauses (e.g., `uses crypto, fs.write`) are parsed atomically.
- **Full-Module Comment/String-Aware Auditing:** Capability call detection and `@unsafe` checks strip `#` / `##...##` comments and string literals (preserving offsets) and scan every occurrence across the entire module via global matching — comment-masking cannot bypass checks.
- **Fixed-Point Taint Tracking (`Secret<T>` / `@tainted`):**
  - Tracks `Secret<T>` parameters, `let` declarations, mutable reassignments (`pub_str = secret_tok`), string interpolations (`"{secret_tok}"`), and inter-procedural helper functions returning tainted values.
  - Sinks (`io.print`, `net.send`, `view.text`, logs) parse balanced argument lists and verify **every** top-level argument independently — passing one sanitized argument cannot piggyback a raw tainted argument.
  - Approved sanitizers: `encrypt`, `seal`, `hash`, `blake3`, `sha3`, `sha256`, `redact`, `mask`, `ct_eq`.
- **Recursive Blueprint Audit:** Expanded blueprint source (`ast.expandedCode`) is parsed with `parseAxm` and checked via `analyzeSemantics` against the project manifest.
- **Constant Contract Proofs:** `require` / `ensure` / `invariant` / `prove` clauses are evaluated via `evaluateConstantContract`:
  - Proven true -> `AXM-SMT-001` (`proof`)
  - Refuted false -> `AXM-SMT-002` (`error`)
  - Symbolic/runtime -> `AXM-SMT-003` (`info` runtime guard)

## 6. Verified Diagnostic Code Registry
| Code Range | Stage | Meaning |
| :--- | :--- | :--- |
| `AXM-LEX-001..006` | Lexer | Unterminated comments/strings, invalid literals, bit-width bounds |
| `AXM-PAR-001..013` | Parser | Syntax errors, invalid `fn`/`view`/`api`/`chip`/blueprint bodies |
| `AXM-TOML-001..004` | Manifest | TOML syntax, schema, or invalid capability declaration |
| `AXM-CAP-101..102` | Capabilities | Undeclared `uses` capability or manifest-denied call/extern |
| `AXM-SEC-001, 010, 201..202` | Security | Forbidden `@unsafe`, insecure manifest, `Secret<T>` taint leak / unsafe sink |
| `AXM-RES-001` | Resolver | Duplicate or unresolved symbol |
| `AXM-MEM-301`, `AXM-BORROW-302` | Memory | `@bare` heap violation or `@fast` double mutable borrow |
| `AXM-HW-401..405`, `AXM-HW-OK` | Hardware | Port width, combinational feedback loop, reset/clock lint |
| `AXM-SMT-001..003` | Proofs | Contract proven (`proof`), refuted (`error`), or runtime guard (`info`) |
| `AXM-REF-001`, `AXM-A11Y-501` | Types/UI | Refinement constraint / accessibility lint |

## 7. Backends & Runtime Verification (v3.1)
- **IR & Optimizer (`src/axm/ir.ts`):** Constant folding, E-Graph algebraic rewrites, DCE, and GPU kernel offload tagging.
- **Native C11 (`emitC11`):** IR-aware C11 output with `axm_secure_zero` volatile zero-wipe runtime, automatic wipe emission before every return/exit for `Secret<T>` params/locals, minimal crypto/hash/redact/ct_eq shims, typed `printf` format specifiers, and clean `gcc -std=c11 -Wall -Wextra` compilation.
- **Bytecode VM (`runAxmVm`):** Executes user-defined function calls with local stack frames, parameter binding, `let`/`assign`/compound assignments, `if/else`, `while`, `for ..`/`..=`, and builtins.
- **Reactive Web (`emitWebBundleHtml`):** Emits CSS custom properties from `theme`, scoped CSS from `style`, DOM nodes from `view`, and zero-dependency `axmSignal` reactivity.
- **SystemVerilog (`emitSystemVerilog`):** Block-stack lowering supporting nested `if / else if / else`, single-line and braced `match` arms -> `unique case`/`endcase`, `always_comb`, `always_ff` (emitting `or negedge rst_n` only when `rst_n` is declared), preserving `==`/`!=`/`<=`/`>=` while converting assignments to `<=`.
- **Generic RTL Simulator (`simulateChipAst`):** Evaluates parsed `chip` `comb`/`sync` blocks across stimulus vectors and emits IEEE 1364 `.vcd` traces.
- **WGSL (`emitWgsl`):** Emits compute/fragment shaders for `@kernel` and `@shader` functions.

## 8. CLI Reference (`src/cli/axm.ts`)
Run via `npx tsx src/cli/axm.ts <command>` or `npm run axm -- <command>`:

| Command | Flags | Exit Code |
| :--- | :--- | :--- |
| `axm check <file.axm>` | `--toml=<path>`, `--format=json\|human` | `0` ok, `1` errors, `2` usage |
| `axm run <file.axm>` | `--toml=<path>`, `--format=json\|human` | `0` halted ok, `1` error |
| `axm build <file.axm>` | `--target=c11\|web\|sv\|wgsl`, `--out=<path>`, `--toml=<path>`, `--format=json\|human` | `0` ok, `1` compile error |
| `axm fmt <file.axm>` | `--write`, `--format=json\|human` | `0` ok |
| `axm sim <file.axm\|rv32i\|alu8>` | `--cycles=<N>`, `--stim=<json>`, `--format=json\|human` | `0` ok, `1` missing chip |
| `axm test` | `--format=json\|human` | `0` all pass, `1` failures |

## v3.1.1 Verified Diagnostics & Language Additions

### New Diagnostic Codes
| Code | Severity | Meaning |
| --- | --- | --- |
| `AXM-SEC-203` | `error` | SQL injection risk inside `query { ... }` (string `+` concat or raw `{expr}` interpolation instead of `:param`). |
| `AXM-TYPE-101` | `error` | Undefined identifier or assignment to undeclared variable inside a function scope. |
| `AXM-ARITH-001` | `error` | Compile-time division or modulo by constant zero. |
| `AXM-RES-002` | `error` | Missing imported `.axm` module file (checked in CLI/Node mode via `fileExists`). |
| `AXM-GEN-001` | `error` | Unsupported construct for the selected target backend (e.g., `await` or dynamic `Tensor.matmul` in C11). |

### Verified Syntax & Backend Coverage
- **Parser:** `actor`, `chan`, `async fn`, `await`, `defer`, `break`, `continue`, `|>`, `??`, closures (`|x| expr`), `match` expressions, struct literals (`Point { x: 3, y: 4 }`), array literals/indexing (`nums[0]`), balanced `on_click={ ... }`.
- **C11:** Real FIPS 180-4 SHA-256 (`axm_sha256_hex`), mutable stack buffers for `Secret<str>` literals and call-site arguments, hoisted closures, LIFO `defer`, and `"true"`/`"false"` boolean printing.
- **Web:** Deduplicated `:root` CSS vars, typed unquoted signals, `<span data-axm-bind="..."></span>` live updates, and compiled `on_click` `.get()`/`.set()` handlers.
- **WGSL & SystemVerilog:** Typed WGSL params/return types (`@builtin(global_invocation_id)` only on `@compute`/`@kernel`); inline `lhs = if cond { a } else { b }` SV ternary lowering.
- **CLI & Ecosystem:** `axm repl`, `axm dev <file>`, `axm check --strict-proofs`, `std/core.axm`, `std/math.axm`, `editors/vscode/axm.tmLanguage.json`, `.github/workflows/ci.yml`, `AGENTS.md`, `docs/AXM_SKILL.md`.

## v4.0 Formal Proof Obligation Engine (`src/axm/proofs.ts`)
- Every `require`, `ensure`, `invariant`, integer division/modulo, array index, and fixed-width arithmetic operation (`u8`..`u64`, `i8`..`i64`) emits a named `ProofObligation` (`PO-XXX:<kind>@<fn>:L<line>`) with `status: "proven" | "unproven" | "refuted"`, optional `interval`, `counterexample`, and code-focused `hint`.
- `axm check --format=json` includes `proof_obligations[]` for machine-readable agent verification loops.
- `axm check --strict-proofs` (also supported on `run` and `build`) fails compilation with exit code `1` on any `unproven` or `refuted` obligation.

| Code | Severity | Meaning |
| --- | --- | --- |
| `AXM-ARITH-001` | `error` | Static division/modulo by zero, or unproven divisor under `--strict-proofs`. |
| `AXM-PROOF-002` | `error` | Provably out-of-bounds array index (or unproven under `--strict-proofs`). |
| `AXM-PROOF-003` | `error` | Provable fixed-width non-wrapping overflow (`+%`/`-%` remain allowed). |
| `AXM-PROOF-004` | `error` | `ensure` postcondition contradicted by returned expression interval. |
| `AXM-PROOF-005` | `error` | Missing loop `invariant` on `while` loop under `--strict-proofs`. |

## Native Zero-Unsafe Rust Toolchain (`axm-lang/`)
A 9-crate Cargo workspace (`edition = "2021"`, `unsafe_code = "forbid"`, zero external dependencies):
- `axm-diag`, `axm-manifest`, `axm-lexer`, `axm-parser`, `axm-sema`
- `axm-ir` (SSA IR, E-Graph equality saturation, CSE, DCE, constant-time crypto barriers)
- `axm-crypto` (pure-Rust FIPS 180-4 SHA-256, RFC 2104 HMAC-SHA256, RFC 5869 HKDF-SHA256, RFC 8439 ChaCha20-Poly1305 AEAD, `ct_eq`, drop-zeroizing `SecretBytes`)
- `axm-codegen` (C11, Web HTML, WGSL, SystemVerilog RTL, pure-Rust execution VM)
- `axm-cli` (`axm check`, `build`, `run`, `ir`, `bench`, `version`)
