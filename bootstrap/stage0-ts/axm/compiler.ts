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
import { emitLlvmIr } from './llvm_codegen';

export interface CompileOptions {
  fileExists?: (path: string) => boolean;
  readFile?: (path: string) => string | null;
  strictProofs?: boolean;
  fastMath?: boolean;
  debug?: boolean;
  isExpandedAudit?: boolean;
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
  llvmIr: string;
  wgsl: string;
  sv: string;
  webHtml: string;
  diagnostics: Diagnostic[];
  compileMs: number;
  success: boolean;
}

function extractImportTarget(signature: string): string {
  const quoted = /"([^"]+)"/.exec(signature)?.[1];
  const bare = /^import\s+([A-Za-z_][\w./-]*)/.exec(signature)?.[1];
  return quoted ?? bare ?? '';
}

function resolveImports(
  ast: AstModule,
  fileName: string,
  readFile: (path: string) => string | null
): AstModule {
  const visited = new Set<string>([fileName.replace(/\\/g, '/')]);
  const existingNames = new Set(ast.decls.filter((d) => d.kind !== 'import').map((d) => `${d.kind}:${d.name}`));
  const importedDecls: AstModule['decls'] = [];

  const visit = (decls: AstModule['decls']) => {
    for (const d of decls) {
      if (d.kind !== 'import') continue;
      const target = extractImportTarget(d.signature);
      if (!target) continue;
      const norm = target.endsWith('.axm') ? target : `${target.replace(/\./g, '/')}.axm`;
      if (visited.has(norm) || visited.has(target)) continue;
      const content = readFile(norm) ?? readFile(target);
      if (!content) continue;
      visited.add(norm);
      visited.add(target);
      const parsed = parseAxm(content, norm);
      visit(parsed.ast.decls);
      for (const id of parsed.ast.decls) {
        if (id.kind === 'import') continue;
        if (id.kind === 'fn' && id.name === 'main') continue;
        const key = `${id.kind}:${id.name}`;
        if (!existingNames.has(key)) {
          existingNames.add(key);
          importedDecls.push(id);
        }
      }
    }
  };

  visit(ast.decls);
  if (importedDecls.length === 0) return ast;
  return {
    ...ast,
    decls: [...importedDecls, ...ast.decls],
  };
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
  const resolvedAst = options.readFile
    ? resolveImports(parseRes.ast, fileName, options.readFile)
    : parseRes.ast;
  const sema = analyzeSemantics(resolvedAst, manifestRes.manifest, source, {
    fileExists: options.fileExists,
    strictProofs: options.strictProofs,
    fileName,
  });
  const ir = buildAndOptimizeIr(resolvedAst);
  ir.stats.boundsEliminated = sema.boundsEliminated;

  const c11Res = emitC11WithDiagnostics(resolvedAst, ir, {
    debug: options.debug,
    provenBoundsOffsets: sema.provenBoundsOffsets,
    provenSliceLens: sema.provenSliceLens,
  });

  const allDiagnostics: Diagnostic[] = [
    ...manifestRes.diagnostics,
    ...parseRes.diagnostics,
    ...sema.diagnostics,
    ...c11Res.diagnostics,
  ];

  const success = !allDiagnostics.some((d) => d.severity === 'error');
  const vm = runAxmVm(resolvedAst);
  const c11 = c11Res.code;
  const llvmIr = emitLlvmIr(resolvedAst, ir, {
    fastMath: options.fastMath,
    proofObligations: sema.proofObligations,
  });
  const wgsl = emitWgsl(resolvedAst);
  const sv = emitSystemVerilog(resolvedAst);
  const webHtml = emitWebBundleHtml(resolvedAst);
  const lockfile = generateAxmLock(manifestRes.manifest, source, fileName);

  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    manifest: manifestRes.manifest,
    lockfile,
    tokens: parseRes.tokens,
    ast: resolvedAst,
    sema,
    ir,
    vm,
    c11,
    llvmIr,
    wgsl,
    sv,
    webHtml,
    diagnostics: allDiagnostics,
    compileMs: Math.max(0.1, Number((end - start).toFixed(2))),
    success,
  };
}
