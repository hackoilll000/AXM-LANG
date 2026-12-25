# AXM-LANG Security Model & Zero-Trust Architecture

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

AXM-LANG is designed from the ground up as a **zero-trust programming and hardware synthesis language**. Security guarantees are enforced statically at compile time and dynamically through capability isolation.

---

## 1. Capability Manifest (`axm.toml`)
Every AXM project is anchored by an `axm.toml` manifest that locks down permissions before compilation:
- **`[capabilities]`**: Explicitly grants or denies filesystem reads/writes (`fs.read`, `fs.write`), networking (`net = false`), GPU compute (`gpu = true`), hardware MMIO (`hw.mmio`), and FFI bindings (`ffi = false`).
- **`[security]`**: Enforces static taint tracking (`taint_tracking = true`), RAM locking (`lock_ram = true`), post-quantum cryptography suites (`pqc_suite = "ML-KEM-1024"`), and forbids telemetry (`forbid_telemetry = true`).

---

## 2. Fixed-Point `Secret<T>` Taint Engine (`AXM-SEC-201`)
- Types wrapped in `Secret<T>` (e.g., `Secret<str>`) represent sensitive cryptographic material, private keys, or API secrets.
- The semantic analyzer (`src/axm/sema.ts`) runs a fixed-point taint tracking scan across expression trees.
- If a `Secret<T>` value flows into unencrypted logging, console printing (`io.print`), or unprotected network channels without passing through an approved cryptographic transform (`sha256`, `encrypt`, `ct_eq`), the compiler halts with **`ERROR[AXM-SEC-201]`**.

---

## 3. Constant-Time Comparisons (`AXM-SEC-202`)
- Comparing secrets with standard equality operators (`==`, `!=`) leaks side-channel timing information.
- AXM enforces constant-time checks via `ct_eq` and emits **`AXM-SEC-202`** warnings or errors when secret operands appear on the RHS of standard comparison operators.

---

## 4. SQL Injection Protection (`AXM-SEC-203`)
- For database query blocks (`query { ... }` inside `api`/`server`), string concatenation (`+`) and unparameterized variable interpolation (`{expr}`) are prohibited.
- The compiler emits **`ERROR[AXM-SEC-203]`** unless bound parameters (`:param`) are used.

---

## 5. Automatic Zero-Wipe (`axm_secure_zero`)
- When a function dealing with `Secret<T>` parameters or local secrets returns or goes out of scope, the C11 and native code generators automatically emit volatile zero-wipe calls (`axm_secure_zero`) to scrub sensitive stack and heap buffers.
