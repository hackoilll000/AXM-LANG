/**
 * AXM Unified Compiler Pipeline
 * Chains Lexer -> Parser & Blueprint Expander -> Sema/Security/Proof Verifier -> IR/SuperOpt -> 6 Codegen Targets.
 */

import { Diagnostic } from './diagnostics';
import { AxmManifest, generateAxmLock, parseAxmToml } from './manifest';
import { AstModule, parseAxm } from './parser';
import { SemaReport, analyzeSemantics } from './sema';
import { IrResult, buildAndOptimizeIr } from './ir';
import { Token } from './lexer';
import {
  VmRunResult,
  emitC11WithDiagnostics,
  emitSystemVerilog,
  emitWebBundleHtml,
  emitWgsl,
  runAxmVm,
} from './codegen';

export interface CompileOptions {
  fileExists?: (path: string) => boolean;
  strictProofs?: boolean;
}

export interface CompileOutput {
  manifest: AxmManifest;
  lockfile: string;
  tokens: Token[];
  ast: AstModule;
  sema: SemaReport;
  ir: IrResult;
  vm: VmRunResult;
  c11: string;
  wgsl: string;
  sv: string;
  webHtml: string;
  diagnostics: Diagnostic[];
  compileMs: number;
  success: boolean;
}

export function compileAxm(
  source: string,
  tomlSource: string,
  fileName = 'main.axm',
  options: CompileOptions = {}
): CompileOutput {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();

  const manifestRes = parseAxmToml(tomlSource, 'axm.toml');
  const parseRes = parseAxm(source, fileName);
  const sema = analyzeSemantics(parseRes.ast, manifestRes.manifest, source, {
    fileExists: options.fileExists,
    strictProofs: options.strictProofs,
  });
  const ir = buildAndOptimizeIr(parseRes.ast);

  const c11Res = emitC11WithDiagnostics(parseRes.ast, ir);

  const allDiagnostics: Diagnostic[] = [
    ...manifestRes.diagnostics,
    ...parseRes.diagnostics,
    ...sema.diagnostics,
    ...c11Res.diagnostics,
  ];

  const success = !allDiagnostics.some((d) => d.severity === 'error');
  const vm = runAxmVm(parseRes.ast);
  const c11 = c11Res.code;
  const wgsl = emitWgsl(parseRes.ast);
  const sv = emitSystemVerilog(parseRes.ast);
  const webHtml = emitWebBundleHtml(parseRes.ast);
  const lockfile = generateAxmLock(manifestRes.manifest, source, fileName);

  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    manifest: manifestRes.manifest,
    lockfile,
    tokens: parseRes.tokens,
    ast: parseRes.ast,
    sema,
    ir,
    vm,
    c11,
    wgsl,
    sv,
    webHtml,
    diagnostics: allDiagnostics,
    compileMs: Math.max(0.1, Number((end - start).toFixed(2))),
    success,
  };
}
