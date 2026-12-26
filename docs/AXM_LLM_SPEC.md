# AXM-LANG v9.0 SOVEREIGN SELF-HOST — LLM Specification (Single-File Reference)

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0 · **Grammar:** [`docs/axm_grammar.ebnf`](./axm_grammar.ebnf)

Write valid, warning-free AXM v9.0 on the **first try**. Every rule below matches both Stage-0 (`src/axm/`) and the self-hosted native compiler (`compiler_axm/`).

---

## 1. Comments, Entrypoint & Imports
```axm
/// doc comment
# line comment
## block comment ##

import "std/math.axm"
import "std/anim.axm"
import "std/buf.axm"
import "std/str.axm"

pub fn main() -> i32 {
  io.print("Hello AXM")
  return 0
}
```
- **No semicolons required** (newlines terminate statements; `;` is optional).
- Entry function is `fn main() -> i32` (or `pub fn main() -> i32`).
- Imports resolve relative to the source file, project root, and `std/`. Imported `main` functions are skipped automatically.

---

## 2. Types
| AXM Type | C11 Mapping | Notes |
|---|---|---|
| `i8`, `i16`, `i32`, `i64` | `int8_t`, `int16_t`, `int32_t`, `int64_t` | Signed fixed-width integers (`int` aliases `i64`) |
| `u1`, `u8`, `u16`, `u32`, `u64` | `uint8_t`, `uint16_t`, `uint32_t`, `uint64_t` | Unsigned integers (`usize` aliases `u64`) |
| `f32`, `f64` | `float`, `double` | IEEE-754 floats (`float` aliases `f64`) |
| `bool` | `int` (`0`/`1`) | Literals: `true`, `false` |
| `str` | `const char *` | Double-quoted; supports `{var}` interpolation inside `io.print("...")` |
| `[T]`, `&[T]`, `[T; N]` | `T *` (param) / `T[]` (literal) | Array/buffer types; `@fast` adds `restrict` on pointer params |
| `Secret<str>`, `Secret<T>` | `const char *` / `T` | Taint-tracked; auto-wiped via `axm_secure_zero` before return |
| `struct Name { x: i64, y: i64 }` | `typedef struct Name { ... } Name;` | Init: `Point { x: 3, y: 4 }`; field access: `p.x` |
| `type Pos = u8 where self in 1..=100` | refinement | Used by the interval proof engine |

---

## 3. Variables, Operators & Expressions
```axm
let x: i32 = 10            # immutable
let mut acc: i64 = 0       # mutable
acc = acc + 1              # reassignment; also += -= *= /=
let wrap: u8 = 200 +% 100  # wrapping arithmetic: +%, -%, *%
let pv = 5 |> double_fn    # pipe operator
let dv = none ?? 42        # null coalescing
let nums = [10, 20, 30]    # fixed array literal
let g = match x { 10 => 1, 1..=9 => 2, _ => 0 }
let add1 = |v| v + 1       # inline closure
```
- Arithmetic: `+`, `-`, `*`, `/`, `%`, wrapping `+%`, `-%`, `*%`
- Comparison: `==`, `!=`, `<`, `<=`, `>`, `>=`
- Logical: `&&`, `||`, `!`
- Bitwise: `&`, `|`, `^`, `~`, `<<`, `>>`
- Ranges: `a..b` (exclusive), `a..=b` (inclusive)
- **String formatting:** `io.print("val={x}")` uses `{ident}` directly (no `f""` prefix).

---

## 4. Functions, Control Flow, `@fast`, Contracts
```axm
@fast
fn dot_kernel(a: [f64], b: [f64], n: i32) -> f64 {
  require n > 0
  let mut acc: f64 = 0.0
  for i in 0..n {
    acc = acc + a[i] * b[i]
  }
  return acc
}

fn guarded(x: i32) -> i32 {
  require x >= 0
  ensure result >= 0
  if x == 0 {
    return 0
  } else {
    return x
  }
}
```
- Loops: `for i in 0..n { ... }`, `for i in 0..=n { ... }`, `while cond { ... }`, `break`, `continue`.
- Defer: `defer free_buf(a)` runs in LIFO order before return.
- Contracts: `require`, `ensure`, `invariant`, `prove`. Pure `require` lowers to `AXM_ASSUME(cond);` (`__builtin_unreachable()`) in C11.
- `@fast` emits C11 `restrict` on non-`Secret` pointer/slice parameters.

---

## 5. `Secret<T>` Zero-Trust Rules
- Declare sensitive inputs as `secret: Secret<str>` or `let k: Secret<str> = "..."`.
- Functions touching crypto primitives must declare `uses crypto` (requires `crypto = true` in `axm.toml`).
- **Forbidden (`AXM-SEC-201`):** Passing `Secret<T>` to `io.print`, `print`, `println`, `log.*`, `net.*`, or `http.*` without sanitizing via `encrypt`, `seal`, `sha256`, `blake3`, `sha3`, `hash`, `redact`, `mask`, `zeroize`, or `ct_eq`.
- **Warning (`AXM-SEC-202`):** Using `==` or `!=` on a `Secret<T>`. Always use `ct_eq(a, b)`.
- **Forbidden (`AXM-SEC-203`):** String `+` or `{expr}` interpolation inside SQL `query { ... }` blocks. Use `:param`.
- C11 automatically calls `axm_secure_zero(...)` on every `Secret<T>` before returning.

---

## 6. Registered Builtins (VM + C11 Verified)
- **I/O:** `io.print(x)`, `print(x)`, `println(x)`
- **Math:** `abs(x)`, `min(a, b)`, `max(a, b)`, `sqrt(x)`, `floor(x)`, `ceil(x)`
- **Strings:** `str_len(s)`, `len(s)`, `str_eq(a, b)`, `str_starts_with(s, prefix)`, `str_ends_with(s, suffix)`
- **Buffers (64B-aligned, tree-shaken):** `alloc_f64(n)`, `alloc_f32(n)`, `alloc_i32(n)`, `alloc_u8(n)`, `free_buf(ptr)`
- **Arena (v5.0, 64B bump-pointer):** `arena_new(bytes)`, `arena_alloc_f64/f32/i64/i32/u8(a, n)`, `arena_used(a)`, `arena_reset(a)`, `arena_free(a)`
- **Collections (v5.0):** `vec_i64/f64/str_{new,with_capacity,push,pop,get,set,len,reserve,free}`, `map_str_i64_*` (FNV-1a), `map_i64_*` (SplitMix64)
- **Native I/O & JSON (v5.0):** `fs.exists/file_size/read_file/write_file` (`fs.read`/`fs.write` gated), `net.tcp_listen/accept/connect/send/recv/tcp_close/http_get` (`net` gated), `json_get_str/get_i64/has_key`
- **Zero-Overhead Result (v5.0):** `ResultI64`/`ResultF64`/`ResultStr` (`result_ok_*`, `result_err_*`, `result_is_ok_*`, `result_unwrap_*`)
- **Parallelism & Safety (v5.0–v6.0):** `@parallel` / `@compute for i in 0..n` (cost-adaptive OpenMP with `if((hi-lo) >= 4096)` + WGSL compute shader lowering); `AXM-SEC-204` forbids shared `Secret<T>` writes; `AXM-PAR-301` forbids non-reduction outer scalar races.
- **v6.0 APEX Memory & Zero-Copy:** `soa_alloc<Struct>(n)` / `soa_free(p)` (64B-aligned contiguous SoA arrays), `region { let a = region_alloc_f64/f32/i64/i32/u8(n) }` (auto-growing O(1) bump-pointer arena freed on scope exit), `StrSlice` (`str_slice`, `str_slice_sub`, `str_slice_len`, `str_slice_eq`).
- **v6.0 APEX Compile-Time & SuperOpt:** `comptime fn` and `comptime { ... }` evaluate at compile time into `.rodata`/folded constants; E-Graph equality saturation (`fma`, power-of-2 strength reduction, CSE), automatic producer-consumer loop fusion, and `32x32` cache-aware GEMM tiling (`ijk`/`ikj` -> `ii-kk-jj-i-k-j`).
- **v6.0 LLVM IR & AI Diagnostics:** `--target=llvm` emits `.ll` IR (`noalias align 64`, `inbounds`, `nsw`/`nuw`, `!llvm.loop.vectorize.enable`); `--auto-pgo` enables profile-guided optimization; `axm check --format=json` emits `file`, `line`, `col`, `code`, `why`, and `suggested_patch`.
- **v9.0 Self-Hosting, OS & String Runtime (`std/sys.axm`):** `StrBuf` (`strbuf_new`, `strbuf_with_capacity`, `strbuf_push`, `strbuf_push_char`, `strbuf_push_i64`, `strbuf_clear`, `strbuf_finish`, `strbuf_free`), `str_char_at`, `str_substr`, `str_concat`, `str_index_of`, `i64_to_str`, `char_to_str`, `str_to_i64`, `sys_argc`, `sys_argv`, `sys_exec`, `sys_tmp_path`, `sys_remove_file`, `sys_path_dir`, `sys_path_join`, `sys_time_ms` (`sys_exec`/`sys_remove_file` require `uses sys.proc` + `sys.proc = true` in `axm.toml`).
- **Crypto & Security (requires `uses crypto`):** `encrypt(s, "ML_KEM_1024")`, `seal(s, alg)`, `sha256(s)`, `blake3(s)`, `sha3(s)`, `hash(s)`, `redact(s)`, `mask(s)`, `ct_eq(a, b)`
- **GPU/VM-only:** `Tensor.matmul(a, b)` (VM; emits `AXM-GEN-001` in C11), `await` (VM; emits `AXM-GEN-001` in C11).

---

## 7. Supported vs. Not Yet Supported Matrix
| Feature | TS VM | C11 / Native | Web / WGSL / SV | Status |
|---|---|---|---|---|
| Functions, recursion, `let`/`let mut`, narrow ints (`u8`..`i64`, `f32`, `f64`) | Yes | Yes | Partial | Stable |
| `if/else`, `while`, `for a..b`, `for a..=b`, `break`, `continue`, `match` | Yes | Yes | Partial | Stable |
| Stack fixed arrays `[T; N]`, inline structs, `@fast` `restrict`, `AXM_IVDEP`, `require` | Yes | Yes | N/A | Stable |
| `@parallel for` / `@compute for`, OpenMP reductions, `AXM-SEC-204`, `AXM-PAR-301` | Partial | Yes | WGSL | Stable (v6.0) |
| Generic functions `fn f<T>(x: T) -> T` (monomorphized C11) | Partial | Yes | N/A | Stable (v5.0) |
| `soa_alloc<T>`, `region { }`, `StrSlice`, `comptime fn`/`{ }`, `--target=llvm` | Partial | Yes | N/A | Stable (v6.0) |
| `BitSet`, `ChanI64`, SWAR `StrSlice`, `?` Result try, `impl` static dispatch, auto-`noalias`, FMA/LICM/CSE | Partial | Yes | N/A | Stable (v7.0) |
| Proof-driven BCE (`str_slice_sub`), `f64x4`/`f32x8`/`i32x8` SIMD, `epoll` `async_http_serve_n`, `.axm-cache`, `axm lsp`, `axm pkg`, `-g` `#line` | Partial | Yes | N/A | Stable (v8.0) |
| Self-hosted `axmc` (`compiler_axm/`), 3-stage bit-exact bootstrap, `std/sys`, `StrBuf`, `sys.proc` gate | N/A | Yes | N/A | Stable (v9.0) |
| `Secret<T>`, `AXM-SEC-201/202/203/204`, `axm_secure_zero`, `sha256`, `ct_eq` | Yes | Yes | N/A | Stable |
| `std/core`, `math`, `str`, `anim`, `buf`, `arena`, `vec`, `map`, `bitset`, `chan`, `simd`, `async_net`, `fs`, `net`, `json`, `sys` | Partial | Yes | N/A | Stable (v9.0) |
| `async fn` / `await` | Yes | **No (`AXM-GEN-001`)** | No | VM-only |
| `Tensor.matmul(a, b)` | Yes | **No (`AXM-GEN-001`)** | WGSL target | VM-only |
| Full dependent-type theorem proving (Lean/Coq/AnTT) | Interval prover | Interval prover | N/A | Partial |
| Automatic string concatenation via `+` in C11 | Yes | **No** | Web | Use `io.print("a={x}")` |
| `println!("...")` Rust macros | **No** | **No** | **No** | Use `io.print("...")` |

---

## 8. Top 15 Common AI Mistakes & Exact 1-Line Fixes
| # | Mistake | Exact 1-Line Fix |
|---|---|---|
| 1 | `println!("x={}", x)` | `io.print("x={x}")` |
| 2 | `print(f"x={x}")` | `io.print("x={x}")` |
| 3 | `fn main() { ... }` returning `i32` missing return | Add `fn main() -> i32 { ... return 0 }` |
| 4 | `let x = 0; x = x + 1` (works, or strict style) | Use `let mut x = 0` for mutated locals |
| 5 | `for (let i = 0; i < n; i++)` C-style loop | `for i in 0..n { ... }` |
| 6 | `io.print(secret)` on `Secret<str>` (`AXM-SEC-201`) | `io.print(redact(secret))` or `io.print(sha256(secret))` |
| 7 | `secret == expected` (`AXM-SEC-202`) | `ct_eq(secret, expected)` |
| 8 | Missing `uses crypto` on `sha256`/`encrypt` fn | `fn hash_it(s: str) -> str uses crypto { ... }` |
| 9 | `return a / b` without non-zero guard (`--strict-proofs`) | Add `require b != 0` before dividing |
| 10 | `let a: u8 = 200; let b: u8 = 100; return a + b` (`AXM-PROOF-003`) | Widen to `u16`/`i32` or use `a +% b` |
| 11 | `while` loop missing `invariant` under `--strict-proofs` (`AXM-PROOF-005`) | Add `invariant i >= 0` inside loop |
| 12 | `let a = [1, 2]; return a[5]` (`AXM-PROOF-002`) | Guard index `< 2` or fix index bound |
| 13 | SQL `"SELECT * FROM u WHERE id=" + id` (`AXM-SEC-203`) | `query { SELECT * FROM u WHERE id = :id }` |
| 14 | Forgetting `free_buf(buf)` after `alloc_f64(n)` | Add `free_buf(buf)` (or `defer free_buf(buf)`) |
| 15 | Using `def` / `function` / `const x =` JS/Py syntax | Use `fn name(a: i32) -> i32 { ... }` and `let x =` |
