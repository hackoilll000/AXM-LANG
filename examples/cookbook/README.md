# AXM-LANG v4.1 Verified Cookbook (20 Examples)

Every file below is automatically verified by `npm run axm -- test`:
- Positive examples (`01_`–`07_`, `09_`–`20_`) compile cleanly under `gcc -O3 -std=c11 -Wall -Wextra` with **0 warnings** and exact stdout verification.
- Negative security example (`08_secret_leak_rejected.axm`) must fail compilation with **`ERROR[AXM-SEC-201]`**.

| # | File | Topic | Expected Outcome |
|---|---|---|---|
| 01 | `01_hello_world.axm` | Hello world & `{var}` formatting | `Hello, AXM! v=41` |
| 02 | `02_vars_and_narrow_ints.axm` | Mutability, `u8`, wrapping `+%` | `wrapped=44 total=42` |
| 03 | `03_functions_and_recursion.axm` | Recursive Fibonacci | `fib10=55` |
| 04 | `04_conditionals_and_loops.axm` | `if`, `for ..=`, `while` | `even_sum=30 steps=3` |
| 05 | `05_fast_dot_product.axm` | `@fast` `restrict` & `alloc_f64` | `dot=300` |
| 06 | `06_require_and_bounds_proofs.axm` | `require b != 0` & array bounds | `avg=25` |
| 07 | `07_secret_hash_and_wipe.axm` | `Secret<str>`, `sha256`, `ct_eq`, wipe | `verified=true` |
| 08 | `08_secret_leak_rejected.axm` | Negative taint-leak test | **Error `AXM-SEC-201`** |
| 09 | `09_math_and_anim_lerp.axm` | `std/math.axm` + `std/anim.axm` | `sq=36 mid=25 sm=50 dp=10` |
| 10 | `10_buf_heap_lifecycle.axm` | `std/buf.axm` alloc/sum/free | `sum=150` |
| 11 | `11_stats_mean_variance.axm` | Mean & variance | `mean=30 var=200` |
| 12 | `12_vec_transform.axm` | Struct `Vec2` scaling | `scaled=14` |
| 13 | `13_checksum_hasher.axm` | `std/str.axm` + `sha256` | `sha_len=64 eq=true` |
| 14 | `14_linear_search.axm` | Array search + `break` | `idx=2` |
| 15 | `15_insertion_sort.axm` | `@fast` in-place insertion sort | `min=3 max=42` |
| 16 | `16_clamp_normalize.axm` | `clamp` & normalize | `norm_permille=1000` |
| 17 | `17_safe_key_derivation.axm` | Key derivation + `ct_eq` | `derived_ok=true` |
| 18 | `18_compound_interest.axm` | Compound interest (cents) | `balance_cents=133100` |
| 19 | `19_prime_sieve.axm` | Sieve of Eratosthenes (`alloc_u8`) | `primes_100=25` |
| 20 | `20_bench_template.axm` | `@fast` benchmark kernel template | `mix=150055000` |
