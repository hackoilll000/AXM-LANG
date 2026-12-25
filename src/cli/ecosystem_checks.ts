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
      const cliPath = path.resolve(root, 'src', 'cli', 'axm.ts');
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
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  return results;
}
