#!/usr/bin/env tsx
/**
 * AXM-LANG v9.1 — Strict Two-Track Fair Benchmark Suite
 * Creator: AYUSH MONDAL (YT: TRB FIREOPS) · License: Apache-2.0
 *
 * Eliminates all hidden compiler-flag advantages and separates algorithmic
 * parity from language ergonomics:
 *
 *   Track A — Strict Apples-to-Apples (IDENTICAL algorithm, layout, flags & threads)
 *     A1_int_arith_50m     : 50,000,000 integer arithmetic loop (1T)
 *     A2_collatz_3m_1t     : 3,000,000 Collatz branch torture (1T)
 *     A3_gemm_512_tiled_1t : 512x512 cache-tiled (32x32) f64 GEMM (1T)
 *     A4_nbody_2000_soa_1t : 2,000-body 3D N-Body, 25 steps, explicit SoA (1T)
 *     A5_collatz_3m_mt     : 3,000,000 Collatz parallel across N cores (MT)
 *
 *   Track B — High-Level Ergonomics (Lines of Code & Automatic Optimization)
 *     B1_gemm_512_ergo     : Naive i-j-k AXM (@fast) vs naive C/C++ vs hand-tiled C/C++
 *     B2_nbody_2000_ergo   : AXM soa_alloc<Body> vs naive AoS C/C++ vs hand-tuned SoA C/C++
 *     B3_collatz_3m_ergo   : AXM @compute (1 line) vs 1T C/C++ vs explicit OpenMP C/C++
 *
 * Rules:
 *   - Every C / C++ / AXM target in the same track uses EXACTLY:
 *       -O3 -march=native -flto -s   (+ -fopenmp only for MT targets)
 *   - Strict IEEE-754 floating-point math across every target (NO -ffast-math).
 *   - Default sampling: 5 warmup + 20 timed runs per benchmark (override with --warmup=N --runs=N).
 *   - Reports: min / median / mean / stddev (ms), Peak RSS (KB via wait4), binary size (bytes),
 *     compile time (ms), LOC (non-empty/non-comment lines), and byte-for-byte stdout parity.
 *   - Saves raw JSON + CSV to benchmarks/results/latest.{json,csv}.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { compileAxm } from '../src/axm/compiler';
import { DEFAULT_AXM_TOML } from '../src/axm/manifest';

type Track = 'Track A' | 'Track B';

interface BenchResult {
  track: Track;
  workload: string;
  title: string;
  language: string;
  role: string;
  threads: number;
  flags: string;
  loc: number;
  totalLines: number;
  warmup: number;
  runs: number;
  minMs: number;
  medianMs: number;
  meanMs: number;
  stddevMs: number;
  rssKb: number;
  binBytes: number;
  compileMs: number;
  stdout: string;
  parityOk: boolean;
  rawMs: number[];
}

interface TargetSpec {
  language: string;
  role: string;
  kind: 'axm' | 'axm-selfhost' | 'c' | 'cpp' | 'rust' | 'go' | 'python';
  src: string;
  threads: number;
  needsOmp?: boolean;
  needsMath?: boolean;
  overrideRuns?: number;
  overrideWarmup?: number;
}

interface WorkloadSpec {
  track: Track;
  id: string;
  title: string;
  targets: TargetSpec[];
}

function parseIntArg(prefix: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (!hit) return fallback;
  const v = Number(hit.slice(prefix.length));
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
}

const DEFAULT_WARMUP = parseIntArg('--warmup=', 5);
const DEFAULT_RUNS = parseIntArg('--runs=', 20);
const CORES = Math.max(1, os.cpus().length);
const COMMON_FLAGS = ['-O3', '-march=native', '-flto', '-s'];

function hasCmd(cmd: string, args: string[] = ['--version']): string | null {
  try {
    const out = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n')[0].trim();
  } catch {
    return null;
  }
}

function countLoc(src: string): { loc: number; totalLines: number } {
  const lines = src.trim().split('\n');
  let loc = 0;
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    if (t.startsWith('//') || t.startsWith('#!') || (t.startsWith('/*') && t.endsWith('*/'))) continue;
    loc++;
  }
  return { loc, totalLines: lines.length };
}

function computeStats(samples: number[]): { minMs: number; medianMs: number; meanMs: number; stddevMs: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const minMs = sorted[0];
  const medianMs = n % 2 === 0 ? (sorted[n / 2 - 1] + sorted[n / 2]) / 2 : sorted[Math.floor(n / 2)];
  const meanMs = samples.reduce((a, b) => a + b, 0) / n;
  const variance = n > 1 ? samples.reduce((a, b) => a + (b - meanMs) * (b - meanMs), 0) / (n - 1) : 0;
  const stddevMs = Math.sqrt(variance);
  return {
    minMs: Number(minMs.toFixed(3)),
    medianMs: Number(medianMs.toFixed(3)),
    meanMs: Number(meanMs.toFixed(3)),
    stddevMs: Number(stddevMs.toFixed(3)),
  };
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
    fprintf(stderr, "AXM_RSS:%ld AXM_MS:%.4f AXM_CODE:%d\\n", ru.ru_maxrss, ms, code);
    return code;
}
`;
  const cPath = path.join(tmpDir, 'rss_harness.c');
  const binPath = path.join(tmpDir, 'rss_harness');
  fs.writeFileSync(cPath, src, 'utf8');
  execFileSync(cc, ['-O2', cPath, '-o', binPath]);
  return binPath;
}

function runMeasured(
  harness: string,
  argv: string[],
  envExtra: Record<string, string>,
  timeoutMs = 120000
): { stdout: string; ms: number; rssKb: number } {
  const res = spawnSync(harness, argv, {
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...process.env, ...envExtra },
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command ${argv.join(' ')} exited ${res.status}: ${res.stderr}`);
  }
  const m = /AXM_RSS:(\d+)\s+AXM_MS:([0-9.]+)\s+AXM_CODE:(\d+)/.exec(res.stderr || '');
  if (!m) throw new Error(`Harness failed to parse metrics for ${argv.join(' ')}: ${res.stderr}`);
  return { stdout: res.stdout.trim(), ms: Number(m[2]), rssKb: Number(m[1]) };
}

/* ==========================================================================
 * Shared benchmark source snippets
 * ========================================================================== */

const A1_AXM = `pub fn main() -> i32 {
  let n: i64 = 50000000
  let mut acc: i64 = 0
  for i in 0..n {
    let x: i64 = (i * 3 + 7) ^ (i >> 3)
    acc = acc + (x & 1073741823)
  }
  io.print("arith={acc}")
  return 0
}`;

const A1_C = `#include <stdint.h>
#include <stdio.h>
int main(void) {
    const int64_t n = 50000000LL;
    int64_t acc = 0;
    for (int64_t i = 0; i < n; i++) {
        int64_t x = (i * 3 + 7) ^ (i >> 3);
        acc += (x & 1073741823LL);
    }
    printf("arith=%lld\\n", (long long)acc);
    return 0;
}`;

const A1_CPP = `#include <cstdint>
#include <cstdio>
int main() {
    constexpr int64_t n = 50000000LL;
    int64_t acc = 0;
    for (int64_t i = 0; i < n; ++i) {
        int64_t x = (i * 3 + 7) ^ (i >> 3);
        acc += (x & 1073741823LL);
    }
    std::printf("arith=%lld\\n", static_cast<long long>(acc));
    return 0;
}`;

const A1_RS = `fn main() {
    let n: i64 = 50_000_000;
    let mut acc: i64 = 0;
    for i in 0..n {
        let x: i64 = (i * 3 + 7) ^ (i >> 3);
        acc += x & 1_073_741_823;
    }
    println!("arith={}", acc);
}`;

const A1_GO = `package main
import "fmt"
func main() {
    const n int64 = 50000000
    var acc int64 = 0
    for i := int64(0); i < n; i++ {
        x := (i*3 + 7) ^ (i >> 3)
        acc += x & 1073741823
    }
    fmt.Printf("arith=%d\\n", acc)
}`;

const A2_AXM = `pub fn main() -> i32 {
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
}`;

const A2_C = `#include <stdint.h>
#include <stdio.h>
int main(void) {
    const int32_t limit = 3000000;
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
}`;

const A2_CPP = `#include <cstdint>
#include <cstdio>
int main() {
    constexpr int32_t limit = 3000000;
    int64_t total = 0;
    for (int32_t i = 1; i <= limit; ++i) {
        int64_t v = i, steps = 0;
        while (v > 1) {
            if ((v & 1) == 0) v = v / 2;
            else v = v * 3 + 1;
            ++steps;
        }
        total += steps;
    }
    std::printf("collatz=%lld\\n", static_cast<long long>(total));
    return 0;
}`;

const A2_RS = `fn main() {
    let limit: i32 = 3_000_000;
    let mut total: i64 = 0;
    for i in 1..=limit {
        let mut v: i64 = i as i64;
        let mut steps: i64 = 0;
        while v > 1 {
            if (v & 1) == 0 {
                v /= 2;
            } else {
                v = v * 3 + 1;
            }
            steps += 1;
        }
        total += steps;
    }
    println!("collatz={}", total);
}`;

const A2_GO = `package main
import "fmt"
func main() {
    const limit = 3000000
    var total int64 = 0
    for i := 1; i <= limit; i++ {
        v := int64(i)
        var steps int64 = 0
        for v > 1 {
            if (v & 1) == 0 {
                v /= 2
            } else {
                v = v*3 + 1
            }
            steps++
        }
        total += steps
    }
    fmt.Printf("collatz=%d\\n", total)
}`;

const A3_AXM_TILED = `fn gemm_tiled(a: [f64], b: [f64], c: [f64], n: i32) -> f64 {
  require n > 0
  require n <= 1024
  let tile: i32 = 32
  let mut ii: i32 = 0
  while ii < n {
    let i_end: i32 = ii + tile
    let mut kk: i32 = 0
    while kk < n {
      let k_end: i32 = kk + tile
      let mut jj: i32 = 0
      while jj < n {
        let j_end: i32 = jj + tile
        let mut i: i32 = ii
        while i < i_end {
          let row_c: i32 = i * n
          let mut k: i32 = kk
          while k < k_end {
            let aik: f64 = a[row_c + k]
            let row_b: i32 = k * n
            let mut j: i32 = jj
            while j < j_end {
              c[row_c + j] = c[row_c + j] + aik * b[row_b + j]
              j = j + 1
            }
            k = k + 1
          }
          i = i + 1
        }
        jj = jj + tile
      }
      kk = kk + tile
    }
    ii = ii + tile
  }
  let mut sum: f64 = 0.0
  let total: i32 = n * n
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
    let chk: i64 = gemm_tiled(a, b, c, n)
    io.print("gemm={chk}")
  }
  return 0
}`;

const A3_C_TILED = `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static double gemm_tiled(const double *a, const double *b, double *c, int32_t n) {
    const int32_t tile = 32;
    for (int32_t ii = 0; ii < n; ii += tile) {
        int32_t i_end = ii + tile < n ? ii + tile : n;
        for (int32_t kk = 0; kk < n; kk += tile) {
            int32_t k_end = kk + tile < n ? kk + tile : n;
            for (int32_t jj = 0; jj < n; jj += tile) {
                int32_t j_end = jj + tile < n ? jj + tile : n;
                for (int32_t i = ii; i < i_end; i++) {
                    int32_t row_c = i * n;
                    for (int32_t k = kk; k < k_end; k++) {
                        double aik = a[row_c + k];
                        int32_t row_b = k * n;
                        for (int32_t j = jj; j < j_end; j++) {
                            c[row_c + j] += aik * b[row_b + j];
                        }
                    }
                }
            }
        }
    }
    double sum = 0.0;
    int32_t total = n * n;
    for (int32_t idx = 0; idx < total; idx++) sum += c[idx];
    return sum;
}
int main(void) {
    const int32_t n = 512;
    const int32_t total = n * n;
    double *a = (double *)calloc((size_t)total, sizeof(double));
    double *b = (double *)calloc((size_t)total, sizeof(double));
    double *c = (double *)calloc((size_t)total, sizeof(double));
    for (int32_t i = 0; i < total; i++) {
        a[i] = ((i % 97) + 1) * 0.01;
        b[i] = ((i % 89) + 1) * 0.01;
        c[i] = 0.0;
    }
    int64_t chk = (int64_t)gemm_tiled(a, b, c, n);
    printf("gemm=%lld\\n", (long long)chk);
    free(a); free(b); free(c);
    return 0;
}`;

const A3_CPP_TILED = `#include <cstdint>
#include <cstdio>
#include <vector>
static double gemm_tiled(const std::vector<double> &a, const std::vector<double> &b, std::vector<double> &c, int32_t n) {
    constexpr int32_t tile = 32;
    for (int32_t ii = 0; ii < n; ii += tile) {
        int32_t i_end = ii + tile < n ? ii + tile : n;
        for (int32_t kk = 0; kk < n; kk += tile) {
            int32_t k_end = kk + tile < n ? kk + tile : n;
            for (int32_t jj = 0; jj < n; jj += tile) {
                int32_t j_end = jj + tile < n ? jj + tile : n;
                for (int32_t i = ii; i < i_end; ++i) {
                    int32_t row_c = i * n;
                    for (int32_t k = kk; k < k_end; ++k) {
                        double aik = a[row_c + k];
                        int32_t row_b = k * n;
                        for (int32_t j = jj; j < j_end; ++j) {
                            c[row_c + j] += aik * b[row_b + j];
                        }
                    }
                }
            }
        }
    }
    double sum = 0.0;
    int32_t total = n * n;
    for (int32_t idx = 0; idx < total; ++idx) sum += c[idx];
    return sum;
}
int main() {
    constexpr int32_t n = 512;
    constexpr int32_t total = n * n;
    std::vector<double> a(total), b(total), c(total, 0.0);
    for (int32_t i = 0; i < total; ++i) {
        a[i] = ((i % 97) + 1) * 0.01;
        b[i] = ((i % 89) + 1) * 0.01;
    }
    int64_t chk = static_cast<int64_t>(gemm_tiled(a, b, c, n));
    std::printf("gemm=%lld\\n", static_cast<long long>(chk));
    return 0;
}`;

const A3_RS_TILED = `fn gemm_tiled(a: &[f64], b: &[f64], c: &mut [f64], n: usize) -> f64 {
    let tile = 32usize;
    let mut ii = 0usize;
    while ii < n {
        let i_end = (ii + tile).min(n);
        let mut kk = 0usize;
        while kk < n {
            let k_end = (kk + tile).min(n);
            let mut jj = 0usize;
            while jj < n {
                let j_end = (jj + tile).min(n);
                for i in ii..i_end {
                    let row_c = i * n;
                    for k in kk..k_end {
                        let aik = a[row_c + k];
                        let row_b = k * n;
                        for j in jj..j_end {
                            c[row_c + j] += aik * b[row_b + j];
                        }
                    }
                }
                jj += tile;
            }
            kk += tile;
        }
        ii += tile;
    }
    c.iter().sum()
}
fn main() {
    let n = 512usize;
    let total = n * n;
    let mut a = vec![0.0f64; total];
    let mut b = vec![0.0f64; total];
    let mut c = vec![0.0f64; total];
    for i in 0..total {
        a[i] = ((i % 97) + 1) as f64 * 0.01;
        b[i] = ((i % 89) + 1) as f64 * 0.01;
    }
    let chk = gemm_tiled(&a, &b, &mut c, n) as i64;
    println!("gemm={}", chk);
}`;

const A3_GO_TILED = `package main
import "fmt"
func gemmTiled(a, b, c []float64, n int) float64 {
    const tile = 32
    for ii := 0; ii < n; ii += tile {
        iEnd := ii + tile; if iEnd > n { iEnd = n }
        for kk := 0; kk < n; kk += tile {
            kEnd := kk + tile; if kEnd > n { kEnd = n }
            for jj := 0; jj < n; jj += tile {
                jEnd := jj + tile; if jEnd > n { jEnd = n }
                for i := ii; i < iEnd; i++ {
                    rowC := i * n
                    for k := kk; k < kEnd; k++ {
                        aik := a[rowC+k]
                        rowB := k * n
                        for j := jj; j < jEnd; j++ {
                            c[rowC+j] += aik * b[rowB+j]
                        }
                    }
                }
            }
        }
    }
    sum := 0.0
    for i := 0; i < n*n; i++ { sum += c[i] }
    return sum
}
func main() {
    const n = 512
    total := n * n
    a := make([]float64, total)
    b := make([]float64, total)
    c := make([]float64, total)
    for i := 0; i < total; i++ {
        a[i] = float64((i%97)+1) * 0.01
        b[i] = float64((i%89)+1) * 0.01
    }
    fmt.Printf("gemm=%d\\n", int64(gemmTiled(a, b, c, n)))
}`;

const B1_AXM_NAIVE = `@fast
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
  for idx in 0..total { sum = sum + c[idx] }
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
}`;

const B1_C_NAIVE = `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static double gemm_naive(const double *a, const double *b, double *c, int32_t n) {
    for (int32_t i = 0; i < n; i++)
        for (int32_t j = 0; j < n; j++)
            for (int32_t k = 0; k < n; k++)
                c[i * n + j] += a[i * n + k] * b[k * n + j];
    double sum = 0.0;
    for (int32_t idx = 0; idx < n * n; idx++) sum += c[idx];
    return sum;
}
int main(void) {
    const int32_t n = 512, total = n * n;
    double *a = (double *)calloc((size_t)total, sizeof(double));
    double *b = (double *)calloc((size_t)total, sizeof(double));
    double *c = (double *)calloc((size_t)total, sizeof(double));
    for (int32_t i = 0; i < total; i++) {
        a[i] = ((i % 97) + 1) * 0.01;
        b[i] = ((i % 89) + 1) * 0.01;
    }
    printf("gemm=%lld\\n", (long long)gemm_naive(a, b, c, n));
    free(a); free(b); free(c);
    return 0;
}`;

const B1_CPP_NAIVE = `#include <cstdint>
#include <cstdio>
#include <vector>
static double gemm_naive(const std::vector<double> &a, const std::vector<double> &b, std::vector<double> &c, int32_t n) {
    for (int32_t i = 0; i < n; ++i)
        for (int32_t j = 0; j < n; ++j)
            for (int32_t k = 0; k < n; ++k)
                c[i * n + j] += a[i * n + k] * b[k * n + j];
    double sum = 0.0;
    for (double v : c) sum += v;
    return sum;
}
int main() {
    constexpr int32_t n = 512, total = n * n;
    std::vector<double> a(total), b(total), c(total, 0.0);
    for (int32_t i = 0; i < total; ++i) {
        a[i] = ((i % 97) + 1) * 0.01;
        b[i] = ((i % 89) + 1) * 0.01;
    }
    std::printf("gemm=%lld\\n", static_cast<long long>(gemm_naive(a, b, c, n)));
    return 0;
}`;

const A4_AXM_SOA = `struct Body { px: f64, py: f64, pz: f64, vx: f64, vy: f64, vz: f64 }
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
  for i in 0..n { energy = energy + b.px[i] + b.py[i] + b.pz[i] }
  soa_free(b)
  return energy
}
pub fn main() -> i32 {
  let chk: i64 = nbody_soa(2000, 25)
  io.print("nbody={chk}")
  return 0
}`;

const A4_C_SOA = `#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
static int64_t nbody_soa(int32_t n, int32_t steps) {
    double *px = (double *)calloc((size_t)n, sizeof(double));
    double *py = (double *)calloc((size_t)n, sizeof(double));
    double *pz = (double *)calloc((size_t)n, sizeof(double));
    double *vx = (double *)calloc((size_t)n, sizeof(double));
    double *vy = (double *)calloc((size_t)n, sizeof(double));
    double *vz = (double *)calloc((size_t)n, sizeof(double));
    for (int32_t i = 0; i < n; i++) {
        px[i] = (i % 100) * 0.1;
        py[i] = ((i / 100) % 100) * 0.1;
        pz[i] = (i % 17) * 0.2;
    }
    const double dt = 0.01, eps = 0.001;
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
    free(px); free(py); free(pz); free(vx); free(vy); free(vz);
    return (int64_t)energy;
}
int main(void) {
    printf("nbody=%lld\\n", (long long)nbody_soa(2000, 25));
    return 0;
}`;

const A4_CPP_SOA = `#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>
static int64_t nbody_soa(int32_t n, int32_t steps) {
    std::vector<double> px(n), py(n), pz(n), vx(n, 0.0), vy(n, 0.0), vz(n, 0.0);
    for (int32_t i = 0; i < n; ++i) {
        px[i] = (i % 100) * 0.1;
        py[i] = ((i / 100) % 100) * 0.1;
        pz[i] = (i % 17) * 0.2;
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
    return static_cast<int64_t>(energy);
}
int main() {
    std::printf("nbody=%lld\\n", static_cast<long long>(nbody_soa(2000, 25)));
    return 0;
}`;

const A4_RS_SOA = `fn nbody_soa(n: usize, steps: usize) -> i64 {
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
            let (mut fx, mut fy, mut fz) = (0.0f64, 0.0f64, 0.0f64);
            let (xi, yi, zi) = (px[i], py[i], pz[i]);
            for j in 0..n {
                let dx = px[j] - xi;
                let dy = py[j] - yi;
                let dz = pz[j] - zi;
                let d2 = dx * dx + dy * dy + dz * dz + eps;
                let inv = 1.0 / (d2 * d2.sqrt());
                fx += dx * inv;
                fy += dy * inv;
                fz += dz * inv;
            }
            vx[i] += fx * dt;
            vy[i] += fy * dt;
            vz[i] += fz * dt;
        }
        for i in 0..n {
            px[i] += vx[i] * dt;
            py[i] += vy[i] * dt;
            pz[i] += vz[i] * dt;
        }
    }
    let mut energy = 0.0f64;
    for i in 0..n { energy += px[i] + py[i] + pz[i]; }
    energy as i64
}
fn main() {
    println!("nbody={}", nbody_soa(2000, 25));
}`;

const A4_GO_SOA = `package main
import (
    "fmt"
    "math"
)
func nbodySoa(n, steps int) int64 {
    px := make([]float64, n)
    py := make([]float64, n)
    pz := make([]float64, n)
    vx := make([]float64, n)
    vy := make([]float64, n)
    vz := make([]float64, n)
    for i := 0; i < n; i++ {
        px[i] = float64(i%100) * 0.1
        py[i] = float64((i/100)%100) * 0.1
        pz[i] = float64(i%17) * 0.2
    }
    const dt, eps = 0.01, 0.001
    for s := 0; s < steps; s++ {
        for i := 0; i < n; i++ {
            fx, fy, fz := 0.0, 0.0, 0.0
            xi, yi, zi := px[i], py[i], pz[i]
            for j := 0; j < n; j++ {
                dx, dy, dz := px[j]-xi, py[j]-yi, pz[j]-zi
                d2 := dx*dx + dy*dy + dz*dz + eps
                inv := 1.0 / (d2 * math.Sqrt(d2))
                fx += dx * inv; fy += dy * inv; fz += dz * inv
            }
            vx[i] += fx * dt; vy[i] += fy * dt; vz[i] += fz * dt
        }
        for i := 0; i < n; i++ {
            px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt
        }
    }
    energy := 0.0
    for i := 0; i < n; i++ { energy += px[i] + py[i] + pz[i] }
    return int64(energy)
}
func main() {
    fmt.Printf("nbody=%d\\n", nbodySoa(2000, 25))
}`;

const B2_C_AOS = `#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
typedef struct Body { double px, py, pz, vx, vy, vz; } Body;
static int64_t nbody_aos(int32_t n, int32_t steps) {
    Body *b = (Body *)calloc((size_t)n, sizeof(Body));
    for (int32_t i = 0; i < n; i++) {
        b[i].px = (i % 100) * 0.1;
        b[i].py = ((i / 100) % 100) * 0.1;
        b[i].pz = (i % 17) * 0.2;
    }
    const double dt = 0.01, eps = 0.001;
    for (int32_t s = 0; s < steps; s++) {
        for (int32_t i = 0; i < n; i++) {
            double fx = 0.0, fy = 0.0, fz = 0.0;
            for (int32_t j = 0; j < n; j++) {
                double dx = b[j].px - b[i].px, dy = b[j].py - b[i].py, dz = b[j].pz - b[i].pz;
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
    free(b);
    return (int64_t)energy;
}
int main(void) { printf("nbody=%lld\\n", (long long)nbody_aos(2000, 25)); return 0; }`;

const B2_CPP_AOS = `#include <cmath>
#include <cstdint>
#include <cstdio>
#include <vector>
struct Body { double px, py, pz, vx, vy, vz; };
static int64_t nbody_aos(int32_t n, int32_t steps) {
    std::vector<Body> b(n);
    for (int32_t i = 0; i < n; ++i) {
        b[i].px = (i % 100) * 0.1;
        b[i].py = ((i / 100) % 100) * 0.1;
        b[i].pz = (i % 17) * 0.2;
    }
    constexpr double dt = 0.01, eps = 0.001;
    for (int32_t s = 0; s < steps; ++s) {
        for (int32_t i = 0; i < n; ++i) {
            double fx = 0.0, fy = 0.0, fz = 0.0;
            for (int32_t j = 0; j < n; ++j) {
                double dx = b[j].px - b[i].px, dy = b[j].py - b[i].py, dz = b[j].pz - b[i].pz;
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
    for (const auto &p : b) energy += p.px + p.py + p.pz;
    return static_cast<int64_t>(energy);
}
int main() { std::printf("nbody=%lld\\n", static_cast<long long>(nbody_aos(2000, 25))); return 0; }`;

const A5_AXM_MT = `pub fn main() -> i32 {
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
}`;

const A5_C_OMP = `#include <stdint.h>
#include <stdio.h>
int main(void) {
    const int32_t limit = 3000000;
    int64_t total = 0;
    #pragma omp parallel for schedule(static) reduction(+:total)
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
}`;

const A5_CPP_OMP = `#include <cstdint>
#include <cstdio>
int main() {
    constexpr int32_t limit = 3000000;
    int64_t total = 0;
    #pragma omp parallel for schedule(static) reduction(+:total)
    for (int32_t i = 1; i <= limit; ++i) {
        int64_t v = i, steps = 0;
        while (v > 1) {
            if ((v & 1) == 0) v = v / 2;
            else v = v * 3 + 1;
            ++steps;
        }
        total += steps;
    }
    std::printf("collatz=%lld\\n", static_cast<long long>(total));
    return 0;
}`;

const A5_RS_MT = `use std::thread;
fn main() {
    let limit: i64 = 3_000_000;
    let threads: i64 = ${CORES};
    let chunk = (limit + threads - 1) / threads;
    let total: i64 = thread::scope(|s| {
        let handles: Vec<_> = (0..threads)
            .map(|t| {
                let start = t * chunk + 1;
                let end = (start + chunk - 1).min(limit);
                s.spawn(move || {
                    let mut local: i64 = 0;
                    for i in start..=end {
                        let mut v = i;
                        let mut steps: i64 = 0;
                        while v > 1 {
                            if (v & 1) == 0 { v /= 2; } else { v = v * 3 + 1; }
                            steps += 1;
                        }
                        local += steps;
                    }
                    local
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).sum()
    });
    println!("collatz={}", total);
}`;

const A5_GO_MT = `package main
import (
    "fmt"
    "runtime"
    "sync"
)
func main() {
    const limit = 3000000
    const threads = ${CORES}
    runtime.GOMAXPROCS(threads)
    chunk := (limit + threads - 1) / threads
    partials := make([]int64, threads)
    var wg sync.WaitGroup
    for t := 0; t < threads; t++ {
        wg.Add(1)
        go func(tid int) {
            defer wg.Done()
            start := tid*chunk + 1
            end := start + chunk - 1
            if end > limit { end = limit }
            var local int64 = 0
            for i := start; i <= end; i++ {
                v := int64(i)
                var steps int64 = 0
                for v > 1 {
                    if (v & 1) == 0 { v /= 2 } else { v = v*3 + 1 }
                    steps++
                }
                local += steps
            }
            partials[tid] = local
        }(t)
    }
    wg.Wait()
    var total int64 = 0
    for _, p := range partials { total += p }
    fmt.Printf("collatz=%d\\n", total)
}`;

const WORKLOADS: WorkloadSpec[] = [
  {
    track: 'Track A',
    id: 'A1_int_arith_50m',
    title: '50M Integer Arithmetic Loop (1T, strict identical flags)',
    targets: [
      { language: 'AXM (Stage-0 GCC)', role: 'identical', kind: 'axm', src: A1_AXM, threads: 1 },
      { language: 'AXM (Self-Host GCC)', role: 'identical', kind: 'axm-selfhost', src: A1_AXM, threads: 1 },
      { language: 'C (GCC)', role: 'identical', kind: 'c', src: A1_C, threads: 1 },
      { language: 'C++20 (G++)', role: 'identical', kind: 'cpp', src: A1_CPP, threads: 1 },
      { language: 'Rust', role: 'identical', kind: 'rust', src: A1_RS, threads: 1 },
      { language: 'Go', role: 'identical', kind: 'go', src: A1_GO, threads: 1 },
    ],
  },
  {
    track: 'Track A',
    id: 'A2_collatz_3m_1t',
    title: '3M Collatz Branch Torture (1T, strict identical flags)',
    targets: [
      { language: 'AXM (Stage-0 GCC)', role: 'identical', kind: 'axm', src: A2_AXM, threads: 1 },
      { language: 'AXM (Self-Host GCC)', role: 'identical', kind: 'axm-selfhost', src: A2_AXM, threads: 1 },
      { language: 'C (GCC)', role: 'identical', kind: 'c', src: A2_C, threads: 1 },
      { language: 'C++20 (G++)', role: 'identical', kind: 'cpp', src: A2_CPP, threads: 1 },
      { language: 'Rust', role: 'identical', kind: 'rust', src: A2_RS, threads: 1 },
      { language: 'Go', role: 'identical', kind: 'go', src: A2_GO, threads: 1 },
    ],
  },
  {
    track: 'Track A',
    id: 'A3_gemm_512_tiled_1t',
    title: '512x512 Cache-Tiled (32x32) f64 GEMM (1T, IEEE-754)',
    targets: [
      { language: 'AXM (Stage-0 GCC)', role: 'identical 32x32 tiled', kind: 'axm', src: A3_AXM_TILED, threads: 1 },
      { language: 'AXM (Self-Host GCC)', role: 'identical 32x32 tiled', kind: 'axm-selfhost', src: A3_AXM_TILED, threads: 1 },
      { language: 'C (GCC)', role: 'identical 32x32 tiled', kind: 'c', src: A3_C_TILED, threads: 1 },
      { language: 'C++20 (G++)', role: 'identical 32x32 tiled', kind: 'cpp', src: A3_CPP_TILED, threads: 1 },
      { language: 'Rust', role: 'identical 32x32 tiled', kind: 'rust', src: A3_RS_TILED, threads: 1 },
      { language: 'Go', role: 'identical 32x32 tiled', kind: 'go', src: A3_GO_TILED, threads: 1 },
    ],
  },
  {
    track: 'Track A',
    id: 'A4_nbody_2000_soa_1t',
    title: '2,000-Body 3D N-Body, 25 steps, explicit SoA (1T, IEEE-754)',
    targets: [
      { language: 'AXM (Stage-0 GCC)', role: 'identical SoA', kind: 'axm', src: A4_AXM_SOA, threads: 1, needsMath: true },
      { language: 'C (GCC)', role: 'identical SoA', kind: 'c', src: A4_C_SOA, threads: 1, needsMath: true },
      { language: 'C++20 (G++)', role: 'identical SoA', kind: 'cpp', src: A4_CPP_SOA, threads: 1, needsMath: true },
      { language: 'Rust', role: 'identical SoA', kind: 'rust', src: A4_RS_SOA, threads: 1 },
      { language: 'Go', role: 'identical SoA', kind: 'go', src: A4_GO_SOA, threads: 1 },
    ],
  },
  {
    track: 'Track A',
    id: 'A5_collatz_3m_mt',
    title: `3M Parallel Collatz (${CORES}T, identical thread count)`,
    targets: [
      { language: `AXM @compute (${CORES}T)`, role: 'parallel identical', kind: 'axm', src: A5_AXM_MT, threads: CORES, needsOmp: true },
      { language: `AXM Self-Host (${CORES}T)`, role: 'parallel identical', kind: 'axm-selfhost', src: A5_AXM_MT, threads: CORES, needsOmp: true },
      { language: `C OpenMP (${CORES}T)`, role: 'parallel identical', kind: 'c', src: A5_C_OMP, threads: CORES, needsOmp: true },
      { language: `C++20 OpenMP (${CORES}T)`, role: 'parallel identical', kind: 'cpp', src: A5_CPP_OMP, threads: CORES, needsOmp: true },
      { language: `Rust Threads (${CORES}T)`, role: 'parallel identical', kind: 'rust', src: A5_RS_MT, threads: CORES },
      { language: `Go Goroutines (${CORES}T)`, role: 'parallel identical', kind: 'go', src: A5_GO_MT, threads: CORES },
    ],
  },
  {
    track: 'Track B',
    id: 'B1_gemm_512_ergo',
    title: '512x512 GEMM Ergonomics (Naive vs Auto-Tiled vs Hand-Tiled)',
    targets: [
      { language: 'AXM (@fast naive)', role: 'auto-tiled', kind: 'axm', src: B1_AXM_NAIVE, threads: 1 },
      { language: 'C (naive i-j-k)', role: 'naive', kind: 'c', src: B1_C_NAIVE, threads: 1 },
      { language: 'C++20 (naive i-j-k)', role: 'naive', kind: 'cpp', src: B1_CPP_NAIVE, threads: 1 },
      { language: 'C (hand-tiled 32x32)', role: 'hand-tuned', kind: 'c', src: A3_C_TILED, threads: 1 },
      { language: 'C++20 (hand-tiled 32x32)', role: 'hand-tuned', kind: 'cpp', src: A3_CPP_TILED, threads: 1 },
    ],
  },
  {
    track: 'Track B',
    id: 'B2_nbody_2000_ergo',
    title: '2,000-Body N-Body Ergonomics (soa_alloc vs AoS vs Hand SoA)',
    targets: [
      { language: 'AXM (soa_alloc<Body>)', role: 'ergonomic SoA', kind: 'axm', src: A4_AXM_SOA, threads: 1, needsMath: true },
      { language: 'C (naive AoS)', role: 'naive AoS', kind: 'c', src: B2_C_AOS, threads: 1, needsMath: true },
      { language: 'C++20 (naive AoS)', role: 'naive AoS', kind: 'cpp', src: B2_CPP_AOS, threads: 1, needsMath: true },
      { language: 'C (hand-tuned SoA)', role: 'hand-tuned SoA', kind: 'c', src: A4_C_SOA, threads: 1, needsMath: true },
      { language: 'C++20 (hand-tuned SoA)', role: 'hand-tuned SoA', kind: 'cpp', src: A4_CPP_SOA, threads: 1, needsMath: true },
    ],
  },
  {
    track: 'Track B',
    id: 'B3_collatz_3m_ergo',
    title: `3M Collatz Ergonomics (@compute vs 1T vs OpenMP ${CORES}T)`,
    targets: [
      { language: `AXM (@compute ${CORES}T)`, role: '1-annotation MT', kind: 'axm', src: A5_AXM_MT, threads: CORES, needsOmp: true },
      { language: 'C (1T baseline)', role: 'serial', kind: 'c', src: A2_C, threads: 1 },
      { language: 'C++20 (1T baseline)', role: 'serial', kind: 'cpp', src: A2_CPP, threads: 1 },
      { language: `C (explicit OpenMP ${CORES}T)`, role: 'hand-parallel', kind: 'c', src: A5_C_OMP, threads: CORES, needsOmp: true },
      { language: `C++20 (explicit OpenMP ${CORES}T)`, role: 'hand-parallel', kind: 'cpp', src: A5_CPP_OMP, threads: CORES, needsOmp: true },
    ],
  },
];

function csvEscape(v: string | number | boolean): string {
  const s = String(v);
  return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
}

function main(): void {
  const gccVer = hasCmd('gcc');
  const gppVer = hasCmd('g++');
  const clangVer = hasCmd('clang');
  const rustVer = hasCmd('rustc');
  const goVer = hasCmd('go', ['version']);
  const pyVer = hasCmd('python3');
  const selfHostPath = path.resolve('build/axmc_stage2');
  const hasSelfHost = fs.existsSync(selfHostPath);

  if (!gccVer) {
    throw new Error('gcc is required for fair_bench.ts');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-fair-'));
  const harness = buildRssHarness(tmpDir, 'gcc');
  const toml = DEFAULT_AXM_TOML.replace(/net\s*=\s*true/g, 'net = false');
  const results: BenchResult[] = [];

  const trackArg = process.argv.find((a) => a.startsWith('--track='))?.slice(8).toUpperCase();
  const activeWorkloads =
    trackArg === 'A'
      ? WORKLOADS.filter((w) => w.track === 'Track A')
      : trackArg === 'B'
        ? WORKLOADS.filter((w) => w.track === 'Track B')
        : WORKLOADS;

  try {
    for (const w of activeWorkloads) {
      let expectedOut: string | null = null;
      for (const t of w.targets) {
        if (t.kind === 'axm-selfhost' && !hasSelfHost) continue;
        if (t.kind === 'cpp' && !gppVer) continue;
        if (t.kind === 'rust' && !rustVer) continue;
        if (t.kind === 'go' && !goVer) continue;
        if (t.kind === 'python' && !pyVer) continue;
        process.stderr.write(`[fair_bench] ${w.track} :: ${w.id} :: ${t.language} ... `);

        const { loc, totalLines } = countLoc(t.src);
        const slug = `${w.id}_${t.language.replace(/[^a-zA-Z0-9]+/g, '_')}`;
        const warmup = t.overrideWarmup ?? DEFAULT_WARMUP;
        const runs = t.overrideRuns ?? DEFAULT_RUNS;
        let bin = '';
        let flagLabel = '';
        let compileMs = 0;

        if (t.kind === 'axm') {
          const t0 = performance.now();
          const compiled = compileAxm(t.src, toml, `${slug}.axm`, { fastMath: false });
          if (!compiled.success) {
            throw new Error(`Stage-0 AXM compile failed for ${slug}: ${JSON.stringify(compiled.diagnostics)}`);
          }
          const cFile = path.join(tmpDir, `${slug}.c`);
          bin = path.join(tmpDir, slug);
          fs.writeFileSync(cFile, compiled.c11, 'utf8');
          const flags = [...COMMON_FLAGS, ...(t.needsOmp ? ['-fopenmp'] : []), '-std=c11', cFile, '-o', bin];
          if (t.needsMath || compiled.c11.includes('#include <math.h>')) flags.push('-lm');
          execFileSync('gcc', flags);
          compileMs = performance.now() - t0;
          flagLabel = `${COMMON_FLAGS.join(' ')}${t.needsOmp ? ' -fopenmp' : ''} -std=c11`;
        } else if (t.kind === 'axm-selfhost') {
          const t0 = performance.now();
          const axmFile = path.join(tmpDir, `${slug}.axm`);
          const cFile = path.join(tmpDir, `${slug}.c`);
          bin = path.join(tmpDir, slug);
          fs.writeFileSync(axmFile, t.src, 'utf8');
          execFileSync(selfHostPath, ['build', axmFile, `--emit-c=${cFile}`, `--out=${bin}`], { stdio: ['ignore', 'pipe', 'pipe'] });
          const cCode = fs.readFileSync(cFile, 'utf8');
          const flags = [...COMMON_FLAGS, ...(t.needsOmp ? ['-fopenmp'] : []), '-std=c11', cFile, '-o', bin];
          if (t.needsMath || cCode.includes('#include <math.h>')) flags.push('-lm');
          execFileSync('gcc', flags);
          compileMs = performance.now() - t0;
          flagLabel = `${COMMON_FLAGS.join(' ')}${t.needsOmp ? ' -fopenmp' : ''} -std=c11`;
        } else if (t.kind === 'c') {
          const cFile = path.join(tmpDir, `${slug}.c`);
          bin = path.join(tmpDir, slug);
          fs.writeFileSync(cFile, t.src, 'utf8');
          const flags = [...COMMON_FLAGS, ...(t.needsOmp ? ['-fopenmp'] : []), '-std=c11', cFile, '-o', bin];
          if (t.needsMath) flags.push('-lm');
          const t0 = performance.now();
          execFileSync('gcc', flags);
          compileMs = performance.now() - t0;
          flagLabel = `${COMMON_FLAGS.join(' ')}${t.needsOmp ? ' -fopenmp' : ''} -std=c11`;
        } else if (t.kind === 'cpp') {
          const cppFile = path.join(tmpDir, `${slug}.cpp`);
          bin = path.join(tmpDir, slug);
          fs.writeFileSync(cppFile, t.src, 'utf8');
          const flags = [...COMMON_FLAGS, ...(t.needsOmp ? ['-fopenmp'] : []), '-std=c++20', cppFile, '-o', bin];
          if (t.needsMath) flags.push('-lm');
          const t0 = performance.now();
          execFileSync('g++', flags);
          compileMs = performance.now() - t0;
          flagLabel = `${COMMON_FLAGS.join(' ')}${t.needsOmp ? ' -fopenmp' : ''} -std=c++20`;
        } else if (t.kind === 'rust') {
          const rsFile = path.join(tmpDir, `${slug}.rs`);
          bin = path.join(tmpDir, slug);
          fs.writeFileSync(rsFile, t.src, 'utf8');
          const flags = ['-C', 'opt-level=3', '-C', 'target-cpu=native', '-C', 'lto=fat', '-C', 'strip=symbols'];
          const t0 = performance.now();
          execFileSync('rustc', [...flags, rsFile, '-o', bin]);
          compileMs = performance.now() - t0;
          flagLabel = flags.join(' ');
        } else if (t.kind === 'go') {
          const goFile = path.join(tmpDir, `${slug}.go`);
          bin = path.join(tmpDir, slug);
          fs.writeFileSync(goFile, t.src, 'utf8');
          const t0 = performance.now();
          execFileSync('go', ['build', '-ldflags=-s -w', '-o', bin, goFile]);
          compileMs = performance.now() - t0;
          flagLabel = 'go build -ldflags=-s -w';
        }

        const envExtra: Record<string, string> = {};
        if (t.needsOmp) {
          envExtra.OMP_NUM_THREADS = String(t.threads);
        }

        let outStr = '';
        let maxRss = 0;
        for (let i = 0; i < warmup; i++) {
          const wr = runMeasured(harness, [bin], envExtra);
          outStr = wr.stdout;
          if (wr.rssKb > maxRss) maxRss = wr.rssKb;
        }
        const samples: number[] = [];
        for (let i = 0; i < runs; i++) {
          const rr = runMeasured(harness, [bin], envExtra);
          samples.push(Number(rr.ms.toFixed(3)));
          if (rr.rssKb > maxRss) maxRss = rr.rssKb;
          outStr = rr.stdout;
        }
        if (expectedOut === null) expectedOut = outStr;
        const stats = computeStats(samples);
        const binBytes = fs.statSync(bin).size;
        const parityOk = outStr === expectedOut;
        process.stderr.write(`median=${stats.medianMs.toFixed(2)}ms parity=${parityOk ? 'PASS' : 'FAIL'}\n`);
        results.push({
          track: w.track,
          workload: w.id,
          title: w.title,
          language: t.language,
          role: t.role,
          threads: t.threads,
          flags: flagLabel,
          loc,
          totalLines,
          warmup,
          runs,
          ...stats,
          rssKb: maxRss,
          binBytes,
          compileMs: Number(compileMs.toFixed(1)),
          stdout: outStr,
          parityOk,
          rawMs: samples,
        });
      }
    }

    const outDir = path.resolve('benchmarks/results');
    fs.mkdirSync(outDir, { recursive: true });
    const jsonPath = path.join(outDir, 'latest.json');
    const csvPath = path.join(outDir, 'latest.csv');

    const mergeMode = process.argv.includes('--merge');
    let mergedResults = results;
    if (mergeMode && fs.existsSync(jsonPath)) {
      const prev = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as { results?: BenchResult[] };
      const freshIds = new Set(results.map((r) => `${r.track}::${r.workload}::${r.language}`));
      mergedResults = [...(prev.results ?? []).filter((r) => !freshIds.has(`${r.track}::${r.workload}::${r.language}`)), ...results];
    }

    const payload = {
      suite: 'AXM-LANG v9.1 Strict Two-Track Fair Benchmark Suite',
      timestamp: new Date().toISOString(),
      environment: {
        platform: `${process.platform}/${process.arch}`,
        cpu: os.cpus()[0]?.model ?? 'unknown',
        cores: CORES,
        gcc: gccVer,
        gpp: gppVer,
        clang: clangVer,
        rustc: rustVer,
        go: goVer,
        python3: pyVer,
        axmc_stage2: hasSelfHost,
      },
      policy: {
        c_cpp_axm_flags: COMMON_FLAGS.join(' '),
        math: 'strict IEEE-754 (no -ffast-math)',
        warmup: DEFAULT_WARMUP,
        runs: DEFAULT_RUNS,
      },
      all_parity_ok: mergedResults.every((r) => r.parityOk),
      results: mergedResults,
    };
    fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');

    const csvHeader = [
      'track', 'workload', 'language', 'role', 'threads', 'loc', 'total_lines',
      'warmup', 'runs', 'min_ms', 'median_ms', 'mean_ms', 'stddev_ms',
      'rss_kb', 'bin_bytes', 'compile_ms', 'parity_ok', 'flags', 'stdout',
    ];
    const csvLines = [
      csvHeader.join(','),
      ...mergedResults.map((r) =>
        [
          r.track, r.workload, r.language, r.role, r.threads, r.loc, r.totalLines,
          r.warmup, r.runs, r.minMs, r.medianMs, r.meanMs, r.stddevMs,
          r.rssKb, r.binBytes, r.compileMs, r.parityOk, r.flags, r.stdout,
        ]
          .map(csvEscape)
          .join(',')
      ),
    ];
    fs.writeFileSync(csvPath, csvLines.join('\n') + '\n', 'utf8');

    console.log(`AXM-LANG v9.1 Strict Two-Track Fair Benchmark Suite`);
    console.log(`Host: ${process.platform}/${process.arch} · ${os.cpus()[0]?.model ?? 'unknown'} · ${CORES} cores`);
    console.log(`Flags (C/C++/AXM): ${COMMON_FLAGS.join(' ')} · Math: strict IEEE-754 (no -ffast-math) · Sampling: ${DEFAULT_WARMUP} warmup + ${DEFAULT_RUNS} runs`);
    console.log(`Toolchains: gcc=${gccVer ?? 'missing'} | g++=${gppVer ?? 'missing'} | clang=${clangVer ?? 'missing'} | rustc=${rustVer ?? 'missing'} | go=${goVer ?? 'missing'} | axmc_stage2=${hasSelfHost ? 'present' : 'missing'}\n`);

    for (const track of ['Track A', 'Track B'] as Track[]) {
      const rows = mergedResults.filter((x) => x.track === track);
      if (rows.length === 0) continue;
      console.log(`## ${track === 'Track A' ? 'Track A — Strict Apples-to-Apples (Identical Algorithm, Layout, Flags & Threads)' : 'Track B — High-Level Ergonomics (Lines of Code & Automatic Optimization)'}`);
      console.log('| Workload | Language | Role | LOC | T | Min ms | Median ms | Mean ms | StdDev | RSS KB | Bin KB | Parity |');
      console.log('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|');
      for (const r of rows) {
        console.log(
          `| ${r.workload} | ${r.language} | ${r.role} | ${r.loc} | ${r.threads} | ${r.minMs.toFixed(2)} | ${r.medianMs.toFixed(2)} | ${r.meanMs.toFixed(2)} | ${r.stddevMs.toFixed(2)} | ${r.rssKb} | ${(r.binBytes / 1024).toFixed(1)} | ${r.parityOk ? 'PASS' : 'FAIL'} |`
        );
      }
      console.log('');
    }
    console.log(`Saved raw results: ${jsonPath} and ${csvPath}`);

    const bad = mergedResults.filter((r) => !r.parityOk);
    if (bad.length > 0) {
      console.error(`ERROR: ${bad.length} stdout parity mismatch(es) detected!`);
      process.exit(1);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
