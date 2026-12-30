#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

CI_MODE=0
for arg in "$@"; do
  if [ "$arg" = "--ci" ]; then
    CI_MODE=1
  fi
done

AXMC="$ROOT_DIR/build/axmc_stage2"
if [ ! -x "$AXMC" ]; then
  echo "INFO: build/axmc_stage2 missing; running scripts/bootstrap.sh..."
  bash "$ROOT_DIR/scripts/bootstrap.sh"
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/axm-repro-bench-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$ROOT_DIR/benchmarks/results"

python3 - "$AXMC" "$TMP_DIR" "$ROOT_DIR/benchmarks/results/repro_latest.json" "$ROOT_DIR" "$CI_MODE" <<'PY'
import json, os, platform, re, shutil, statistics, subprocess, sys, time

axmc, tmp, out_json, root_dir, ci_mode = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5])
cc_gcc = shutil.which("gcc")
cc_clang = shutil.which("clang")
rustc = shutil.which("rustc")
go_bin = shutil.which("go")
javac = shutil.which("javac")
java_bin = shutil.which("java")
node_bin = shutil.which("node")
py_bin = shutil.which("python3")
grep_bin = shutil.which("grep")
rg_bin = shutil.which("rg")
jq_bin = shutil.which("jq")
time_bin = "/usr/bin/time" if os.path.exists("/usr/bin/time") else shutil.which("time")

def ver_line(cmd, args=("--version",)):
    if not cmd:
        return "not installed"
    try:
        return subprocess.check_output([cmd, *args], text=True, stderr=subprocess.STDOUT).splitlines()[0].strip()
    except Exception:
        return "installed (version unavailable)"

cpu_model = "unknown"
if os.path.exists("/proc/cpuinfo"):
    with open("/proc/cpuinfo") as f:
        for line in f:
            if line.startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break

meta = {
    "os": f"{platform.system()} {platform.release()} {platform.machine()}",
    "cpus": os.cpu_count() or 1,
    "cpu_model": cpu_model,
    "axmc": ver_line(axmc),
    "gcc": ver_line(cc_gcc),
    "clang": ver_line(cc_clang),
    "rustc": ver_line(rustc),
    "go": ver_line(go_bin, ("version",)),
    "java": ver_line(java_bin, ("-version",)),
    "node": ver_line(node_bin, ("-v",)),
    "python3": ver_line(py_bin),
    "grep": ver_line(grep_bin),
    "rg": ver_line(rg_bin),
    "jq": ver_line(jq_bin),
    "flags": "-O3 -march=native -flto -fomit-frame-pointer -DNDEBUG -s",
    "warmup": 2,
    "runs": 7,
    "ci_mode": bool(ci_mode),
}

print("=== AXM-LANG v10.1.0 Reproducible Multi-Language Benchmark Suite ===")
print(f"OS/Arch  : {meta['os']} ({meta['cpus']} CPUs, model={meta['cpu_model']})")
print(f"AXM      : {meta['axmc']}")
print(f"GCC      : {meta['gcc']}")
print(f"Clang    : {meta['clang']}")
print(f"Rust     : {meta['rustc']}")
print(f"Go       : {meta['go']}")
print(f"Java     : {meta['java']}")
print(f"Node.js  : {meta['node']}")
print(f"Python3  : {meta['python3']}")
print(f"grep/rg  : {meta['grep']} | {meta['rg']}")
print(f"jq       : {meta['jq']}")
print(f"Flags    : {meta['flags']}  |  Warmup: {meta['warmup']}  |  Runs: {meta['runs']}")
print()

def time_cmd(cmd, env=None):
    t0 = time.perf_counter()
    p = subprocess.run(cmd, env=env, text=True, capture_output=True)
    dt_ms = (time.perf_counter() - t0) * 1000.0
    if p.returncode != 0:
        raise RuntimeError(f"Command failed ({p.returncode}): {cmd}\n{p.stderr}\n{p.stdout}")
    return dt_ms, p.stdout.strip()

def measure_cmd(cmd, warmup=2, runs=7):
    for _ in range(warmup):
        p = subprocess.run(cmd, capture_output=True)
        if p.returncode != 0:
            raise RuntimeError(f"Warmup failed ({p.returncode}): {cmd}\n{p.stderr.decode(errors='replace')}")
    times = []
    out = ""
    for _ in range(runs):
        t0 = time.perf_counter()
        p = subprocess.run(cmd, text=True, capture_output=True)
        dt = (time.perf_counter() - t0) * 1000.0
        if p.returncode != 0:
            raise RuntimeError(f"Run failed ({p.returncode}): {cmd}\n{p.stderr}")
        times.append(dt)
        out = p.stdout.strip()
    rss_kb = None
    if time_bin:
        tf = os.path.join(tmp, "rss.txt")
        p = subprocess.run([time_bin, "-f", "%M", "-o", tf, *cmd], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if p.returncode == 0 and os.path.exists(tf):
            raw = open(tf).read().strip()
            if raw.isdigit():
                rss_kb = int(raw)
    return {
        "median_ms": round(statistics.median(times), 2),
        "min_ms": round(min(times), 2),
        "runs_ms": [round(x, 2) for x in times],
        "rss_kb": rss_kb,
        "stdout": out,
    }

def stripped_size_kb(bin_path):
    if not bin_path or not os.path.exists(bin_path):
        return None
    cp = bin_path + ".strip"
    shutil.copy2(bin_path, cp)
    if shutil.which("strip"):
        subprocess.run(["strip", cp], check=False, stderr=subprocess.DEVNULL)
    sz = os.path.getsize(cp)
    os.remove(cp)
    return round(sz / 1024.0, 2)

def fmt_num(v, unit=""):
    if v is None:
        return "—"
    return f"{v}{unit}"

results = []

# ============================================================================
# Part 1: Compute Kernels
# ============================================================================
print("## Part 1: Compute Kernels")
print("| Workload | Lang | Median (ms) | Min (ms) | Cold Compile (ms) | Warm Compile (ms) | Stripped Bin (KB) | Peak RSS (KB) | Parity |")
print("|---|---|---:|---:|---:|---:|---:|---:|---|")

workloads = [
    (
        "int_arith_50m",
        """
fn main() -> i32 {
    let mut acc: i64 = 0
    for i in 0..50000000 {
        acc = acc + ((i * 3 + 7) ^ (i >> 2)) % 997
    }
    io.print("res={acc}\\n")
    return 0
}
""",
        """
#include <stdio.h>
#include <stdint.h>
int main(void) {
    int64_t acc = 0;
    for (int64_t i = 0; i < 50000000LL; i++) {
        acc += ((i * 3 + 7) ^ (i >> 2)) % 997;
    }
    printf("res=%lld\\n", (long long)acc);
    return 0;
}
""",
        """
fn main() {
    let mut acc: i64 = 0;
    for i in 0i64..50_000_000i64 {
        acc += ((i * 3 + 7) ^ (i >> 2)) % 997;
    }
    println!("res={}", acc);
}
""",
        """
package main
import "fmt"
func main() {
    var acc int64 = 0
    for i := int64(0); i < 50000000; i++ {
        acc += ((i*3 + 7) ^ (i >> 2)) % 997
    }
    fmt.Printf("res=%d\\n", acc)
}
""",
        """
public class IntArith {
    public static void main(String[] args) {
        long acc = 0L;
        for (long i = 0L; i < 50000000L; i++) {
            acc += ((i * 3L + 7L) ^ (i >> 2)) % 997L;
        }
        System.out.println("res=" + acc);
    }
}
""",
        """
let acc = 0n;
for (let i = 0n; i < 50000000n; i++) {
  acc += ((i * 3n + 7n) ^ (i >> 2n)) % 997n;
}
console.log("res=" + acc.toString());
""",
        """
acc = 0
for i in range(50000000):
    acc += ((i * 3 + 7) ^ (i >> 2)) % 997
print(f"res={acc}")
""",
    ),
    (
        "mandelbrot_1000",
        """
fn mandel(n: i64) -> i64 {
    let inv: f64 = 2.0 / (n as f64)
    let mut sum: i64 = 0
    for y in 0..n {
        let ci: f64 = (y as f64) * inv - 1.0
        for x in 0..n {
            let cr: f64 = (x as f64) * inv - 1.5
            let mut zr: f64 = 0.0
            let mut zi: f64 = 0.0
            let mut tr: f64 = 0.0
            let mut ti: f64 = 0.0
            let mut it: i64 = 0
            while it < 50 && tr + ti <= 4.0 {
                zi = 2.0 * zr * zi + ci
                zr = tr - ti + cr
                tr = zr * zr
                ti = zi * zi
                it = it + 1
            }
            if tr + ti <= 4.0 { sum = sum + 1 }
        }
    }
    return sum
}
fn main() -> i32 {
    let res: i64 = mandel(1000)
    io.print("res={res}\\n")
    return 0
}
""",
        """
#include <stdio.h>
#include <stdint.h>
static int64_t mandel(int64_t n) {
    double inv = 2.0 / (double)n;
    int64_t sum = 0;
    for (int64_t y = 0; y < n; y++) {
        double ci = (double)y * inv - 1.0;
        for (int64_t x = 0; x < n; x++) {
            double cr = (double)x * inv - 1.5;
            double zr = 0.0, zi = 0.0, tr = 0.0, ti = 0.0;
            int64_t it = 0;
            while (it < 50 && tr + ti <= 4.0) {
                zi = 2.0 * zr * zi + ci;
                zr = tr - ti + cr;
                tr = zr * zr;
                ti = zi * zi;
                it++;
            }
            if (tr + ti <= 4.0) sum++;
        }
    }
    return sum;
}
int main(void) {
    printf("res=%lld\\n", (long long)mandel(1000));
    return 0;
}
""",
        """
fn mandel(n: i64) -> i64 {
    let inv = 2.0 / n as f64;
    let mut sum = 0i64;
    for y in 0..n {
        let ci = y as f64 * inv - 1.0;
        for x in 0..n {
            let cr = x as f64 * inv - 1.5;
            let (mut zr, mut zi, mut tr, mut ti) = (0.0, 0.0, 0.0, 0.0);
            let mut it = 0;
            while it < 50 && tr + ti <= 4.0 {
                zi = 2.0 * zr * zi + ci;
                zr = tr - ti + cr;
                tr = zr * zr;
                ti = zi * zi;
                it += 1;
            }
            if tr + ti <= 4.0 { sum += 1; }
        }
    }
    sum
}
fn main() { println!("res={}", mandel(1000)); }
""",
        None, None, None, None,
    ),
    (
        "fannkuch_10",
        """
fn fannkuch(n: i64) -> i64 {
    let perm: [i32] = alloc_i32(16)
    let perm1: [i32] = alloc_i32(16)
    let count: [i32] = alloc_i32(16)
    for i in 0..n { perm1[i] = i }
    let mut max_flips: i64 = 0
    let mut perm_count: i64 = 0
    let mut checksum: i64 = 0
    let mut r: i64 = n
    let mut done: bool = false
    while !done {
        while r != 1 { count[r - 1] = r; r = r - 1 }
        for i in 0..n { perm[i] = perm1[i] }
        let mut flips: i64 = 0
        while perm[0] != 0 {
            let mut j: i64 = 0
            let mut hi: i64 = perm[0]
            while j < hi {
                let tmp: i32 = perm[j]
                perm[j] = perm[hi]
                perm[hi] = tmp
                j = j + 1
                hi = hi - 1
            }
            flips = flips + 1
        }
        if flips > max_flips { max_flips = flips }
        if perm_count % 2 == 0 { checksum = checksum + flips } else { checksum = checksum - flips }
        while true {
            if r == n { done = true; break }
            let p0: i32 = perm1[0]
            let mut i: i64 = 0
            while i < r { perm1[i] = perm1[i + 1]; i = i + 1 }
            perm1[r] = p0
            count[r] = count[r] - 1
            if count[r] > 0 { break }
            r = r + 1
        }
        perm_count = perm_count + 1
    }
    return checksum * 1000 + max_flips
}
fn main() -> i32 {
    let res: i64 = fannkuch(10)
    io.print("res={res}\\n")
    return 0
}
""",
        """
#include <stdio.h>
#include <stdint.h>
static int64_t fannkuch(int64_t n) {
    int32_t perm[16] = {0}, perm1[16] = {0}, count[16] = {0};
    for (int64_t i = 0; i < n; i++) perm1[i] = (int32_t)i;
    int64_t max_flips = 0, perm_count = 0, checksum = 0, r = n;
    int done = 0;
    while (!done) {
        while (r != 1) { count[r - 1] = (int32_t)r; r--; }
        for (int64_t i = 0; i < n; i++) perm[i] = perm1[i];
        int64_t flips = 0;
        while (perm[0] != 0) {
            int64_t j = 0, hi = perm[0];
            while (j < hi) { int32_t tmp = perm[j]; perm[j] = perm[hi]; perm[hi] = tmp; j++; hi--; }
            flips++;
        }
        if (flips > max_flips) max_flips = flips;
        checksum += (perm_count % 2 == 0) ? flips : -flips;
        while (1) {
            if (r == n) { done = 1; break; }
            int32_t p0 = perm1[0];
            for (int64_t i = 0; i < r; i++) perm1[i] = perm1[i + 1];
            perm1[r] = p0;
            count[r]--;
            if (count[r] > 0) break;
            r++;
        }
        perm_count++;
    }
    return checksum * 1000 + max_flips;
}
int main(void) { printf("res=%lld\\n", (long long)fannkuch(10)); return 0; }
""",
        None, None, None, None, None,
    ),
    (
        "nbody_5m",
        """
fn nbody_run(steps: i64) -> i64 {
    let px: [f64] = alloc_f64(5)
    let py: [f64] = alloc_f64(5)
    let pz: [f64] = alloc_f64(5)
    let vx: [f64] = alloc_f64(5)
    let vy: [f64] = alloc_f64(5)
    let vz: [f64] = alloc_f64(5)
    let m: [f64] = alloc_f64(5)
    let pi: f64 = 3.141592653589793
    let sm: f64 = 4.0 * pi * pi
    let dpy: f64 = 365.24
    px[0] = 0.0; py[0] = 0.0; pz[0] = 0.0; vx[0] = 0.0; vy[0] = 0.0; vz[0] = 0.0; m[0] = sm
    px[1] = 4.84143144246472090; py[1] = -1.16032004402742839; pz[1] = -0.103622044471123109
    vx[1] = 0.00166007664274403694 * dpy; vy[1] = 0.00769901118419740425 * dpy; vz[1] = -0.0000690460016972063023 * dpy
    m[1] = 0.000954791938424326609 * sm
    px[2] = 8.34336671824457987; py[2] = 4.12479856412430479; pz[2] = -0.403523417114321381
    vx[2] = -0.00276742510726862411 * dpy; vy[2] = 0.00499852801234917238 * dpy; vz[2] = 0.0000230417297573763929 * dpy
    m[2] = 0.000285885980666130812 * sm
    px[3] = 12.8943695621391310; py[3] = -15.1111514016986312; pz[3] = -0.223307578892655734
    vx[3] = 0.00296460137564761618 * dpy; vy[3] = 0.00237847173959480950 * dpy; vz[3] = -0.0000296589568540237556 * dpy
    m[3] = 0.0000436624404335156298 * sm
    px[4] = 15.3796971148509165; py[4] = -25.9193146099879641; pz[4] = 0.179258772950371181
    vx[4] = 0.00268067772490389322 * dpy; vy[4] = 0.00162824170038242295 * dpy; vz[4] = -0.0000951592254519715870 * dpy
    m[4] = 0.0000515138902046611451 * sm
    let mut spx: f64 = 0.0; let mut spy: f64 = 0.0; let mut spz: f64 = 0.0
    for i in 0..5 { spx = spx + vx[i] * m[i]; spy = spy + vy[i] * m[i]; spz = spz + vz[i] * m[i] }
    vx[0] = -spx / sm; vy[0] = -spy / sm; vz[0] = -spz / sm
    let dt: f64 = 0.01
    for s in 0..steps {
        for i in 0..5 {
            let mut j: i64 = i + 1
            while j < 5 {
                let dx: f64 = px[i] - px[j]; let dy: f64 = py[i] - py[j]; let dz: f64 = pz[i] - pz[j]
                let dsq: f64 = dx * dx + dy * dy + dz * dz
                let mag: f64 = dt / (dsq * sqrt(dsq))
                vx[i] = vx[i] - dx * m[j] * mag; vy[i] = vy[i] - dy * m[j] * mag; vz[i] = vz[i] - dz * m[j] * mag
                vx[j] = vx[j] + dx * m[i] * mag; vy[j] = vy[j] + dy * m[i] * mag; vz[j] = vz[j] + dz * m[i] * mag
                j = j + 1
            }
        }
        for i in 0..5 { px[i] = px[i] + dt * vx[i]; py[i] = py[i] + dt * vy[i]; pz[i] = pz[i] + dt * vz[i] }
    }
    let mut e: f64 = 0.0
    for i in 0..5 {
        e = e + 0.5 * m[i] * (vx[i] * vx[i] + vy[i] * vy[i] + vz[i] * vz[i])
        let mut j: i64 = i + 1
        while j < 5 {
            let dx: f64 = px[i] - px[j]; let dy: f64 = py[i] - py[j]; let dz: f64 = pz[i] - pz[j]
            e = e - (m[i] * m[j]) / sqrt(dx * dx + dy * dy + dz * dz)
            j = j + 1
        }
    }
    return (e * 1000000000.0) as i64
}
fn main() -> i32 {
    let res: i64 = nbody_run(5000000)
    io.print("res={res}\\n")
    return 0
}
""",
        """
#include <stdio.h>
#include <stdint.h>
#include <math.h>
static int64_t nbody_run(int64_t steps) {
    const double pi = 3.141592653589793, sm = 4.0 * pi * pi, dpy = 365.24, dt = 0.01;
    double px[5] = {0, 4.84143144246472090, 8.34336671824457987, 12.8943695621391310, 15.3796971148509165};
    double py[5] = {0, -1.16032004402742839, 4.12479856412430479, -15.1111514016986312, -25.9193146099879641};
    double pz[5] = {0, -0.103622044471123109, -0.403523417114321381, -0.223307578892655734, 0.179258772950371181};
    double vx[5] = {0, 0.00166007664274403694*dpy, -0.00276742510726862411*dpy, 0.00296460137564761618*dpy, 0.00268067772490389322*dpy};
    double vy[5] = {0, 0.00769901118419740425*dpy, 0.00499852801234917238*dpy, 0.00237847173959480950*dpy, 0.00162824170038242295*dpy};
    double vz[5] = {0, -0.0000690460016972063023*dpy, 0.0000230417297573763929*dpy, -0.0000296589568540237556*dpy, -0.0000951592254519715870*dpy};
    double m[5] = {sm, 0.000954791938424326609*sm, 0.000285885980666130812*sm, 0.0000436624404335156298*sm, 0.0000515138902046611451*sm};
    double spx=0, spy=0, spz=0;
    for (int i=0;i<5;i++) { spx+=vx[i]*m[i]; spy+=vy[i]*m[i]; spz+=vz[i]*m[i]; }
    vx[0]=-spx/sm; vy[0]=-spy/sm; vz[0]=-spz/sm;
    for (int64_t s=0;s<steps;s++) {
        for (int i=0;i<5;i++) for (int j=i+1;j<5;j++) {
            double dx=px[i]-px[j], dy=py[i]-py[j], dz=pz[i]-pz[j];
            double dsq=dx*dx+dy*dy+dz*dz, mag=dt/(dsq*sqrt(dsq));
            vx[i]-=dx*m[j]*mag; vy[i]-=dy*m[j]*mag; vz[i]-=dz*m[j]*mag;
            vx[j]+=dx*m[i]*mag; vy[j]+=dy*m[i]*mag; vz[j]+=dz*m[i]*mag;
        }
        for (int i=0;i<5;i++) { px[i]+=dt*vx[i]; py[i]+=dt*vy[i]; pz[i]+=dt*vz[i]; }
    }
    double e=0;
    for (int i=0;i<5;i++) {
        e+=0.5*m[i]*(vx[i]*vx[i]+vy[i]*vy[i]+vz[i]*vz[i]);
        for (int j=i+1;j<5;j++) {
            double dx=px[i]-px[j], dy=py[i]-py[j], dz=pz[i]-pz[j];
            e-=(m[i]*m[j])/sqrt(dx*dx+dy*dy+dz*dz);
        }
    }
    return (int64_t)(e*1e9);
}
int main(void) { printf("res=%lld\\n", (long long)nbody_run(5000000)); return 0; }
""",
        None, None, None, None, None,
    ),
    (
        "stream_triad_8m",
        """
fn main() -> i32 {
    let n: i64 = 8000000
    let a: [f64] = alloc_f64(n)
    for i in 0..n { a[i] = 1.0 }
    let b: [f64] = alloc_f64(n)
    for i in 0..n { b[i] = 2.0 }
    let c: [f64] = alloc_f64(n)
    for i in 0..n { c[i] = 0.0 }
    let scalar: f64 = 3.0
    for r in 0..5 {
        for i in 0..n { c[i] = a[i] }
        for i in 0..n { b[i] = scalar * c[i] }
        for i in 0..n { c[i] = a[i] + b[i] }
        for i in 0..n { a[i] = b[i] + scalar * c[i] }
    }
    let chk: i64 = (a[0] + b[0] + c[0] + a[n - 1] + b[n - 1] + c[n - 1]) as i64
    free_buf(a); free_buf(b); free_buf(c)
    io.print("res={chk}\\n")
    return 0
}
""",
        """
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
int main(void) {
    const int64_t n = 8000000;
    void *pa=NULL, *pb=NULL, *pc=NULL;
    if (posix_memalign(&pa, 64, (size_t)n*sizeof(double))!=0) return 1;
    if (posix_memalign(&pb, 64, (size_t)n*sizeof(double))!=0) return 1;
    if (posix_memalign(&pc, 64, (size_t)n*sizeof(double))!=0) return 1;
    double *a=(double*)pa, *b=(double*)pb, *c=(double*)pc;
    for (int64_t i=0;i<n;i++) a[i]=1.0;
    for (int64_t i=0;i<n;i++) b[i]=2.0;
    for (int64_t i=0;i<n;i++) c[i]=0.0;
    const double scalar = 3.0;
    for (int r=0;r<5;r++) {
        for (int64_t i=0;i<n;i++) c[i]=a[i];
        for (int64_t i=0;i<n;i++) b[i]=scalar*c[i];
        for (int64_t i=0;i<n;i++) c[i]=a[i]+b[i];
        for (int64_t i=0;i<n;i++) a[i]=b[i]+scalar*c[i];
    }
    int64_t chk = (int64_t)(a[0]+b[0]+c[0]+a[n-1]+b[n-1]+c[n-1]);
    free(a); free(b); free(c);
    printf("res=%lld\\n", (long long)chk);
    return 0;
}
""",
        None, None, None, None, None,
    ),
]

for name, axm_src, c_src, rs_src, go_src, java_src, js_src, py_src in workloads:
    axm_f = os.path.join(tmp, f"{name}.axm")
    axm_c = os.path.join(tmp, f"{name}.gen.c")
    axm_b = os.path.join(tmp, f"{name}.axm.bin")
    c_f = os.path.join(tmp, f"{name}.c")
    c_b = os.path.join(tmp, f"{name}.gcc.bin")
    with open(axm_f, "w") as f: f.write(axm_src.strip() + "\n")
    with open(c_f, "w") as f: f.write(c_src.strip() + "\n")

    c_env = os.environ.copy()
    c_env["AXM_CACHE_DIR"] = os.path.join(tmp, f"cache_{name}")
    axm_cold_ms, _ = time_cmd([axmc, "build", axm_f, "--release", f"--emit-c={axm_c}", f"--out={axm_b}"], env=c_env)
    axm_warm_ms, _ = time_cmd([axmc, "build", axm_f, "--release", f"--out={axm_b}"], env=c_env)
    axm_m = measure_cmd([axm_b])
    axm_kb = stripped_size_kb(axm_b)

    gcc_cold_ms, _ = time_cmd([cc_gcc, "-std=c11", "-O3", "-march=native", "-flto", "-fomit-frame-pointer", "-DNDEBUG", "-s", c_f, "-lm", "-o", c_b])
    gcc_warm_ms, _ = time_cmd([cc_gcc, "-std=c11", "-O3", "-march=native", "-flto", "-fomit-frame-pointer", "-DNDEBUG", "-s", c_f, "-lm", "-o", c_b])
    gcc_m = measure_cmd([c_b])
    gcc_kb = stripped_size_kb(c_b)

    parity = (axm_m["stdout"] == gcc_m["stdout"])
    entry = {
        "workload": name,
        "parity": parity,
        "stdout": axm_m["stdout"],
        "axm": {**axm_m, "cold_compile_ms": round(axm_cold_ms, 1), "warm_compile_ms": round(axm_warm_ms, 1), "stripped_kb": axm_kb},
        "gcc": {**gcc_m, "cold_compile_ms": round(gcc_cold_ms, 1), "warm_compile_ms": round(gcc_warm_ms, 1), "stripped_kb": gcc_kb},
    }
    print(f"| `{name}` | **AXM (self-host)** | {axm_m['median_ms']:.2f} | {axm_m['min_ms']:.2f} | {axm_cold_ms:.1f} | {axm_warm_ms:.1f} | {axm_kb:.2f} | {fmt_num(axm_m['rss_kb'])} | {'PASS' if parity else 'FAIL'} (`{axm_m['stdout']}`) |")
    print(f"| `{name}` | C (GCC `-O3 -flto`) | {gcc_m['median_ms']:.2f} | {gcc_m['min_ms']:.2f} | {gcc_cold_ms:.1f} | {gcc_warm_ms:.1f} | {gcc_kb:.2f} | {fmt_num(gcc_m['rss_kb'])} | {'PASS' if parity else 'FAIL'} |")

    if cc_clang:
        cb = os.path.join(tmp, f"{name}.clang.bin")
        cl_cold, _ = time_cmd([cc_clang, "-std=c11", "-O3", "-march=native", "-flto", "-fomit-frame-pointer", "-DNDEBUG", "-s", c_f, "-lm", "-o", cb])
        cl_m = measure_cmd([cb])
        cl_kb = stripped_size_kb(cb)
        cl_par = (cl_m["stdout"] == gcc_m["stdout"])
        entry["clang"] = {**cl_m, "cold_compile_ms": round(cl_cold, 1), "stripped_kb": cl_kb}
        print(f"| `{name}` | C (Clang `-O3 -flto`) | {cl_m['median_ms']:.2f} | {cl_m['min_ms']:.2f} | {cl_cold:.1f} | — | {cl_kb:.2f} | {fmt_num(cl_m['rss_kb'])} | {'PASS' if cl_par else 'FAIL'} |")
        if not cl_par: raise RuntimeError(f"PARITY FAILURE clang on {name}")

    if rustc and rs_src:
        rs_f = os.path.join(tmp, f"{name}.rs")
        rs_b = os.path.join(tmp, f"{name}.rs.bin")
        with open(rs_f, "w") as f: f.write(rs_src.strip() + "\n")
        rs_cold, _ = time_cmd([rustc, "-O", "-C", "target-cpu=native", rs_f, "-o", rs_b])
        rs_m = measure_cmd([rs_b])
        rs_kb = stripped_size_kb(rs_b)
        rs_par = (rs_m["stdout"] == gcc_m["stdout"])
        entry["rust"] = {**rs_m, "cold_compile_ms": round(rs_cold, 1), "stripped_kb": rs_kb}
        print(f"| `{name}` | Rust (`-O`) | {rs_m['median_ms']:.2f} | {rs_m['min_ms']:.2f} | {rs_cold:.1f} | — | {rs_kb:.2f} | {fmt_num(rs_m['rss_kb'])} | {'PASS' if rs_par else 'FAIL'} |")
        if not rs_par: raise RuntimeError(f"PARITY FAILURE rust on {name}")

    if go_bin and go_src:
        go_f = os.path.join(tmp, f"{name}.go")
        go_b = os.path.join(tmp, f"{name}.go.bin")
        with open(go_f, "w") as f: f.write(go_src.strip() + "\n")
        go_cold, _ = time_cmd([go_bin, "build", "-o", go_b, go_f])
        go_m = measure_cmd([go_b])
        go_kb = stripped_size_kb(go_b)
        go_par = (go_m["stdout"] == gcc_m["stdout"])
        entry["go"] = {**go_m, "cold_compile_ms": round(go_cold, 1), "stripped_kb": go_kb}
        print(f"| `{name}` | Go | {go_m['median_ms']:.2f} | {go_m['min_ms']:.2f} | {go_cold:.1f} | — | {go_kb:.2f} | {fmt_num(go_m['rss_kb'])} | {'PASS' if go_par else 'FAIL'} |")
        if not go_par: raise RuntimeError(f"PARITY FAILURE go on {name}")

    if javac and java_bin and java_src:
        jf = os.path.join(tmp, "IntArith.java")
        with open(jf, "w") as f: f.write(java_src.strip() + "\n")
        j_cold, _ = time_cmd([javac, jf])
        j_m = measure_cmd([java_bin, "-cp", tmp, "IntArith"], warmup=1, runs=5)
        j_par = (j_m["stdout"] == gcc_m["stdout"])
        entry["java"] = {**j_m, "cold_compile_ms": round(j_cold, 1)}
        print(f"| `{name}` | Java | {j_m['median_ms']:.2f} | {j_m['min_ms']:.2f} | {j_cold:.1f} | — | — | {fmt_num(j_m['rss_kb'])} | {'PASS' if j_par else 'FAIL'} |")
        if not j_par: raise RuntimeError(f"PARITY FAILURE java on {name}")

    if node_bin and js_src:
        jsf = os.path.join(tmp, f"{name}.mjs")
        with open(jsf, "w") as f: f.write(js_src.strip() + "\n")
        n_m = measure_cmd([node_bin, jsf], warmup=1, runs=3)
        n_par = (n_m["stdout"] == gcc_m["stdout"])
        entry["node"] = n_m
        print(f"| `{name}` | Node.js (BigInt) | {n_m['median_ms']:.2f} | {n_m['min_ms']:.2f} | — | — | — | {fmt_num(n_m['rss_kb'])} | {'PASS' if n_par else 'FAIL'} |")
        if not n_par: raise RuntimeError(f"PARITY FAILURE node on {name}")

    if py_bin and py_src and name != "int_arith_50m":
        pyf = os.path.join(tmp, f"{name}.py")
        with open(pyf, "w") as f: f.write(py_src.strip() + "\n")
        p_m = measure_cmd([py_bin, pyf], warmup=0, runs=1)
        p_par = (p_m["stdout"] == gcc_m["stdout"])
        entry["python3"] = p_m
        print(f"| `{name}` | Python 3 | {p_m['median_ms']:.2f} | {p_m['min_ms']:.2f} | — | — | — | {fmt_num(p_m['rss_kb'])} | {'PASS' if p_par else 'FAIL'} |")

    if not parity:
        raise RuntimeError(f"PARITY FAILURE on {name}: axm={axm_m['stdout']!r} gcc={gcc_m['stdout']!r}")
    results.append(entry)

# ============================================================================
# Part 2: Real-World CLI Workloads (50 MB Log Search & 13.5 MB JSONL Filter)
# ============================================================================
print()
print("## Part 2: Real-World CLI Benchmarks (Zero-Copy mmap + SIMD)")
print("| Workload | Tool | Median (ms) | Min (ms) | Stripped Bin (KB) | Peak RSS (KB) | Parity |")
print("|---|---|---:|---:|---:|---:|---|")

axmgrep_bin = os.path.join(tmp, "axmgrep")
axmjq_bin = os.path.join(tmp, "axmjq")
time_cmd([axmc, "build", os.path.join(root_dir, "apps/axmgrep/main.axm"), "--release", f"--out={axmgrep_bin}"])
time_cmd([axmc, "build", os.path.join(root_dir, "apps/axmjq/main.axm"), "--release", f"--out={axmjq_bin}"])
axmgrep_kb = stripped_size_kb(axmgrep_bin)
axmjq_kb = stripped_size_kb(axmjq_bin)

# Generate 50 MB log (500,000 lines, 5,000 ERROR matches)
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
log_mb = os.path.getsize(log_path) / (1024 * 1024)

# Warm OS page cache
with open(log_path, "rb") as f:
    while f.read(1 << 20): pass

log_entry = {"workload": f"log_search_{log_mb:.1f}mb", "bytes": os.path.getsize(log_path), "expected": "5000", "tools": {}}
ag_m = measure_cmd([axmgrep_bin, "-c", "ERROR", log_path])
assert ag_m["stdout"] == "5000", f"axmgrep parity fail: {ag_m['stdout']}"
log_entry["tools"]["axmgrep"] = {**ag_m, "stripped_kb": axmgrep_kb}
print(f"| `log_search ({log_mb:.1f} MB)` | **axmgrep -c** | {ag_m['median_ms']:.2f} | {ag_m['min_ms']:.2f} | {axmgrep_kb:.2f} | {fmt_num(ag_m['rss_kb'])} | PASS (`{ag_m['stdout']}`) |")

if grep_bin:
    gr_m = measure_cmd([grep_bin, "-Fc", "ERROR", log_path])
    assert gr_m["stdout"] == "5000", f"grep parity fail: {gr_m['stdout']}"
    log_entry["tools"]["grep_Fc"] = gr_m
    print(f"| `log_search ({log_mb:.1f} MB)` | grep -Fc | {gr_m['median_ms']:.2f} | {gr_m['min_ms']:.2f} | — | {fmt_num(gr_m['rss_kb'])} | PASS (`{gr_m['stdout']}`) |")

if rg_bin:
    rg_m = measure_cmd([rg_bin, "-c", "--fixed-strings", "ERROR", log_path])
    assert rg_m["stdout"] == "5000", f"rg parity fail: {rg_m['stdout']}"
    log_entry["tools"]["ripgrep"] = rg_m
    print(f"| `log_search ({log_mb:.1f} MB)` | ripgrep -cF | {rg_m['median_ms']:.2f} | {rg_m['min_ms']:.2f} | — | {fmt_num(rg_m['rss_kb'])} | PASS (`{rg_m['stdout']}`) |")

if node_bin:
    node_grep_js = os.path.join(tmp, "ngrep.mjs")
    open(node_grep_js, "w").write(f"""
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
""")
    ng_m = measure_cmd([node_bin, node_grep_js], warmup=1, runs=5)
    assert ng_m["stdout"] == "5000"
    log_entry["tools"]["node"] = ng_m
    print(f"| `log_search ({log_mb:.1f} MB)` | Node.js (Buffer) | {ng_m['median_ms']:.2f} | {ng_m['min_ms']:.2f} | — | {fmt_num(ng_m['rss_kb'])} | PASS (`{ng_m['stdout']}`) |")

if py_bin:
    py_grep = os.path.join(tmp, "pgrep.py")
    open(py_grep, "w").write(f"""
c = 0
with open({json.dumps(log_path)}, 'rb') as f:
    for line in f:
        if b'ERROR' in line:
            c += 1
print(c)
""")
    pg_m = measure_cmd([py_bin, py_grep], warmup=1, runs=5)
    assert pg_m["stdout"] == "5000"
    log_entry["tools"]["python3"] = pg_m
    print(f"| `log_search ({log_mb:.1f} MB)` | Python 3 | {pg_m['median_ms']:.2f} | {pg_m['min_ms']:.2f} | — | {fmt_num(pg_m['rss_kb'])} | PASS (`{pg_m['stdout']}`) |")

results.append(log_entry)

# Generate ~13.5 MB JSONL (180,000 objects, 1,800 role==admin matches)
jsonl_path = os.path.join(tmp, "bench_15mb.jsonl")
with open(jsonl_path, "wb") as f:
    chunk = []
    for i in range(180000):
        role = "admin" if (i % 100 == 0) else "user"
        act = "true" if (i % 2 == 0) else "false"
        chunk.append(f'{{"id":{i},"role":"{role}","active":{act},"score":{i % 100},"svc":"api-gw"}}\n'.encode())
        if len(chunk) >= 5000:
            f.write(b"".join(chunk))
            chunk.clear()
    if chunk:
        f.write(b"".join(chunk))
jsonl_mb = os.path.getsize(jsonl_path) / (1024 * 1024)

with open(jsonl_path, "rb") as f:
    while f.read(1 << 20): pass

jq_entry = {"workload": f"jsonl_filter_{jsonl_mb:.1f}mb", "bytes": os.path.getsize(jsonl_path), "expected": "1800", "tools": {}}
aj_m = measure_cmd([axmjq_bin, "-c", jsonl_path, "role", "admin"])
assert aj_m["stdout"] == "1800", f"axmjq parity fail: {aj_m['stdout']}"
jq_entry["tools"]["axmjq"] = {**aj_m, "stripped_kb": axmjq_kb}
print(f"| `jsonl_filter ({jsonl_mb:.1f} MB)` | **axmjq -c** | {aj_m['median_ms']:.2f} | {aj_m['min_ms']:.2f} | {axmjq_kb:.2f} | {fmt_num(aj_m['rss_kb'])} | PASS (`{aj_m['stdout']}`) |")

if jq_bin:
    jq_cmd = ["bash", "-c", f"{jq_bin} -c 'select(.role==\"admin\")' {jsonl_path} | wc -l"]
    jqr_m = measure_cmd(jq_cmd, warmup=1, runs=5)
    assert jqr_m["stdout"].strip() == "1800", f"jq parity fail: {jqr_m['stdout']}"
    jq_entry["tools"]["jq"] = jqr_m
    print(f"| `jsonl_filter ({jsonl_mb:.1f} MB)` | jq (select) | {jqr_m['median_ms']:.2f} | {jqr_m['min_ms']:.2f} | — | {fmt_num(jqr_m['rss_kb'])} | PASS (`{jqr_m['stdout'].strip()}`) |")

if node_bin:
    node_jq = os.path.join(tmp, "njq.mjs")
    open(node_jq, "w").write(f"""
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
""")
    nj_m = measure_cmd([node_bin, node_jq], warmup=1, runs=5)
    assert nj_m["stdout"] == "1800"
    jq_entry["tools"]["node"] = nj_m
    print(f"| `jsonl_filter ({jsonl_mb:.1f} MB)` | Node.js (JSON.parse) | {nj_m['median_ms']:.2f} | {nj_m['min_ms']:.2f} | — | {fmt_num(nj_m['rss_kb'])} | PASS (`{nj_m['stdout']}`) |")

if py_bin:
    py_jq = os.path.join(tmp, "pjq.py")
    open(py_jq, "w").write(f"""
import json
c = 0
with open({json.dumps(jsonl_path)}, 'rb') as f:
    for line in f:
        if json.loads(line).get('role') == 'admin':
            c += 1
print(c)
""")
    pj_m = measure_cmd([py_bin, py_jq], warmup=1, runs=3)
    assert pj_m["stdout"] == "1800"
    jq_entry["tools"]["python3"] = pj_m
    print(f"| `jsonl_filter ({jsonl_mb:.1f} MB)` | Python 3 (json.loads) | {pj_m['median_ms']:.2f} | {pj_m['min_ms']:.2f} | — | {fmt_num(pj_m['rss_kb'])} | PASS (`{pj_m['stdout']}`) |")

results.append(jq_entry)

with open(out_json, "w") as f:
    json.dump({"meta": meta, "results": results}, f, indent=2)
print(f"\nSaved raw benchmark data -> {out_json}")

if ci_mode:
    ag_med = log_entry["tools"]["axmgrep"]["median_ms"]
    aj_med = jq_entry["tools"]["axmjq"]["median_ms"]
    if ag_med > 15.0:
        raise RuntimeError(f"CI PERF GATE FAILED: axmgrep median {ag_med:.2f} ms > 15.0 ms")
    if aj_med > 10.0:
        raise RuntimeError(f"CI PERF GATE FAILED: axmjq median {aj_med:.2f} ms > 10.0 ms")
    print(f"CI PERF GATE PASSED: axmgrep={ag_med:.2f} ms (<=15ms), axmjq={aj_med:.2f} ms (<=10ms)")
PY
