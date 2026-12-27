#!/usr/bin/env tsx
/**
 * AXM-LANG v8.0 OMNI-SOVEREIGN — Multi-Language & Compiler-Breakthrough Benchmark Arena
 * Creator: AYUSH MONDAL (YT: TRB FIREOPS) · License: Apache-2.0
 *
 * Compares REAL compiled binaries (and Python 3) across 6 heavyweight workloads:
 *   A1: Naive i-j-k 512x512 f64 GEMM (shows AXM's automatic 32x32 cache-tiled ii-kk-jj-i-k-j)
 *   A2: 10M Producer-Consumer Map+Reduce (shows AXM's automatic loop fusion)
 *   A3: 2,000-Body 3D N-Body, 25 steps (shows AXM soa_alloc<Body> + FMA + @fast_math + @compute)
 *   A4: 50,000,000 Sieve of Eratosthenes (shows AXM BitSet 6.25 MB + __builtin_popcountll vs u8 50 MB)
 *   A5: 3,000,000 Collatz Branch Torture (single-core vs @compute multi-core)
 *   A6: Comptime + Zero-Copy SWAR StrSlice (8-byte fast-path) + Lexical Region Arena (2M iterations)
 *
 * Auto-detects: gcc, g++, clang, rustc, go, python3 (skips missing toolchains honestly).
 * Measures: byte-for-byte stdout parity, median & best wall ms (1 warmup + 5 runs),
 *           exact Peak RSS (KB via wait4 ru_maxrss), binary size (KB), compile time (ms).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { compileAxm } from '../src/axm/compiler';
import { DEFAULT_AXM_TOML } from '../src/axm/manifest';

interface BenchResult {
  workload: string;
  language: string;
  compileMs: number;
  medianMs: number;
  bestMs: number;
  rssKb: number;
  binBytes: number;
  stdout: string;
  parityOk: boolean;
  notes?: string;
}

interface WorkloadDef {
  id: string;
  title: string;
  axmSrc: string;
  axmComputeSrc?: string;
  cSrc: string;
  cppSrc: string;
  rustSrc?: string;
  pySrc?: string;
  needsMath?: boolean;
  needsOmpAxm?: boolean;
}

const WARMUP = 1;
const RUNS = 5;

function hasCmd(cmd: string, args: string[] = ['--version']): string | null {
  try {
    const out = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n')[0].trim();
  } catch {
    return null;
  }
}

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function buildRssHarness(tmpDir: string, cc: string): string {
  const src = `#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
int main(int argc, char **argv) {
    if (argc < 2) return 2;
    struct timespec t0, t1;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    pid_t pid = fork();
    if (pid == 0) { execv(argv[1], &argv[1]); _exit(127); }
    int status = 0;
    struct rusage ru;
    wait4(pid, &status, 0, &ru);
    clock_gettime(CLOCK_MONOTONIC, &t1);
    double ms = (double)(t1.tv_sec - t0.tv_sec) * 1000.0 + (double)(t1.tv_nsec - t0.tv_nsec) / 1e6;
    int code = WIFEXITED(status) ? WEXITSTATUS(status) : 1;
    fprintf(stderr, "AXM_RSS:%ld AXM_MS:%.3f AXM_CODE:%d\\n", ru.ru_maxrss, ms, code);
    return code;
}
`;
  const cPath = path.join(tmpDir, 'rss_harness.c');
  const binPath = path.join(tmpDir, 'rss_harness');
  fs.writeFileSync(cPath, src, 'utf8');
  execFileSync(cc, ['-O2', cPath, '-o', binPath]);
  return binPath;
}

function runMeasured(harness: string, argv: string[], timeoutMs = 90000): { stdout: string; ms: number; rssKb: number } {
  const res = spawnSync(harness, argv, { encoding: 'utf8', timeout: timeoutMs });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command ${argv.join(' ')} exited ${res.status}: ${res.stderr}`);
  }
  const m = /AXM_RSS:(\d+)\s+AXM_MS:([0-9.]+)\s+AXM_CODE:(\d+)/.exec(res.stderr || '');
  if (!m) throw new Error(`Harness failed to parse metrics for ${argv.join(' ')}: ${res.stderr}`);
  return { stdout: res.stdout.trim(), ms: Number(m[2]), rssKb: Number(m[1]) };
}

const WORKLOADS: WorkloadDef[] = [
  {
    id: 'A1_naive_gemm_512',
    title: 'Naive i-j-k 512x512 f64 GEMM (Auto 32x32 Cache Tiling)',
    needsOmpAxm: true,
    axmSrc: `@fast
fn gemm_naive(a: [f64], b: [f64], c: [f64], n: i32) -> f64 {
  require n > 0
  require n <= 1024
  for i in 0..n {
    for j in 0..n {
      for k in 0..n {
        c[i * n + j] = c[i * n + j] + a[i * n + k] * b[k * n + j]
      }
    }
  }
  let mut sum: f64 = 0.0
  let total: i64 = n * n
  for idx in 0..total {
    sum = sum + c[idx]
  }
  return sum
}
pub fn main() -> i32 {
  let n: i32 = 512
  let total: i32 = n * n
  region {
    let a: [f64] = region_alloc_f64(total)
    let b: [f64] = region_alloc_f64(total)
    let c: [f64] = region_alloc_f64(total)
    for i in 0..total {
      a[i] = ((i % 97) + 1) * 0.01
      b[i] = ((i % 89) + 1) * 0.01
      c[i] = 0.0
    }
    let chk: i64 = gemm_naive(a, b, c, n)
    io.print("gemm={chk}")
  }
  return 0
}`,
    axmComputeSrc: `@fast
@compute
fn gemm_naive_par(a: [f64], b: [f64], c: [f64], n: i32) -> f64 {
  require n > 0
  require n <= 1024
  for i in 0..n {
    for j in 0..n {
      for k in 0..n {
        c[i * n + j] = c[i * n + j] + a[i * n + k] * b[k * n + j]
      }
    }
  }
  let mut sum: f64 = 0.0
  let total: i64 = n * n
  for idx in 0..total {
    sum = sum + c[idx]
  }
  return sum
}
pub fn main() -> i32 {
  let n: i32 = 512
  let total: i32 = n * n
  region {
    let a: [f64] = region_alloc_f64(total)
    let b: [f64] = region_alloc_f64(total)
    let c: [f64] = region_alloc_f64(total)
    for i in 0..total {
      a[i] = ((i % 97) + 1) * 0.01
      b[i] = ((i % 89) + 1) * 0.01
      c[i] = 0.0
    }
    let chk: i64 = gemm_naive_par(a, b, c, n)
    io.print("gemm={chk}")
  }
  return 0
}`,
    cSrc: `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static double gemm_naive(const double *a, const double *b, double *c, int32_t n) {
    for (int32_t i = 0; i < n; i++) {
        for (int32_t j = 0; j < n; j++) {
            for (int32_t k = 0; k < n; k++) {
                c[i * n + j] += a[i * n + k] * b[k * n + j];
            }
        }
    }
    double sum = 0.0;
    int32_t total = n * n;
    for (int32_t idx = 0; idx < total; idx++) sum += c[idx];
    return sum;
}
int main(void) {
    int32_t n = 512, total = n * n;
    double *a = (double *)malloc((size_t)total * sizeof(double));
    double *b = (double *)malloc((size_t)total * sizeof(double));
    double *c = (double *)malloc((size_t)total * sizeof(double));
    for (int32_t i = 0; i < total; i++) {
        a[i] = (double)((i % 97) + 1) * 0.01;
        b[i] = (double)((i % 89) + 1) * 0.01;
        c[i] = 0.0;
    }
    long long chk = (long long)gemm_naive(a, b, c, n);
    printf("gemm=%lld\\n", chk);
    free(a); free(b); free(c);
    return 0;
}`,
    cppSrc: `#include <cstdint>
#include <cstdio>
#include <vector>
static double gemm_naive(const std::vector<double>& a, const std::vector<double>& b, std::vector<double>& c, int32_t n) {
    for (int32_t i = 0; i < n; ++i) {
        for (int32_t j = 0; j < n; ++j) {
            for (int32_t k = 0; k < n; ++k) {
                c[i * n + j] += a[i * n + k] * b[k * n + j];
            }
        }
    }
    double sum = 0.0;
    for (double v : c) sum += v;
    return sum;
}
int main() {
    constexpr int32_t n = 512, total = n * n;
    std::vector<double> a(total), b(total), c(total, 0.0);
    for (int32_t i = 0; i < total; ++i) {
        a[i] = static_cast<double>((i % 97) + 1) * 0.01;
        b[i] = static_cast<double>((i % 89) + 1) * 0.01;
    }
    long long chk = static_cast<long long>(gemm_naive(a, b, c, n));
    std::printf("gemm=%lld\\n", chk);
    return 0;
}`,
    rustSrc: `fn main() {
    let n: usize = 512;
    let total = n * n;
    let mut a = vec![0.0f64; total];
    let mut b = vec![0.0f64; total];
    let mut c = vec![0.0f64; total];
    for i in 0..total {
        a[i] = ((i % 97) + 1) as f64 * 0.01;
        b[i] = ((i % 89) + 1) as f64 * 0.01;
    }
    for i in 0..n {
        for j in 0..n {
            for k in 0..n {
                c[i * n + j] += a[i * n + k] * b[k * n + j];
            }
        }
    }
    let sum: f64 = c.iter().sum();
    println!("gemm={}", sum as i64);
}`,
    pySrc: `n = 512
total = n * n
a = [((i % 97) + 1) * 0.01 for i in range(total)]
b = [((i % 89) + 1) * 0.01 for i in range(total)]
c = [0.0] * total
for i in range(n):
    ri = i * n
    for k in range(n):
        aik = a[ri + k]
        rk = k * n
        for j in range(n):
            c[ri + j] += aik * b[rk + j]
print(f"gemm={int(sum(c))}")
`,
  },
  {
    id: 'A2_fused_map_reduce_10m',
    title: '10M Producer-Consumer Map+Reduce (Auto Loop Fusion)',
    axmSrc: `@fast
fn fused_map_reduce(tmp: [i64], n: i32) -> i64 {
  require n > 0
  let mut acc: i64 = 0
  for i in 0..n {
    tmp[i] = (i * 5 + 3) ^ (i >> 2)
  }
  for i in 0..n {
    acc = acc + tmp[i]
  }
  return acc
}
pub fn main() -> i32 {
  let n: i32 = 10000000
  region {
    let tmp: [i64] = region_alloc_i64(n)
    let res: i64 = fused_map_reduce(tmp, n)
    io.print("fused={res}")
  }
  return 0
}`,
    cSrc: `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
__attribute__((noinline))
static int64_t unfused_map_reduce(int64_t *tmp, int32_t n) {
    int64_t acc = 0;
    for (int32_t i = 0; i < n; i++) {
        tmp[i] = ((int64_t)i * 5 + 3) ^ ((int64_t)i >> 2);
    }
    for (int32_t i = 0; i < n; i++) {
        acc += tmp[i];
    }
    return acc;
}
int main(void) {
    int32_t n = 10000000;
    int64_t *tmp = (int64_t *)malloc((size_t)n * sizeof(int64_t));
    int64_t res = unfused_map_reduce(tmp, n);
    free(tmp);
    printf("fused=%lld\\n", (long long)res);
    return 0;
}`,
    cppSrc: `#include <cstdint>
#include <cstdio>
#include <vector>
__attribute__((noinline))
static int64_t unfused_map_reduce(std::vector<int64_t>& tmp, int32_t n) {
    int64_t acc = 0;
    for (int32_t i = 0; i < n; ++i) {
        tmp[i] = (static_cast<int64_t>(i) * 5 + 3) ^ (static_cast<int64_t>(i) >> 2);
    }
    for (int32_t i = 0; i < n; ++i) {
        acc += tmp[i];
    }
    return acc;
}
int main() {
    constexpr int32_t n = 10000000;
    std::vector<int64_t> tmp(n);
    int64_t res = unfused_map_reduce(tmp, n);
    std::printf("fused=%lld\\n", static_cast<long long>(res));
    return 0;
}`,
    rustSrc: `#[inline(never)]
fn unfused_map_reduce(tmp: &mut [i64], n: usize) -> i64 {
    for i in 0..n {
        let ii = i as i64;
        tmp[i] = (ii * 5 + 3) ^ (ii >> 2);
    }
    let mut acc: i64 = 0;
    for i in 0..n { acc += tmp[i]; }
    acc
}
fn main() {
    let n = 10_000_000usize;
    let mut tmp = vec![0i64; n];
    println!("fused={}", unfused_map_reduce(&mut tmp, n));
}`,
    pySrc: `n = 10_000_000
tmp = [(i * 5 + 3) ^ (i >> 2) for i in range(n)]
acc = sum(tmp)
print(f"fused={acc}")
`,
  },
  {
    id: 'A3_nbody_soa_2000',
    title: '2,000-Body 3D N-Body (soa_alloc<Body> vs idiomatic AoS)',
    needsMath: true,
    axmSrc: `struct Body { px: f64, py: f64, pz: f64, vx: f64, vy: f64, vz: f64 }
@fast
fn nbody_soa(n: i32, steps: i32) -> i64 {
  require n > 0
  let b = soa_alloc<Body>(n)
  for i in 0..n {
    b.px[i] = (i % 100) * 0.1
    b.py[i] = ((i / 100) % 100) * 0.1
    b.pz[i] = (i % 17) * 0.2
    b.vx[i] = 0.0
    b.vy[i] = 0.0
    b.vz[i] = 0.0
  }
  let dt: f64 = 0.01
  let eps: f64 = 0.001
  for s in 0..steps {
    for i in 0..n {
      let mut fx: f64 = 0.0
      let mut fy: f64 = 0.0
      let mut fz: f64 = 0.0
      let xi: f64 = b.px[i]
      let yi: f64 = b.py[i]
      let zi: f64 = b.pz[i]
      for j in 0..n {
        let dx: f64 = b.px[j] - xi
        let dy: f64 = b.py[j] - yi
        let dz: f64 = b.pz[j] - zi
        let d2: f64 = dx * dx + dy * dy + dz * dz + eps
        let inv: f64 = 1.0 / (d2 * sqrt(d2))
        fx = fx + dx * inv
        fy = fy + dy * inv
        fz = fz + dz * inv
      }
      b.vx[i] = b.vx[i] + fx * dt
      b.vy[i] = b.vy[i] + fy * dt
      b.vz[i] = b.vz[i] + fz * dt
    }
    for i in 0..n {
      b.px[i] = b.px[i] + b.vx[i] * dt
      b.py[i] = b.py[i] + b.vy[i] * dt
      b.pz[i] = b.pz[i] + b.vz[i] * dt
    }
  }
  let mut energy: f64 = 0.0
  for i in 0..n {
    energy = energy + b.px[i] + b.py[i] + b.pz[i]
  }
  soa_free(b)
  return energy
}
pub fn main() -> i32 {
  let chk: i64 = nbody_soa(2000, 25)
  io.print("nbody={chk}")
  return 0
}`,
    axmComputeSrc: `struct Body { px: f64, py: f64, pz: f64, vx: f64, vy: f64, vz: f64 }
@fast
@compute
fn nbody_soa_fast(n: i32, steps: i32) -> i64 {
  require n > 0
  let b = soa_alloc<Body>(n)
  for i in 0..n {
    b.px[i] = (i % 100) * 0.1
    b.py[i] = ((i / 100) % 100) * 0.1
    b.pz[i] = (i % 17) * 0.2
    b.vx[i] = 0.0
    b.vy[i] = 0.0
    b.vz[i] = 0.0
  }
  let dt: f64 = 0.01
  let eps: f64 = 0.001
  for s in 0..steps {
    @compute for i in 0..n {
      let mut fx: f64 = 0.0
      let mut fy: f64 = 0.0
      let mut fz: f64 = 0.0
      let xi: f64 = b.px[i]
      let yi: f64 = b.py[i]
      let zi: f64 = b.pz[i]
      for j in 0..n {
        let dx: f64 = b.px[j] - xi
        let dy: f64 = b.py[j] - yi
        let dz: f64 = b.pz[j] - zi
        let d2: f64 = dx * dx + dy * dy + dz * dz + eps
        let inv: f64 = 1.0 / (d2 * sqrt(d2))
        fx = fx + dx * inv
        fy = fy + dy * inv
        fz = fz + dz * inv
      }
      b.vx[i] = b.vx[i] + fx * dt
      b.vy[i] = b.vy[i] + fy * dt
      b.vz[i] = b.vz[i] + fz * dt
    }
    for i in 0..n {
      b.px[i] = b.px[i] + b.vx[i] * dt
      b.py[i] = b.py[i] + b.vy[i] * dt
      b.pz[i] = b.pz[i] + b.vz[i] * dt
    }
  }
  let mut energy: f64 = 0.0
  for i in 0..n {
    energy = energy + b.px[i] + b.py[i] + b.pz[i]
  }
  soa_free(b)
  return energy
}
pub fn main() -> i32 {
  let chk: i64 = nbody_soa_fast(2000, 25)
  io.print("nbody={chk}")
  return 0
}`,
    needsOmpAxm: true,
    cSrc: `#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
typedef struct Body { double px, py, pz, vx, vy, vz; } Body;
int main(void) {
    int32_t n = 2000, steps = 25;
    Body *b = (Body *)calloc((size_t)n, sizeof(Body));
    for (int32_t i = 0; i < n; i++) {
        b[i].px = (double)(i % 100) * 0.1;
        b[i].py = (double)((i / 100) % 100) * 0.1;
        b[i].pz = (double)(i % 17) * 0.2;
    }
    double dt = 0.01, eps = 0.001;
    for (int32_t s = 0; s < steps; s++) {
        for (int32_t i = 0; i < n; i++) {
            double fx = 0.0, fy = 0.0, fz = 0.0;
            double xi = b[i].px, yi = b[i].py, zi = b[i].pz;
            for (int32_t j = 0; j < n; j++) {
                double dx = b[j].px - xi, dy = b[j].py - yi, dz = b[j].pz - zi;
                double d2 = dx * dx + dy * dy + dz * dz + eps;
                double inv = 1.0 / (d2 * sqrt(d2));
                fx += dx * inv; fy += dy * inv; fz += dz * inv;
            }
            b[i].vx += fx * dt; b[i].vy += fy * dt; b[i].vz += fz * dt;
        }
        for (int32_t i = 0; i < n; i++) {
            b[i].px += b[i].vx * dt; b[i].py += b[i].vy * dt; b[i].pz += b[i].vz * dt;
        }
    }
    double energy = 0.0;
    for (int32_t i = 0; i < n; i++) energy += b[i].px + b[i].py + b[i].pz;
    printf("nbody=%lld\\n", (long long)energy);
    free(b);
    return 0;
}`,
    cppSrc: `#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>
struct Body { double px, py, pz, vx, vy, vz; };
int main() {
    constexpr int32_t n = 2000, steps = 25;
    std::vector<Body> b(n);
    for (int32_t i = 0; i < n; ++i) {
        b[i].px = static_cast<double>(i % 100) * 0.1;
        b[i].py = static_cast<double>((i / 100) % 100) * 0.1;
        b[i].pz = static_cast<double>(i % 17) * 0.2;
    }
    constexpr double dt = 0.01, eps = 0.001;
    for (int32_t s = 0; s < steps; ++s) {
        for (int32_t i = 0; i < n; ++i) {
            double fx = 0.0, fy = 0.0, fz = 0.0;
            double xi = b[i].px, yi = b[i].py, zi = b[i].pz;
            for (int32_t j = 0; j < n; ++j) {
                double dx = b[j].px - xi, dy = b[j].py - yi, dz = b[j].pz - zi;
                double d2 = dx * dx + dy * dy + dz * dz + eps;
                double inv = 1.0 / (d2 * std::sqrt(d2));
                fx += dx * inv; fy += dy * inv; fz += dz * inv;
            }
            b[i].vx += fx * dt; b[i].vy += fy * dt; b[i].vz += fz * dt;
        }
        for (int32_t i = 0; i < n; ++i) {
            b[i].px += b[i].vx * dt; b[i].py += b[i].vy * dt; b[i].pz += b[i].vz * dt;
        }
    }
    double energy = 0.0;
    for (const auto& p : b) energy += p.px + p.py + p.pz;
    std::printf("nbody=%lld\\n", static_cast<long long>(energy));
    return 0;
}`,
    rustSrc: `#[derive(Clone, Copy)]
struct Body { px: f64, py: f64, pz: f64, vx: f64, vy: f64, vz: f64 }
fn main() {
    let n = 2000usize;
    let steps = 25;
    let mut b: Vec<Body> = (0..n).map(|i| Body {
        px: (i % 100) as f64 * 0.1,
        py: ((i / 100) % 100) as f64 * 0.1,
        pz: (i % 17) as f64 * 0.2,
        vx: 0.0, vy: 0.0, vz: 0.0,
    }).collect();
    let dt = 0.01f64;
    let eps = 0.001f64;
    for _ in 0..steps {
        for i in 0..n {
            let (mut fx, mut fy, mut fz) = (0.0, 0.0, 0.0);
            let (xi, yi, zi) = (b[i].px, b[i].py, b[i].pz);
            for j in 0..n {
                let (dx, dy, dz) = (b[j].px - xi, b[j].py - yi, b[j].pz - zi);
                let d2 = dx * dx + dy * dy + dz * dz + eps;
                let inv = 1.0 / (d2 * d2.sqrt());
                fx += dx * inv; fy += dy * inv; fz += dz * inv;
            }
            b[i].vx += fx * dt; b[i].vy += fy * dt; b[i].vz += fz * dt;
        }
        for i in 0..n { b[i].px += b[i].vx * dt; b[i].py += b[i].vy * dt; b[i].pz += b[i].vz * dt; }
    }
    let energy: f64 = b.iter().map(|p| p.px + p.py + p.pz).sum();
    println!("nbody={}", energy as i64);
}`,
  },
  {
    id: 'A4_sieve_50m',
    title: '50,000,000 Sieve of Eratosthenes (AXM BitSet 6.25 MB vs u8 50 MB)',
    axmSrc: `@fast
fn sieve_count(limit: i32) -> i64 {
  require limit > 2
  let bs: BitSet = bitset_new(limit + 1)
  bitset_fill(bs, 1)
  bitset_clear(bs, 0)
  bitset_clear(bs, 1)
  let mut p: i32 = 2
  while p * p <= limit {
    if bitset_get(bs, p) == 1 {
      let mut m: i32 = p * p
      while m <= limit {
        bitset_clear(bs, m)
        m = m + p
      }
    }
    p = p + 1
  }
  let count: i64 = bitset_popcount_range(bs, 0, limit + 1)
  bitset_free(bs)
  return count
}
pub fn main() -> i32 {
  let c: i64 = sieve_count(50000000)
  io.print("primes={c}")
  return 0
}`,
    cSrc: `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
int main(void) {
    int32_t limit = 50000000;
    uint8_t *flags = (uint8_t *)malloc((size_t)(limit + 1));
    memset(flags, 1, (size_t)(limit + 1));
    flags[0] = 0; flags[1] = 0;
    for (int32_t p = 2; p * p <= limit; p++) {
        if (flags[p]) {
            for (int32_t m = p * p; m <= limit; m += p) flags[m] = 0;
        }
    }
    int64_t count = 0;
    for (int32_t i = 2; i <= limit; i++) count += flags[i];
    printf("primes=%lld\\n", (long long)count);
    free(flags);
    return 0;
}`,
    cppSrc: `#include <cstdint>
#include <cstdio>
#include <vector>
int main() {
    constexpr int32_t limit = 50000000;
    std::vector<uint8_t> flags(static_cast<size_t>(limit) + 1, 1);
    flags[0] = 0; flags[1] = 0;
    for (int32_t p = 2; p * p <= limit; ++p) {
        if (flags[p]) {
            for (int32_t m = p * p; m <= limit; m += p) flags[m] = 0;
        }
    }
    int64_t count = 0;
    for (int32_t i = 2; i <= limit; ++i) count += flags[i];
    std::printf("primes=%lld\\n", static_cast<long long>(count));
    return 0;
}`,
    rustSrc: `fn main() {
    let limit: usize = 50_000_000;
    let mut flags = vec![1u8; limit + 1];
    flags[0] = 0; flags[1] = 0;
    let mut p: usize = 2;
    while p * p <= limit {
        if flags[p] == 1 {
            let mut m = p * p;
            while m <= limit { flags[m] = 0; m += p; }
        }
        p += 1;
    }
    let count: i64 = flags[2..=limit].iter().map(|&v| v as i64).sum();
    println!("primes={}", count);
}`,
    pySrc: `limit = 50_000_000
flags = bytearray(b'\\x01') * (limit + 1)
flags[0] = 0
flags[1] = 0
p = 2
while p * p <= limit:
    if flags[p]:
        flags[p*p:limit+1:p] = b'\\x00' * (((limit - p*p) // p) + 1)
    p += 1
print(f"primes={sum(flags)}")
`,
  },
  {
    id: 'A5_collatz_3m',
    title: '3,000,000 Collatz Branch Torture (Single-Core vs @compute)',
    needsOmpAxm: true,
    axmSrc: `pub fn main() -> i32 {
  let limit: i32 = 3000000
  let mut total: i64 = 0
  for i in 1..=limit {
    let mut v: i64 = i
    let mut steps: i64 = 0
    while v > 1 {
      if (v & 1) == 0 {
        v = v / 2
      } else {
        v = v * 3 + 1
      }
      steps = steps + 1
    }
    total = total + steps
  }
  io.print("collatz={total}")
  return 0
}`,
    axmComputeSrc: `pub fn main() -> i32 {
  let limit: i32 = 3000000
  let mut total: i64 = 0
  @compute for i in 1..=limit {
    let mut v: i64 = i
    let mut steps: i64 = 0
    while v > 1 {
      if (v & 1) == 0 {
        v = v / 2
      } else {
        v = v * 3 + 1
      }
      steps = steps + 1
    }
    total = total + steps
  }
  io.print("collatz={total}")
  return 0
}`,
    cSrc: `#include <stdint.h>
#include <stdio.h>
int main(void) {
    int32_t limit = 3000000;
    int64_t total = 0;
    for (int32_t i = 1; i <= limit; i++) {
        int64_t v = i, steps = 0;
        while (v > 1) {
            if ((v & 1) == 0) v = v / 2;
            else v = v * 3 + 1;
            steps++;
        }
        total += steps;
    }
    printf("collatz=%lld\\n", (long long)total);
    return 0;
}`,
    cppSrc: `#include <cstdint>
#include <cstdio>
int main() {
    constexpr int32_t limit = 3000000;
    int64_t total = 0;
    for (int32_t i = 1; i <= limit; ++i) {
        int64_t v = i, steps = 0;
        while (v > 1) {
            if ((v & 1) == 0) v /= 2;
            else v = v * 3 + 1;
            ++steps;
        }
        total += steps;
    }
    std::printf("collatz=%lld\\n", static_cast<long long>(total));
    return 0;
}`,
    rustSrc: `fn main() {
    let limit: i64 = 3_000_000;
    let mut total: i64 = 0;
    for i in 1..=limit {
        let mut v = i;
        let mut steps: i64 = 0;
        while v > 1 {
            if (v & 1) == 0 { v /= 2; } else { v = v * 3 + 1; }
            steps += 1;
        }
        total += steps;
    }
    println!("collatz={}", total);
}`,
    pySrc: `limit = 3_000_000
total = 0
for i in range(1, limit + 1):
    v = i
    steps = 0
    while v > 1:
        if (v & 1) == 0:
            v >>= 1
        else:
            v = v * 3 + 1
        steps += 1
    total += steps
print(f"collatz={total}")
`,
  },
  {
    id: 'A6_comptime_strslice',
    title: '2M Comptime Fold + Zero-Copy StrSlice & Region',
    axmSrc: `comptime fn hash_seed(n: i64) -> i64 {
  return (n * 31 + 17) * 7
}
pub fn main() -> i32 {
  let seed: i64 = hash_seed(42)
  let base: StrSlice = str_slice("AXM-LANG-APEX-V6-ZERO-COPY-SLICE")
  let needle: StrSlice = str_slice("APEX-V6")
  let mut hits: i64 = 0
  let mut acc: i64 = seed
  region {
    let n: i32 = 2000000
    for i in 0..n {
      let off: i64 = i % 10
      let sub: StrSlice = str_slice_sub(base, off, off + 7)
      if str_slice_eq(sub, needle) {
        hits = hits + 1
      }
      acc = acc + str_slice_len(sub)
    }
  }
  io.print("hits={hits} acc={acc}")
  return 0
}`,
    axmComputeSrc: `comptime fn hash_seed(n: i64) -> i64 {
  return (n * 31 + 17) * 7
}
pub fn main() -> i32 {
  let seed: i64 = hash_seed(42)
  let base: StrSlice = str_slice("AXM-LANG-APEX-V6-ZERO-COPY-SLICE")
  let needle: StrSlice = str_slice("APEX-V6")
  let mut hits: i64 = 0
  let mut acc: i64 = seed
  region {
    let n: i32 = 2000000
    @compute
    for i in 0..n {
      let off: i64 = i % 10
      let sub: StrSlice = str_slice_sub(base, off, off + 7)
      if str_slice_eq(sub, needle) {
        hits = hits + 1
      }
      acc = acc + str_slice_len(sub)
    }
  }
  io.print("hits={hits} acc={acc}")
  return 0
}`,
    needsOmpAxm: true,
    cSrc: `#include <stdint.h>
#include <stdio.h>
#include <string.h>
__attribute__((noinline))
static int64_t hash_seed(int64_t n) { return (n * 31 + 17) * 7; }
int main(void) {
    int64_t seed = hash_seed(42);
    const char *base = "AXM-LANG-APEX-V6-ZERO-COPY-SLICE";
    const char *needle = "APEX-V6";
    int64_t hits = 0, acc = seed;
    for (int32_t i = 0; i < 2000000; i++) {
        int64_t off = i % 10;
        if (memcmp(base + off, needle, 7) == 0) hits++;
        acc += 7;
    }
    printf("hits=%lld acc=%lld\\n", (long long)hits, (long long)acc);
    return 0;
}`,
    cppSrc: `#include <cstdint>
#include <cstdio>
#include <string_view>
constexpr int64_t hash_seed(int64_t n) { return (n * 31 + 17) * 7; }
int main() {
    constexpr int64_t seed = hash_seed(42);
    constexpr std::string_view base = "AXM-LANG-APEX-V6-ZERO-COPY-SLICE";
    constexpr std::string_view needle = "APEX-V6";
    int64_t hits = 0, acc = seed;
    for (int32_t i = 0; i < 2000000; ++i) {
        size_t off = static_cast<size_t>(i % 10);
        if (base.substr(off, 7) == needle) ++hits;
        acc += 7;
    }
    std::printf("hits=%lld acc=%lld\\n", static_cast<long long>(hits), static_cast<long long>(acc));
    return 0;
}`,
    rustSrc: `const fn hash_seed(n: i64) -> i64 { (n * 31 + 17) * 7 }
fn main() {
    let seed = hash_seed(42);
    let base = b"AXM-LANG-APEX-V6-ZERO-COPY-SLICE";
    let needle = b"APEX-V6";
    let mut hits: i64 = 0;
    let mut acc: i64 = seed;
    for i in 0..2_000_000usize {
        let off = i % 10;
        if &base[off..off + 7] == needle { hits += 1; }
        acc += 7;
    }
    println!("hits={} acc={}", hits, acc);
}`,
    pySrc: `def hash_seed(n):
    return (n * 31 + 17) * 7
seed = hash_seed(42)
base = "AXM-LANG-APEX-V6-ZERO-COPY-SLICE"
needle = "APEX-V6"
hits = 0
acc = seed
for i in range(2_000_000):
    off = i % 10
    sub = base[off:off + 7]
    if sub == needle:
        hits += 1
    acc += len(sub)
print(f"hits={hits} acc={acc}")
`,
  },
];

function main(): void {
  const jsonMode = process.argv.includes('--format=json');
  const skipPython = process.argv.includes('--no-python');
  const gccVer = hasCmd('gcc');
  const gppVer = hasCmd('g++');
  const clangVer = hasCmd('clang');
  const rustVer = hasCmd('rustc');
  const goVer = hasCmd('go', ['version']);
  const pyVer = skipPython ? null : hasCmd('python3');
  const cores = os.cpus().length;

  if (!gccVer && !clangVer) {
    throw new Error('No C compiler (gcc/clang) found in PATH.');
  }
  const hostCc = gccVer ? 'gcc' : 'clang';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-apex-'));
  const harness = buildRssHarness(tmpDir, hostCc);
  const results: BenchResult[] = [];
  const irReports: Array<{ id: string; stats: Record<string, number> }> = [];
  const toml = DEFAULT_AXM_TOML.replace(/net\s*=\s*true/g, 'net = false');

  const benchBin = (
    workload: string,
    language: string,
    argv: string[],
    binForSize: string,
    compileMs: number,
    expectedOut: string | null,
    runs = RUNS,
    warmup = WARMUP,
    notes?: string
  ): BenchResult => {
    let outStr = '';
    let maxRss = 0;
    for (let i = 0; i < warmup; i++) {
      const w = runMeasured(harness, argv);
      outStr = w.stdout;
      if (w.rssKb > maxRss) maxRss = w.rssKb;
    }
    const times: number[] = [];
    for (let i = 0; i < runs; i++) {
      const r = runMeasured(harness, argv);
      times.push(r.ms);
      if (r.rssKb > maxRss) maxRss = r.rssKb;
      outStr = r.stdout;
    }
    const binBytes = fs.statSync(binForSize).size;
    return {
      workload,
      language,
      compileMs: Number(compileMs.toFixed(1)),
      medianMs: Number(median(times).toFixed(2)),
      bestMs: Number(Math.min(...times).toFixed(2)),
      rssKb: maxRss,
      binBytes,
      stdout: outStr,
      parityOk: expectedOut === null ? true : outStr === expectedOut,
      notes,
    };
  };

  try {
    const allowFastMath = process.argv.includes('--fast-math');
    const commonOptFlags = ['-O3', '-march=native', '-flto', '-s'];
    if (allowFastMath) commonOptFlags.push('-ffast-math');
    const mathNote = allowFastMath ? 'fast-math (ALL)' : 'strict IEEE-754';

    for (const w of WORKLOADS) {
      let expectedOut: string | null = null;

      // 1. Pure C (1T, identical flags)
      if (gccVer) {
        const cFile = path.join(tmpDir, `${w.id}_c.c`);
        const bin = path.join(tmpDir, `${w.id}_c`);
        fs.writeFileSync(cFile, w.cSrc, 'utf8');
        const flags = [...commonOptFlags, '-std=c11', cFile, '-o', bin];
        if (w.needsMath) flags.push('-lm');
        const t0 = performance.now();
        execFileSync('gcc', flags);
        const compileMs = performance.now() - t0;
        const r = benchBin(w.id, `Pure C [1T] (${mathNote})`, [bin], bin, compileMs, null);
        expectedOut = r.stdout;
        results.push(r);
      }

      // 2. AXM (1T, identical flags — zero hidden GCC flags)
      if (gccVer) {
        const t0 = performance.now();
        const compiled = compileAxm(w.axmSrc, toml, `${w.id}.axm`, { fastMath: allowFastMath });
        if (!compiled.success) throw new Error(`AXM compile failed for ${w.id}: ${JSON.stringify(compiled.diagnostics)}`);
        const s = compiled.ir.stats;
        irReports.push({
          id: w.id,
          stats: {
            egraphClasses: s.egraphClasses ?? 0,
            strengthReduced: s.strengthReduced ?? 0,
            fmaContracted: s.fmaContracted ?? 0,
            cseEliminated: s.cseEliminated ?? 0,
            licmHoisted: s.licmHoisted ?? 0,
            autoNoalias: s.autoNoalias ?? 0,
            fusionsApplied: s.fusionsApplied ?? 0,
            loopsTiled: s.loopsTiled ?? 0,
            boundsEliminated: s.boundsEliminated ?? 0,
          },
        });
        const cFile = path.join(tmpDir, `${w.id}_axm_gcc.c`);
        const bin = path.join(tmpDir, `${w.id}_axm_gcc`);
        fs.writeFileSync(cFile, compiled.c11, 'utf8');
        const flags = [...commonOptFlags, '-std=c11', cFile, '-o', bin];
        if (w.needsMath || compiled.c11.includes('#include <math.h>')) flags.push('-lm');
        execFileSync('gcc', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, `AXM v9.1 [1T] (${mathNote})`, [bin], bin, compileMs, expectedOut));
      }

      // 3. AXM (@compute OpenMP MT track — identical base flags + -fopenmp, same IEEE-754 rules)
      if (gccVer && w.axmComputeSrc && w.needsOmpAxm) {
        const t0 = performance.now();
        const compiled = compileAxm(w.axmComputeSrc, toml, `${w.id}_compute.axm`, { fastMath: allowFastMath });
        if (!compiled.success) throw new Error(`AXM @compute failed for ${w.id}: ${JSON.stringify(compiled.diagnostics)}`);
        const cFile = path.join(tmpDir, `${w.id}_axm_omp.c`);
        const bin = path.join(tmpDir, `${w.id}_axm_omp`);
        fs.writeFileSync(cFile, compiled.c11, 'utf8');
        const flags = [...commonOptFlags, '-fopenmp', '-std=c11', cFile, '-o', bin];
        if (w.needsMath || compiled.c11.includes('#include <math.h>')) flags.push('-lm');
        execFileSync('gcc', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, `AXM v9.1 [MT ${cores}T @compute]`, [bin], bin, compileMs, expectedOut));
      }

      // 4. AXM (Clang auto-detected, identical flags)
      if (clangVer) {
        const t0 = performance.now();
        const compiled = compileAxm(w.axmSrc, toml, `${w.id}_clang.axm`, { fastMath: allowFastMath });
        const cFile = path.join(tmpDir, `${w.id}_axm_clang.c`);
        const bin = path.join(tmpDir, `${w.id}_axm_clang`);
        fs.writeFileSync(cFile, compiled.c11, 'utf8');
        const flags = [...commonOptFlags, '-std=c11', cFile, '-o', bin];
        if (w.needsMath || compiled.c11.includes('#include <math.h>')) flags.push('-lm');
        execFileSync('clang', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, `AXM v9.1 Clang [1T] (${mathNote})`, [bin], bin, compileMs, expectedOut));
      }

      // 5. C++20 (1T, identical flags)
      if (gppVer) {
        const cppFile = path.join(tmpDir, `${w.id}.cpp`);
        const bin = path.join(tmpDir, `${w.id}_cpp`);
        fs.writeFileSync(cppFile, w.cppSrc, 'utf8');
        const flags = [...commonOptFlags, '-std=c++20', cppFile, '-o', bin];
        if (w.needsMath) flags.push('-lm');
        const t0 = performance.now();
        execFileSync('g++', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, `C++20 [1T] (${mathNote})`, [bin], bin, compileMs, expectedOut));
      }

      // 6. Rust (1T, auto-detected)
      if (rustVer && w.rustSrc) {
        const rsFile = path.join(tmpDir, `${w.id}.rs`);
        const bin = path.join(tmpDir, `${w.id}_rs`);
        fs.writeFileSync(rsFile, w.rustSrc, 'utf8');
        const t0 = performance.now();
        execFileSync('rustc', ['-C', 'opt-level=3', '-C', 'target-cpu=native', '-C', 'lto=fat', '-C', 'strip=symbols', rsFile, '-o', bin]);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, 'Rust [1T] (-O3 native)', [bin], bin, compileMs, expectedOut));
      }

      // 7. Python 3 (1 run, skip gracefully if >90s)
      if (pyVer && w.pySrc) {
        const pyFile = path.join(tmpDir, `${w.id}.py`);
        fs.writeFileSync(pyFile, w.pySrc, 'utf8');
        const pyBin = execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();
        try {
          const r = benchBin(w.id, 'Python 3 (1 run)', [pyBin, pyFile], pyFile, 0, expectedOut, 1, 0, 'interpreted');
          results.push(r);
        } catch (e) {
          console.error(`NOTE: Python 3 skipped for ${w.id}: ${(e as Error).message}`);
        }
      }
    }

    const parityFailures = results.filter((r) => !r.parityOk);
    if (jsonMode) {
      process.stdout.write(
        JSON.stringify(
          {
            environment: {
              platform: `${process.platform}/${process.arch}`,
              cores,
              flags: commonOptFlags.join(' '),
              math: mathNote,
              gcc: gccVer,
              gpp: gppVer,
              clang: clangVer,
              rustc: rustVer,
              go: goVer,
              python3: pyVer,
            },
            sampling: { warmup: WARMUP, runs: RUNS },
            all_parity_ok: parityFailures.length === 0,
            ir_reports: irReports,
            results,
          },
          null,
          2
        ) + '\n'
      );
    } else {
      console.log(`AXM-LANG v9.1 Ergonomics & Compiler-Pass Arena (${process.platform}/${process.arch}, ${cores} cores, flags="${commonOptFlags.join(' ')}", math=${mathNote}, warmup=${WARMUP}, runs=${RUNS})`);
      console.log(`NOTE: For strict apples-to-apples Track A (identical algorithm, layout, flags, and thread count), run: npx tsx benchmarks/fair_bench.ts`);
      console.log(`Toolchains: gcc=${gccVer ?? 'missing'} | g++=${gppVer ?? 'missing'} | clang=${clangVer ?? 'missing'} | rustc=${rustVer ?? 'missing'} | go=${goVer ?? 'missing'} | python3=${skipPython ? 'skipped (--no-python)' : (pyVer ?? 'missing')}\n`);
      console.log('### AXM v9.1 Verified Compiler Pass Telemetry');
      for (const rep of irReports) {
        console.log(`- ${rep.id}: ${JSON.stringify(rep.stats)}`);
      }
      console.log('\n| Workload | Language | Median ms | Best ms | Peak RSS (KB) | Bin/Src (KB) | Compile ms | Parity | Output |');
      console.log('|---|---|---:|---:|---:|---:|---:|---|---|');
      for (const r of results) {
        console.log(
          `| ${r.workload} | ${r.language} | ${r.medianMs.toFixed(2)} | ${r.bestMs.toFixed(2)} | ${r.rssKb} | ${(r.binBytes / 1024).toFixed(1)} | ${r.compileMs.toFixed(0)} | ${r.parityOk ? 'PASS' : 'FAIL'} | \`${r.stdout}\` |`
        );
      }
      if (parityFailures.length > 0) {
        console.error(`\nERROR: ${parityFailures.length} parity mismatch(es) detected!`);
        process.exit(1);
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
