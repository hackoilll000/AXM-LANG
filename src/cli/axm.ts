#!/usr/bin/env tsx
/**
 * AXM v3.1 Command-Line Toolchain (`axm`)
 * Supports: check, run, build (--target=c11|web|sv|wgsl), fmt, sim, test
 * Every command supports `--format=json` and exits non-zero on errors.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { compileAxm } from '../axm/compiler';
import { formatAxm } from '../axm/codegen';
import { formatDiagnosticsHuman, formatDiagnosticsJson, type Diagnostic } from '../axm/diagnostics';
import { DEFAULT_AXM_TOML } from '../axm/manifest';
import { parseAxm } from '../axm/parser';
import { simulateAlu8, simulateChipAst, simulateRiscV } from '../axm/hwSim';
import { runAllAxmTests } from '../axm/tests';

type OutputFormat = 'human' | 'json';
type BuildTarget = 'c11' | 'native' | 'web' | 'sv' | 'wgsl';

function detectCCompiler(): string | null {
  for (const cc of ['gcc', 'clang']) {
    try {
      execFileSync(cc, ['--version'], { stdio: 'ignore' });
      return cc;
    } catch {
      // try next compiler
    }
  }
  return null;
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
    } else if (!command) {
      command = raw;
    } else {
      positionals.push(raw);
    }
  }

  return { command, positionals, flags };
}

function getFormat(flags: Record<string, string | boolean>): OutputFormat {
  return flags.format === 'json' ? 'json' : 'human';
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
      'AXM v4.0 Toolchain (axm)',
      '',
      'Usage:',
      '  axm check <file.axm> [--strict-proofs] [--toml=axm.toml] [--format=json|human]',
      '  axm run <file.axm> [--strict-proofs] [--toml=axm.toml] [--format=json|human]',
      '  axm build <file.axm> --target=c11|native|web|sv|wgsl [--release] [--strict-proofs] [--out=<file>] [--toml=axm.toml] [--format=json|human]',
      '  axm fmt <file.axm> [--write] [--format=json|human]',
      '  axm sim <file.axm|rv32i|alu8> [--cycles=N] [--stim=<json>] [--format=json|human]',
      '  axm bench [--format=json|human]',
      '  axm repl',
      '  axm dev <file.axm> [--port=3001] [--toml=axm.toml]',
      '  axm test [--format=json|human]',
      '',
    ].join('\n')
  );
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const format = getFormat(args.flags);

  if (args.flags.help || !args.command || args.command === 'help') {
    if (format === 'json') {
      process.stdout.write(
        JSON.stringify(
          {
            ok: true,
            version: '4.0.0',
            commands: ['check', 'run', 'build', 'fmt', 'sim', 'bench', 'repl', 'dev', 'test'],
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
      case 'check': {
        const file = readSourceFile(args.positionals[0]);
        const toml = loadToml(file.resolved, args.flags.toml);
        const strictProofs = Boolean(args.flags['strict-proofs']);
        const out = compileAxm(file.source, toml.content, file.display, {
          fileExists: makeFileExistsChecker(file.resolved),
          strictProofs,
        });
        const errorCount = out.diagnostics.filter((d) => d.severity === 'error').length;
        const warnCount = out.diagnostics.filter((d) => d.severity === 'warning').length;
        const proofCount = out.diagnostics.filter((d) => d.severity === 'proof').length;

        if (format === 'json') {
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
          strictProofs: Boolean(args.flags['strict-proofs']),
        });
        const ok = out.success && out.vm.haltedOk;

        if (format === 'json') {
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
        if (!['c11', 'native', 'web', 'sv', 'wgsl'].includes(rawTarget)) {
          emitError(format, `Unsupported build target '${rawTarget}'. Expected one of: c11, native, web, sv, wgsl.`);
        }
        const target = rawTarget as BuildTarget;
        const release = Boolean(args.flags.release);
        const out = compileAxm(file.source, toml.content, file.display, {
          fileExists: makeFileExistsChecker(file.resolved),
          strictProofs: Boolean(args.flags['strict-proofs']),
        });

        if (target === 'native') {
          if (!out.success) {
            if (format === 'json') {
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

          const cc = detectCCompiler();
          if (!cc) {
            emitError(format, 'No C compiler (gcc or clang) found in PATH for --target=native.');
          }
          const stem = path.basename(file.resolved, path.extname(file.resolved));
          const outPath = typeof args.flags.out === 'string' ? path.resolve(args.flags.out) : path.resolve(stem);
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'axm-native-'));
          const cFile = path.join(tmpDir, `${stem}.c`);
          const ccFlags = release
            ? ['-O3', '-march=native', '-flto', '-std=c11', '-Wall', '-Wextra', cFile, '-o', outPath]
            : ['-O1', '-std=c11', '-Wall', '-Wextra', cFile, '-o', outPath];

          try {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(cFile, out.c11, 'utf8');
            const ccRes = spawnSync(cc, ccFlags, { encoding: 'utf8' });
            if (ccRes.status !== 0) {
              emitError(format, `${cc} failed (${ccRes.status}):\n${ccRes.stderr || ccRes.stdout}`, 1);
            }
            const binSize = fs.statSync(outPath).size;
            const warnings = (ccRes.stderr || '').trim();
            if (format === 'json') {
              process.stdout.write(
                JSON.stringify(
                  {
                    ok: true,
                    command: 'build',
                    file: file.display,
                    target,
                    release,
                    compiler: cc,
                    flags: ccFlags.slice(0, -3),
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
                `[axm build] Built native${release ? ' (--release)' : ''} binary via ${cc} -> ${outPath} (${binSize} bytes, c11 ${Buffer.byteLength(out.c11, 'utf8')} bytes)\n`
              );
            }
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
          process.exit(0);
        }

        const artifactMap: Record<Exclude<BuildTarget, 'native'>, string> = {
          c11: out.c11,
          web: out.webHtml,
          sv: out.sv,
          wgsl: out.wgsl,
        };
        const extMap: Record<Exclude<BuildTarget, 'native'>, string> = {
          c11: '.c',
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
        if (shouldWrite && changed) {
          fs.writeFileSync(file.resolved, formatted, 'utf8');
        }

        if (format === 'json') {
          process.stdout.write(
            JSON.stringify(
              {
                ok: true,
                command: 'fmt',
                file: file.display,
                changed,
                wrote: shouldWrite && changed,
                formatted: shouldWrite ? undefined : formatted,
              },
              null,
              2
            ) + '\n'
          );
        } else if (shouldWrite) {
          process.stdout.write(`[axm fmt] ${file.display}: ${changed ? 'formatted' : 'unchanged'}\n`);
        } else {
          process.stdout.write(formatted + (formatted.endsWith('\n') ? '' : '\n'));
        }
        process.exit(0);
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

      case 'bench': {
        const benchScript = path.resolve(path.dirname(process.argv[1] || '.'), '../../benchmarks/run_benchmarks.ts');
        const resolvedBench = fs.existsSync(benchScript) ? benchScript : path.resolve('benchmarks/run_benchmarks.ts');
        if (!fs.existsSync(resolvedBench)) {
          emitError(format, `Benchmark runner not found at ${resolvedBench}`);
        }
        const benchArgs = format === 'json' ? ['--format=json'] : [];
        const res = spawnSync(process.execPath, [...process.execArgv, resolvedBench, ...benchArgs], {
          stdio: 'inherit',
          env: process.env,
        });
        process.exit(res.status ?? 1);
      }

      case 'test': {
        const results = runAllAxmTests();
        const passed = results.filter((r) => r.passed).length;
        const failed = results.filter((r) => !r.passed);
        const ok = failed.length === 0;

        if (format === 'json') {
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
