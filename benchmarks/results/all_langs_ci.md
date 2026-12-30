# AXM-LANG All-Languages Fair CI Benchmark Results

- **OS / Arch:** `Linux 4.19.0-gvisor x86_64`
- **CPU Model:** `unknown` (2 cores)
- **Policy:** Identical algorithms, 1 warmup + 5 measured runs (1 run for Python if warmup >5s), strict checksum parity.

## Toolchain Versions
| Compiler / Tool | Exact `--version` / Status |
|---|---|
| AXM-LANG (native-x64) | `axmc 0.1.0-beta (test-11, zero-C11 direct ELF64 + Wasm/WASI)` |
| AXM-LANG (c11) | `axmc 0.1.0-beta (test-11, zero-C11 direct ELF64 + Wasm/WASI)` |
| C (gcc) | `gcc (Debian 12.2.0-14+deb12u1) 12.2.0` |
| C++ (g++) | `g++ (Debian 12.2.0-14+deb12u1) 12.2.0` |
| Rust (rustc) | `SKIPPED (not installed)` |
| Go (go) | `SKIPPED (not installed)` |
| Zig (zig) | `SKIPPED (not installed)` |
| Blood | `SKIPPED (not installed)` |
| Java (OpenJDK) | `SKIPPED (not installed)` |
| Node.js | `v22.24.0` |
| Python 3 | `Python 3.11.2` |
| GNU grep | `grep (GNU grep) 3.8` |
| ripgrep (rg) | `SKIPPED (not installed)` |
| jq | `SKIPPED (not installed)` |

## 50M Integer Arithmetic Loop (`int_arith_50m`, expected=`24899227161`)
| Rank | Language / Tool | Median (ms) | Min (ms) | Compile (ms) | Stripped Bin (bytes) | Peak RSS (KB) | Deps (`ldd`) | Checksum |
|---:|---|---:|---:|---:|---:|---:|---|---|
| 1 | AXM (`--target=c11`) | **68.84** | 67.29 | 134.29 | 14,480 | 16,568 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`24899227161`) |
| 2 | C (gcc) | **69.07** | 68.15 | 120.23 | 14,480 | 17,196 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`24899227161`) |
| 3 | C++ (g++) | **70.77** | 69.86 | 730.18 | 14,504 | 17,920 | `libstdc++.so.6, libc.so.6, libm.so.6, ld-linux-x86-64.so.2...` | PASS (`24899227161`) |
| 4 | AXM (`--target=native-x64`) | **105.52** | 101.56 | 2.90 | 12,335 | 17,668 | `static (zero libc)` | PASS (`24899227161`) |
| 5 | Node.js | **4158.15** | 4057.48 | — | — | 139,472 | `V8` | PASS (`24899227161`) |
| 6 | Python 3 | **12006.12** | 12006.12 | — | — | 17,584 | `CPython` | PASS (`24899227161`) |
| — | Rust (rustc) | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Go | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Zig | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Blood | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Java (OpenJDK) | — | — | — | — | — | — | SKIPPED (not installed) |

## Naive Recursive fib(35) (`fib_35`, expected=`9227465`)
| Rank | Language / Tool | Median (ms) | Min (ms) | Compile (ms) | Stripped Bin (bytes) | Peak RSS (KB) | Deps (`ldd`) | Checksum |
|---:|---|---:|---:|---:|---:|---:|---|---|
| 1 | AXM (`--target=native-x64`) | **15.23** | 14.47 | 3.20 | 12,335 | 16,184 | `static (zero libc)` | PASS (`9227465`) |
| 2 | C (gcc) | **35.87** | 34.05 | 181.20 | 14,480 | 17,580 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`9227465`) |
| 3 | AXM (`--target=c11`) | **37.94** | 34.65 | 188.85 | 14,480 | 16,404 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`9227465`) |
| 4 | C++ (g++) | **38.30** | 35.33 | 883.32 | 14,504 | 17,144 | `libstdc++.so.6, libc.so.6, libm.so.6, ld-linux-x86-64.so.2...` | PASS (`9227465`) |
| 5 | Node.js | **340.62** | 333.62 | — | — | 129,164 | `V8` | PASS (`9227465`) |
| 6 | Python 3 | **2905.72** | 2783.42 | — | — | 16,432 | `CPython` | PASS (`9227465`) |
| — | Rust (rustc) | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Go | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Zig | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Blood | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Java (OpenJDK) | — | — | — | — | — | — | SKIPPED (not installed) |

## Sieve of Eratosthenes u8 (2,000,000) (`sieve_u8_2m`, expected=`148933`)
| Rank | Language / Tool | Median (ms) | Min (ms) | Compile (ms) | Stripped Bin (bytes) | Peak RSS (KB) | Deps (`ldd`) | Checksum |
|---:|---|---:|---:|---:|---:|---:|---|---|
| 1 | AXM (`--target=c11`) | **7.00** | 6.92 | 179.61 | 14,512 | 16,264 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`148933`) |
| 2 | C (gcc) | **7.32** | 6.58 | 152.04 | 14,504 | 17,168 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`148933`) |
| 3 | C++ (g++) | **8.71** | 8.36 | 999.49 | 14,624 | 17,036 | `libstdc++.so.6, libgcc_s.so.1, libc.so.6, libm.so.6...` | PASS (`148933`) |
| 4 | AXM (`--target=native-x64`) | **23.03** | 19.62 | 12.21 | 12,335 | 15,888 | `static (zero libc)` | PASS (`148933`) |
| 5 | Node.js | **179.21** | 173.85 | — | — | 135,720 | `V8` | PASS (`148933`) |
| 6 | Python 3 | **602.99** | 582.49 | — | — | 16,340 | `CPython` | PASS (`148933`) |
| — | Rust (rustc) | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Go | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Zig | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Blood | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Java (OpenJDK) | — | — | — | — | — | — | SKIPPED (not installed) |

## 50 MB Log Search (55.3 MB) (`log_search_50mb`, expected=`5000`)
| Rank | Language / Tool | Median (ms) | Min (ms) | Compile (ms) | Stripped Bin (bytes) | Peak RSS (KB) | Deps (`ldd`) | Checksum |
|---:|---|---:|---:|---:|---:|---:|---|---|
| 1 | AXM (`axmgrep -c`) | **7.85** | 7.57 | 420.39 | 18,728 | 60,972 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`5000`) |
| 2 | GNU `grep -Fc` | **11.01** | 10.60 | — | — | 17,108 | `libpcre2-8.so.0, libc.so.6, ld-linux-x86-64.so.2` | PASS (`5000`) |
| 3 | Python 3 | **239.94** | 234.61 | — | — | 16,712 | `CPython` | PASS (`5000`) |
| 4 | Node.js (Buffer) | **263.83** | 241.27 | — | — | 190,340 | `V8` | PASS (`5000`) |
| — | ripgrep (`rg -Fc`) | — | — | — | — | — | — | SKIPPED (not installed) |
| — | Rust (BufReader) | — | — | — | — | — | — | SKIPPED (not installed) |

## 15 MB JSONL Filter (14.7 MB) (`json_filter_15mb`, expected=`1800`)
| Rank | Language / Tool | Median (ms) | Min (ms) | Compile (ms) | Stripped Bin (bytes) | Peak RSS (KB) | Deps (`ldd`) | Checksum |
|---:|---|---:|---:|---:|---:|---:|---|---|
| 1 | AXM (`axmjq -c`) | **35.53** | 34.24 | 963.45 | 26,920 | 18,272 | `libc.so.6, ld-linux-x86-64.so.2` | PASS (`1800`) |
| 2 | Node.js (JSON.parse) | **377.25** | 356.16 | — | — | 162,656 | `V8` | PASS (`1800`) |
| 3 | Python 3 (json.loads) | **785.50** | 744.00 | — | — | 16,420 | `CPython` | PASS (`1800`) |
| — | `jq` (select + wc) | — | — | — | — | — | — | SKIPPED (not installed) |
