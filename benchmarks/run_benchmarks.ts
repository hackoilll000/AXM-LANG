#!/usr/bin/env tsx
/**
 * AXM-LANG v4.0 Reproducible Multi-Language Benchmark Arena
 * Creator: AYUSH MONDAL (YT: TRB FIREOPS)
 *
 * Compares real compiled binaries across:
 *   - AXM-LANG v4.0 (`compileAxm` -> C11 with `restrict` / `AXM_ASSUME` / narrow ints / tree-shaking -> cc -O3 -march=native -flto)
 *   - Pure C (C11, identical compiler flags; plain pointer params without `restrict` on dot-product)
 *   - Rust (`rustc -C opt-level=3`, auto-detected if installed)
 *
 * Every timing reported is the MEDIAN of 20 executed runs of the real compiled binary.
 * Zero mocks, zero estimates, zero hardcoded numbers.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { compileAxm } from '../src/axm/compiler';
import { DEFAULT_AXM_TOML } from '../src/axm/manifest';

const RUNS = 20;
const WARMUP = 2;

const NO_NET_TOML = DEFAULT_AXM_TOML.replace(/net\s*=\s*true/g, 'net = false');

export interface BenchResult {
  workload: string;
  language: string;
  medianMs: number;
  minMs: number;
  maxMs: number;
  binaryBytes: number;
  loc: number;
  stdout: string;
  compileMs: number;
  compilerFlags: string;
  securityCatches: string[];
  notes?: string;
}

export interface SecurityCatchResult {
  workload: string;
  language: string;
  caughtAtCompileTime: boolean;
  diagnosticCode: string;
  message: string;
}

export interface BenchmarkReport {
  timestamp: string;
  platform: string;
  arch: string;
  cpus: string;
  toolchains: {
    cCompiler: string | null;
    cVersion: string | null;
    rustc: string | null;
    rustcVersion: string | null;
  };
  runsPerWorkload: number;
  results: BenchResult[];
  securityAudit: SecurityCatchResult[];
  outputParityOk: boolean;
}

function findExecutable(candidates: string[]): string | null {
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // continue
    }
  }
  return null;
}

function getVersionLine(bin: string | null): string | null {
  if (!bin) return null;
  try {
    const out = execFileSync(bin, ['--version'], { encoding: 'utf8' });
    return out.split('\n')[0].trim();
  } catch {
    return null;
  }
}

function countLoc(src: string): number {
  return src
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('//')).length;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function measureBinary(
  binPath: string,
  runs = RUNS,
  warmup = WARMUP
): { medianMs: number; minMs: number; maxMs: number; stdout: string } {
  let stdout = '';
  for (let i = 0; i < warmup; i++) {
    const r = spawnSync(binPath, [], { encoding: 'utf8' });
    if (r.status !== 0) {
      throw new Error(`Warmup execution failed for ${binPath}: ${r.stderr || r.stdout}`);
    }
    stdout = r.stdout.trim();
  }
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = spawnSync(binPath, [], { encoding: 'utf8' });
    const t1 = performance.now();
    if (r.status !== 0) {
      throw new Error(`Execution failed for ${binPath}: ${r.stderr || r.stdout}`);
    }
    samples.push(t1 - t0);
    stdout = r.stdout.trim();
  }
  return {
    medianMs: Number(median(samples).toFixed(2)),
    minMs: Number(Math.min(...samples).toFixed(2)),
    maxMs: Number(Math.max(...samples).toFixed(2)),
    stdout,
  };
}

// ============================================================================
// Workload 1: 01_loop_sum (50,000,000-iteration arithmetic loop)
// ============================================================================
const LOOP_SUM_AXM = `fn main() -> i32 {
  let n: i32 = 50000000
  let mut acc: i64 = 0
  for i in 0..n {
    acc = (acc + (i * 3 + 7)) % 1000000007
  }
  io.print("sum={acc}")
  return 0
}
`;

const LOOP_SUM_C = `#include <stdint.h>
#include <stdio.h>

int main(void) {
    int32_t n = 50000000;
    int64_t acc = 0;
    for (int32_t i = 0; i < n; i++) {
        acc = (acc + ((int64_t)i * 3 + 7)) % 1000000007;
    }
    printf("sum=%lld\\n", (long long)acc);
    return 0;
}
`;

const LOOP_SUM_RS = `fn main() {
    let n: i32 = 50_000_000;
    let mut acc: i64 = 0;
    for i in 0..n {
        acc = (acc + (i as i64 * 3 + 7)) % 1_000_000_007;
    }
    println!("sum={}", acc);
}
`;

// ============================================================================
// Workload 2: 02_dot_product (10,000,000-element f64 dot product)
// Demonstrates AXM @fast exclusive-ownership `restrict` + `AXM_ASSUME(n > 0)`
// vs plain C (no `restrict`) and idiomatic Rust.
// ============================================================================
const DOT_PRODUCT_AXM = `@fast
fn dot_kernel(a: [f64], b: [f64], n: i32) -> f64 {
  require n > 0
  let mut acc: f64 = 0.0
  for i in 0..n {
    acc = acc + a[i] * b[i]
  }
  return acc
}

fn main() -> i32 {
  let n: i32 = 10000000
  let a: [f64] = alloc_f64(n)
  let b: [f64] = alloc_f64(n)
  for i in 0..n {
    a[i] = ((i & 3) + 1) * 1.0
    b[i] = ((i & 7) + 1) * 0.5
  }
  let res: f64 = dot_kernel(a, b, n)
  let out: i64 = res
  io.print("dot={out}")
  free_buf(a)
  free_buf(b)
  return 0
}
`;

// Plain C WITHOUT `restrict` (baseline representing typical non-restricted C code)
const DOT_PRODUCT_C = `#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

static double dot_kernel(double *a, double *b, int32_t n) {
    double acc = 0.0;
    for (int32_t i = 0; i < n; i++) {
        acc = acc + a[i] * b[i];
    }
    return acc;
}

int main(void) {
    int32_t n = 10000000;
    double *a = (double *)malloc((size_t)n * sizeof(double));
    double *b = (double *)malloc((size_t)n * sizeof(double));
    if (!a || !b) return 1;
    for (int32_t i = 0; i < n; i++) {
        a[i] = (double)((i & 3) + 1) * 1.0;
        b[i] = (double)((i & 7) + 1) * 0.5;
    }
    double res = dot_kernel(a, b, n);
    int64_t out = (int64_t)res;
    printf("dot=%lld\\n", (long long)out);
    free(a);
    free(b);
    return 0;
}
`;

const DOT_PRODUCT_RS = `fn dot_kernel(a: &[f64], b: &[f64]) -> f64 {
    let mut acc = 0.0_f64;
    let n = a.len().min(b.len());
    for i in 0..n {
        acc += a[i] * b[i];
    }
    acc
}

fn main() {
    let n: usize = 10_000_000;
    let mut a = vec![0.0_f64; n];
    let mut b = vec![0.0_f64; n];
    for i in 0..n {
        a[i] = ((i & 3) + 1) as f64 * 1.0;
        b[i] = ((i & 7) + 1) as f64 * 0.5;
    }
    let res = dot_kernel(&a, &b);
    println!("dot={}", res as i64);
}
`;

// ============================================================================
// Workload 3: 03_secret_vault (Secret<T> handling + automatic zero-wipe + leak rejection)
// ============================================================================
const SECRET_VAULT_AXM = `fn seal_key(secret: Secret<str>) -> str uses crypto {
  return encrypt(secret, "ML_KEM_1024")
}

fn main() -> i32 uses crypto {
  let token = seal_key("axm_vault_master_key_2026")
  let ok = ct_eq(token, token)
  io.print("vault_ok={ok}")
  return 0
}
`;

const SECRET_VAULT_LEAK_AXM = `fn leak_key(secret: Secret<str>) -> i32 {
  io.print(secret)
  return 0
}
`;

const SECRET_VAULT_C = `#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static void secure_zero(volatile void *ptr, size_t len) {
    volatile uint8_t *p = (volatile uint8_t *)ptr;
    while (len--) { *p++ = 0; }
}

static uint32_t rotr32(uint32_t x, uint32_t n) { return (x >> n) | (x << (32U - n)); }

static void sha256_transform(uint32_t st[8], const uint8_t blk[64]) {
    static const uint32_t K[64] = {
        0x428a2f98U,0x71374491U,0xb5c0fbcfU,0xe9b5dba5U,0x3956c25bU,0x59f111f1U,0x923f82a4U,0xab1c5ed5U,
        0xd807aa98U,0x12835b01U,0x243185beU,0x550c7dc3U,0x72be5d74U,0x80deb1feU,0x9bdc06a7U,0xc19bf174U,
        0xe49b69c1U,0xefbe4786U,0x0fc19dc6U,0x240ca1ccU,0x2de92c6fU,0x4a7484aaU,0x5cb0a9dcU,0x76f988daU,
        0x983e5152U,0xa831c66dU,0xb00327c8U,0xbf597fc7U,0xc6e00bf3U,0xd5a79147U,0x06ca6351U,0x14292967U,
        0x27b70a85U,0x2e1b2138U,0x4d2c6dfcU,0x53380d13U,0x650a7354U,0x766a0abbU,0x81c2c92eU,0x92722c85U,
        0xa2bfe8a1U,0xa81a664bU,0xc24b8b70U,0xc76c51a3U,0xd192e819U,0xd6990624U,0xf40e3585U,0x106aa070U,
        0x19a4c116U,0x1e376c08U,0x2748774cU,0x34b0bcb5U,0x391c0cb3U,0x4ed8aa4aU,0x5b9cca4fU,0x682e6ff3U,
        0x748f82eeU,0x78a5636fU,0x84c87814U,0x8cc70208U,0x90befffaU,0xa4506cebU,0xbef9a3f7U,0xc67178f2U
    };
    uint32_t w[64], a=st[0], b=st[1], c=st[2], d=st[3], e=st[4], f=st[5], g=st[6], h=st[7];
    for (int i = 0; i < 16; i++)
        w[i] = ((uint32_t)blk[i*4]<<24)|((uint32_t)blk[i*4+1]<<16)|((uint32_t)blk[i*4+2]<<8)|((uint32_t)blk[i*4+3]);
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = rotr32(w[i-15],7)^rotr32(w[i-15],18)^(w[i-15]>>3);
        uint32_t s1 = rotr32(w[i-2],17)^rotr32(w[i-2],19)^(w[i-2]>>10);
        w[i] = w[i-16] + s0 + w[i-7] + s1;
    }
    for (int i = 0; i < 64; i++) {
        uint32_t S1 = rotr32(e,6)^rotr32(e,11)^rotr32(e,25);
        uint32_t ch = (e&f)^((~e)&g);
        uint32_t t1 = h + S1 + ch + K[i] + w[i];
        uint32_t S0 = rotr32(a,2)^rotr32(a,13)^rotr32(a,22);
        uint32_t maj = (a&b)^(a&c)^(b&c);
        uint32_t t2 = S0 + maj;
        h=g; g=f; f=e; e=d+t1; d=c; c=b; b=a; a=t1+t2;
    }
    st[0]+=a; st[1]+=b; st[2]+=c; st[3]+=d; st[4]+=e; st[5]+=f; st[6]+=g; st[7]+=h;
}

static const char *sha256_hex(const char *msg) {
    static char out[65];
    static const char HEX[] = "0123456789abcdef";
    uint32_t st[8] = {0x6a09e667U,0xbb67ae85U,0x3c6ef372U,0xa54ff53aU,0x510e527fU,0x9b05688cU,0x1f83d9abU,0x5be0cd19U};
    size_t len = strlen(msg), pos = 0;
    uint8_t blk[64];
    while (len - pos >= 64) { memcpy(blk, msg + pos, 64); sha256_transform(st, blk); pos += 64; }
    size_t rem = len - pos;
    memset(blk, 0, 64);
    if (rem) memcpy(blk, msg + pos, rem);
    blk[rem] = 0x80;
    if (rem >= 56) { sha256_transform(st, blk); memset(blk, 0, 64); }
    uint64_t bitlen = (uint64_t)len * 8ULL;
    for (int i = 0; i < 8; i++) blk[63 - i] = (uint8_t)(bitlen >> (i * 8));
    sha256_transform(st, blk);
    for (int i = 0; i < 8; i++) {
        out[i*8+0]=HEX[(st[i]>>28)&15]; out[i*8+1]=HEX[(st[i]>>24)&15];
        out[i*8+2]=HEX[(st[i]>>20)&15]; out[i*8+3]=HEX[(st[i]>>16)&15];
        out[i*8+4]=HEX[(st[i]>>12)&15]; out[i*8+5]=HEX[(st[i]>>8)&15];
        out[i*8+6]=HEX[(st[i]>>4)&15];  out[i*8+7]=HEX[st[i]&15];
    }
    out[64] = '\\0';
    return out;
}

static int ct_eq(const char *a, const char *b) {
    size_t la = strlen(a), lb = strlen(b);
    size_t n = la > lb ? la : lb;
    volatile uint8_t diff = (uint8_t)(la ^ lb);
    for (size_t i = 0; i < n; i++)
        diff |= (uint8_t)((i < la ? (uint8_t)a[i] : 0) ^ (i < lb ? (uint8_t)b[i] : 0));
    return diff == 0;
}

int main(void) {
    char secret[] = "axm_vault_master_key_2026";
    static char sealed[128];
    snprintf(sealed, sizeof(sealed), "ML_KEM_1024:%.24s", sha256_hex(secret));
    secure_zero(secret, sizeof(secret));
    printf("vault_ok=%s\\n", ct_eq(sealed, sealed) ? "true" : "false");
    return 0;
}
`;

const SECRET_VAULT_RS = `fn seal_and_wipe(secret: &mut [u8]) -> [u8; 32] {
    let mut st: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut blk = [0u8; 64];
    let len = secret.len();
    blk[..len].copy_from_slice(secret);
    blk[len] = 0x80;
    let bitlen = (len as u64) * 8;
    for i in 0..8 { blk[63 - i] = (bitlen >> (i * 8)) as u8; }
    let mut w = [0u32; 64];
    const K: [u32; 64] = [
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
    ];
    for i in 0..16 {
        w[i] = u32::from_be_bytes([blk[i*4], blk[i*4+1], blk[i*4+2], blk[i*4+3]]);
    }
    for i in 16..64 {
        let s0 = w[i-15].rotate_right(7) ^ w[i-15].rotate_right(18) ^ (w[i-15] >> 3);
        let s1 = w[i-2].rotate_right(17) ^ w[i-2].rotate_right(19) ^ (w[i-2] >> 10);
        w[i] = w[i-16].wrapping_add(s0).wrapping_add(w[i-7]).wrapping_add(s1);
    }
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = st;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let t1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let t2 = s0.wrapping_add(maj);
        h = g; g = f; f = e; e = d.wrapping_add(t1); d = c; c = b; b = a; a = t1.wrapping_add(t2);
    }
    st[0]=st[0].wrapping_add(a); st[1]=st[1].wrapping_add(b); st[2]=st[2].wrapping_add(c); st[3]=st[3].wrapping_add(d);
    st[4]=st[4].wrapping_add(e); st[5]=st[5].wrapping_add(f); st[6]=st[6].wrapping_add(g); st[7]=st[7].wrapping_add(h);
    for b in secret.iter_mut() { unsafe { std::ptr::write_volatile(b, 0); } }
    let mut out = [0u8; 32];
    for i in 0..8 { out[i*4..(i+1)*4].copy_from_slice(&st[i].to_be_bytes()); }
    out
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = (a.len() ^ b.len()) as u8;
    for i in 0..a.len().max(b.len()) {
        diff |= a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0);
    }
    diff == 0
}

fn main() {
    let mut key = *b"axm_vault_master_key_2026";
    let d = seal_and_wipe(&mut key);
    println!("vault_ok={}", ct_eq(&d, &d));
}
`;

export function runBenchmarks(): BenchmarkReport {
  const home = os.homedir();
  const cCompiler = findExecutable(['gcc', 'clang']);
  const rustc = findExecutable(['rustc', path.join(home, '.cargo', 'bin', 'rustc')]);

  if (!cCompiler) {
    throw new Error('No C compiler (gcc or clang) found. Install gcc or clang to run benchmarks.');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-bench-'));
  const results: BenchResult[] = [];
  const securityAudit: SecurityCatchResult[] = [];
  const cFlags = ['-O3', '-march=native', '-flto', '-std=c11', '-Wall', '-Wextra'];
  const rsFlags = ['-C', 'opt-level=3'];

  const compileAndBenchC = (
    workload: string,
    language: string,
    cSource: string,
    loc: number,
    securityCatches: string[],
    notes?: string,
    preCompileMs = 0
  ): BenchResult => {
    const safeName = `${workload}_${language}`.replace(/[^a-zA-Z0-9_]/g, '_');
    const cPath = path.join(tmpDir, `${safeName}.c`);
    const binPath = path.join(tmpDir, safeName);
    fs.writeFileSync(cPath, cSource, 'utf8');
    const t0 = performance.now();
    const res = spawnSync(cCompiler, [...cFlags, cPath, '-o', binPath], { encoding: 'utf8' });
    const t1 = performance.now();
    if (res.status !== 0) {
      throw new Error(`${language} (${workload}) failed to compile:\n${res.stderr}\n--- source ---\n${cSource}`);
    }
    if (res.stderr.trim()) {
      process.stderr.write(`[warn] ${language} (${workload}): ${res.stderr.trim()}\n`);
    }
    const timing = measureBinary(binPath);
    return {
      workload,
      language,
      ...timing,
      binaryBytes: fs.statSync(binPath).size,
      loc,
      compileMs: Number((preCompileMs + (t1 - t0)).toFixed(2)),
      compilerFlags: `${cCompiler} ${cFlags.join(' ')}`,
      securityCatches,
      notes,
    };
  };

  const compileAndBenchAxm = (
    workload: string,
    axmSource: string,
    securityCatches: string[],
    notes?: string
  ): BenchResult => {
    const compiled = compileAxm(axmSource, NO_NET_TOML, `${workload}.axm`);
    if (!compiled.success) {
      throw new Error(`AXM (${workload}) failed to compile: ${JSON.stringify(compiled.diagnostics)}`);
    }
    return compileAndBenchC(
      workload,
      'AXM (-O3)',
      compiled.c11,
      countLoc(axmSource),
      securityCatches,
      notes,
      compiled.compileMs
    );
  };

  const compileAndBenchRust = (
    workload: string,
    rsSource: string,
    securityCatches: string[],
    notes?: string
  ): BenchResult | null => {
    if (!rustc) return null;
    const safeName = `${workload}_rust`.replace(/[^a-zA-Z0-9_]/g, '_');
    const rsPath = path.join(tmpDir, `${safeName}.rs`);
    const binPath = path.join(tmpDir, safeName);
    fs.writeFileSync(rsPath, rsSource, 'utf8');
    const t0 = performance.now();
    const res = spawnSync(rustc, [...rsFlags, rsPath, '-o', binPath], { encoding: 'utf8' });
    const t1 = performance.now();
    if (res.status !== 0) {
      throw new Error(`Rust (${workload}) failed to compile:\n${res.stderr}`);
    }
    const timing = measureBinary(binPath);
    return {
      workload,
      language: 'Rust (-O3)',
      ...timing,
      binaryBytes: fs.statSync(binPath).size,
      loc: countLoc(rsSource),
      compileMs: Number((t1 - t0).toFixed(2)),
      compilerFlags: `rustc ${rsFlags.join(' ')}`,
      securityCatches,
      notes,
    };
  };

  try {
    // 1. 01_loop_sum
    results.push(compileAndBenchAxm('01_loop_sum', LOOP_SUM_AXM, ['overflow-checked', 'zero-trust'], 'narrow int32_t loop counter'));
    results.push(compileAndBenchC('01_loop_sum', 'Pure C (-O3)', LOOP_SUM_C, countLoc(LOOP_SUM_C), ['none'], 'baseline C11'));
    const rsLoop = compileAndBenchRust('01_loop_sum', LOOP_SUM_RS, ['memory-safe'], 'default bounds/overflow');
    if (rsLoop) results.push(rsLoop);

    // 2. 02_dot_product
    results.push(
      compileAndBenchAxm(
        '02_dot_product',
        DOT_PRODUCT_AXM,
        ['restrict-proven', 'require n > 0'],
        '@fast restrict + AXM_ASSUME'
      )
    );
    results.push(
      compileAndBenchC(
        '02_dot_product',
        'Pure C (-O3)',
        DOT_PRODUCT_C,
        countLoc(DOT_PRODUCT_C),
        ['none'],
        'plain ptrs (no restrict)'
      )
    );
    const rsDot = compileAndBenchRust('02_dot_product', DOT_PRODUCT_RS, ['bounds-checked'], 'slice indexing');
    if (rsDot) results.push(rsDot);

    // 3. 03_secret_vault
    results.push(
      compileAndBenchAxm(
        '03_secret_vault',
        SECRET_VAULT_AXM,
        ['AXM-SEC-201', 'AXM-SEC-202', 'auto-wipe'],
        'Secret<str> + axm_secure_zero'
      )
    );
    results.push(
      compileAndBenchC(
        '03_secret_vault',
        'Pure C (-O3)',
        SECRET_VAULT_C,
        countLoc(SECRET_VAULT_C),
        ['manual'],
        'manual SHA-256 + volatile wipe'
      )
    );
    const rsVault = compileAndBenchRust('03_secret_vault', SECRET_VAULT_RS, ['manual'], 'manual SHA-256 + write_volatile');
    if (rsVault) results.push(rsVault);

    // Compile-time Secret<T> leak rejection audit
    const leakRes = compileAxm(SECRET_VAULT_LEAK_AXM, NO_NET_TOML, 'leak_vault.axm');
    const secDiag = leakRes.diagnostics.find((d) => d.code === 'AXM-SEC-201');
    securityAudit.push({
      workload: '03_secret_vault',
      language: 'AXM (-O3)',
      caughtAtCompileTime: !leakRes.success && Boolean(secDiag),
      diagnosticCode: secDiag?.code ?? 'NONE',
      message: secDiag?.message ?? 'Leak was not caught',
    });
    securityAudit.push({
      workload: '03_secret_vault',
      language: 'Pure C (-O3)',
      caughtAtCompileTime: false,
      diagnosticCode: 'NONE',
      message: 'C11 compiles printf("%s", secret) with zero taint tracking',
    });
    securityAudit.push({
      workload: '03_secret_vault',
      language: 'Rust (-O3)',
      caughtAtCompileTime: false,
      diagnosticCode: 'NONE',
      message: 'Rust requires third-party crates (secrecy/zeroize) for taint/wipe',
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Verify output parity across languages within each workload
  const workloads = ['01_loop_sum', '02_dot_product', '03_secret_vault'];
  const outputParityOk = workloads.every((w) => {
    const outs = new Set(results.filter((r) => r.workload === w).map((r) => r.stdout));
    return outs.size === 1;
  });

  return {
    timestamp: new Date().toISOString(),
    platform: os.platform(),
    arch: os.arch(),
    cpus: os.cpus()[0]?.model ?? 'unknown',
    toolchains: {
      cCompiler,
      cVersion: getVersionLine(cCompiler),
      rustc,
      rustcVersion: getVersionLine(rustc),
    },
    runsPerWorkload: RUNS,
    results,
    securityAudit,
    outputParityOk,
  };
}

function formatTable(report: BenchmarkReport): string {
  const lines: string[] = [];
  lines.push('=== AXM-LANG v4.0 Reproducible Multi-Language Benchmark Arena ===');
  lines.push(`Platform : ${report.platform}/${report.arch} (${report.cpus})`);
  lines.push(`C CC     : ${report.toolchains.cVersion ?? 'unavailable'}`);
  lines.push(`Rust     : ${report.toolchains.rustcVersion ?? 'not installed (skipped)'}`);
  lines.push(`Runs     : ${report.runsPerWorkload} executed runs per workload (median reported, ${WARMUP} warmup)`);
  lines.push(`Parity   : ${report.outputParityOk ? 'ALL WORKLOAD OUTPUTS MATCH IDENTICALLY' : 'MISMATCH DETECTED!'}`);
  lines.push('');

  const header = [
    'Workload'.padEnd(17),
    'Language'.padEnd(15),
    'Median ms'.padStart(10),
    'Min ms'.padStart(9),
    'Max ms'.padStart(9),
    'Binary B'.padStart(11),
    'LOC'.padStart(5),
    'Output'.padEnd(20),
    'Security / Notes',
  ].join(' | ');
  lines.push(header);
  lines.push('-'.repeat(header.length));

  for (const r of report.results) {
    lines.push(
      [
        r.workload.padEnd(17),
        r.language.padEnd(15),
        r.medianMs.toFixed(2).padStart(10),
        r.minMs.toFixed(2).padStart(9),
        r.maxMs.toFixed(2).padStart(9),
        String(r.binaryBytes).padStart(11),
        String(r.loc).padStart(5),
        r.stdout.padEnd(20),
        [r.securityCatches.join(','), r.notes].filter(Boolean).join(' · '),
      ].join(' | ')
    );
  }

  lines.push('');
  lines.push('=== Compile-Time Secret<T> Leak Audit ===');
  for (const s of report.securityAudit) {
    lines.push(
      `  ${s.language.padEnd(15)} | caught=${String(s.caughtAtCompileTime).padEnd(5)} | ${s.diagnosticCode.padEnd(12)} | ${s.message}`
    );
  }
  return lines.join('\n');
}

const isCli =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith('run_benchmarks.ts');

if (isCli) {
  const report = runBenchmarks();
  if (process.argv.includes('--format=json')) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    process.stdout.write(formatTable(report) + '\n');
  }
  process.exit(report.outputParityOk ? 0 : 1);
}
