#!/usr/bin/env tsx
/**
 * AXM-LANG v5.0 — Hardcore Multi-Language Benchmark Arena
 * Creator: AYUSH MONDAL (YT: TRB FIREOPS) · License: Apache-2.0
 *
 * Compares REAL compiled binaries across 5 heavyweight workloads:
 *   B1: 512x512 f64 Matrix Multiply (GEMM, i-k-j cache-friendly)
 *   B2: 50,000,000 Sieve of Eratosthenes (50 MB RAM bandwidth)
 *   B3: 2,000-Body 3D N-Body Physics, 25 steps (100M sqrt + FPU pairs)
 *   B4: 3,000,000 Collatz Sequence (branch prediction & integer ALU torture)
 *   B5: 1,000,000-Record Aggregation (Arena + Vec + HashMap throughput)
 *
 * Auto-detects: gcc, g++, clang, rustc, goose (skips missing toolchains honestly).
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
}

interface WorkloadDef {
  id: string;
  title: string;
  axmSrc: string;
  axmParSrc?: string;
  cSrc: string;
  cppSrc: string;
  rustSrc?: string;
  needsMath?: boolean;
  needsOmpAxm?: boolean;
}

const WARMUP = 1;
const RUNS = 5;

function hasCmd(cmd: string): string | null {
  try {
    const out = execFileSync(cmd, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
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

function runMeasured(harness: string, bin: string): { stdout: string; ms: number; rssKb: number } {
  const res = spawnSync(harness, [bin], { encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`Binary ${bin} exited ${res.status}: ${res.stderr}`);
  }
  const m = /AXM_RSS:(\d+)\s+AXM_MS:([0-9.]+)\s+AXM_CODE:(\d+)/.exec(res.stderr || '');
  if (!m) throw new Error(`Harness failed to parse metrics for ${bin}: ${res.stderr}`);
  return { stdout: res.stdout.trim(), ms: Number(m[2]), rssKb: Number(m[1]) };
}

const WORKLOADS: WorkloadDef[] = [
  {
    id: 'B1_gemm_512',
    title: '512x512 f64 Matrix Multiply (GEMM)',
    needsOmpAxm: true,
    axmSrc: `@fast
fn gemm_512(a: [f64], b: [f64], c: [f64], n: i32) -> f64 {
  require n > 0
  require n <= 1024
  for i in 0..n {
    let row_i: i64 = i * n
    for k in 0..n {
      let aik: f64 = a[row_i + k]
      let row_k: i64 = k * n
      for j in 0..n {
        c[row_i + j] = c[row_i + j] + aik * b[row_k + j]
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
  let ar: Arena = arena_new(8388608)
  let a: [f64] = arena_alloc_f64(ar, total)
  let b: [f64] = arena_alloc_f64(ar, total)
  let c: [f64] = arena_alloc_f64(ar, total)
  for i in 0..total {
    a[i] = ((i % 97) + 1) * 0.01
    b[i] = ((i % 89) + 1) * 0.01
    c[i] = 0.0
  }
  let chk: i64 = gemm_512(a, b, c, n)
  io.print("gemm={chk}")
  arena_free(ar)
  return 0
}`,
    axmParSrc: `@fast
@parallel
fn gemm_512_par(a: [f64], b: [f64], c: [f64], n: i32) -> f64 {
  require n > 0
  require n <= 1024
  for i in 0..n {
    let row_i: i64 = i * n
    for k in 0..n {
      let aik: f64 = a[row_i + k]
      let row_k: i64 = k * n
      for j in 0..n {
        c[row_i + j] = c[row_i + j] + aik * b[row_k + j]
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
  let ar: Arena = arena_new(8388608)
  let a: [f64] = arena_alloc_f64(ar, total)
  let b: [f64] = arena_alloc_f64(ar, total)
  let c: [f64] = arena_alloc_f64(ar, total)
  for i in 0..total {
    a[i] = ((i % 97) + 1) * 0.01
    b[i] = ((i % 89) + 1) * 0.01
    c[i] = 0.0
  }
  let chk: i64 = gemm_512_par(a, b, c, n)
  io.print("gemm={chk}")
  arena_free(ar)
  return 0
}`,
    cSrc: `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static double gemm_512(const double *a, const double *b, double *c, int32_t n) {
    for (int32_t i = 0; i < n; i++) {
        int32_t row_i = i * n;
        for (int32_t k = 0; k < n; k++) {
            double aik = a[row_i + k];
            int32_t row_k = k * n;
            for (int32_t j = 0; j < n; j++) {
                c[row_i + j] += aik * b[row_k + j];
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
    long long chk = (long long)gemm_512(a, b, c, n);
    printf("gemm=%lld\\n", chk);
    free(a); free(b); free(c);
    return 0;
}`,
    cppSrc: `#include <cstdint>
#include <cstdio>
#include <vector>
static double gemm_512(const std::vector<double>& a, const std::vector<double>& b, std::vector<double>& c, int32_t n) {
    for (int32_t i = 0; i < n; ++i) {
        int32_t row_i = i * n;
        for (int32_t k = 0; k < n; ++k) {
            double aik = a[row_i + k];
            int32_t row_k = k * n;
            for (int32_t j = 0; j < n; ++j) c[row_i + j] += aik * b[row_k + j];
        }
    }
    double sum = 0.0;
    for (double v : c) sum += v;
    return sum;
}
int main() {
    constexpr int32_t n = 512;
    constexpr int32_t total = n * n;
    std::vector<double> a(total), b(total), c(total, 0.0);
    for (int32_t i = 0; i < total; ++i) {
        a[i] = static_cast<double>((i % 97) + 1) * 0.01;
        b[i] = static_cast<double>((i % 89) + 1) * 0.01;
    }
    long long chk = static_cast<long long>(gemm_512(a, b, c, n));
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
        let ri = i * n;
        for k in 0..n {
            let aik = a[ri + k];
            let rk = k * n;
            for j in 0..n { c[ri + j] += aik * b[rk + j]; }
        }
    }
    let sum: f64 = c.iter().sum();
    println!("gemm={}", sum as i64);
}`,
  },
  {
    id: 'B2_sieve_50m',
    title: '50,000,000 Sieve of Eratosthenes',
    axmSrc: `@fast
fn sieve_count(limit: i32) -> i64 {
  require limit > 2
  let ar: Arena = arena_new(52428800)
  let flags: [u8] = arena_alloc_u8(ar, limit + 1)
  for i in 0..=limit {
    flags[i] = 1
  }
  flags[0] = 0
  flags[1] = 0
  let mut p: i32 = 2
  while p * p <= limit {
    if flags[p] == 1 {
      let mut m: i32 = p * p
      while m <= limit {
        flags[m] = 0
        m = m + p
      }
    }
    p = p + 1
  }
  let mut count: i64 = 0
  for i in 2..=limit {
    count = count + flags[i]
  }
  arena_free(ar)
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
  },
  {
    id: 'B3_nbody_2000',
    title: '2,000-Body 3D N-Body Physics (25 steps)',
    needsMath: true,
    axmSrc: `@fast
fn nbody_run(n: i32, steps: i32) -> i64 {
  require n > 0
  let ar: Arena = arena_new(262144)
  let px: [f64] = arena_alloc_f64(ar, n)
  let py: [f64] = arena_alloc_f64(ar, n)
  let pz: [f64] = arena_alloc_f64(ar, n)
  let vx: [f64] = arena_alloc_f64(ar, n)
  let vy: [f64] = arena_alloc_f64(ar, n)
  let vz: [f64] = arena_alloc_f64(ar, n)
  for i in 0..n {
    px[i] = (i % 100) * 0.1
    py[i] = ((i / 100) % 100) * 0.1
    pz[i] = (i % 17) * 0.2
    vx[i] = 0.0
    vy[i] = 0.0
    vz[i] = 0.0
  }
  let dt: f64 = 0.01
  let eps: f64 = 0.001
  for s in 0..steps {
    for i in 0..n {
      let mut fx: f64 = 0.0
      let mut fy: f64 = 0.0
      let mut fz: f64 = 0.0
      let xi: f64 = px[i]
      let yi: f64 = py[i]
      let zi: f64 = pz[i]
      for j in 0..n {
        let dx: f64 = px[j] - xi
        let dy: f64 = py[j] - yi
        let dz: f64 = pz[j] - zi
        let d2: f64 = dx * dx + dy * dy + dz * dz + eps
        let inv: f64 = 1.0 / (d2 * sqrt(d2))
        fx = fx + dx * inv
        fy = fy + dy * inv
        fz = fz + dz * inv
      }
      vx[i] = vx[i] + fx * dt
      vy[i] = vy[i] + fy * dt
      vz[i] = vz[i] + fz * dt
    }
    for i in 0..n {
      px[i] = px[i] + vx[i] * dt
      py[i] = py[i] + vy[i] * dt
      pz[i] = pz[i] + vz[i] * dt
    }
  }
  let mut energy: f64 = 0.0
  for i in 0..n {
    energy = energy + px[i] + py[i] + pz[i]
  }
  arena_free(ar)
  return energy
}
pub fn main() -> i32 {
  let chk: i64 = nbody_run(2000, 25)
  io.print("nbody={chk}")
  return 0
}`,
    cSrc: `#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
int main(void) {
    int32_t n = 2000, steps = 25;
    double *px = (double *)malloc((size_t)n * sizeof(double));
    double *py = (double *)malloc((size_t)n * sizeof(double));
    double *pz = (double *)malloc((size_t)n * sizeof(double));
    double *vx = (double *)calloc((size_t)n, sizeof(double));
    double *vy = (double *)calloc((size_t)n, sizeof(double));
    double *vz = (double *)calloc((size_t)n, sizeof(double));
    for (int32_t i = 0; i < n; i++) {
        px[i] = (double)(i % 100) * 0.1;
        py[i] = (double)((i / 100) % 100) * 0.1;
        pz[i] = (double)(i % 17) * 0.2;
    }
    double dt = 0.01, eps = 0.001;
    for (int32_t s = 0; s < steps; s++) {
        for (int32_t i = 0; i < n; i++) {
            double fx = 0.0, fy = 0.0, fz = 0.0;
            double xi = px[i], yi = py[i], zi = pz[i];
            for (int32_t j = 0; j < n; j++) {
                double dx = px[j] - xi, dy = py[j] - yi, dz = pz[j] - zi;
                double d2 = dx * dx + dy * dy + dz * dz + eps;
                double inv = 1.0 / (d2 * sqrt(d2));
                fx += dx * inv; fy += dy * inv; fz += dz * inv;
            }
            vx[i] += fx * dt; vy[i] += fy * dt; vz[i] += fz * dt;
        }
        for (int32_t i = 0; i < n; i++) {
            px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
        }
    }
    double energy = 0.0;
    for (int32_t i = 0; i < n; i++) energy += px[i] + py[i] + pz[i];
    printf("nbody=%lld\\n", (long long)energy);
    free(px); free(py); free(pz); free(vx); free(vy); free(vz);
    return 0;
}`,
    cppSrc: `#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>
int main() {
    constexpr int32_t n = 2000, steps = 25;
    std::vector<double> px(n), py(n), pz(n), vx(n, 0.0), vy(n, 0.0), vz(n, 0.0);
    for (int32_t i = 0; i < n; ++i) {
        px[i] = static_cast<double>(i % 100) * 0.1;
        py[i] = static_cast<double>((i / 100) % 100) * 0.1;
        pz[i] = static_cast<double>(i % 17) * 0.2;
    }
    constexpr double dt = 0.01, eps = 0.001;
    for (int32_t s = 0; s < steps; ++s) {
        for (int32_t i = 0; i < n; ++i) {
            double fx = 0.0, fy = 0.0, fz = 0.0;
            double xi = px[i], yi = py[i], zi = pz[i];
            for (int32_t j = 0; j < n; ++j) {
                double dx = px[j] - xi, dy = py[j] - yi, dz = pz[j] - zi;
                double d2 = dx * dx + dy * dy + dz * dz + eps;
                double inv = 1.0 / (d2 * std::sqrt(d2));
                fx += dx * inv; fy += dy * inv; fz += dz * inv;
            }
            vx[i] += fx * dt; vy[i] += fy * dt; vz[i] += fz * dt;
        }
        for (int32_t i = 0; i < n; ++i) {
            px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
        }
    }
    double energy = 0.0;
    for (int32_t i = 0; i < n; ++i) energy += px[i] + py[i] + pz[i];
    std::printf("nbody=%lld\\n", static_cast<long long>(energy));
    return 0;
}`,
    rustSrc: `fn main() {
    let n: usize = 2000;
    let steps = 25;
    let mut px = vec![0.0f64; n];
    let mut py = vec![0.0f64; n];
    let mut pz = vec![0.0f64; n];
    let mut vx = vec![0.0f64; n];
    let mut vy = vec![0.0f64; n];
    let mut vz = vec![0.0f64; n];
    for i in 0..n {
        px[i] = (i % 100) as f64 * 0.1;
        py[i] = ((i / 100) % 100) as f64 * 0.1;
        pz[i] = (i % 17) as f64 * 0.2;
    }
    let dt = 0.01f64;
    let eps = 0.001f64;
    for _ in 0..steps {
        for i in 0..n {
            let (mut fx, mut fy, mut fz) = (0.0, 0.0, 0.0);
            let (xi, yi, zi) = (px[i], py[i], pz[i]);
            for j in 0..n {
                let (dx, dy, dz) = (px[j] - xi, py[j] - yi, pz[j] - zi);
                let d2 = dx * dx + dy * dy + dz * dz + eps;
                let inv = 1.0 / (d2 * d2.sqrt());
                fx += dx * inv; fy += dy * inv; fz += dz * inv;
            }
            vx[i] += fx * dt; vy[i] += fy * dt; vz[i] += fz * dt;
        }
        for i in 0..n { px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt; }
    }
    let mut energy = 0.0f64;
    for i in 0..n { energy += px[i] + py[i] + pz[i]; }
    println!("nbody={}", energy as i64);
}`,
  },
  {
    id: 'B4_collatz_3m',
    title: '3,000,000 Collatz Branch Torture',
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
    axmParSrc: `pub fn main() -> i32 {
  let limit: i32 = 3000000
  let mut total: i64 = 0
  @parallel for i in 1..=limit {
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
  },
  {
    id: 'B5_agg_1m',
    title: '1,000,000-Record Data Aggregation (Arena + Vec + HashMap)',
    axmSrc: `pub fn main() -> i32 {
  let n: i32 = 1000000
  let v: VecI64 = vec_i64_with_capacity(n)
  let m: HashMapI64 = map_i64_new()
  for i in 0..n {
    let key: i64 = i % 1024
    let val: i64 = (i * 7) % 1000
    vec_i64_push(v, val)
    let prev: i64 = map_i64_get(m, key)
    map_i64_set(m, key, prev + val)
  }
  let mut total: i64 = 0
  for k in 0..1024 {
    total = total + map_i64_get(m, k)
  }
  let vlen: i64 = vec_i64_len(v)
  let mlen: i64 = map_i64_len(m)
  io.print("agg={total} v={vlen} m={mlen}")
  vec_i64_free(v)
  map_i64_free(m)
  return 0
}`,
    cSrc: `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
typedef struct Entry { int64_t k, v; uint8_t used; } Entry;
static inline uint64_t h64(int64_t x) {
    uint64_t z = (uint64_t)x + 0x9e3779b97f4a7c15ULL;
    z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
    z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
    return z ^ (z >> 31);
}
int main(void) {
    int32_t n = 1000000;
    int64_t *v = (int64_t *)malloc((size_t)n * sizeof(int64_t));
    size_t vlen = 0, cap = 2048, mlen = 0;
    Entry *tab = (Entry *)calloc(cap, sizeof(Entry));
    for (int32_t i = 0; i < n; i++) {
        int64_t key = i % 1024;
        int64_t val = (i * 7) % 1000;
        v[vlen++] = val;
        size_t idx = (size_t)(h64(key) & (cap - 1));
        while (tab[idx].used && tab[idx].k != key) idx = (idx + 1) & (cap - 1);
        if (!tab[idx].used) { tab[idx].k = key; tab[idx].v = 0; tab[idx].used = 1; mlen++; }
        tab[idx].v += val;
    }
    int64_t total = 0;
    for (int64_t k = 0; k < 1024; k++) {
        size_t idx = (size_t)(h64(k) & (cap - 1));
        while (tab[idx].used && tab[idx].k != k) idx = (idx + 1) & (cap - 1);
        if (tab[idx].used) total += tab[idx].v;
    }
    printf("agg=%lld v=%zu m=%zu\\n", (long long)total, vlen, mlen);
    free(v); free(tab);
    return 0;
}`,
    cppSrc: `#include <cstdint>
#include <cstdio>
#include <unordered_map>
#include <vector>
int main() {
    constexpr int32_t n = 1000000;
    std::vector<int64_t> v;
    v.reserve(n);
    std::unordered_map<int64_t, int64_t> m;
    m.reserve(2048);
    for (int32_t i = 0; i < n; ++i) {
        int64_t key = i % 1024;
        int64_t val = (i * 7) % 1000;
        v.push_back(val);
        m[key] += val;
    }
    int64_t total = 0;
    for (int64_t k = 0; k < 1024; ++k) total += m[k];
    std::printf("agg=%lld v=%zu m=%zu\\n", static_cast<long long>(total), v.size(), m.size());
    return 0;
}`,
    rustSrc: `use std::collections::HashMap;
fn main() {
    let n: i64 = 1_000_000;
    let mut v: Vec<i64> = Vec::with_capacity(n as usize);
    let mut m: HashMap<i64, i64> = HashMap::with_capacity(2048);
    for i in 0..n {
        let key = i % 1024;
        let val = (i * 7) % 1000;
        v.push(val);
        *m.entry(key).or_insert(0) += val;
    }
    let mut total: i64 = 0;
    for k in 0..1024 { total += *m.get(&k).unwrap_or(&0); }
    println!("agg={} v={} m={}", total, v.len(), m.len());
}`,
  },
];

function main(): void {
  const jsonMode = process.argv.includes('--format=json');
  const gccVer = hasCmd('gcc');
  const gppVer = hasCmd('g++');
  const clangVer = hasCmd('clang');
  const rustVer = hasCmd('rustc');
  const gooseVer = hasCmd('goose');
  const cores = os.cpus().length;

  if (!gccVer && !clangVer) {
    throw new Error('No C compiler (gcc/clang) found in PATH.');
  }
  const hostCc = gccVer ? 'gcc' : 'clang';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-hardcore-'));
  const harness = buildRssHarness(tmpDir, hostCc);
  const results: BenchResult[] = [];
  const toml = DEFAULT_AXM_TOML.replace(/net\s*=\s*true/g, 'net = false');

  const benchBin = (workload: string, language: string, bin: string, compileMs: number, expectedOut: string | null): BenchResult => {
    const warm = runMeasured(harness, bin);
    if (WARMUP > 1) {
      for (let i = 1; i < WARMUP; i++) runMeasured(harness, bin);
    }
    const times: number[] = [];
    let maxRss = warm.rssKb;
    let outStr = warm.stdout;
    for (let i = 0; i < RUNS; i++) {
      const r = runMeasured(harness, bin);
      times.push(r.ms);
      if (r.rssKb > maxRss) maxRss = r.rssKb;
      outStr = r.stdout;
    }
    const binBytes = fs.statSync(bin).size;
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
    };
  };

  try {
    for (const w of WORKLOADS) {
      let expectedOut: string | null = null;

      // 1. Pure C (baseline parity reference)
      if (gccVer) {
        const cFile = path.join(tmpDir, `${w.id}_c.c`);
        const bin = path.join(tmpDir, `${w.id}_c`);
        fs.writeFileSync(cFile, w.cSrc, 'utf8');
        const flags = ['-O3', '-march=native', '-flto', '-std=c11', cFile, '-o', bin];
        if (w.needsMath) flags.push('-lm');
        const t0 = performance.now();
        execFileSync('gcc', flags);
        const compileMs = performance.now() - t0;
        const r = benchBin(w.id, 'Pure C (-O3)', bin, compileMs, null);
        expectedOut = r.stdout;
        results.push(r);
      }

      // 2. AXM v5.0 (GCC Single-Core)
      if (gccVer) {
        const t0 = performance.now();
        const compiled = compileAxm(w.axmSrc, toml, `${w.id}.axm`);
        if (!compiled.success) throw new Error(`AXM compile failed for ${w.id}: ${JSON.stringify(compiled.diagnostics)}`);
        const cFile = path.join(tmpDir, `${w.id}_axm_gcc.c`);
        const bin = path.join(tmpDir, `${w.id}_axm_gcc`);
        fs.writeFileSync(cFile, compiled.c11, 'utf8');
        const flags = ['-O3', '-march=native', '-mtune=native', '-flto', '-funroll-loops', '-fomit-frame-pointer', '-fno-plt', '-std=c11', cFile, '-o', bin];
        if (w.needsMath || compiled.c11.includes('#include <math.h>')) flags.push('-lm');
        execFileSync('gcc', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, 'AXM v5.0 (GCC)', bin, compileMs, expectedOut));
      }

      // 3. AXM v5.0 (GCC @parallel OpenMP)
      if (gccVer && w.axmParSrc && w.needsOmpAxm) {
        const t0 = performance.now();
        const compiled = compileAxm(w.axmParSrc, toml, `${w.id}_par.axm`);
        if (!compiled.success) throw new Error(`AXM @parallel compile failed for ${w.id}: ${JSON.stringify(compiled.diagnostics)}`);
        const cFile = path.join(tmpDir, `${w.id}_axm_par.c`);
        const bin = path.join(tmpDir, `${w.id}_axm_par`);
        fs.writeFileSync(cFile, compiled.c11, 'utf8');
        const flags = ['-O3', '-march=native', '-mtune=native', '-flto', '-funroll-loops', '-fomit-frame-pointer', '-fno-plt', '-fopenmp', '-std=c11', cFile, '-o', bin];
        if (w.needsMath || compiled.c11.includes('#include <math.h>')) flags.push('-lm');
        execFileSync('gcc', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, `AXM v5.0 (@parallel ${cores}T)`, bin, compileMs, expectedOut));
      }

      // 4. AXM v5.0 (Clang auto-detected)
      if (clangVer) {
        const t0 = performance.now();
        const compiled = compileAxm(w.axmSrc, toml, `${w.id}_clang.axm`);
        const cFile = path.join(tmpDir, `${w.id}_axm_clang.c`);
        const bin = path.join(tmpDir, `${w.id}_axm_clang`);
        fs.writeFileSync(cFile, compiled.c11, 'utf8');
        const flags = ['-O3', '-march=native', '-flto', '-funroll-loops', '-fomit-frame-pointer', '-std=c11', cFile, '-o', bin];
        if (w.needsMath || compiled.c11.includes('#include <math.h>')) flags.push('-lm');
        execFileSync('clang', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, 'AXM v5.0 (Clang)', bin, compileMs, expectedOut));
      }

      // 5. C++20
      if (gppVer) {
        const cppFile = path.join(tmpDir, `${w.id}.cpp`);
        const bin = path.join(tmpDir, `${w.id}_cpp`);
        fs.writeFileSync(cppFile, w.cppSrc, 'utf8');
        const flags = ['-O3', '-march=native', '-flto', '-std=c++20', cppFile, '-o', bin];
        if (w.needsMath) flags.push('-lm');
        const t0 = performance.now();
        execFileSync('g++', flags);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, 'C++20 (-O3)', bin, compileMs, expectedOut));
      }

      // 6. Rust (auto-detected)
      if (rustVer && w.rustSrc) {
        const rsFile = path.join(tmpDir, `${w.id}.rs`);
        const bin = path.join(tmpDir, `${w.id}_rs`);
        fs.writeFileSync(rsFile, w.rustSrc, 'utf8');
        const t0 = performance.now();
        execFileSync('rustc', ['-C', 'opt-level=3', '-C', 'target-cpu=native', '-C', 'lto=fat', rsFile, '-o', bin]);
        const compileMs = performance.now() - t0;
        results.push(benchBin(w.id, 'Rust (-O3)', bin, compileMs, expectedOut));
      }
    }

    const parityFailures = results.filter((r) => !r.parityOk);
    if (jsonMode) {
      process.stdout.write(
        JSON.stringify(
          {
            environment: { platform: `${process.platform}/${process.arch}`, cores, gcc: gccVer, gpp: gppVer, clang: clangVer, rustc: rustVer, goose: gooseVer },
            sampling: { warmup: WARMUP, runs: RUNS },
            all_parity_ok: parityFailures.length === 0,
            results,
          },
          null,
          2
        ) + '\n'
      );
    } else {
      console.log(`AXM-LANG v5.0 Hardcore Benchmark Arena (${process.platform}/${process.arch}, ${cores} cores, warmup=${WARMUP}, runs=${RUNS})`);
      console.log(`Toolchains: gcc=${gccVer ?? 'missing'} | g++=${gppVer ?? 'missing'} | clang=${clangVer ?? 'missing'} | rustc=${rustVer ?? 'missing'} | goose=${gooseVer ?? 'missing'}\n`);
      console.log('| Workload | Language | Median ms | Best ms | Peak RSS (KB) | Bin (KB) | Compile ms | Parity | Output |');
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
