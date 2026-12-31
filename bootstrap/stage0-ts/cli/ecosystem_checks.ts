/**
 * AXM-LANG v4.1 Node-side Ecosystem Verification Suite
 * Runs inside `npm run axm -- test` (kept separate from `src/axm/tests.ts` so the browser Workbench stays Node-free).
 *
 * Verifies:
 *   - All 5 `std/*.axm` modules compile under `gcc -O3 -std=c11 -Wall -Wextra` with 0 warnings
 *   - All 20 `examples/cookbook/*.axm` files (19 positive native runs + 1 negative AXM-SEC-201 check)
 *   - Doc/Spec drift-guard (`llms.txt`, `docs/AXM_LLM_SPEC.md`, `docs/axm_grammar.ebnf`, `AGENTS.md`, `docs/AXM_SKILL.md`)
 *   - CLI UX checks (`axm check --json`, `axm fmt --check`, `axm new`, `axm run --native`)
 */

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { compileAxm } from '../axm/compiler';
import { formatCheckJson } from '../axm/diagnostics';
import { DEFAULT_AXM_TOML } from '../axm/manifest';
import type { TestCaseResult } from '../axm/tests';

function detectCC(): string | null {
  for (const cc of ['gcc', 'clang']) {
    try {
      execFileSync(cc, ['--version'], { stdio: 'ignore' });
      return cc;
    } catch {
      // continue
    }
  }
  return null;
}

function makeReader(sourceResolved: string): (candidate: string) => string | null {
  const sourceDir = path.dirname(sourceResolved);
  return (candidate: string) => {
    const tries = path.isAbsolute(candidate)
      ? [candidate]
      : [
          path.resolve(sourceDir, candidate),
          path.resolve(candidate),
          path.resolve('std', candidate),
          path.resolve('std', path.basename(candidate)),
        ];
    for (const p of tries) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        return fs.readFileSync(p, 'utf8');
      }
    }
    return null;
  };
}

function makeExists(sourceResolved: string): (candidate: string) => boolean {
  const r = makeReader(sourceResolved);
  return (c: string) => r(c) !== null;
}

const COOKBOOK_CASES: Array<{ file: string; expectStdout?: string; expectErrorCode?: string }> = [
  { file: '01_hello_world.axm', expectStdout: 'Hello, AXM! v=41' },
  { file: '02_vars_and_narrow_ints.axm', expectStdout: 'wrapped=44 total=42' },
  { file: '03_functions_and_recursion.axm', expectStdout: 'fib10=55' },
  { file: '04_conditionals_and_loops.axm', expectStdout: 'even_sum=30 steps=3' },
  { file: '05_fast_dot_product.axm', expectStdout: 'dot=300' },
  { file: '06_require_and_bounds_proofs.axm', expectStdout: 'avg=25' },
  { file: '07_secret_hash_and_wipe.axm', expectStdout: 'verified=true' },
  { file: '08_secret_leak_rejected.axm', expectErrorCode: 'AXM-SEC-201' },
  { file: '09_math_and_anim_lerp.axm', expectStdout: 'sq=36 mid=25 sm=50 dp=10' },
  { file: '10_buf_heap_lifecycle.axm', expectStdout: 'sum=150' },
  { file: '11_stats_mean_variance.axm', expectStdout: 'mean=30 var=200' },
  { file: '12_vec_transform.axm', expectStdout: 'scaled=14' },
  { file: '13_checksum_hasher.axm', expectStdout: 'sha_len=64 eq=true' },
  { file: '14_linear_search.axm', expectStdout: 'idx=2' },
  { file: '15_insertion_sort.axm', expectStdout: 'min=3 max=42' },
  { file: '16_clamp_normalize.axm', expectStdout: 'norm_permille=1000' },
  { file: '17_safe_key_derivation.axm', expectStdout: 'derived_ok=true' },
  { file: '18_compound_interest.axm', expectStdout: 'balance_cents=133100' },
  { file: '19_prime_sieve.axm', expectStdout: 'primes_100=25' },
  { file: '20_bench_template.axm', expectStdout: 'mix=150055000' },
];

export function runEcosystemChecks(): Omit<TestCaseResult, 'id'>[] {
  const results: Omit<TestCaseResult, 'id'>[] = [];
  const cc = detectCC();
  const root = process.cwd();
  const cookbookDir = path.join(root, 'examples', 'cookbook');

  // Only run repo-dependent ecosystem checks when executed from the AXM repo root
  if (!fs.existsSync(path.join(root, 'llms.txt')) || !fs.existsSync(cookbookDir)) {
    return results;
  }

  const runCase = (category: string, name: string, fn: () => string | void) => {
    const t0 = performance.now();
    try {
      const detail = fn();
      const t1 = performance.now();
      results.push({
        category,
        name,
        passed: true,
        durationMs: Math.max(0.01, Number((t1 - t0).toFixed(2))),
        detail: typeof detail === 'string' ? detail : undefined,
      });
    } catch (err) {
      const t1 = performance.now();
      results.push({
        category,
        name,
        passed: false,
        durationMs: Math.max(0.01, Number((t1 - t0).toFixed(2))),
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(msg);
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-eco-'));
  const toml = DEFAULT_AXM_TOML.replace(/net\s*=\s*true/g, 'net = false');

  const compileC11Clean = (name: string, cCode: string): string => {
    if (!cc) throw new Error('No C compiler found to verify C11 output.');
    const safe = name.replace(/[^a-zA-Z0-9_]/g, '_');
    const cPath = path.join(tmpDir, `${safe}.c`);
    const binPath = path.join(tmpDir, safe);
    fs.writeFileSync(cPath, cCode, 'utf8');
    const flags = ['-O3', '-std=c11', '-Wall', '-Wextra', cPath, '-o', binPath];
    if (cCode.includes('#include <math.h>')) flags.push('-lm');
    const res = spawnSync(cc, flags, { encoding: 'utf8' });
    if (res.status !== 0) {
      throw new Error(`${cc} compile failed:\n${res.stderr}\n${cCode}`);
    }
    if (res.stderr.trim()) {
      throw new Error(`${cc} emitted warnings under -Wall -Wextra:\n${res.stderr.trim()}`);
    }
    return binPath;
  };

  try {
    // 1. Standard Library C11 -O3 -Wall -Wextra checks
    for (const mod of ['core.axm', 'math.axm', 'str.axm', 'anim.axm', 'buf.axm']) {
      runCase('v4.1 Stdlib', `std/${mod} parses, checks, and compiles warning-free C11`, () => {
        const modPath = path.join(root, 'std', mod);
        assert(fs.existsSync(modPath), `missing std/${mod}`);
        const src = fs.readFileSync(modPath, 'utf8');
        const out = compileAxm(src, toml, `std/${mod}`, {
          fileExists: makeExists(modPath),
          readFile: makeReader(modPath),
        });
        assert(out.success, `compile failed: ${JSON.stringify(out.diagnostics)}`);
        compileC11Clean(`std_${mod}`, out.c11);
      });
    }

    // 2. All 20 Cookbook files
    for (const tc of COOKBOOK_CASES) {
      runCase('v4.1 Cookbook', tc.file, () => {
        const full = path.join(cookbookDir, tc.file);
        assert(fs.existsSync(full), `missing examples/cookbook/${tc.file}`);
        const src = fs.readFileSync(full, 'utf8');
        const out = compileAxm(src, toml, `examples/cookbook/${tc.file}`, {
          fileExists: makeExists(full),
          readFile: makeReader(full),
        });
        if (tc.expectErrorCode) {
          assert(!out.success, `expected failure with ${tc.expectErrorCode}`);
          assert(
            out.diagnostics.some((d) => d.code === tc.expectErrorCode),
            `expected diagnostic ${tc.expectErrorCode}, got ${out.diagnostics.map((d) => d.code).join(',')}`
          );
          return `caught ${tc.expectErrorCode}`;
        }
        assert(out.success, `unexpected compile failure: ${JSON.stringify(out.diagnostics)}`);
        const bin = compileC11Clean(`cb_${tc.file}`, out.c11);
        const runRes = spawnSync(bin, [], { encoding: 'utf8' });
        assert(runRes.status === 0, `binary exited ${runRes.status}: ${runRes.stderr}`);
        const stdout = runRes.stdout.trim();
        assert(stdout === tc.expectStdout, `expected "${tc.expectStdout}", got "${stdout}"`);
        return stdout;
      });
    }

    // 3. Drift-guard for AI docs, grammar, and cookbook index
    runCase('v4.1 Drift-Guard', 'llms.txt, AXM_LLM_SPEC.md, axm_grammar.ebnf, AGENTS.md, AXM_SKILL.md exist and align', () => {
      const llms = fs.readFileSync(path.join(root, 'llms.txt'), 'utf8');
      const spec = fs.readFileSync(path.join(root, 'docs', 'AXM_LLM_SPEC.md'), 'utf8');
      const ebnf = fs.readFileSync(path.join(root, 'docs', 'axm_grammar.ebnf'), 'utf8');
      const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
      const skill = fs.readFileSync(path.join(root, 'docs', 'AXM_SKILL.md'), 'utf8');

      assert(llms.includes('docs/AXM_LLM_SPEC.md') && llms.includes('docs/axm_grammar.ebnf'), 'llms.txt missing core links');
      assert(agents.includes('llms.txt') && agents.includes('docs/AXM_LLM_SPEC.md'), 'AGENTS.md missing single-source-of-truth links');
      assert(skill.includes('llms.txt') && skill.includes('docs/AXM_LLM_SPEC.md'), 'AXM_SKILL.md missing single-source-of-truth links');
      assert(spec.includes('Supported vs. Not Yet Supported'), 'AXM_LLM_SPEC.md missing compatibility matrix');
      assert(spec.includes('Top 15 Common AI Mistakes'), 'AXM_LLM_SPEC.md missing Top 15 mistakes table');
      assert(spec.length < 14000, `AXM_LLM_SPEC.md exceeded ~3.5k token budget (${spec.length} chars)`);
      assert(llms.length < 2200, `llms.txt exceeded ~500 token budget (${llms.length} chars)`);
      assert(ebnf.includes('fn_decl') && ebnf.includes('contract_stmt') && ebnf.includes('match_expr'), 'EBNF grammar incomplete');

      const files = fs.readdirSync(cookbookDir).filter((f) => f.endsWith('.axm')).sort();
      assert(files.length === 20, `expected 20 cookbook .axm files, found ${files.length}`);
    });

    // 4. Deterministic `axm check --json` schema + suggested_fix
    runCase('v4.1 AI-DX', 'axm check --json emits exact schema with hint and suggested_fix', () => {
      const bad = compileAxm('fn f(secret: Secret<str>) -> i32 {\n  io.print(secret)\n  return 0\n}', toml, 'bad.axm');
      const parsed = JSON.parse(formatCheckJson('bad.axm', bad.success, bad.diagnostics));
      assert(parsed.ok === false && parsed.file === 'bad.axm', 'expected ok:false and file');
      assert(Array.isArray(parsed.diagnostics) && parsed.diagnostics.length >= 1, 'expected diagnostics array');
      const d = parsed.diagnostics.find((x: { code: string }) => x.code === 'AXM-SEC-201');
      assert(Boolean(d && d.line === 2 && d.column >= 1 && d.hint && d.suggested_fix?.with === 'redact(secret)'), `unexpected schema: ${JSON.stringify(d)}`);
    });

    // 5. CLI `new` scaffolding + `fmt --check`
    runCase('v4.1 CLI', 'axm new scaffolds runnable project and axm fmt --check validates formatting', () => {
      const projDir = path.join(tmpDir, 'demo_proj');
      const tsxBin = path.resolve(root, 'node_modules', '.bin', 'tsx');
      const cliPath = path.resolve(root, 'bootstrap', 'stage0-ts', 'cli', 'axm.ts');
      const newRes = spawnSync(tsxBin, [cliPath, 'new', projDir], { encoding: 'utf8' });
      assert(newRes.status === 0, `axm new failed: ${newRes.stderr}`);
      assert(fs.existsSync(path.join(projDir, 'main.axm')), 'missing main.axm');
      assert(fs.existsSync(path.join(projDir, 'axm.toml')), 'missing axm.toml');
      assert(fs.existsSync(path.join(projDir, 'README.md')), 'missing README.md');

      const runRes = spawnSync(tsxBin, [cliPath, 'run', path.join(projDir, 'main.axm'), '--native'], { encoding: 'utf8' });
      assert(runRes.status === 0, `axm run --native failed: ${runRes.stderr}`);
      assert(runRes.stdout.includes('Hello from demo_proj! sum(1..10)=55'), `unexpected stdout: ${runRes.stdout}`);

      const checkRes = spawnSync(tsxBin, [cliPath, 'check', path.join(projDir, 'main.axm'), '--json'], { encoding: 'utf8' });
      assert(checkRes.status === 0, `axm check --json failed: ${checkRes.stderr}`);
      const jsonOut = JSON.parse(checkRes.stdout);
      assert(jsonOut.ok === true && Array.isArray(jsonOut.diagnostics), 'invalid check --json output');

      const messy = path.join(tmpDir, 'messy.axm');
      fs.writeFileSync(messy, 'fn demo(){\nlet x=1+2\n}\n', 'utf8');
      const fmtFail = spawnSync(tsxBin, [cliPath, 'fmt', messy, '--check'], { encoding: 'utf8' });
      assert(fmtFail.status === 1, `expected fmt --check exit 1 on messy file, got ${fmtFail.status}`);
      const fmtWrite = spawnSync(tsxBin, [cliPath, 'fmt', messy, '--write'], { encoding: 'utf8' });
      assert(fmtWrite.status === 0, `fmt --write failed: ${fmtWrite.stderr}`);
      const fmtOk = spawnSync(tsxBin, [cliPath, 'fmt', messy, '--check'], { encoding: 'utf8' });
      assert(fmtOk.status === 0, `expected fmt --check exit 0 after write, got ${fmtOk.status}`);
    });

    // 6. v5.0 New Standard Library C11 -O3 -Wall -Wextra compilation checks
    const fsNetToml = toml
      .replace(/fs\.read\s*=\s*\[[^\]]*\]/g, 'fs.read = ["*"]')
      .replace(/fs\.write\s*=\s*\[[^\]]*\]/g, 'fs.write = ["*"]')
      .replace(/net\s*=\s*false/g, 'net = true');
    for (const mod of ['arena.axm', 'vec.axm', 'map.axm', 'json.axm']) {
      runCase('v5.0 Stdlib', `std/${mod} compiles warning-free C11`, () => {
        const modPath = path.join(root, 'std', mod);
        const src = fs.readFileSync(modPath, 'utf8');
        const out = compileAxm(src, toml, `std/${mod}`, {
          fileExists: makeExists(modPath),
          readFile: makeReader(modPath),
        });
        assert(out.success, `compile failed: ${JSON.stringify(out.diagnostics)}`);
        compileC11Clean(`std5_${mod}`, out.c11);
      });
    }
    for (const mod of ['fs.axm', 'net.axm']) {
      runCase('v5.0 Stdlib', `std/${mod} compiles warning-free C11 with explicit capability manifest`, () => {
        const modPath = path.join(root, 'std', mod);
        const src = fs.readFileSync(modPath, 'utf8');
        const out = compileAxm(src, fsNetToml, `std/${mod}`, {
          fileExists: makeExists(modPath),
          readFile: makeReader(modPath),
        });
        assert(out.success, `compile failed: ${JSON.stringify(out.diagnostics)}`);
        compileC11Clean(`std5_${mod}`, out.c11);
      });
    }

    // 7. v5.0 Native Execution Checks (Arena, Vec, Map, JSON, Result, Generics, @parallel, FS round-trip)
    const runNativeProg = (name: string, src: string, manifest: string, expectStdout: string, withOmp = false) => {
      runCase('v5.0 Native', name, () => {
        const out = compileAxm(src, manifest, `${name}.axm`);
        assert(out.success, `compile failed: ${JSON.stringify(out.diagnostics)}`);
        if (!cc) throw new Error('No C compiler found');
        const safe = name.replace(/[^a-zA-Z0-9_]/g, '_');
        const cPath = path.join(tmpDir, `${safe}.c`);
        const binPath = path.join(tmpDir, safe);
        fs.writeFileSync(cPath, out.c11, 'utf8');
        const flags = ['-O3', '-std=c11', '-Wall', '-Wextra', cPath, '-o', binPath];
        if (withOmp) flags.push('-fopenmp');
        if (out.c11.includes('#include <math.h>')) flags.push('-lm');
        const cRes = spawnSync(cc, flags, { encoding: 'utf8' });
        assert(cRes.status === 0, `${cc} failed:\n${cRes.stderr}\n${out.c11}`);
        assert(!cRes.stderr.trim(), `${cc} warnings:\n${cRes.stderr.trim()}`);
        const rRes = spawnSync(binPath, [], { encoding: 'utf8' });
        assert(rRes.status === 0, `run exited ${rRes.status}: ${rRes.stderr}`);
        assert(rRes.stdout.trim() === expectStdout, `expected "${expectStdout}", got "${rRes.stdout.trim()}"`);
        return rRes.stdout.trim();
      });
    };

    runNativeProg(
      'arena_bump_reset_reuse',
      `pub fn main() -> i32 {
  let a: Arena = arena_new(4096)
  let x: [f64] = arena_alloc_f64(a, 4)
  x[0] = 10.0
  x[3] = 32.0
  let used1: i64 = arena_used(a)
  arena_reset(a)
  let used2: i64 = arena_used(a)
  let y: [i64] = arena_alloc_i64(a, 2)
  y[0] = 7
  let xsum: f64 = x[0] + x[3]
  let y0: i64 = y[0]
  io.print("sum={xsum} u1={used1} u2={used2} y={y0}")
  arena_free(a)
  return 0
}`,
      toml,
      'sum=42 u1=32 u2=0 y=7'
    );

    runNativeProg(
      'stack_array_and_inline_struct',
      `struct Vec2 { x: i64, y: i64 }
pub fn main() -> i32 {
  let arr: [i32; 4] = [3, 4, 5, 6]
  let p = Vec2 { x: arr[0], y: arr[3] }
  let mid: i32 = arr[1] + arr[2]
  let px: i64 = p.x
  let py: i64 = p.y
  io.print("px={px} py={py} sum={mid}")
  return 0
}`,
      toml,
      'px=3 py=6 sum=9'
    );

    runNativeProg(
      'parallel_omp_reduction',
      `pub fn main() -> i32 {
  let mut sum: i64 = 0
  let mut hi: i64 = 0
  @parallel for i in 1..=1000 {
    sum = sum + i
    hi = max(hi, i)
  }
  io.print("sum={sum} hi={hi}")
  return 0
}`,
      toml,
      'sum=500500 hi=1000',
      true
    );

    runNativeProg(
      'vec_i64_f64_str_lifecycle',
      `pub fn main() -> i32 {
  let vi: VecI64 = vec_i64_with_capacity(8)
  for i in 0..20 { vec_i64_push(vi, i * 2) }
  let popped: i64 = vec_i64_pop(vi)
  let vlen: i64 = vec_i64_len(vi)
  let vf: VecF64 = vec_f64_new()
  vec_f64_push(vf, 1.5)
  vec_f64_push(vf, 2.5)
  let fsum: f64 = vec_f64_get(vf, 0) + vec_f64_get(vf, 1)
  let vs: VecStr = vec_str_new()
  vec_str_push(vs, "axm")
  vec_str_push(vs, "v5")
  let s1: str = vec_str_get(vs, 1)
  io.print("len={vlen} pop={popped} f={fsum} s={s1}")
  vec_i64_free(vi)
  vec_f64_free(vf)
  vec_str_free(vs)
  return 0
}`,
      toml,
      'len=19 pop=38 f=4 s=v5'
    );

    runNativeProg(
      'hashmap_str_and_i64_resize',
      `pub fn main() -> i32 {
  let ms: HashMapStrI64 = map_str_i64_new()
  map_str_i64_set(ms, "alpha", 10)
  map_str_i64_set(ms, "beta", 32)
  let mi: HashMapI64 = map_i64_new()
  for i in 0..64 { map_i64_set(mi, i, i * 3) }
  let ssum: i64 = map_str_i64_get(ms, "alpha") + map_str_i64_get(ms, "beta")
  let has_b: bool = map_str_i64_has(ms, "beta")
  let val40: i64 = map_i64_get(mi, 40)
  let mlen: i64 = map_i64_len(mi)
  io.print("s={ssum} has={has_b} i40={val40} mlen={mlen}")
  map_str_i64_free(ms)
  map_i64_free(mi)
  return 0
}`,
      toml,
      's=42 has=true i40=120 mlen=64'
    );

    runNativeProg(
      'generics_result_json_native',
      `fn clamp_val<T>(x: T, lo: T, hi: T) -> T {
  if x < lo { return lo }
  if x > hi { return hi }
  return x
}
pub fn main() -> i32 {
  let a = clamp_val(15, 0, 10)
  let b = clamp_val(2.5, 0.0, 1.0)
  let okr: ResultI64 = result_ok_i64(42)
  let errr: ResultI64 = result_err_i64("fail")
  let r1: i64 = result_unwrap_i64(okr, 0)
  let r2: i64 = result_unwrap_i64(errr, 9)
  let js: str = "{\\"name\\":\\"axm\\",\\"ver\\":5}"
  let jname: str = json_get_str(js, "name")
  let jver: i64 = json_get_i64(js, "ver")
  io.print("a={a} b={b} r1={r1} r2={r2} name={jname} ver={jver}")
  return 0
}`,
      toml,
      'a=10 b=1 r1=42 r2=9 name=axm ver=5'
    );

    const tempIoFile = path.join(tmpDir, 'io_test.txt').replace(/\\/g, '/');
    runNativeProg(
      'fs_write_exists_size_read_roundtrip',
      `pub fn main() -> i32 uses fs.read, fs.write {
  let ok: bool = fs.write_file("${tempIoFile}", "AXM-V5-OK")
  let ex: bool = fs.exists("${tempIoFile}")
  let sz: i64 = fs.file_size("${tempIoFile}")
  let body: str = fs.read_file("${tempIoFile}")
  io.print("ok={ok} ex={ex} sz={sz} body={body}")
  return 0
}`,
      fsNetToml,
      'ok=true ex=true sz=9 body=AXM-V5-OK'
    );
    // 7. v6.0 APEX Native Execution & CLI Verification
    runNativeProg(
      'v6_loop_fusion_native',
      `@fast
fn fused_sum(tmp: [i64], n: i32) -> i64 {
  require n > 0
  let mut s: i64 = 0
  for i in 0..n {
    tmp[i] = i * 3
  }
  for i in 0..n {
    s = s + tmp[i]
  }
  return s
}
pub fn main() -> i32 {
  let arr: [i64; 10] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  let res: i64 = fused_sum(arr, 10)
  io.print("fused={res}")
  return 0
}`,
      toml,
      'fused=135'
    );

    runNativeProg(
      'v6_soa_region_strslice_comptime_native',
      `struct Particle { x: f64, y: f64 }
comptime fn cube(n: i64) -> i64 {
  return n * n * n
}
pub fn main() -> i32 {
  let p = soa_alloc<Particle>(8)
  for i in 0..8 {
    p.x[i] = i * 2.0
    p.y[i] = i * 3.0
  }
  let mut reg_sum: f64 = 0.0
  region {
    let scratch = region_alloc_f64(8)
    for i in 0..8 {
      scratch[i] = p.x[i] + p.y[i]
      reg_sum = reg_sum + scratch[i]
    }
  }
  let s = str_slice("AXM-APEX-V6")
  let sub = str_slice_sub(s, 4, 8)
  let eq: bool = str_slice_eq(sub, str_slice("APEX"))
  let c: i64 = cube(5)
  soa_free(p)
  io.print("sum={reg_sum} eq={eq} c={c}")
  return 0
}`,
      toml,
      'sum=140 eq=true c=125'
    );

    runCase('v6.0 CLI', 'axm build --target=llvm emits valid .ll IR and axm check --json emits file/col/why/suggested_patch', () => {
      const tsxBin = path.resolve(root, 'node_modules', '.bin', 'tsx');
      const cliPath = path.resolve(root, 'bootstrap', 'stage0-ts', 'cli', 'axm.ts');
      const llSrc = path.join(tmpDir, 'llvm_demo.axm');
      const llOut = path.join(tmpDir, 'llvm_demo.ll');
      fs.writeFileSync(llSrc, '@fast\nfn add_vec(a: [f64], b: [f64], n: i32) -> f64 {\n  let mut s: f64 = 0.0\n  for i in 0..n { s = s + a[i] + b[i] }\n  return s\n}\n', 'utf8');
      const res = spawnSync(tsxBin, [cliPath, 'build', llSrc, '--target=llvm', '--fast-math', `--out=${llOut}`], { encoding: 'utf8' });
      assert(res.status === 0, `llvm build failed: ${res.stderr}`);
      const ll = fs.readFileSync(llOut, 'utf8');
      assert(ll.includes('noalias align 64') && ll.includes('llvm.loop.vectorize.enable'), 'expected LLVM IR vectorization metadata');

      const bad = compileAxm('fn f(s: Secret<str>) -> i32 {\n  io.print(s)\n  return 0\n}', toml, 'ai6.axm');
      const j = JSON.parse(formatCheckJson('ai6.axm', bad.success, bad.diagnostics));
      const d = j.diagnostics.find((x: { code: string }) => x.code === 'AXM-SEC-201');
      assert(Boolean(d && d.file === 'ai6.axm' && d.col >= 1 && d.why && d.suggested_patch), `unexpected v6 JSON schema: ${JSON.stringify(d)}`);
    });

    // 8. v7.0 SINGULARITY Native Execution Tests
    runNativeProg(
      'v7_bitset_sieve_and_popcount_native',
      `pub fn main() -> i32 {
  let n: i32 = 1000
  let bs: BitSet = bitset_new(n + 1)
  bitset_fill(bs, 1)
  bitset_clear(bs, 0)
  bitset_clear(bs, 1)
  let mut p: i32 = 2
  while p * p <= n {
    if bitset_get(bs, p) == 1 {
      let mut m: i32 = p * p
      while m <= n {
        bitset_clear(bs, m)
        m = m + p
      }
    }
    p = p + 1
  }
  let primes: i64 = bitset_popcount_range(bs, 0, n + 1)
  bitset_free(bs)
  io.print("primes={primes}")
  return 0
}`,
      toml,
      'primes=168'
    );

    runNativeProg(
      'v7_chan_swar_strslice_native',
      `pub fn main() -> i32 {
  let ch: ChanI64 = chan_i64_new(8)
  let ok1: bool = chan_i64_try_send(ch, 17)
  let ok2: bool = chan_i64_try_send(ch, 25)
  let qlen: i64 = chan_i64_len(ch)
  let v1: i64 = chan_i64_try_recv(ch)
  let v2: i64 = chan_i64_try_recv(ch)
  let sum: i64 = v1 +% v2
  chan_i64_free(ch)
  let s7: StrSlice = str_slice("AXM-V7!")
  let s8: StrSlice = str_slice("AXM-V7!!")
  let eq7: bool = str_slice_eq(s7, str_slice("AXM-V7!"))
  let eq8: bool = str_slice_eq(s8, str_slice("AXM-V7!!"))
  let idx: i64 = str_slice_find_byte(s8, 55)
  let h1: i64 = str_slice_hash(s8)
  let h2: i64 = str_slice_hash(str_slice("AXM-V7!!"))
  let heq: bool = h1 == h2
  io.print("ok={ok1},{ok2} len={qlen} sum={sum} eq={eq7},{eq8} idx={idx} heq={heq}")
  return 0
}`,
      toml,
      'ok=true,true len=2 sum=42 eq=true,true idx=5 heq=true'
    );

    runNativeProg(
      'v7_try_prop_and_impl_dispatch_native',
      `struct Point2 { x: i64, y: i64 }
trait Metric { fn norm_sq(p: Point2) -> i64 }
impl Metric for Point2 {
  fn norm_sq(p: Point2) -> i64 {
    return p.x * p.x + p.y * p.y
  }
}
fn add_checked(a: i64, fail: bool) -> ResultI64 {
  let base: i64 = result_ok_i64(a)?
  if fail {
    let bad: i64 = result_err_i64("boom")?
    return result_ok_i64(bad)
  }
  return result_ok_i64(base + 8)
}
pub fn main() -> i32 {
  let p = Point2 { x: 3, y: 4 }
  let ns: i64 = p.norm_sq()
  let r_ok: ResultI64 = add_checked(34, false)
  let r_err: ResultI64 = add_checked(34, true)
  let v_ok: i64 = result_unwrap_i64(r_ok, -1)
  let v_err: i64 = result_unwrap_i64(r_err, -9)
  io.print("ns={ns} ok={v_ok} err={v_err}")
  return 0
}`,
      toml,
      'ns=25 ok=42 err=-9'
    );

    runNativeProg(
      'v7_compute_fma_auto_noalias_native',
      `@compute
fn dot_par(a: [f64], b: [f64], n: i32) -> f64 {
  let mut acc: f64 = 0.0
  for i in 0..n {
    acc = a[i] * b[i] + acc
  }
  return acc
}
pub fn main() -> i32 {
  let n: i32 = 8192
  let a: [f64] = alloc_f64(n)
  let b: [f64] = alloc_f64(n)
  for i in 0..n {
    a[i] = 1.5
    b[i] = 2.0
  }
  let res: f64 = dot_par(a, b, n)
  free_buf(a)
  free_buf(b)
  io.print("dot={res}")
  return 0
}`,
      toml,
      'dot=24576',
      true
    );

    // ------------------------------------------------------------------
    // v8.0 OMNI-SOVEREIGN Verification Suite
    // ------------------------------------------------------------------
    runCase('v8.0 BCE', 'Proof-driven BCE eliminates str_slice_sub bounds, specializes memcmp, folds len', () => {
      const src = `pub fn main() -> i32 {
  let base: StrSlice = str_slice("AXM-LANG-APEX-V6-ZERO-COPY-SLICE")
  let needle: StrSlice = str_slice("APEX-V6")
  let mut hits: i64 = 0
  let mut acc: i64 = 0
  region {
    let n: i32 = 100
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
}`;
      const out = compileAxm(src, toml, 'v8_bce.axm');
      assert(out.success, `compile failed: ${JSON.stringify(out.diagnostics)}`);
      assert((out.ir.stats.boundsEliminated ?? 0) >= 1, `expected boundsEliminated >= 1, got ${out.ir.stats.boundsEliminated}`);
      assert(out.c11.includes('axm_str_slice_sub_unchecked_len('), 'expected axm_str_slice_sub_unchecked_len');
      assert(out.c11.includes('axm_str_slice_eq_n('), 'expected constant-length axm_str_slice_eq_n');
      assert(out.c11.includes('((int64_t)7)'), 'expected constant-folded str_slice_len to ((int64_t)7)');
      const bin = compileC11Clean('v8_bce', out.c11);
      const runRes = spawnSync(bin, [], { encoding: 'utf8' });
      assert(runRes.status === 0, `binary failed: ${runRes.stderr}`);
      assert(runRes.stdout.trim() === 'hits=10 acc=700', `unexpected stdout: ${runRes.stdout}`);
      return `boundsEliminated=${out.ir.stats.boundsEliminated} hits=10 acc=700`;
    });

    runNativeProg(
      'v8_simd_vectors_native',
      `pub fn main() -> i32 {
  let n: i32 = 8
  let af: [f64] = alloc_f64(n)
  let bf: [f64] = alloc_f64(n)
  let as: [f32] = alloc_f32(n)
  let bs: [f32] = alloc_f32(n)
  let ai: [i32] = alloc_i32(n)
  let bi: [i32] = alloc_i32(n)
  for i in 0..n {
    af[i] = 2.0
    bf[i] = 3.0
    as[i] = 1.5
    bs[i] = 2.0
    ai[i] = 4
    bi[i] = 5
  }
  let vd: f64x4 = f64x4_fma(f64x4_load(af, 0), f64x4_load(bf, 0), f64x4_splat(1.0))
  let sd: f64 = f64x4_hsum(vd)
  let vf: f32x8 = f32x8_fma(f32x8_load(as, 0), f32x8_load(bs, 0), f32x8_splat(0.5))
  let sf: f32 = f32x8_hsum(vf)
  let vi: i32x8 = i32x8_mul(i32x8_load(ai, 0), i32x8_load(bi, 0))
  let si: i32 = i32x8_hsum(i32x8_add(vi, i32x8_splat(1)))
  let sq: f64 = f64x4_hsum(f64x4_sqrt(f64x4_splat(9.0)))
  free_buf(af)
  free_buf(bf)
  free_buf(as)
  free_buf(bs)
  free_buf(ai)
  free_buf(bi)
  io.print("sd={sd} sf={sf} si={si} sq={sq}")
  return 0
}`,
      toml,
      'sd=28 sf=28 si=168 sq=12'
    );

    runCase('v8.0 AsyncNet', 'std/async_net.axm capability gate + real epoll HTTP/1.1 loopback (<50KB binary)', () => {
      const denied = compileAxm(
        'fn bad() -> i32 { return async_http_serve_n(19876, 1, "NO") }',
        toml,
        'denied_net.axm'
      );
      assert(!denied.success && denied.diagnostics.some((d) => d.code.startsWith('AXM-')), 'expected capability denial without uses net');
      const netSrc = `pub fn main() -> i32 uses net {
  let served: i32 = async_http_serve_n(19877, 4, "AXM-V8-OK")
  io.print("served={served}")
  return 0
}`;
      const okOut = compileAxm(netSrc, fsNetToml, 'v8_epoll.axm');
      assert(okOut.success, `async_net compile failed: ${JSON.stringify(okOut.diagnostics)}`);
      const bin = compileC11Clean('v8_epoll', okOut.c11);
      const binBytes = fs.statSync(bin).size;
      assert(binBytes < 50 * 1024, `expected binary < 50 KB, got ${binBytes} bytes`);
      const driver = `
const { spawn } = require('node:child_process');
const http = require('node:http');
const srv = spawn(${JSON.stringify(bin)}, [], { stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
srv.stdout.on('data', (d) => out += d.toString());
const getOnce = () => new Promise((resolve, reject) => {
  const req = http.get('http://127.0.0.1:19877/', (res) => {
    let body = '';
    res.on('data', (c) => body += c.toString());
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject);
});
setTimeout(async () => {
  try {
    const res = await Promise.all([getOnce(), getOnce(), getOnce(), getOnce()]);
    srv.on('close', (code) => {
      const ok = code === 0 && res.every((r) => r.status === 200 && r.body === 'AXM-V8-OK') && out.trim() === 'served=4';
      if (!ok) { console.error(JSON.stringify({ code, res, out })); process.exit(1); }
      console.log('ok:' + out.trim());
    });
  } catch (e) {
    srv.kill();
    console.error(String(e));
    process.exit(1);
  }
}, 150);
`;
      const drvRes = spawnSync(process.execPath, ['-e', driver], { encoding: 'utf8', timeout: 8000 });
      assert(drvRes.status === 0, `epoll loopback test failed: ${drvRes.stderr || drvRes.stdout}`);
      return `${drvRes.stdout.trim()} (${(binBytes / 1024).toFixed(1)} KB)`;
    });

    runCase('v8.0 Ecosystem', '--debug emits #line directives and .axm-cache speeds up rebuilds', () => {
      const src = `pub fn main() -> i32 {\n  let x: i64 = 42\n  io.print("x={x}")\n  return 0\n}\n`;
      const f = path.join(tmpDir, 'v8_dbg.axm');
      const binOut = path.join(tmpDir, 'v8_dbg_bin');
      fs.writeFileSync(f, src, 'utf8');
      const dbgCompile = compileAxm(src, toml, 'v8_dbg.axm', { debug: true });
      assert(dbgCompile.success && dbgCompile.c11.includes('#line 2 "v8_dbg.axm"'), 'expected #line directive under debug:true');

      const tsxBin = path.resolve(root, 'node_modules', '.bin', 'tsx');
      const cliPath = path.resolve(root, 'bootstrap', 'stage0-ts', 'cli', 'axm.ts');
      const b1 = spawnSync(tsxBin, [cliPath, 'build', f, '--target=native', '--release', '--debug', `--out=${binOut}`, '--format=json'], { encoding: 'utf8' });
      assert(b1.status === 0, `first build failed: ${b1.stderr || b1.stdout}`);
      const j1 = JSON.parse(b1.stdout);
      assert(j1.ok === true && j1.debug === true, `unexpected build1 json: ${b1.stdout}`);

      const b2 = spawnSync(tsxBin, [cliPath, 'build', f, '--target=native', '--release', '--debug', `--out=${binOut}`, '--format=json'], { encoding: 'utf8' });
      assert(b2.status === 0, `cached build failed: ${b2.stderr || b2.stdout}`);
      const j2 = JSON.parse(b2.stdout);
      assert(j2.ok === true && j2.cache_hit === true, `expected cache_hit=true on second build: ${b2.stdout}`);
      return `cache_hit=true (${j2.elapsed_ms}ms), #line verified`;
    });

    runCase('v8.0 LSP', 'axm lsp responds to initialize, didOpen, publishDiagnostics, hover, completion, shutdown', () => {
      const tsxBin = path.resolve(root, 'node_modules', '.bin', 'tsx');
      const cliPath = path.resolve(root, 'bootstrap', 'stage0-ts', 'cli', 'axm.ts');
      const frame = (obj: unknown) => {
        const b = Buffer.from(JSON.stringify(obj), 'utf8');
        return `Content-Length: ${b.length}\r\n\r\n${b.toString('utf8')}`;
      };
      const input =
        frame({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) +
        frame({ jsonrpc: '2.0', method: 'initialized', params: {} }) +
        frame({
          jsonrpc: '2.0',
          method: 'textDocument/didOpen',
          params: {
            textDocument: {
              uri: 'file:///tmp/test.axm',
              languageId: 'axm',
              version: 1,
              text: 'fn f(secret: Secret<str>) -> i32 {\n  io.print(secret)\n  return 0\n}\n',
            },
          },
        }) +
        frame({ jsonrpc: '2.0', id: 2, method: 'textDocument/hover', params: { textDocument: { uri: 'file:///tmp/test.axm' }, position: { line: 0, character: 14 } } }) +
        frame({ jsonrpc: '2.0', id: 3, method: 'textDocument/completion', params: { textDocument: { uri: 'file:///tmp/test.axm' }, position: { line: 0, character: 0 } } }) +
        frame({ jsonrpc: '2.0', id: 4, method: 'shutdown', params: null }) +
        frame({ jsonrpc: '2.0', method: 'exit', params: null });

      const res = spawnSync(tsxBin, [cliPath, 'lsp'], { input, encoding: 'utf8', timeout: 8000 });
      assert(res.status === 0, `lsp exited ${res.status}: ${res.stderr}`);
      assert(res.stdout.includes('axm-lsp'), 'missing axm-lsp initialize response');
      assert(res.stdout.includes('AXM-SEC-201'), 'missing publishDiagnostics AXM-SEC-201');
      assert(res.stdout.includes('Zero-trust tainted secret'), 'missing hover doc for Secret');
      assert(res.stdout.includes('f64x4_fma'), 'missing SIMD completion item');
      return 'initialize+didOpen+hover+completion+shutdown OK';
    });

    runCase('v8.0 Pkg', 'axm pkg init/add/verify writes deterministic SHA-256 lockfile and audits capabilities', () => {
      const pkgDir = path.join(tmpDir, 'v8_pkg');
      const depFile = path.join(pkgDir, 'net_mod.axm');
      fs.mkdirSync(pkgDir, { recursive: true });
      fs.writeFileSync(depFile, 'pub fn ping() -> i32 uses net {\n  return async_http_serve_n(19900, 1, "ok")\n}\n', 'utf8');
      const tsxBin = path.resolve(root, 'node_modules', '.bin', 'tsx');
      const cliPath = path.resolve(root, 'bootstrap', 'stage0-ts', 'cli', 'axm.ts');
      const rInit = spawnSync(tsxBin, [cliPath, 'pkg', 'init', `--dir=${pkgDir}`, '--format=json'], { encoding: 'utf8' });
      assert(rInit.status === 0, `pkg init failed: ${rInit.stderr || rInit.stdout}`);
      const rAdd = spawnSync(tsxBin, [cliPath, 'pkg', 'add', depFile, `--dir=${pkgDir}`, '--format=json'], { encoding: 'utf8' });
      assert(rAdd.status === 0, `pkg add failed: ${rAdd.stderr || rAdd.stdout}`);
      const jAdd = JSON.parse(rAdd.stdout);
      assert(Array.isArray(jAdd.capabilities) && jAdd.capabilities.includes('net'), `expected net capability audit: ${rAdd.stdout}`);
      const rVer = spawnSync(tsxBin, [cliPath, 'pkg', 'verify', `--dir=${pkgDir}`, '--format=json'], { encoding: 'utf8' });
      assert(rVer.status === 0, `pkg verify failed: ${rVer.stderr || rVer.stdout}`);
      // Tamper detection
      fs.writeFileSync(depFile, 'pub fn ping() -> i32 { return 999 }\n', 'utf8');
      const rBad = spawnSync(tsxBin, [cliPath, 'pkg', 'verify', `--dir=${pkgDir}`, '--format=json'], { encoding: 'utf8' });
      assert(rBad.status === 1, `expected pkg verify exit 1 on tampered file, got ${rBad.status}`);
      return `sha256=${String(jAdd.sha256).slice(0, 12)}… caps=[${jAdd.capabilities.join(',')}] tamper=caught`;
    });

    // ------------------------------------------------------------------
    // v9.0 SOVEREIGN SELF-HOST Runtime & Sys Verification
    // ------------------------------------------------------------------
    runCase('v9.0 Runtime', 'std/sys.axm + StrBuf + str_* helpers + sys_argc/argv + sys.proc capability gate', () => {
      const sysModPath = path.join(root, 'std', 'sys.axm');
      assert(fs.existsSync(sysModPath), 'missing std/sys.axm');
      const sysDenied = compileAxm('pub fn main() -> i32 { return sys_exec("true") }', toml, 'denied_sys.axm');
      assert(!sysDenied.success && sysDenied.diagnostics.some((d) => d.code.startsWith('AXM-')), 'expected sys.proc capability denial');

      const sysToml = fsNetToml.replace('net = true', 'net = true\nsys.proc = true');
      const sysProg = `import "std/sys"
pub fn main() -> i32 uses sys.proc {
  let sb: StrBuf = strbuf_new()
  strbuf_push(sb, "AXM")
  strbuf_push_char(sb, 45)
  strbuf_push_i64(sb, 9)
  let built: str = strbuf_finish(sb)
  let ch: i64 = str_char_at(built, 3)
  let sub: str = str_substr(built, 0, 3)
  let idx: i64 = str_index_of(built, "9", 0)
  let joined: str = str_concat(sub, "-OK")
  let n_args: i64 = argc()
  let a1: str = argv(1)
  let d: str = path_dir("compiler_axm/main.axm")
  let pj: str = path_join(d, "lexer.axm")
  let rc: i64 = exec("true")
  strbuf_free(sb)
  io.print("built={built} ch={ch} idx={idx} joined={joined} nargs={n_args} a1={a1} pj={pj} rc={rc}")
  return 0
}`;
      const sysOut = compileAxm(sysProg, sysToml, 'v9_sys_test.axm', {
        fileExists: makeExists(path.join(root, 'v9_sys_test.axm')),
        readFile: makeReader(path.join(root, 'v9_sys_test.axm')),
      });
      assert(sysOut.success, `sys test compile failed: ${JSON.stringify(sysOut.diagnostics)}`);
      const bin = compileC11Clean('v9_sys_test', sysOut.c11);
      const runRes = spawnSync(bin, ['hello-v9'], { encoding: 'utf8' });
      assert(runRes.status === 0, `sys test run failed: ${runRes.stderr}`);
      const expected = 'built=AXM-9 ch=45 idx=4 joined=AXM-OK nargs=2 a1=hello-v9 pj=compiler_axm/lexer.axm rc=0';
      assert(runRes.stdout.trim() === expected, `expected "${expected}", got "${runRes.stdout.trim()}"`);
      return expected;
    });

    runCase('v9.0 Self-Host', 'Pure AXM compiler_axm/ achieves 3-stage bit-exact bootstrap (stage2.c === stage3.c) & Secret enforcement', () => {
      const compilerDir = path.join(root, 'compiler_axm');
      const requiredFiles = ['axm.toml', 'ast.axm', 'lexer.axm', 'parser.axm', 'sema.axm', 'opt.axm', 'codegen_c11.axm', 'main.axm'];
      for (const rf of requiredFiles) {
        assert(fs.existsSync(path.join(compilerDir, rf)), `missing compiler_axm/${rf}`);
      }
      const mainPath = path.join(compilerDir, 'main.axm');
      const mainSrc = fs.readFileSync(mainPath, 'utf8');
      const shToml = fs.readFileSync(path.join(compilerDir, 'axm.toml'), 'utf8');
      const stage0 = compileAxm(mainSrc, shToml, 'compiler_axm/main.axm', {
        fileExists: makeExists(mainPath),
        readFile: makeReader(mainPath),
        isExpandedAudit: true,
      });
      assert(stage0.success, `Stage-0 compile of compiler_axm/main.axm failed: ${JSON.stringify(stage0.diagnostics)}`);

      if (!cc) return 'skipped (no gcc/clang)';
      const shDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-v9-sh-'));
      try {
        const s1c = path.join(shDir, 'stage1.c');
        const s1bin = path.join(shDir, 'axmc_stage1');
        const s2c = path.join(shDir, 'stage2.c');
        const s2bin = path.join(shDir, 'axmc_stage2');
        const s3c = path.join(shDir, 'stage3.c');
        const s3bin = path.join(shDir, 'axmc_stage3');

        fs.writeFileSync(s1c, stage0.c11, 'utf8');
        execFileSync(cc, ['-std=c11', '-O2', s1c, '-o', s1bin, ...(stage0.c11.includes('sqrt(') ? ['-lm'] : [])], { stdio: 'pipe' });

        const r12 = spawnSync(s1bin, ['build', mainPath, '--target=c11', `--emit-c=${s2c}`, `--out=${s2bin}`], { encoding: 'utf8', timeout: 180000 });
        assert(r12.status === 0, `Stage1->Stage2 failed: ${r12.error?.message || r12.stderr || r12.stdout}`);

        const r23 = spawnSync(s2bin, ['build', mainPath, '--target=c11', `--emit-c=${s3c}`, `--out=${s3bin}`], { encoding: 'utf8', timeout: 180000 });
        assert(r23.status === 0, `Stage2->Stage3 failed: ${r23.error?.message || r23.stderr || r23.stdout}`);

        const h2 = crypto.createHash('sha256').update(fs.readFileSync(s2c)).digest('hex');
        const h3 = crypto.createHash('sha256').update(fs.readFileSync(s3c)).digest('hex');
        assert(h2 === h3, `Stage-2 != Stage-3 fixed point (${h2} vs ${h3})`);

        const ver = spawnSync(s2bin, ['version'], { encoding: 'utf8' });
        assert(ver.status === 0 && (ver.stdout.includes('axmc 0.3.0-beta') || ver.stdout.includes('axmc 0.2.0-beta') || ver.stdout.includes('axmc 0.1.0-beta') || ver.stdout.includes('axmc 10.1') || ver.stdout.includes('axmc 10.0') || ver.stdout.includes('axmc 9.0.0')), `unexpected axmc version output: ${ver.stdout}`);

        const neg = spawnSync(s2bin, ['check', path.join(cookbookDir, '08_secret_leak_rejected.axm')], { encoding: 'utf8' });
        assert(neg.status !== 0 && (neg.stdout + neg.stderr).includes('AXM-SEC-201'), 'axmc_stage2 must block Secret leak with AXM-SEC-201');

        const pos = spawnSync(s2bin, ['run', path.join(cookbookDir, '01_hello_world.axm')], { encoding: 'utf8' });
        assert(pos.status === 0 && pos.stdout.trim() === 'Hello, AXM! v=41', `axmc_stage2 run 01_hello_world failed: ${pos.stdout} ${pos.stderr}`);

        return `sha256=${h2.slice(0, 16)}… fixed-point=EXACT`;
      } finally {
        fs.rmSync(shDir, { recursive: true, force: true });
      }
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return results;
}
