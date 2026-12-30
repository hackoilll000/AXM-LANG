#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

AXMC="$ROOT_DIR/release/axmc"
if [ ! -x "$AXMC" ]; then
  AXMC="$ROOT_DIR/build/axmc_stage2"
fi
if [ ! -x "$AXMC" ]; then
  echo "INFO: axmc binary missing; running scripts/bootstrap.sh..."
  bash "$ROOT_DIR/scripts/bootstrap.sh"
  AXMC="$ROOT_DIR/build/axmc_stage2"
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/axm-all-langs-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$ROOT_DIR/benchmarks/results"

OUT_JSON="$ROOT_DIR/benchmarks/results/all_langs_ci.json"
OUT_MD="$ROOT_DIR/benchmarks/results/all_langs_ci.md"

python3 - "$AXMC" "$TMP_DIR" "$OUT_JSON" "$OUT_MD" "$ROOT_DIR" <<'PY'
import json
import os
import platform
import re
import shutil
import statistics
import subprocess
import sys
import time

axmc, tmp, out_json, out_md, root_dir = sys.argv[1:6]

gcc_bin = shutil.which("gcc")
gpp_bin = shutil.which("g++")
rustc_bin = shutil.which("rustc")
go_bin = shutil.which("go")
zig_bin = shutil.which("zig")
blood_bin = shutil.which("blood") or shutil.which("bloodc")
javac_bin = shutil.which("javac")
java_bin = shutil.which("java")
node_bin = shutil.which("node")
py_bin = shutil.which("python3")
grep_bin = shutil.which("grep")
rg_bin = shutil.which("rg")
jq_bin = shutil.which("jq")
strip_bin = shutil.which("strip")
ldd_bin = shutil.which("ldd")
time_bin = "/usr/bin/time" if os.path.exists("/usr/bin/time") else shutil.which("time")
blood_skip_reason = os.environ.get("BLOOD_STATUS", "SKIPPED (not installed)")

def ver_line(cmd, args=("--version",)):
    if not cmd:
        return None
    try:
        p = subprocess.run([cmd, *args], text=True, capture_output=True, timeout=10)
        txt = (p.stdout or p.stderr or "").strip()
        return txt.splitlines()[0].strip() if txt else "installed (no version output)"
    except Exception:
        return "installed (version unavailable)"

cpu_model = "unknown"
if os.path.exists("/proc/cpuinfo"):
    with open("/proc/cpuinfo", "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if line.lower().startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break

os_str = f"{platform.system()} {platform.release()} {platform.machine()}"
cores = os.cpu_count() or 1

versions = {
    "AXM-LANG (native-x64)": ver_line(axmc, ("version",)) or ver_line(axmc, ("--version",)) or "axmc 0.1.0-beta",
    "AXM-LANG (c11)": ver_line(axmc, ("version",)) or ver_line(axmc, ("--version",)) or "axmc 0.1.0-beta",
    "C (gcc)": ver_line(gcc_bin) or "SKIPPED (not installed)",
    "C++ (g++)": ver_line(gpp_bin) or "SKIPPED (not installed)",
    "Rust (rustc)": ver_line(rustc_bin) or "SKIPPED (not installed)",
    "Go (go)": ver_line(go_bin, ("version",)) or "SKIPPED (not installed)",
    "Zig (zig)": ver_line(zig_bin, ("version",)) or "SKIPPED (not installed)",
    "Blood": ver_line(blood_bin) if blood_bin else blood_skip_reason,
    "Java (OpenJDK)": ver_line(java_bin, ("-version",)) or "SKIPPED (not installed)",
    "Node.js": ver_line(node_bin, ("-v",)) or "SKIPPED (not installed)",
    "Python 3": ver_line(py_bin) or "SKIPPED (not installed)",
    "GNU grep": ver_line(grep_bin) or "SKIPPED (not installed)",
    "ripgrep (rg)": ver_line(rg_bin) or "SKIPPED (not installed)",
    "jq": ver_line(jq_bin) or "SKIPPED (not installed)",
}

def ldd_summary(bin_path):
    if not bin_path or not os.path.exists(bin_path):
        return "—"
    if not ldd_bin:
        return "unknown"
    p = subprocess.run([ldd_bin, bin_path], text=True, capture_output=True)
    out = (p.stdout + "\n" + p.stderr).strip()
    if "not a dynamic executable" in out or "statically linked" in out:
        return "static (zero libc)"
    libs = []
    for line in out.splitlines():
        line = line.strip()
        if "=>" in line:
            libs.append(line.split("=>", 1)[0].strip())
        elif line.startswith("/") and "ld-linux" in line:
            libs.append(os.path.basename(line.split()[0]))
    if not libs:
        return "static"
    return ", ".join(libs[:4]) + ("..." if len(libs) > 4 else "")

def stripped_bytes(bin_path):
    if not bin_path or not os.path.exists(bin_path):
        return None
    cp = bin_path + ".strip_tmp"
    shutil.copy2(bin_path, cp)
    if strip_bin:
        subprocess.run([strip_bin, cp], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sz = os.path.getsize(cp)
    os.remove(cp)
    return sz

def compile_cmd(cmd, env=None):
    t0 = time.perf_counter()
    p = subprocess.run(cmd, env=env, text=True, capture_output=True)
    dt_ms = (time.perf_counter() - t0) * 1000.0
    if p.returncode != 0:
        raise RuntimeError(f"Compile failed ({p.returncode}): {' '.join(cmd)}\n{p.stderr}\n{p.stdout}")
    return round(dt_ms, 2)

def measure_run(cmd, expected, label, runs=5, allow_python_single=False, shell_cmd=None):
    def invoke():
        t0 = time.perf_counter()
        if shell_cmd:
            p = subprocess.run(["bash", "-c", shell_cmd], text=True, capture_output=True)
        else:
            p = subprocess.run(cmd, text=True, capture_output=True)
        dt = (time.perf_counter() - t0) * 1000.0
        if p.returncode != 0:
            raise RuntimeError(f"{label} failed (rc={p.returncode}): {p.stderr}\n{p.stdout}")
        return dt, p.stdout.strip()

    # Warmup
    w_ms, w_out = invoke()
    if w_out != expected:
        raise RuntimeError(f"PARITY FAILURE [{label}] warmup got {w_out!r}, expected {expected!r}")

    eff_runs = 1 if (allow_python_single and w_ms > 5000.0) else runs
    times = []
    for _ in range(eff_runs):
        dt, out = invoke()
        if out != expected:
            raise RuntimeError(f"PARITY FAILURE [{label}] got {out!r}, expected {expected!r}")
        times.append(dt)

    rss_kb = None
    if time_bin:
        tf = os.path.join(tmp, "time_v.txt")
        if shell_cmd:
            p = subprocess.run([time_bin, "-v", "-o", tf, "bash", "-c", shell_cmd], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            p = subprocess.run([time_bin, "-v", "-o", tf, *cmd], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if p.returncode == 0 and os.path.exists(tf):
            txt = open(tf, "r", encoding="utf-8", errors="replace").read()
            m = re.search(r"Maximum resident set size \(kbytes\):\s*(\d+)", txt)
            if m:
                rss_kb = int(m.group(1))
    else:
        r_cmd = ["bash", "-c", shell_cmd] if shell_cmd else cmd
        rp = subprocess.run(
            [sys.executable, "-c", "import resource,subprocess,sys; p=subprocess.run(sys.argv[1:], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); print(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss); sys.exit(p.returncode)", *r_cmd],
            text=True, capture_output=True
        )
        if rp.returncode == 0 and rp.stdout.strip().isdigit():
            rss_kb = int(rp.stdout.strip())

    return {
        "status": "OK",
        "median_ms": round(statistics.median(times), 2),
        "min_ms": round(min(times), 2),
        "runs_ms": [round(x, 2) for x in times],
        "rss_kb": rss_kb,
        "checksum": w_out,
        "parity": True,
    }

def skip_row(lang, reason="SKIPPED (not installed)"):
    return {
        "language": lang,
        "status": reason,
        "median_ms": None,
        "min_ms": None,
        "compile_ms": None,
        "bin_bytes": None,
        "rss_kb": None,
        "ldd": "—",
        "checksum": None,
        "parity": None,
    }

# =============================================================================
# Workload Sources (Exact Identical Algorithms & Checksum Parity)
# =============================================================================
COMPUTE_SPECS = [
    {
        "id": "int_arith_50m",
        "title": "50M Integer Arithmetic Loop",
        "expected": "24899227161",
        "axm": """
pub fn main() -> i32 {
  let mut acc: i64 = 0
  for i in 0..50000000 {
    acc = acc + (((i * 3 + 7) ^ (i >> 2)) % 997)
  }
  io.print("{acc}")
  return 0
}
""",
        "c": """
#include <stdio.h>
#include <stdint.h>
int main(void) {
  int64_t acc = 0;
  for (int64_t i = 0; i < 50000000LL; i++) {
    acc += ((i * 3 + 7) ^ (i >> 2)) % 997;
  }
  printf("%lld\\n", (long long)acc);
  return 0;
}
""",
        "cpp": """
#include <cstdint>
#include <iostream>
int main() {
  int64_t acc = 0;
  for (int64_t i = 0; i < 50000000LL; i++) {
    acc += ((i * 3 + 7) ^ (i >> 2)) % 997;
  }
  std::cout << acc << "\\n";
  return 0;
}
""",
        "rust": """
fn main() {
    let mut acc: i64 = 0;
    for i in 0i64..50_000_000i64 {
        acc += ((i * 3 + 7) ^ (i >> 2)) % 997;
    }
    println!("{}", acc);
}
""",
        "go": """
package main
import "fmt"
func main() {
    var acc int64 = 0
    for i := int64(0); i < 50000000; i++ {
        acc += ((i*3 + 7) ^ (i >> 2)) % 997
    }
    fmt.Println(acc)
}
""",
        "zig": """
extern "c" fn printf(fmt: [*:0]const u8, ...) c_int;
pub fn main() void {
    var acc: i64 = 0;
    var i: i64 = 0;
    while (i < 50_000_000) : (i += 1) {
        acc += @rem((i * 3 + 7) ^ (i >> 2), 997);
    }
    _ = printf("%lld\\n", @as(c_longlong, acc));
}
""",
        "java_cls": "BenchArith",
        "java": """
public class BenchArith {
    public static void main(String[] args) {
        long acc = 0L;
        for (long i = 0L; i < 50000000L; i++) {
            acc += ((i * 3L + 7L) ^ (i >> 2)) % 997L;
        }
        System.out.println(acc);
    }
}
""",
        "node": """
let acc = 0n;
for (let i = 0n; i < 50000000n; i++) {
  acc += ((i * 3n + 7n) ^ (i >> 2n)) % 997n;
}
console.log(acc.toString());
""",
        "python": """
acc = 0
for i in range(50000000):
    acc += ((i * 3 + 7) ^ (i >> 2)) % 997
print(acc)
""",
    },
    {
        "id": "fib_35",
        "title": "Naive Recursive fib(35)",
        "expected": "9227465",
        "axm": """
fn fib(n: i64) -> i64 {
  if n <= 1 { return n }
  return fib(n - 1) + fib(n - 2)
}
pub fn main() -> i32 {
  let r: i64 = fib(35)
  io.print("{r}")
  return 0
}
""",
        "c": """
#include <stdio.h>
#include <stdint.h>
static int64_t fib(int64_t n) {
  if (n <= 1) return n;
  return fib(n - 1) + fib(n - 2);
}
int main(void) {
  printf("%lld\\n", (long long)fib(35));
  return 0;
}
""",
        "cpp": """
#include <cstdint>
#include <iostream>
static int64_t fib(int64_t n) {
  if (n <= 1) return n;
  return fib(n - 1) + fib(n - 2);
}
int main() {
  std::cout << fib(35) << "\\n";
  return 0;
}
""",
        "rust": """
fn fib(n: i64) -> i64 {
    if n <= 1 { return n; }
    fib(n - 1) + fib(n - 2)
}
fn main() {
    println!("{}", fib(35));
}
""",
        "go": """
package main
import "fmt"
func fib(n int64) int64 {
    if n <= 1 { return n }
    return fib(n-1) + fib(n-2)
}
func main() {
    fmt.Println(fib(35))
}
""",
        "zig": """
extern "c" fn printf(fmt: [*:0]const u8, ...) c_int;
fn fib(n: i64) i64 {
    if (n <= 1) return n;
    return fib(n - 1) + fib(n - 2);
}
pub fn main() void {
    _ = printf("%lld\\n", @as(c_longlong, fib(35)));
}
""",
        "java_cls": "BenchFib",
        "java": """
public class BenchFib {
    static long fib(long n) {
        if (n <= 1L) return n;
        return fib(n - 1L) + fib(n - 2L);
    }
    public static void main(String[] args) {
        System.out.println(fib(35L));
    }
}
""",
        "node": """
function fib(n) {
  if (n <= 1) return n;
  return fib(n - 1) + fib(n - 2);
}
console.log(fib(35));
""",
        "python": """
def fib(n):
    if n <= 1:
        return n
    return fib(n - 1) + fib(n - 2)
print(fib(35))
""",
    },
    {
        "id": "sieve_u8_2m",
        "title": "Sieve of Eratosthenes u8 (2,000,000)",
        "expected": "148933",
        "axm": """
fn sieve(n: i64) -> i64 {
  let flags: [u8] = alloc_u8(n + 1)
  let mut i: i64 = 0
  while i <= n { flags[i] = 1; i = i + 1 }
  flags[0] = 0
  flags[1] = 0
  let mut p: i64 = 2
  while p * p <= n {
    if flags[p] != 0 {
      let mut m: i64 = p * p
      while m <= n {
        flags[m] = 0
        m = m + p
      }
    }
    p = p + 1
  }
  let mut cnt: i64 = 0
  let mut k: i64 = 2
  while k <= n {
    if flags[k] != 0 { cnt = cnt + 1 }
    k = k + 1
  }
  free_buf(flags)
  return cnt
}
pub fn main() -> i32 {
  let r: i64 = sieve(2000000)
  io.print("{r}")
  return 0
}
""",
        "c": """
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
int main(void) {
  const int64_t n = 2000000;
  uint8_t *flags = (uint8_t *)malloc((size_t)(n + 1));
  for (int64_t i = 0; i <= n; i++) flags[i] = 1;
  flags[0] = 0; flags[1] = 0;
  for (int64_t p = 2; p * p <= n; p++) {
    if (flags[p]) {
      for (int64_t m = p * p; m <= n; m += p) flags[m] = 0;
    }
  }
  int64_t cnt = 0;
  for (int64_t k = 2; k <= n; k++) cnt += (flags[k] != 0);
  free(flags);
  printf("%lld\\n", (long long)cnt);
  return 0;
}
""",
        "cpp": """
#include <cstdint>
#include <iostream>
#include <vector>
int main() {
  const int64_t n = 2000000;
  std::vector<uint8_t> flags((size_t)(n + 1), 1);
  flags[0] = 0; flags[1] = 0;
  for (int64_t p = 2; p * p <= n; p++) {
    if (flags[(size_t)p]) {
      for (int64_t m = p * p; m <= n; m += p) flags[(size_t)m] = 0;
    }
  }
  int64_t cnt = 0;
  for (int64_t k = 2; k <= n; k++) if (flags[(size_t)k]) cnt++;
  std::cout << cnt << "\\n";
  return 0;
}
""",
        "rust": """
fn main() {
    let n: usize = 2_000_000;
    let mut flags = vec![1u8; n + 1];
    flags[0] = 0;
    flags[1] = 0;
    let mut p: usize = 2;
    while p * p <= n {
        if flags[p] != 0 {
            let mut m = p * p;
            while m <= n {
                flags[m] = 0;
                m += p;
            }
        }
        p += 1;
    }
    let mut cnt: usize = 0;
    for k in 2..=n {
        if flags[k] != 0 { cnt += 1; }
    }
    println!("{}", cnt);
}
""",
        "go": """
package main
import "fmt"
func main() {
    const n = 2000000
    flags := make([]byte, n+1)
    for i := 0; i <= n; i++ { flags[i] = 1 }
    flags[0], flags[1] = 0, 0
    for p := 2; p*p <= n; p++ {
        if flags[p] != 0 {
            for m := p * p; m <= n; m += p { flags[m] = 0 }
        }
    }
    cnt := 0
    for k := 2; k <= n; k++ {
        if flags[k] != 0 { cnt++ }
    }
    fmt.Println(cnt)
}
""",
        "zig": """
extern "c" fn printf(fmt: [*:0]const u8, ...) c_int;
extern "c" fn malloc(size: usize) ?[*]u8;
extern "c" fn free(ptr: ?[*]u8) void;
pub fn main() void {
    const n: usize = 2_000_000;
    const raw = malloc(n + 1).?;
    defer free(raw);
    const flags = raw[0 .. n + 1];
    var i: usize = 0;
    while (i <= n) : (i += 1) flags[i] = 1;
    flags[0] = 0;
    flags[1] = 0;
    var p: usize = 2;
    while (p * p <= n) : (p += 1) {
        if (flags[p] != 0) {
            var m: usize = p * p;
            while (m <= n) : (m += p) flags[m] = 0;
        }
    }
    var cnt: usize = 0;
    var k: usize = 2;
    while (k <= n) : (k += 1) {
        if (flags[k] != 0) cnt += 1;
    }
    _ = printf("%lld\\n", @as(c_longlong, @intCast(cnt)));
}
""",
        "java_cls": "BenchSieve",
        "java": """
import java.util.Arrays;
public class BenchSieve {
    public static void main(String[] args) {
        int n = 2000000;
        byte[] flags = new byte[n + 1];
        Arrays.fill(flags, (byte)1);
        flags[0] = 0; flags[1] = 0;
        for (int p = 2; p * p <= n; p++) {
            if (flags[p] != 0) {
                for (int m = p * p; m <= n; m += p) flags[m] = 0;
            }
        }
        int cnt = 0;
        for (int k = 2; k <= n; k++) if (flags[k] != 0) cnt++;
        System.out.println(cnt);
    }
}
""",
        "node": """
const n = 2000000;
const flags = new Uint8Array(n + 1);
flags.fill(1);
flags[0] = 0; flags[1] = 0;
for (let p = 2; p * p <= n; p++) {
  if (flags[p] !== 0) {
    for (let m = p * p; m <= n; m += p) flags[m] = 0;
  }
}
let cnt = 0;
for (let k = 2; k <= n; k++) if (flags[k] !== 0) cnt++;
console.log(cnt);
""",
        "python": """
n = 2000000
flags = bytearray([1]) * (n + 1)
flags[0] = 0
flags[1] = 0
p = 2
while p * p <= n:
    if flags[p]:
        for m in range(p * p, n + 1, p):
            flags[m] = 0
    p += 1
print(sum(1 for k in range(2, n + 1) if flags[k]))
""",
    },
]

all_workloads = []

for spec in COMPUTE_SPECS:
    wid = spec["id"]
    exp = spec["expected"]
    rows = []
    axm_src = os.path.join(tmp, f"{wid}.axm")
    open(axm_src, "w").write(spec["axm"].strip() + "\n")

    # 1. AXM-LANG native-x64 (zero-C11, env -i PATH=/nonexistent)
    b_nat = os.path.join(tmp, f"{wid}_axm_nat")
    c_nat_ms = compile_cmd([axmc, "build", axm_src, "--target=native-x64", "--release", f"--out={b_nat}"], env={"PATH": "/nonexistent"})
    m_nat = measure_run([b_nat], exp, f"AXM native-x64 / {wid}")
    rows.append({"language": "AXM (`--target=native-x64`)", **m_nat, "compile_ms": c_nat_ms, "bin_bytes": os.path.getsize(b_nat), "ldd": ldd_summary(b_nat)})

    # 2. AXM-LANG c11 oracle
    b_c11 = os.path.join(tmp, f"{wid}_axm_c11")
    c_c11_ms = compile_cmd([axmc, "build", axm_src, "--target=c11", "--release", f"--out={b_c11}"])
    m_c11 = measure_run([b_c11], exp, f"AXM c11 / {wid}")
    rows.append({"language": "AXM (`--target=c11`)", **m_c11, "compile_ms": c_c11_ms, "bin_bytes": stripped_bytes(b_c11), "ldd": ldd_summary(b_c11)})

    # 3. C (gcc)
    if gcc_bin:
        cf = os.path.join(tmp, f"{wid}.c")
        cb = os.path.join(tmp, f"{wid}_gcc")
        open(cf, "w").write(spec["c"].strip() + "\n")
        c_ms = compile_cmd([gcc_bin, "-O3", "-march=native", "-flto", "-std=c11", "-s", cf, "-o", cb])
        m = measure_run([cb], exp, f"C (gcc) / {wid}")
        rows.append({"language": "C (gcc)", **m, "compile_ms": c_ms, "bin_bytes": stripped_bytes(cb), "ldd": ldd_summary(cb)})
    else:
        rows.append(skip_row("C (gcc)"))

    # 4. C++ (g++)
    if gpp_bin:
        cppf = os.path.join(tmp, f"{wid}.cpp")
        cppb = os.path.join(tmp, f"{wid}_gpp")
        open(cppf, "w").write(spec["cpp"].strip() + "\n")
        cpp_ms = compile_cmd([gpp_bin, "-O3", "-march=native", "-flto", "-std=c++23", "-s", cppf, "-o", cppb])
        m = measure_run([cppb], exp, f"C++ (g++) / {wid}")
        rows.append({"language": "C++ (g++)", **m, "compile_ms": cpp_ms, "bin_bytes": stripped_bytes(cppb), "ldd": ldd_summary(cppb)})
    else:
        rows.append(skip_row("C++ (g++)"))

    # 5. Rust (rustc)
    if rustc_bin:
        rf = os.path.join(tmp, f"{wid}.rs")
        rb = os.path.join(tmp, f"{wid}_rs")
        open(rf, "w").write(spec["rust"].strip() + "\n")
        r_ms = compile_cmd([rustc_bin, "-C", "opt-level=3", "-C", "target-cpu=native", "-C", "lto=fat", "-C", "strip=symbols", rf, "-o", rb])
        m = measure_run([rb], exp, f"Rust (rustc) / {wid}")
        rows.append({"language": "Rust (rustc)", **m, "compile_ms": r_ms, "bin_bytes": stripped_bytes(rb), "ldd": ldd_summary(rb)})
    else:
        rows.append(skip_row("Rust (rustc)"))

    # 6. Go
    if go_bin:
        gf = os.path.join(tmp, f"{wid}.go")
        gb = os.path.join(tmp, f"{wid}_go")
        open(gf, "w").write(spec["go"].strip() + "\n")
        g_ms = compile_cmd([go_bin, "build", "-ldflags=-s -w", "-o", gb, gf])
        m = measure_run([gb], exp, f"Go / {wid}")
        rows.append({"language": "Go", **m, "compile_ms": g_ms, "bin_bytes": stripped_bytes(gb), "ldd": ldd_summary(gb)})
    else:
        rows.append(skip_row("Go"))

    # 7. Zig
    if zig_bin:
        zf = os.path.join(tmp, f"{wid}.zig")
        zb = os.path.join(tmp, f"{wid}_zig")
        open(zf, "w").write(spec["zig"].strip() + "\n")
        z_ms = compile_cmd([zig_bin, "build-exe", "-O", "ReleaseFast", "-lc", f"-femit-bin={zb}", zf])
        m = measure_run([zb], exp, f"Zig / {wid}")
        rows.append({"language": "Zig", **m, "compile_ms": z_ms, "bin_bytes": stripped_bytes(zb), "ldd": ldd_summary(zb)})
    else:
        rows.append(skip_row("Zig"))

    # 8. Blood
    if blood_bin:
        rows.append(skip_row("Blood", "SKIPPED (manual source harness required)"))
    else:
        rows.append(skip_row("Blood", blood_skip_reason))

    # 9. Java
    if javac_bin and java_bin:
        jdir = os.path.join(tmp, f"j_{wid}")
        os.makedirs(jdir, exist_ok=True)
        jf = os.path.join(jdir, f"{spec['java_cls']}.java")
        open(jf, "w").write(spec["java"].strip() + "\n")
        j_ms = compile_cmd([javac_bin, jf])
        m = measure_run([java_bin, "-cp", jdir, spec["java_cls"]], exp, f"Java / {wid}")
        rows.append({"language": "Java (OpenJDK)", **m, "compile_ms": j_ms, "bin_bytes": None, "ldd": "JVM"})
    else:
        rows.append(skip_row("Java (OpenJDK)"))

    # 10. Node.js
    if node_bin:
        nf = os.path.join(tmp, f"{wid}.mjs")
        open(nf, "w").write(spec["node"].strip() + "\n")
        m = measure_run([node_bin, nf], exp, f"Node.js / {wid}")
        rows.append({"language": "Node.js", **m, "compile_ms": None, "bin_bytes": None, "ldd": "V8"})
    else:
        rows.append(skip_row("Node.js"))

    # 11. Python 3
    if py_bin:
        pf = os.path.join(tmp, f"{wid}.py")
        open(pf, "w").write(spec["python"].strip() + "\n")
        m = measure_run([py_bin, pf], exp, f"Python 3 / {wid}", allow_python_single=True)
        rows.append({"language": "Python 3", **m, "compile_ms": None, "bin_bytes": None, "ldd": "CPython"})
    else:
        rows.append(skip_row("Python 3"))

    all_workloads.append({"id": wid, "title": spec["title"], "expected": exp, "rows": rows})

# =============================================================================
# Workload 4: log_search_50mb (exact 5000)
# =============================================================================
log_path = os.path.join(tmp, "bench_50mb.log")
with open(log_path, "wb") as f:
    chunk = []
    for i in range(500000):
        lvl = "ERROR" if (i % 100 == 0) else "INFO "
        chunk.append(f"2026-12-29T00:00:00Z [{lvl}] worker=04 req={i:06d} msg=processing payload=0123456789abcdef0123456789abcdef0123456789\n".encode())
        if len(chunk) >= 5000:
            f.write(b"".join(chunk))
            chunk.clear()
    if chunk:
        f.write(b"".join(chunk))
with open(log_path, "rb") as f:
    while f.read(1 << 20):
        pass

axmgrep_bin = os.path.join(tmp, "axmgrep")
axmgrep_cms = compile_cmd([axmc, "build", os.path.join(root_dir, "apps/axmgrep/main.axm"), "--target=c11", "--release", f"--out={axmgrep_bin}"])
log_rows = []
m_ag = measure_run([axmgrep_bin, "-c", "ERROR", log_path], "5000", "axmgrep -c / log_search_50mb")
log_rows.append({"language": "AXM (`axmgrep -c`)", **m_ag, "compile_ms": axmgrep_cms, "bin_bytes": stripped_bytes(axmgrep_bin), "ldd": ldd_summary(axmgrep_bin)})

if grep_bin:
    m_gr = measure_run([grep_bin, "-Fc", "ERROR", log_path], "5000", "grep -Fc / log_search_50mb")
    log_rows.append({"language": "GNU `grep -Fc`", **m_gr, "compile_ms": None, "bin_bytes": None, "ldd": ldd_summary(grep_bin)})
else:
    log_rows.append(skip_row("GNU `grep -Fc`"))

if rg_bin:
    m_rg = measure_run([rg_bin, "-Fc", "ERROR", log_path], "5000", "rg -Fc / log_search_50mb")
    log_rows.append({"language": "ripgrep (`rg -Fc`)", **m_rg, "compile_ms": None, "bin_bytes": None, "ldd": ldd_summary(rg_bin)})
else:
    log_rows.append(skip_row("ripgrep (`rg -Fc`)"))

if rustc_bin:
    rg_rs = os.path.join(tmp, "rs_grep.rs")
    rg_rs_bin = os.path.join(tmp, "rs_grep")
    open(rg_rs, "w").write("""
use std::fs::File;
use std::io::{BufRead, BufReader};
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let pat = args[1].as_bytes();
    let f = File::open(&args[2]).unwrap();
    let mut r = BufReader::with_capacity(262144, f);
    let mut line = Vec::with_capacity(256);
    let mut cnt: usize = 0;
    while r.read_until(b'\\n', &mut line).unwrap() > 0 {
        if line.windows(pat.len()).any(|w| w == pat) { cnt += 1; }
        line.clear();
    }
    println!("{}", cnt);
}
""".strip() + "\n")
    rsg_cms = compile_cmd([rustc_bin, "-C", "opt-level=3", "-C", "target-cpu=native", "-C", "lto=fat", "-C", "strip=symbols", rg_rs, "-o", rg_rs_bin])
    m_rsg = measure_run([rg_rs_bin, "ERROR", log_path], "5000", "Rust / log_search_50mb")
    log_rows.append({"language": "Rust (BufReader)", **m_rsg, "compile_ms": rsg_cms, "bin_bytes": stripped_bytes(rg_rs_bin), "ldd": ldd_summary(rg_rs_bin)})
else:
    log_rows.append(skip_row("Rust (BufReader)"))

if node_bin:
    ng_js = os.path.join(tmp, "ngrep.mjs")
    open(ng_js, "w").write(f"""
import fs from 'node:fs';
const b = fs.readFileSync({json.dumps(log_path)});
const pat = Buffer.from('ERROR');
let c = 0, p = 0;
while (p < b.length) {{
  const hit = b.indexOf(pat, p);
  if (hit === -1) break;
  c++;
  const nl = b.indexOf(10, hit);
  if (nl === -1) break;
  p = nl + 1;
}}
console.log(c);
""".strip() + "\n")
    m_ng = measure_run([node_bin, ng_js], "5000", "Node.js / log_search_50mb")
    log_rows.append({"language": "Node.js (Buffer)", **m_ng, "compile_ms": None, "bin_bytes": None, "ldd": "V8"})
else:
    log_rows.append(skip_row("Node.js (Buffer)"))

if py_bin:
    pg_py = os.path.join(tmp, "pgrep.py")
    open(pg_py, "w").write(f"""
c = 0
with open({json.dumps(log_path)}, 'rb') as f:
    for line in f:
        if b'ERROR' in line:
            c += 1
print(c)
""".strip() + "\n")
    m_pg = measure_run([py_bin, pg_py], "5000", "Python 3 / log_search_50mb", allow_python_single=True)
    log_rows.append({"language": "Python 3", **m_pg, "compile_ms": None, "bin_bytes": None, "ldd": "CPython"})
else:
    log_rows.append(skip_row("Python 3"))

all_workloads.append({"id": "log_search_50mb", "title": f"50 MB Log Search ({os.path.getsize(log_path)/1048576:.1f} MB)", "expected": "5000", "rows": log_rows})

# =============================================================================
# Workload 5: json_filter_15mb (exact 1800)
# =============================================================================
jsonl_path = os.path.join(tmp, "bench_15mb.jsonl")
with open(jsonl_path, "wb") as f:
    chunk = []
    for i in range(180000):
        role = "admin" if (i % 100 == 0) else "user"
        act = "true" if (i % 2 == 0) else "false"
        chunk.append(f'{{"id":{i},"role":"{role}","active":{act},"score":{i % 100},"svc":"api-gateway-prod-east-01"}}\n'.encode())
        if len(chunk) >= 5000:
            f.write(b"".join(chunk))
            chunk.clear()
    if chunk:
        f.write(b"".join(chunk))
with open(jsonl_path, "rb") as f:
    while f.read(1 << 20):
        pass

axmjq_bin = os.path.join(tmp, "axmjq")
axmjq_cms = compile_cmd([axmc, "build", os.path.join(root_dir, "apps/axmjq/main.axm"), "--target=c11", "--release", f"--out={axmjq_bin}"])
jq_rows = []
m_aj = measure_run([axmjq_bin, "-c", jsonl_path, "role", "admin"], "1800", "axmjq -c / json_filter_15mb")
jq_rows.append({"language": "AXM (`axmjq -c`)", **m_aj, "compile_ms": axmjq_cms, "bin_bytes": stripped_bytes(axmjq_bin), "ldd": ldd_summary(axmjq_bin)})

if jq_bin:
    m_jq = measure_run(None, "1800", "jq / json_filter_15mb", shell_cmd=f"{jq_bin} -c 'select(.role==\"admin\")' {jsonl_path} | wc -l")
    jq_rows.append({"language": "`jq` (select + wc)", **m_jq, "compile_ms": None, "bin_bytes": None, "ldd": ldd_summary(jq_bin)})
else:
    jq_rows.append(skip_row("`jq` (select + wc)"))

if node_bin:
    njq_js = os.path.join(tmp, "njq.mjs")
    open(njq_js, "w").write(f"""
import fs from 'node:fs';
const s = fs.readFileSync({json.dumps(jsonl_path)}, 'utf8');
let c = 0, p = 0;
while (p < s.length) {{
  let nl = s.indexOf('\\n', p);
  if (nl === -1) nl = s.length;
  if (nl > p) {{
    const o = JSON.parse(s.slice(p, nl));
    if (o.role === 'admin') c++;
  }}
  p = nl + 1;
}}
console.log(c);
""".strip() + "\n")
    m_nj = measure_run([node_bin, njq_js], "1800", "Node.js / json_filter_15mb")
    jq_rows.append({"language": "Node.js (JSON.parse)", **m_nj, "compile_ms": None, "bin_bytes": None, "ldd": "V8"})
else:
    jq_rows.append(skip_row("Node.js (JSON.parse)"))

if py_bin:
    pjq_py = os.path.join(tmp, "pjq.py")
    open(pjq_py, "w").write(f"""
import json
c = 0
with open({json.dumps(jsonl_path)}, 'rb') as f:
    for line in f:
        if json.loads(line).get('role') == 'admin':
            c += 1
print(c)
""".strip() + "\n")
    m_pj = measure_run([py_bin, pjq_py], "1800", "Python 3 / json_filter_15mb", allow_python_single=True)
    jq_rows.append({"language": "Python 3 (json.loads)", **m_pj, "compile_ms": None, "bin_bytes": None, "ldd": "CPython"})
else:
    jq_rows.append(skip_row("Python 3 (json.loads)"))

all_workloads.append({"id": "json_filter_15mb", "title": f"15 MB JSONL Filter ({os.path.getsize(jsonl_path)/1048576:.1f} MB)", "expected": "1800", "rows": jq_rows})

# =============================================================================
# Render Ranked Markdown Report + Write JSON
# =============================================================================
md = []
md.append("# AXM-LANG All-Languages Fair CI Benchmark Results")
md.append("")
md.append(f"- **OS / Arch:** `{os_str}`")
md.append(f"- **CPU Model:** `{cpu_model}` ({cores} cores)")
md.append(f"- **Policy:** Identical algorithms, 1 warmup + 5 measured runs (1 run for Python if warmup >5s), strict checksum parity.")
md.append("")
md.append("## Toolchain Versions")
md.append("| Compiler / Tool | Exact `--version` / Status |")
md.append("|---|---|")
for k, v in versions.items():
    md.append(f"| {k} | `{v}` |")
md.append("")

for w in all_workloads:
    ok_rows = sorted([r for r in w["rows"] if r["status"] == "OK"], key=lambda r: r["median_ms"])
    sk_rows = [r for r in w["rows"] if r["status"] != "OK"]
    md.append(f"## {w['title']} (`{w['id']}`, expected=`{w['expected']}`)")
    md.append("| Rank | Language / Tool | Median (ms) | Min (ms) | Compile (ms) | Stripped Bin (bytes) | Peak RSS (KB) | Deps (`ldd`) | Checksum |")
    md.append("|---:|---|---:|---:|---:|---:|---:|---|---|")
    for idx, r in enumerate(ok_rows, 1):
        comp_s = f"{r['compile_ms']:.2f}" if r["compile_ms"] is not None else "—"
        bin_s = f"{r['bin_bytes']:,}" if r["bin_bytes"] is not None else "—"
        rss_s = f"{r['rss_kb']:,}" if r["rss_kb"] is not None else "—"
        md.append(f"| {idx} | {r['language']} | **{r['median_ms']:.2f}** | {r['min_ms']:.2f} | {comp_s} | {bin_s} | {rss_s} | `{r['ldd']}` | PASS (`{r['checksum']}`) |")
    for r in sk_rows:
        md.append(f"| — | {r['language']} | — | — | — | — | — | — | {r['status']} |")
    md.append("")

md_text = "\n".join(md)
with open(out_md, "w", encoding="utf-8") as f:
    f.write(md_text)

payload = {
    "meta": {
        "os": os_str,
        "cpu_model": cpu_model,
        "cores": cores,
        "versions": versions,
    },
    "workloads": all_workloads,
}
with open(out_json, "w", encoding="utf-8") as f:
    json.dump(payload, f, indent=2)

print(md_text)
step_sum = os.environ.get("GITHUB_STEP_SUMMARY")
if step_sum:
    with open(step_sum, "a", encoding="utf-8") as sf:
        sf.write(md_text + "\n")
PY
