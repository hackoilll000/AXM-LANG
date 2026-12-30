#!/usr/bin/env tsx
/**
 * AXM v3.1 Command-Line Toolchain (`axm`)
 * Supports: check, run, build (--target=c11|web|sv|wgsl), fmt, sim, test
 * Every command supports `--format=json` and exits non-zero on errors.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { compileAxm } from '../axm/compiler';
import { formatAxm } from '../axm/codegen';
import { formatCheckJson, formatDiagnosticsHuman, formatDiagnosticsJson, type Diagnostic } from '../axm/diagnostics';
import { DEFAULT_AXM_TOML } from '../axm/manifest';
import { parseAxm } from '../axm/parser';
import { simulateAlu8, simulateChipAst, simulateRiscV } from '../axm/hwSim';
import { runAllAxmTests } from '../axm/tests';
import { runEcosystemChecks } from './ecosystem_checks';
import { startAxmLsp } from './lsp';

const AXM_VERSION = '10.0.0-alpha';

type OutputFormat = 'human' | 'json';
type BuildTarget = 'c11' | 'llvm' | 'native' | 'web' | 'sv' | 'wgsl';

function detectCCompiler(preferred?: string): string | null {
  const candidates =
    preferred === 'clang'
      ? ['clang', 'gcc']
      : preferred === 'gcc'
        ? ['gcc', 'clang']
        : ['clang', 'gcc'];
  for (const cc of candidates) {
    try {
      execFileSync(cc, ['--version'], { stdio: 'ignore' });
      return cc;
    } catch {
      // try next compiler
    }
  }
  return null;
}

function supportsOpenMP(cc: string): boolean {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-omp-'));
  const cFile = path.join(tmpDir, 't.c');
  const binFile = path.join(tmpDir, 't');
  try {
    fs.writeFileSync(cFile, '#include <omp.h>\nint main(void){return omp_get_max_threads()>0?0:1;}\n', 'utf8');
    const res = spawnSync(cc, ['-fopenmp', cFile, '-o', binFile], { stdio: 'ignore' });
    return res.status === 0;
  } catch {
    return false;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function supportsFlag(cc: string, flag: string): boolean {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-flg-'));
  const cFile = path.join(tmpDir, 't.c');
  const binFile = path.join(tmpDir, 't');
  try {
    fs.writeFileSync(cFile, 'int main(void){return 0;}\n', 'utf8');
    const res = spawnSync(cc, [flag, cFile, '-o', binFile], { stdio: 'ignore' });
    return res.status === 0;
  } catch {
    return false;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let command = '';

  for (const raw of argv) {
    if (raw.startsWith('--')) {
      const eq = raw.indexOf('=');
      if (eq !== -1) {
        flags[raw.slice(2, eq)] = raw.slice(eq + 1);
      } else {
        flags[raw.slice(2)] = true;
      }
    } else if (raw === '-h') {
      flags.help = true;
    } else if (raw === '-g') {
      flags.debug = true;
    } else if (!command) {
      command = raw;
    } else {
      positionals.push(raw);
    }
  }

  return { command, positionals, flags };
}

function getFormat(flags: Record<string, string | boolean>): OutputFormat {
  return flags.format === 'json' || flags['error-format'] === 'json' ? 'json' : 'human';
}

function loadToml(sourceFile: string, tomlFlag?: string | boolean): { content: string; pathLabel: string } {
  if (typeof tomlFlag === 'string') {
    const resolved = path.resolve(tomlFlag);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Manifest file not found: ${tomlFlag}`);
    }
    return { content: fs.readFileSync(resolved, 'utf8'), pathLabel: tomlFlag };
  }

  const sibling = path.join(path.dirname(path.resolve(sourceFile)), 'axm.toml');
  if (fs.existsSync(sibling)) {
    return { content: fs.readFileSync(sibling, 'utf8'), pathLabel: sibling };
  }

  const cwdToml = path.resolve('axm.toml');
  if (fs.existsSync(cwdToml)) {
    return { content: fs.readFileSync(cwdToml, 'utf8'), pathLabel: cwdToml };
  }

  return { content: DEFAULT_AXM_TOML, pathLabel: '<default axm.toml>' };
}

function readSourceFile(filePath: string | undefined): { resolved: string; display: string; source: string } {
  if (!filePath) {
    throw new Error('Missing required <file.axm> argument.');
  }
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Source file not found: ${filePath}`);
  }
  return { resolved, display: filePath, source: fs.readFileSync(resolved, 'utf8') };
}

function makeFileExistsChecker(sourceResolved: string): (candidate: string) => boolean {
  const sourceDir = path.dirname(sourceResolved);
  return (candidate: string) => {
    if (path.isAbsolute(candidate)) return fs.existsSync(candidate);
    if (fs.existsSync(path.resolve(sourceDir, candidate))) return true;
    if (fs.existsSync(path.resolve(candidate))) return true;
    if (fs.existsSync(path.resolve('std', candidate))) return true;
    return false;
  };
}

function makeFileReader(sourceResolved: string): (candidate: string) => string | null {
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

function emitError(format: OutputFormat, message: string, code = 2): never {
  if (format === 'json') {
    process.stdout.write(JSON.stringify({ ok: false, error: message }, null, 2) + '\n');
  } else {
    process.stderr.write(`error: ${message}\n`);
  }
  process.exit(code);
  throw new Error(message);
}

function serializeDiagnostics(diags: Diagnostic[]) {
  return JSON.parse(formatDiagnosticsJson(diags));
}

function printUsage(): void {
  process.stdout.write(
    [
      'AXM v10.0-alpha Stage-0 Bootstrap & Workbench CLI (axm)',
      'Canonical compiler: compiler_axm/ (axmc) · Backend: ISO C11 (gcc/clang) + experimental .wasm',
      '',
      'Usage:',
      '  axm new <project_name>',
      '  axm check <file.axm> [--json] [--strict-proofs] [--toml=axm.toml] [--format=json|human]',
      '  axm run <file.axm> [--native] [--cc=auto|clang|gcc] [--strict-proofs] [--toml=axm.toml] [--format=json|human]',
      '  axm build <file.axm> --target=c11|llvm|native|web|sv|wgsl [--release] [-g|--debug] [--no-cache] [--cc=auto|clang|gcc] [--arch=native] [--portable] [--fast-math] [--pgo|--auto-pgo] [--strict-proofs] [--out=<file>] [--toml=axm.toml] [--format=json|human]',
      '  axm fmt <file.axm> [--check] [--write] [--format=json|human]',
      '  axm sim <file.axm|rv32i|alu8> [--cycles=N] [--stim=<json>] [--format=json|human]',
      '  axm pkg <init|add|verify> [path] [--dir=<project>] [--format=json|human]',
      '  axm lsp',
      '  axm bench [--track=A|MT|B] [--warmup=N] [--runs=N] [--format=json|human]',
      '  axm repl',
      '  axm dev <file.axm> [--port=3001] [--toml=axm.toml]',
      '  axm test [--unit-only] [--format=json|human]',
      '',
    ].join('\n')
  );
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const format = getFormat(args.flags);

  if (args.flags.help || !args.command || args.command === 'help') {
    if (format === 'json' || args.flags.json) {
      process.stdout.write(
        JSON.stringify(
          {
            ok: true,
            version: AXM_VERSION,
            commands: ['new', 'check', 'run', 'build', 'fmt', 'sim', 'pkg', 'lsp', 'bench', 'repl', 'dev', 'test'],
          },
          null,
          2
        ) + '\n'
      );
    } else {
      printUsage();
    }
    process.exit(0);
  }

  try {
    switch (args.command) {
      case 'new': {
        const projectName = args.positionals[0];
        if (!projectName) {
          emitError(format, 'Missing required <project_name> argument. Usage: axm new <project_name>');
        }
        const safeName = path.basename(projectName).replace(/[^a-zA-Z0-9_-]/g, '_');
        const targetDir = path.resolve(projectName);
        if (fs.existsSync(targetDir)) {
          emitError(format, `Directory already exists: ${projectName}`, 1);
        }
        fs.mkdirSync(targetDir, { recursive: true });
        const mainAxm = `/// ${safeName} — AXM-LANG v4.1 project
fn greet(name: str) -> str {
  return name
}

pub fn main() -> i32 {
  let target = greet("${safeName}")
  let n: i32 = 10
  let mut sum: i64 = 0
  for i in 1..=n {
    sum = sum + i
  }
  io.print("Hello from {target}! sum(1..10)={sum}")
  return 0
}
`;
        const axmToml = `[package]
name = "${safeName}"
version = "0.1.0"
edition = "2026"
entry = "main.axm"
license = "Apache-2.0"

[build]
target = "native"
mode = "release"
superopt = true
deterministic = true

[capabilities]
crypto = false
fs.read = []
fs.write = []
net = false
gpu = false
hw.mmio = false
ffi = false

[security]
taint_tracking = true
lock_ram = true
pqc_suite = "ML-KEM-1024"
allow_unsafe = false
forbid_telemetry = true
`;
        const readme = `# ${safeName}

Created with \`axm new ${projectName}\` (AXM-LANG v4.1).

## Commands
\`\`\`bash
axm check main.axm --json
axm run main.axm
axm build main.axm --target=native --release --out=${safeName}
axm fmt main.axm --check
\`\`\`
`;
        fs.writeFileSync(path.join(targetDir, 'main.axm'), mainAxm, 'utf8');
        fs.writeFileSync(path.join(targetDir, 'axm.toml'), axmToml, 'utf8');
        fs.writeFileSync(path.join(targetDir, 'README.md'), readme, 'utf8');
        if (format === 'json' || args.flags.json) {
          process.stdout.write(
            JSON.stringify({ ok: true, command: 'new', project: projectName, dir: targetDir, files: ['main.axm', 'axm.toml', 'README.md'] }, null, 2) + '\n'
          );
        } else {
          process.stdout.write(`[axm new] Created project '${projectName}' at ${targetDir} (main.axm, axm.toml, README.md)\n`);
        }
        process.exit(0);
      }

      case 'check': {
        const file = readSourceFile(args.positionals[0]);
        const toml = loadToml(file.resolved, args.flags.toml);
        const strictProofs = Boolean(args.flags['strict-proofs']);
        const out = compileAxm(file.source, toml.content, file.display, {
          fileExists: makeFileExistsChecker(file.resolved),
          readFile: makeFileReader(file.resolved),
          strictProofs,
        });
        const errorCount = out.diagnostics.filter((d) => d.severity === 'error').length;
        const warnCount = out.diagnostics.filter((d) => d.severity === 'warning').length;
        const proofCount = out.diagnostics.filter((d) => d.severity === 'proof').length;

        if (args.flags.json) {
          process.stdout.write(formatCheckJson(file.display, out.success, out.diagnostics) + '\n');
        } else if (format === 'json') {
          process.stdout.write(
            JSON.stringify(
              {
                ok: out.success,
                command: 'check',
                file: file.display,
                manifest: toml.pathLabel,
                strict_proofs: strictProofs,
                compile_ms: Number(out.compileMs.toFixed(2)),
                errors: errorCount,
                warnings: warnCount,
                proofs: proofCount,
                proof_obligations: out.sema.proofObligations,
                diagnostics: serializeDiagnostics(out.diagnostics),
                capabilities_used: out.sema.capabilitiesUsed,
                tainted_bindings: out.sema.taintedBindings,
                ir_optimizations:
                  out.ir.stats.constantsFolded +
                  out.ir.stats.egraphRewrites +
                  out.ir.stats.deadRemoved,
                ir_stats: out.ir.stats,
              },
              null,
              2
            ) + '\n'
          );
        } else {
          process.stdout.write(formatDiagnosticsHuman(out.diagnostics, file.source) + '\n');
          process.stdout.write(
            `[axm check] ${file.display}: ${out.success ? 'OK' : 'FAILED'} (${errorCount} errors, ${warnCount} warnings, ${proofCount} proofs, ${out.sema.proofObligations.length} obligations, ${out.compileMs.toFixed(2)}ms)\n`
          );
        }
        process.exit(out.success ? 0 : 1);
      }

      case 'run': {
        const file = readSourceFile(args.positionals[0]);
        const toml = loadToml(file.resolved, args.flags.toml);
        const out = compileAxm(file.source, toml.content, file.display, {
          fileExists: makeFileExistsChecker(file.resolved),
          readFile: makeFileReader(file.resolved),
          strictProofs: Boolean(args.flags['strict-proofs']),
        });

        if (args.flags.native && out.success) {
          const requestedCc = typeof args.flags.cc === 'string' ? args.flags.cc.toLowerCase() : undefined;
          const cc = detectCCompiler(requestedCc);
          if (!cc) {
            emitError(format, 'No C compiler (clang or gcc) found in PATH for --native.');
          }
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-run-'));
          const cFile = path.join(tmpDir, 'prog.c');
          const binFile = path.join(tmpDir, 'prog');
          const ccFlags = ['-O2', '-std=c11', '-Wall', '-Wextra', cFile, '-o', binFile];
          if (out.c11.includes('#include <math.h>')) ccFlags.push('-lm');
          if (out.c11.includes('#pragma omp')) {
            if (supportsOpenMP(cc)) ccFlags.push('-fopenmp');
          }
          if (out.c11.includes('#include <pthread.h>')) ccFlags.push('-pthread');
          try {
            fs.writeFileSync(cFile, out.c11, 'utf8');
            const ccRes = spawnSync(cc, ccFlags, { encoding: 'utf8' });
            if (ccRes.status !== 0) {
              emitError(format, `${cc} failed (${ccRes.status}):\n${ccRes.stderr || ccRes.stdout}`, 1);
            }
            const runRes = spawnSync(binFile, [], { stdio: 'inherit' });
            process.exit(runRes.status ?? 0);
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        }

        const ok = out.success && out.vm.haltedOk;

        if (format === 'json' || args.flags.json) {
          process.stdout.write(
            JSON.stringify(
              {
                ok,
                command: 'run',
                file: file.display,
                manifest: toml.pathLabel,
                halted_ok: out.vm.haltedOk,
                steps: out.vm.steps,
                stdout: out.vm.stdout,
                registers: out.vm.registers,
                return_value: out.vm.returnValue,
                diagnostics: serializeDiagnostics(out.diagnostics),
              },
              null,
              2
            ) + '\n'
          );
        } else {
          if (!out.success) {
            process.stdout.write(formatDiagnosticsHuman(out.diagnostics, file.source) + '\n');
            process.exit(1);
          }
          for (const line of out.vm.stdout) {
            process.stdout.write(line + '\n');
          }
        }
        process.exit(ok ? 0 : 1);
      }

      case 'build': {
        const file = readSourceFile(args.positionals[0]);
        const toml = loadToml(file.resolved, args.flags.toml);
        const rawTarget = typeof args.flags.target === 'string' ? args.flags.target.toLowerCase() : 'c11';
        if (!['c11', 'llvm', 'native', 'web', 'sv', 'wgsl'].includes(rawTarget)) {
          emitError(format, `Unsupported build target '${rawTarget}'. Expected one of: c11, llvm, native, web, sv, wgsl.`);
        }
        const target = rawTarget as BuildTarget;
        const release = Boolean(args.flags.release);
        const fastMath = Boolean(args.flags['fast-math']);
        const debug = Boolean(args.flags.debug);
        const noCache = Boolean(args.flags['no-cache']);
        const buildStartMs = performance.now();
        const out = compileAxm(file.source, toml.content, file.display, {
          fileExists: makeFileExistsChecker(file.resolved),
          readFile: makeFileReader(file.resolved),
          strictProofs: Boolean(args.flags['strict-proofs']),
          fastMath,
          debug,
        });

        if (target === 'native') {
          if (!out.success) {
            if (format === 'json' || args.flags.json) {
              process.stdout.write(
                JSON.stringify(
                  {
                    ok: false,
                    command: 'build',
                    file: file.display,
                    target,
                    release,
                    diagnostics: serializeDiagnostics(out.diagnostics),
                  },
                  null,
                  2
                ) + '\n'
              );
            } else {
              process.stdout.write(formatDiagnosticsHuman(out.diagnostics, file.source) + '\n');
            }
            process.exit(1);
          }

          const requestedCc = typeof args.flags.cc === 'string' ? args.flags.cc.toLowerCase() : 'auto';
          if (requestedCc !== 'auto' && requestedCc !== 'gcc' && requestedCc !== 'clang') {
            emitError(format, `Unsupported C compiler '${requestedCc}'. Expected 'auto', 'clang', or 'gcc'.`);
          }
          const cc = detectCCompiler(requestedCc === 'auto' ? undefined : requestedCc);
          if (!cc) {
            emitError(format, 'No C compiler (clang or gcc) found in PATH for --target=native.');
          }
          const portable = Boolean(args.flags.portable);
          const arch = typeof args.flags.arch === 'string' ? args.flags.arch : 'native';
          const usePgo = Boolean(args.flags.pgo || args.flags['auto-pgo']);
          const stem = path.basename(file.resolved, path.extname(file.resolved));
          const outPath = typeof args.flags.out === 'string' ? path.resolve(args.flags.out) : path.resolve(stem);
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-native-'));
          const cFile = path.join(tmpDir, `${stem}.c`);
          const baseFlags: string[] = release
            ? ['-O3', '-flto', '-funroll-loops', ...(debug ? ['-g'] : ['-fomit-frame-pointer'])]
            : debug
              ? ['-O1', '-g']
              : ['-O1'];
          if (release && !portable) {
            baseFlags.push(`-march=${arch}`);
            if (supportsFlag(cc, `-mtune=${arch}`)) baseFlags.push(`-mtune=${arch}`);
          }
          if (release && supportsFlag(cc, '-fno-plt')) baseFlags.push('-fno-plt');
          if (release && supportsFlag(cc, '-mfma')) baseFlags.push('-mfma');
          if (fastMath) baseFlags.push('-ffast-math', '-fno-math-errno');
          const linkFlags: string[] = [];
          if (out.c11.includes('#include <math.h>')) linkFlags.push('-lm');
          if (out.c11.includes('#pragma omp') && supportsOpenMP(cc)) linkFlags.push('-fopenmp');
          if (out.c11.includes('#include <pthread.h>')) linkFlags.push('-pthread');
          const ccFlags = [...baseFlags, '-std=c11', '-Wall', '-Wextra', cFile, '-o', outPath, ...linkFlags];

          const cacheDir = path.resolve('.axm-cache');
          const cacheKey = crypto
            .createHash('sha256')
            .update(AXM_VERSION)
            .update('\0')
            .update(file.source)
            .update('\0')
            .update(toml.content)
            .update('\0')
            .update(cc)
            .update('\0')
            .update([...baseFlags, ...linkFlags, usePgo ? 'pgo' : 'nopgo', debug ? 'dbg' : 'nodbg'].join(' '))
            .digest('hex');
          const cachedBin = path.join(cacheDir, cacheKey);

          try {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            let cacheHit = false;
            let warnings = '';
            if (!noCache && fs.existsSync(cachedBin)) {
              fs.copyFileSync(cachedBin, outPath);
              fs.chmodSync(outPath, 0o755);
              cacheHit = true;
            } else {
              fs.writeFileSync(cFile, out.c11, 'utf8');
              let ccRes;
              if (usePgo && release) {
                const pgoDir = path.join(tmpDir, 'pgo');
                fs.mkdirSync(pgoDir, { recursive: true });
                const genFlags = [...baseFlags, `-fprofile-generate=${pgoDir}`, '-std=c11', cFile, '-o', outPath, ...linkFlags];
                const gRes = spawnSync(cc, genFlags, { encoding: 'utf8' });
                if (gRes.status !== 0) {
                  emitError(format, `${cc} PGO pass 1 failed (${gRes.status}):\n${gRes.stderr || gRes.stdout}`, 1);
                }
                spawnSync(outPath, [], { stdio: 'ignore' });
                const useFlags = [...baseFlags, `-fprofile-use=${pgoDir}`, '-std=c11', '-Wall', '-Wextra', cFile, '-o', outPath, ...linkFlags];
                ccRes = spawnSync(cc, useFlags, { encoding: 'utf8' });
              } else {
                ccRes = spawnSync(cc, ccFlags, { encoding: 'utf8' });
              }
              if (ccRes.status !== 0) {
                emitError(format, `${cc} failed (${ccRes.status}):\n${ccRes.stderr || ccRes.stdout}`, 1);
              }
              warnings = (ccRes.stderr || '').trim();
              if (!noCache) {
                fs.mkdirSync(cacheDir, { recursive: true });
                fs.copyFileSync(outPath, cachedBin);
              }
            }
            const binSize = fs.statSync(outPath).size;
            const elapsedMs = Number((performance.now() - buildStartMs).toFixed(2));
            if (format === 'json') {
              process.stdout.write(
                JSON.stringify(
                  {
                    ok: true,
                    command: 'build',
                    file: file.display,
                    target,
                    release,
                    debug,
                    portable,
                    pgo: usePgo && release,
                    fast_math: fastMath,
                    cache_hit: cacheHit,
                    cache_key: cacheKey.slice(0, 16),
                    elapsed_ms: elapsedMs,
                    compiler: cc,
                    flags: ccFlags.slice(0, -3 - linkFlags.length),
                    out_file: outPath,
                    binary_bytes: binSize,
                    c11_bytes: Buffer.byteLength(out.c11, 'utf8'),
                    cc_warnings: warnings || undefined,
                    diagnostics: serializeDiagnostics(out.diagnostics),
                    lockfile_sha256: out.lockfile.match(/source_sha256\s*=\s*"([^"]+)"/)?.[1],
                  },
                  null,
                  2
                ) + '\n'
              );
            } else {
              if (warnings) process.stderr.write(warnings + '\n');
              process.stdout.write(
                `[axm build] Built native${release ? ' (--release)' : ''}${debug ? ' (--debug)' : ''}${usePgo && release ? ' (--pgo)' : ''}${cacheHit ? ' [CACHE HIT]' : ''} via ${cc} -> ${outPath} (${binSize} bytes, c11 ${Buffer.byteLength(out.c11, 'utf8')} bytes, ${elapsedMs}ms)\n`
              );
            }
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
          process.exit(0);
        }

        const artifactMap: Record<Exclude<BuildTarget, 'native'>, string> = {
          c11: out.c11,
          llvm: out.llvmIr,
          web: out.webHtml,
          sv: out.sv,
          wgsl: out.wgsl,
        };
        const extMap: Record<Exclude<BuildTarget, 'native'>, string> = {
          c11: '.c',
          llvm: '.ll',
          web: '.html',
          sv: '.sv',
          wgsl: '.wgsl',
        };
        const artifact = artifactMap[target];
        const outPath =
          typeof args.flags.out === 'string'
            ? path.resolve(args.flags.out)
            : null;

        if (out.success && outPath) {
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, artifact, 'utf8');
        }

        if (format === 'json') {
          process.stdout.write(
            JSON.stringify(
              {
                ok: out.success,
                command: 'build',
                file: file.display,
                target,
                out_file: outPath ?? undefined,
                artifact_bytes: Buffer.byteLength(artifact, 'utf8'),
                default_extension: extMap[target],
                artifact: out.success && !outPath ? artifact : undefined,
                diagnostics: serializeDiagnostics(out.diagnostics),
                lockfile_sha256: out.lockfile.match(/source_sha256\s*=\s*"([^"]+)"/)?.[1],
              },
              null,
              2
            ) + '\n'
          );
        } else {
          if (!out.success) {
            process.stdout.write(formatDiagnosticsHuman(out.diagnostics, file.source) + '\n');
            process.exit(1);
          }
          if (outPath) {
            process.stdout.write(`[axm build] Wrote ${target} artifact to ${outPath} (${Buffer.byteLength(artifact, 'utf8')} bytes)\n`);
          } else {
            process.stdout.write(artifact + (artifact.endsWith('\n') ? '' : '\n'));
          }
        }
        process.exit(out.success ? 0 : 1);
      }

      case 'fmt': {
        const file = readSourceFile(args.positionals[0]);
        const formatted = formatAxm(file.source);
        const changed = formatted !== file.source;
        const shouldWrite = Boolean(args.flags.write);
        const shouldCheck = Boolean(args.flags.check);
        if (shouldWrite && changed) {
          fs.writeFileSync(file.resolved, formatted, 'utf8');
        }

        if (format === 'json' || args.flags.json) {
          process.stdout.write(
            JSON.stringify(
              {
                ok: shouldCheck ? !changed : true,
                command: 'fmt',
                file: file.display,
                changed,
                wrote: shouldWrite && changed,
                formatted: shouldWrite || shouldCheck ? undefined : formatted,
              },
              null,
              2
            ) + '\n'
          );
        } else if (shouldCheck) {
          process.stdout.write(`[axm fmt] ${file.display}: ${changed ? 'NEEDS FORMATTING' : 'OK'}\n`);
        } else if (shouldWrite) {
          process.stdout.write(`[axm fmt] ${file.display}: ${changed ? 'formatted' : 'unchanged'}\n`);
        } else {
          process.stdout.write(formatted + (formatted.endsWith('\n') ? '' : '\n'));
        }
        process.exit(shouldCheck && changed ? 1 : 0);
      }

      case 'sim': {
        const target = args.positionals[0] ?? 'rv32i';
        const cycles = typeof args.flags.cycles === 'string' ? Math.max(1, Number(args.flags.cycles) || 16) : 16;

        let simResult;
        if (target === 'rv32i') {
          simResult = simulateRiscV(cycles);
        } else if (target === 'alu8') {
          simResult = simulateAlu8();
        } else {
          const file = readSourceFile(target);
          const parsed = parseAxm(file.source, file.display);
          const chip = parsed.ast.decls.find((d) => d.kind === 'chip' || d.kind === 'circuit');
          if (!chip) {
            emitError(format, `No chip or circuit declaration found in ${target}.`, 1);
          }
          let stimulus: Array<Record<string, number>> = [{ rst: 0, op: 0, a: 5, b: 3 }];
          if (typeof args.flags.stim === 'string') {
            const parsedStim = JSON.parse(args.flags.stim);
            if (!Array.isArray(parsedStim)) {
              throw new Error('--stim must be a JSON array of signal maps.');
            }
            stimulus = parsedStim;
          }
          simResult = simulateChipAst(chip, stimulus, typeof args.flags.cycles === 'string' ? cycles : undefined);
        }

        if (format === 'json') {
          process.stdout.write(
            JSON.stringify(
              {
                ok: true,
                command: 'sim',
                target,
                title: simResult.title,
                clock_freq: simResult.clockFreq,
                cycles: simResult.cycles.length,
                signals: simResult.signals,
                snapshots: simResult.cycles,
                vcd: simResult.vcd,
              },
              null,
              2
            ) + '\n'
          );
        } else {
          process.stdout.write(`[axm sim] ${simResult.title} (${simResult.cycles.length} cycles @ ${simResult.clockFreq})\n`);
          for (const snap of simResult.cycles) {
            process.stdout.write(`  cyc ${String(snap.cycle).padStart(2, ' ')} (${String(snap.timeNs).padStart(3, ' ')}ns): ${JSON.stringify(snap.values)}\n`);
          }
        }
        process.exit(0);
      }

      case 'repl': {
        const sessionDecls: string[] = [];
        const sessionStmts: string[] = [];
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
          prompt: 'axm> ',
        });
        process.stdout.write('AXM v3.1 Interactive REPL — type :help or :quit\n');
        rl.prompt();
        rl.on('line', (rawLine: string) => {
          const line = rawLine.trim();
          if (!line) {
            rl.prompt();
            return;
          }
          if (line === ':quit' || line === ':exit') {
            rl.close();
            return;
          }
          if (line === ':help') {
            process.stdout.write('Enter AXM statements (let x = 2 + 2), expressions (x * 10), declarations (fn f(a: i64) -> i64 { return a * 2 }), :clear, or :quit.\n');
            rl.prompt();
            return;
          }
          if (line === ':clear') {
            sessionDecls.length = 0;
            sessionStmts.length = 0;
            process.stdout.write('Session cleared.\n');
            rl.prompt();
            return;
          }

          const isTopDecl = /^(pub\s+)?(fn|async\s+fn|struct|enum|type|const|chip|view|theme|style)\b/.test(line);
          if (isTopDecl) {
            sessionDecls.push(line);
          }
          const isStmt = /^(let|mut|return|if|while|for|defer)\b/.test(line) || /\bio\.print\s*\(/.test(line);
          const src = isTopDecl
            ? `${sessionDecls.join('\n')}\nfn main() -> i32 {\n${sessionStmts.join('\n')}\nreturn 0\n}`
            : `${sessionDecls.join('\n')}\nfn main() -> i32 {\n${sessionStmts.join('\n')}\n${isStmt ? line : `io.print(${line})`}\nreturn 0\n}`;

          const out = compileAxm(src, DEFAULT_AXM_TOML, '<repl>');
          if (!out.success) {
            process.stdout.write(formatDiagnosticsHuman(out.diagnostics, src) + '\n');
          } else {
            if (!isTopDecl && line.startsWith('let ')) sessionStmts.push(line);
            const lines = out.vm.stdout.filter((l) => !l.startsWith('[axm-vm]'));
            const last = lines[lines.length - 1];
            if (last !== undefined) process.stdout.write(last + '\n');
          }
          rl.prompt();
        });
        rl.on('close', () => process.exit(0));
        return;
      }

      case 'dev': {
        const file = readSourceFile(args.positionals[0]);
        const toml = loadToml(file.resolved, args.flags.toml);
        const port = typeof args.flags.port === 'string' ? Number(args.flags.port) || 3001 : 3001;
        let currentHtml = '';
        let buildCount = 0;
        const rebuild = () => {
          const src = fs.readFileSync(file.resolved, 'utf8');
          const out = compileAxm(src, toml.content, file.display, {
            fileExists: makeFileExistsChecker(file.resolved),
          });
          buildCount++;
          if (out.success) {
            currentHtml = out.webHtml;
            process.stdout.write(`[axm dev] build #${buildCount} OK (${out.compileMs.toFixed(2)}ms)\n`);
          } else {
            const errText = formatDiagnosticsHuman(out.diagnostics, src);
            currentHtml = `<!doctype html><html><body style="background:#18181b;color:#f87171;font-family:monospace;padding:24px;white-space:pre-wrap;">${errText.replace(/</g, '&lt;')}</body></html>`;
            process.stdout.write(`[axm dev] build #${buildCount} FAILED\n`);
          }
        };
        rebuild();
        fs.watch(file.resolved, { persistent: true }, () => {
          try {
            rebuild();
          } catch (e) {
            process.stderr.write(`[axm dev] watch error: ${e instanceof Error ? e.message : String(e)}\n`);
          }
        });
        const server = http.createServer((_req, res) => {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(currentHtml);
        });
        server.listen(port, () => {
          process.stdout.write(`[axm dev] Serving ${file.display} at http://localhost:${port} (watching for changes)\n`);
        });
        return;
      }

      case 'lsp': {
        startAxmLsp();
        return;
      }

      case 'pkg': {
        const sub = args.positionals[0];
        const pkgDir = typeof args.flags.dir === 'string' ? path.resolve(args.flags.dir) : process.cwd();
        const lockPath = path.join(pkgDir, 'axm.lock');
        interface LockDep {
          name: string;
          path: string;
          sha256: string;
          capabilities: string[];
        }
        interface LockFile {
          version: string;
          algorithm: 'sha256';
          dependencies: LockDep[];
        }
        const readLock = (): LockFile => {
          if (!fs.existsSync(lockPath)) return { version: AXM_VERSION, algorithm: 'sha256', dependencies: [] };
          return JSON.parse(fs.readFileSync(lockPath, 'utf8')) as LockFile;
        };
        const writeLock = (lock: LockFile) => {
          const sorted: LockFile = {
            version: AXM_VERSION,
            algorithm: 'sha256',
            dependencies: [...lock.dependencies].sort((a, b) => a.name.localeCompare(b.name)),
          };
          fs.mkdirSync(pkgDir, { recursive: true });
          fs.writeFileSync(lockPath, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
        };
        const auditCaps = (src: string): string[] => {
          const caps = new Set<string>();
          for (const m of src.matchAll(/\buses\s+([A-Za-z0-9_.,\s]+)/g)) {
            for (const c of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
              const token = c.split(/\s+/)[0];
              if (['fs', 'net', 'crypto', 'gpu', 'hw.mmio', 'ffi'].includes(token)) caps.add(token);
            }
          }
          if (/\b(?:async_http_serve|net_tcp_|net_http_)/.test(src)) caps.add('net');
          if (/\b(?:fs_read|fs_write|fs_exists)/.test(src)) caps.add('fs');
          if (/\b(?:sha256_hex|blake3|encrypt|decrypt)/.test(src)) caps.add('crypto');
          return Array.from(caps).sort();
        };

        if (sub === 'init') {
          const lock = readLock();
          writeLock(lock);
          if (format === 'json') {
            process.stdout.write(JSON.stringify({ ok: true, command: 'pkg init', lockfile: lockPath, dependencies: lock.dependencies.length }, null, 2) + '\n');
          } else {
            process.stdout.write(`[axm pkg] Initialized deterministic ${lockPath}\n`);
          }
          process.exit(0);
        }

        if (sub === 'add') {
          const depPathArg = args.positionals[1];
          if (!depPathArg) emitError(format, 'Usage: axm pkg add <file.axm> [--dir=<project>]');
          const resolvedDep = path.resolve(depPathArg);
          if (!fs.existsSync(resolvedDep)) emitError(format, `Dependency file not found: ${depPathArg}`, 1);
          const src = fs.readFileSync(resolvedDep, 'utf8');
          const sha256 = crypto.createHash('sha256').update(src).digest('hex');
          const name = path.basename(resolvedDep, path.extname(resolvedDep));
          const caps = auditCaps(src);
          const relPath = path.relative(pkgDir, resolvedDep).replace(/\\/g, '/');
          const lock = readLock();
          const filtered = lock.dependencies.filter((d) => d.name !== name);
          filtered.push({ name, path: relPath, sha256, capabilities: caps });
          writeLock({ ...lock, dependencies: filtered });
          if (format === 'json') {
            process.stdout.write(JSON.stringify({ ok: true, command: 'pkg add', name, sha256, capabilities: caps, lockfile: lockPath }, null, 2) + '\n');
          } else {
            process.stdout.write(`[axm pkg] Locked ${name} (sha256:${sha256.slice(0, 16)}…, caps: ${caps.length > 0 ? caps.join(', ') : 'none'})\n`);
          }
          process.exit(0);
        }

        if (sub === 'verify') {
          if (!fs.existsSync(lockPath)) emitError(format, `Lockfile not found: ${lockPath}`, 1);
          const lock = readLock();
          const mismatches: Array<{ name: string; expected: string; actual: string }> = [];
          for (const dep of lock.dependencies) {
            const depFile = path.resolve(pkgDir, dep.path);
            if (!fs.existsSync(depFile)) {
              mismatches.push({ name: dep.name, expected: dep.sha256, actual: 'MISSING' });
              continue;
            }
            const actual = crypto.createHash('sha256').update(fs.readFileSync(depFile, 'utf8')).digest('hex');
            if (actual !== dep.sha256) mismatches.push({ name: dep.name, expected: dep.sha256, actual });
          }
          const ok = mismatches.length === 0;
          if (format === 'json') {
            process.stdout.write(JSON.stringify({ ok, command: 'pkg verify', checked: lock.dependencies.length, mismatches }, null, 2) + '\n');
          } else {
            process.stdout.write(ok ? `[axm pkg] Verified ${lock.dependencies.length} dependencies (SHA-256 OK)\n` : `[axm pkg] FAILED: ${mismatches.length} integrity mismatch(es)\n`);
          }
          process.exit(ok ? 0 : 1);
        }

        emitError(format, 'Usage: axm pkg <init|add|verify> [file.axm] [--dir=<project>]');
        break;
      }

      case 'bench': {
        const fairCandidate = path.resolve(path.dirname(process.argv[1] || '.'), '../../benchmarks/fair_bench.ts');
        const resolvedBench = fs.existsSync(fairCandidate) ? fairCandidate : path.resolve('benchmarks/fair_bench.ts');
        if (!fs.existsSync(resolvedBench)) {
          emitError(format, `Benchmark runner not found at ${resolvedBench}`);
        }
        const benchArgs: string[] = [];
        if (format === 'json') benchArgs.push('--format=json');
        if (typeof args.flags.track === 'string') benchArgs.push(`--track=${args.flags.track}`);
        if (typeof args.flags.warmup === 'string') benchArgs.push(`--warmup=${args.flags.warmup}`);
        if (typeof args.flags.runs === 'string') benchArgs.push(`--runs=${args.flags.runs}`);
        const res = spawnSync(process.execPath, [...process.execArgv, resolvedBench, ...benchArgs], {
          stdio: 'inherit',
          env: process.env,
        });
        process.exit(res.status ?? 1);
      }

      case 'test': {
        const unitResults = runAllAxmTests();
        const ecoResults = args.flags['unit-only'] ? [] : runEcosystemChecks();
        const results = [...unitResults, ...ecoResults.map((r, i) => ({ ...r, id: unitResults.length + i + 1 }))];
        const passed = results.filter((r) => r.passed).length;
        const failed = results.filter((r) => !r.passed);
        const ok = failed.length === 0;

        if (format === 'json' || args.flags.json) {
          process.stdout.write(
            JSON.stringify(
              {
                ok,
                command: 'test',
                total: results.length,
                passed,
                failed: failed.length,
                failures: failed,
                results,
              },
              null,
              2
            ) + '\n'
          );
        } else {
          for (const f of failed) {
            process.stdout.write(`FAIL [${f.category}] ${f.name}: ${f.detail ?? 'assertion failed'}\n`);
          }
          process.stdout.write(`[axm test] ${passed}/${results.length} passed, ${failed.length} failed\n`);
        }
        process.exit(ok ? 0 : 1);
      }

      default:
        emitError(format, `Unknown command '${args.command}'. Run 'axm --help' for usage.`);
    }
  } catch (err) {
    emitError(format, err instanceof Error ? err.message : String(err), 2);
  }
}

main();
