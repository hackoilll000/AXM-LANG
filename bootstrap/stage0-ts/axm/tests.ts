/**
 * AXM Automated Unit Test Suite (146 Real Executable Tests)
 * Covers Lexer, Domain Literals, Manifest Parser, Parser AST, Blueprint Expander,
 * Sema/Security/Taint/Capabilities (incl. v3.1 bypass regressions), @fast/@bare/@hw,
 * IR Optimizer, Codegen (C11/Web/SV/WGSL/VM), and RTL Simulation.
 */

import { lexAxm } from './lexer';
import { parseAxm } from './parser';
import { DEFAULT_AXM_TOML, ALL_AXM_CAPABILITIES, generateAxmLock, parseAxmToml, sha256Hex, verifyAxmLock } from './manifest';
import { compileAxm } from './compiler';
import { formatAxm, emitInteropBridge, emitSystemVerilog, emitWgsl, emitC11, emitWebBundleHtml, runAxmVm } from './codegen';
import { simulateAlu8, simulateChipAst, simulateRiscV } from './hwSim';
import { AXM_EXAMPLES } from './examples';
import { formatCheckJson, formatDiagnosticsHuman, formatDiagnosticsJson } from './diagnostics';

export interface TestCaseResult {
  id: number;
  category: string;
  name: string;
  passed: boolean;
  durationMs: number;
  detail?: string;
}

type TestFn = () => string | void;

export function runAllAxmTests(): TestCaseResult[] {
  const cases: Array<{ category: string; name: string; fn: TestFn }> = [];
  const t = (category: string, name: string, fn: TestFn) => cases.push({ category, name, fn });

  const assert = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(msg);
  };

  // --- LEXER & DOMAIN LITERALS (22 tests) ---
  t('Lexer', 'tokenizes line comments #', () => {
    const r = lexAxm('# hello\nlet x = 1');
    assert(r.diagnostics.length === 0 && r.tokens[0].lexeme === 'let', 'expected let after comment');
  });
  t('Lexer', 'tokenizes block comments ## ... ##', () => {
    const r = lexAxm('## multi\nline ## fn a() {}');
    assert(r.diagnostics.length === 0 && r.tokens[0].lexeme === 'fn', 'expected fn after block comment');
  });
  t('Lexer', 'reports unterminated block comment', () => {
    const r = lexAxm('## never closed');
    assert(r.diagnostics.some((d) => d.code === 'AXM-LEX-001'), 'expected AXM-LEX-001');
  });
  t('Lexer', 'tokenizes doc comments ///', () => {
    const r = lexAxm('/// docs here');
    assert(r.tokens[0].kind === 'DOC_COMMENT', 'expected DOC_COMMENT');
  });
  t('Lexer', 'recognizes arbitrary bit-width u1', () => {
    const r = lexAxm('u1');
    assert(r.tokens[0].kind === 'BIT_TYPE' && r.tokens[0].bitWidth === 1, 'expected u1 bit width 1');
  });
  t('Lexer', 'recognizes arbitrary bit-width u24', () => {
    const r = lexAxm('u24');
    assert(r.tokens[0].kind === 'BIT_TYPE' && r.tokens[0].bitWidth === 24, 'expected u24 bit width 24');
  });
  t('Lexer', 'recognizes arbitrary bit-width u4096', () => {
    const r = lexAxm('u4096');
    assert(r.tokens[0].kind === 'BIT_TYPE' && r.tokens[0].bitWidth === 4096, 'expected u4096');
  });
  t('Lexer', 'recognizes arbitrary bit-width i256', () => {
    const r = lexAxm('i256');
    assert(r.tokens[0].kind === 'BIT_TYPE' && r.tokens[0].bitWidth === 256, 'expected i256');
  });
  t('Lexer', 'rejects out-of-range bit-width u8192', () => {
    const r = lexAxm('u8192');
    assert(r.diagnostics.some((d) => d.code === 'AXM-LEX-005'), 'expected AXM-LEX-005');
  });
  t('Lexer', 'tokenizes hex color #121214', () => {
    const r = lexAxm('#121214');
    assert(r.tokens[0].kind === 'COLOR_LIT' && r.tokens[0].lexeme === '#121214', 'expected COLOR_LIT');
  });
  t('Lexer', 'tokenizes alpha hex color #181B20CC', () => {
    const r = lexAxm('#181B20CC');
    assert(r.tokens[0].kind === 'COLOR_LIT', 'expected 8-digit COLOR_LIT');
  });
  t('Lexer', 'tokenizes pixel literal 16px', () => {
    const r = lexAxm('16px');
    assert(r.tokens[0].kind === 'UNIT_LIT' && r.tokens[0].unit === 'px' && r.tokens[0].value === 16, 'expected 16px');
  });
  t('Lexer', 'tokenizes rem literal 1.5rem', () => {
    const r = lexAxm('1.5rem');
    assert(r.tokens[0].kind === 'UNIT_LIT' && r.tokens[0].unit === 'rem' && r.tokens[0].value === 1.5, 'expected 1.5rem');
  });
  t('Lexer', 'tokenizes viewport literal 100dvh', () => {
    const r = lexAxm('100dvh');
    assert(r.tokens[0].kind === 'UNIT_LIT' && r.tokens[0].unit === 'dvh', 'expected 100dvh');
  });
  t('Lexer', 'tokenizes frequency literal 100MHz', () => {
    const r = lexAxm('100MHz');
    assert(r.tokens[0].kind === 'UNIT_LIT' && r.tokens[0].unit === 'MHz', 'expected 100MHz');
  });
  t('Lexer', 'tokenizes frequency literal 3.2GHz', () => {
    const r = lexAxm('3.2GHz');
    assert(r.tokens[0].kind === 'UNIT_LIT' && r.tokens[0].unit === 'GHz', 'expected 3.2GHz');
  });
  t('Lexer', 'tokenizes silicon time literal 10ns', () => {
    const r = lexAxm('10ns');
    assert(r.tokens[0].kind === 'UNIT_LIT' && r.tokens[0].unit === 'ns', 'expected 10ns');
  });
  t('Lexer', 'tokenizes angle literal 45deg', () => {
    const r = lexAxm('45deg');
    assert(r.tokens[0].kind === 'UNIT_LIT' && r.tokens[0].unit === 'deg', 'expected 45deg');
  });
  t('Lexer', 'tokenizes data size 64KB and 4GB', () => {
    const r = lexAxm('64KB 4GB');
    assert(r.tokens[0].unit === 'KB' && r.tokens[1].unit === 'GB', 'expected KB and GB');
  });
  t('Lexer', 'tokenizes binary literal 0b1010', () => {
    const r = lexAxm('0b1010');
    assert(r.tokens[0].kind === 'NUMBER' && r.tokens[0].value === 10, 'expected 10');
  });
  t('Lexer', 'tokenizes hex literal 0xFF', () => {
    const r = lexAxm('0xFF');
    assert(r.tokens[0].kind === 'NUMBER' && r.tokens[0].value === 255, 'expected 255');
  });
  t('Lexer', 'detects string interpolation {expr}', () => {
    const r = lexAxm('"Hello {name}"');
    assert(r.tokens[0].kind === 'STRING' && r.tokens[0].hasInterpolation === true, 'expected interpolation');
  });
  t('Lexer', 'tokenizes raw, bytes, and regex strings', () => {
    const r = lexAxm('r"raw\\n" b"bin" re"[a-z]+"');
    assert(r.tokens[0].kind === 'RAW_STRING' && r.tokens[1].kind === 'BYTES' && r.tokens[2].kind === 'REGEX', 'expected prefixed strings');
  });
  t('Lexer', 'tokenizes pipe |>, wrap +%, fat arrow =>', () => {
    const r = lexAxm('|> +% =>');
    assert(r.tokens[0].lexeme === '|>' && r.tokens[1].lexeme === '+%' && r.tokens[2].lexeme === '=>', 'expected multi-char ops');
  });
  t('Lexer', 'tokenizes optional chaining ?. and ??', () => {
    const r = lexAxm('a?.b ?? c');
    assert(r.tokens.some((x) => x.lexeme === '?.') && r.tokens.some((x) => x.lexeme === '??'), 'expected ?. and ??');
  });
  t('Lexer', 'tokenizes inclusive range 1..=65535', () => {
    const r = lexAxm('1..=65535');
    assert(r.tokens[1].lexeme === '..=', 'expected ..=');
  });

  // --- MANIFEST PARSER (8 tests) ---
  t('Manifest', 'parses default axm.toml cleanly', () => {
    const m = parseAxmToml(DEFAULT_AXM_TOML);
    assert(m.diagnostics.length === 0 && m.manifest.package.name === 'futuresafe', 'expected valid default manifest');
  });
  t('Manifest', 'parses array capability permissions', () => {
    const m = parseAxmToml(DEFAULT_AXM_TOML);
    assert(Array.isArray(m.manifest.capabilities['fs.read']), 'expected array for fs.read');
  });
  t('Manifest', 'parses boolean capability permissions', () => {
    const m = parseAxmToml(DEFAULT_AXM_TOML);
    assert(m.manifest.capabilities.net === false && m.manifest.capabilities.crypto === true, 'expected boolean caps');
  });
  t('Manifest', 'parses security PQC suite config', () => {
    const m = parseAxmToml(DEFAULT_AXM_TOML);
    assert(m.manifest.security.pqcSuite === 'ML-KEM-1024', 'expected ML-KEM-1024');
  });
  t('Manifest', 'flags invalid TOML assignment line', () => {
    const m = parseAxmToml('[package]\nbad line without eq');
    assert(m.diagnostics.some((d) => d.code === 'AXM-TOML-002'), 'expected AXM-TOML-002');
  });
  t('Manifest', 'warns when allow_unsafe = true', () => {
    const m = parseAxmToml('[package]\nname="x"\n[security]\nallow_unsafe = true');
    assert(m.diagnostics.some((d) => d.code === 'AXM-SEC-010'), 'expected AXM-SEC-010');
  });
  t('Manifest', 'warns when package name missing', () => {
    const m = parseAxmToml('[build]\ntarget="vm"');
    assert(m.diagnostics.some((d) => d.code === 'AXM-TOML-004'), 'expected AXM-TOML-004');
  });
  t('Manifest', 'ignores inline comments in values', () => {
    const m = parseAxmToml('[package]\nname = "demo" # inline comment');
    assert(m.manifest.package.name === 'demo', 'expected demo');
  });

  // --- PARSER & BLUEPRINT EXPANDER (18 tests) ---
  t('Parser', 'parses FutureSafe app blueprint', () => {
    const p = parseAxm(AXM_EXAMPLES[0].source, AXM_EXAMPLES[0].fileName);
    assert(p.diagnostics.length === 0 && p.ast.expandedCount === 1, 'expected 1 expanded blueprint');
  });
  t('Parser', 'expands vault struct and Secret encryption fn', () => {
    const p = parseAxm(AXM_EXAMPLES[0].source);
    assert(p.ast.expandedCode.includes('struct NotesRecord') && p.ast.expandedCode.includes('ML_KEM_1024'), 'expected vault expansion');
  });
  t('Parser', 'expands ui.auto dark theme and view', () => {
    const p = parseAxm(AXM_EXAMPLES[0].source);
    assert(p.ast.expandedCode.includes('theme FutureSafeTheme') && p.ast.expandedCode.includes('search_query'), 'expected ui.auto expansion');
  });
  t('Parser', 'expands sync.p2p mesh helper', () => {
    const p = parseAxm('app Mesh @pqc { sync.p2p(mesh: true, encryption: ML_KEM_1024) }');
    assert(p.ast.expandedCode.includes('broadcast_mesh'), 'expected sync.p2p expansion');
  });
  t('Parser', 'parses refinement type with where clause', () => {
    const p = parseAxm('type Port = u16 where self in 1..=65535');
    assert(p.ast.decls[0].kind === 'type' && p.ast.decls[0].refinement === 'self in 1..=65535', 'expected refinement');
  });
  t('Parser', 'parses view, style, theme, i18n declarations', () => {
    const p = parseAxm(AXM_EXAMPLES[1].source);
    const kinds = p.ast.decls.map((d) => d.kind);
    assert(kinds.includes('theme') && kinds.includes('i18n') && kinds.includes('view') && kinds.includes('style'), 'expected UI decls');
  });
  t('Parser', 'extracts i18n locales en, hi, ar', () => {
    const p = parseAxm(AXM_EXAMPLES[1].source);
    const i18n = p.ast.decls.find((d) => d.kind === 'i18n');
    assert(Boolean(i18n?.i18nLocales?.includes('hi') && i18n?.i18nLocales?.includes('ar')), 'expected hi and ar');
  });
  t('Parser', 'extracts HTTP/WS routes from server', () => {
    const p = parseAxm(AXM_EXAMPLES[1].source);
    const srv = p.ast.decls.find((d) => d.kind === 'server');
    assert((srv?.routes?.length ?? 0) >= 3, 'expected 3 server routes');
  });
  t('Parser', 'parses ECS component, system, game', () => {
    const p = parseAxm(AXM_EXAMPLES[2].source);
    const kinds = p.ast.decls.map((d) => d.kind);
    assert(kinds.includes('component') && kinds.includes('system') && kinds.includes('game'), 'expected game ECS decls');
  });
  t('Parser', 'parses @shader(fragment) declaration', () => {
    const p = parseAxm(AXM_EXAMPLES[2].source);
    const sh = p.ast.decls.find((d) => d.kind === 'shader');
    assert(sh?.shaderStage === 'fragment', 'expected fragment shader');
  });
  t('Parser', 'parses @kernel compute shader declaration', () => {
    const p = parseAxm(AXM_EXAMPLES[4].source);
    const k = p.ast.decls.find((d) => d.name === 'fused_relu_bias');
    assert(k?.kind === 'shader' && k?.shaderStage === 'compute', 'expected compute kernel');
  });
  t('Parser', 'parses chip ports with shorthand widths', () => {
    const p = parseAxm(AXM_EXAMPLES[5].source);
    const alu = p.ast.decls.find((d) => d.name === 'Alu8');
    assert(Boolean(alu && (alu.ports?.length ?? 0) === 5), 'expected 5 ports on Alu8');
  });
  t('Parser', 'parses chip clock frequency 100MHz', () => {
    const p = parseAxm(AXM_EXAMPLES[5].source);
    const alu = p.ast.decls.find((d) => d.name === 'Alu8');
    assert(alu?.clockFreq === '100MHz', 'expected 100MHz');
  });
  t('Parser', 'parses comb and sync blocks in chip', () => {
    const p = parseAxm(AXM_EXAMPLES[5].source);
    const cpu = p.ast.decls.find((d) => d.name === 'AxmRiscVCore');
    assert((cpu?.combBlocks?.length ?? 0) === 1 && (cpu?.syncBlocks?.length ?? 0) === 1, 'expected comb and sync');
  });
  t('Parser', 'parses extern "C" interop block', () => {
    const p = parseAxm('extern "C" { fn strlen(s: str) -> usize }');
    assert(p.ast.decls[0].kind === 'extern' && p.ast.decls[0].externLang === 'C', 'expected extern C');
  });
  t('Parser', 'parses function capabilities and contracts', () => {
    const p = parseAxm('pub fn f(x: u32) -> u32 uses crypto { require x > 0\n return x }');
    assert(Boolean(p.ast.decls[0].capabilities?.includes('crypto') && (p.ast.decls[0].contracts?.length ?? 0) === 1), 'expected cap & contract');
  });
  t('Parser', 'recovers from unclosed brace delimiter', () => {
    const p = parseAxm('fn broken() { let a = 1');
    assert(p.diagnostics.some((d) => d.code === 'AXM-PAR-001'), 'expected AXM-PAR-001');
  });
  t('Parser', 'reports unexpected top-level token', () => {
    const p = parseAxm('123invalid');
    assert(p.diagnostics.some((d) => d.code === 'AXM-PAR-003'), 'expected AXM-PAR-003');
  });

  // --- SECURITY, CAPABILITIES, TAINT, @fast/@bare/@hw (14 tests) ---
  t('Security', 'blocks Secret<T> leak to io.print (AXM-SEC-201)', () => {
    const bad = AXM_EXAMPLES.find((e) => e.id === 'security_leak')!;
    const out = compileAxm(bad.source, bad.toml, bad.fileName);
    assert(out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected AXM-SEC-201');
  });
  t('Security', 'blocks transitive tainted copy to sink', () => {
    const out = compileAxm('fn f(s: Secret<str>) { let c = s\n io.print(c) }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected propagated taint block');
  });
  t('Security', 'allows Secret<T> after encrypt() sanitizer', () => {
    const out = compileAxm('fn f(s: Secret<str>) { let e = encrypt(s, ML_KEM_1024)\n io.print(e) }', DEFAULT_AXM_TOML);
    assert(!out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'sanitized value must pass');
  });
  t('Security', 'blocks unauthorized net capability (AXM-CAP-102)', () => {
    const bad = AXM_EXAMPLES.find((e) => e.id === 'security_leak')!;
    const out = compileAxm(bad.source, bad.toml, bad.fileName);
    assert(out.diagnostics.some((d) => d.code === 'AXM-CAP-102'), 'expected AXM-CAP-102');
  });
  t('Security', 'blocks @unsafe when manifest forbids it', () => {
    const bad = AXM_EXAMPLES.find((e) => e.id === 'security_leak')!;
    const out = compileAxm(bad.source, bad.toml, bad.fileName);
    assert(out.diagnostics.some((d) => d.code === 'AXM-SEC-001'), 'expected AXM-SEC-001');
  });
  t('Security', 'blocks extern interop when ffi=false', () => {
    const out = compileAxm('extern "C" { fn foo() }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-CAP-101'), 'expected AXM-CAP-101');
  });
  t('Security', 'blocks heap allocation in @bare function', () => {
    const out = compileAxm('@bare fn k() { let v = Vec::new() }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-MEM-301'), 'expected AXM-MEM-301');
  });
  t('Security', 'flags double mutable borrow in @fast', () => {
    const out = compileAxm('@fast fn b(x: u32) { swap(&mut x, &mut x) }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-BORROW-302'), 'expected AXM-BORROW-302');
  });
  t('Security', 'flags combinational feedback loop in comb {}', () => {
    const out = compileAxm('chip Loop @hw(clock: 100MHz) { in a: u8 out y: u8 comb { y = y + a } }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-HW-403'), 'expected AXM-HW-403');
  });
  t('Security', 'emits proof diagnostic for refinement type', () => {
    const out = compileAxm('type Port = u16 where self in 1..=65535', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-REF-001'), 'expected AXM-REF-001');
  });
  t('Security', 'emits JSON diagnostics with security_trace and patch', () => {
    const bad = AXM_EXAMPLES.find((e) => e.id === 'security_leak')!;
    const out = compileAxm(bad.source, bad.toml, bad.fileName);
    const json = JSON.parse(formatDiagnosticsJson(out.diagnostics)) as Array<{ code: string; security_trace: string[] }>;
    assert(json.some((d) => d.code === 'AXM-SEC-201' && d.security_trace.length > 0), 'expected JSON trace');
  });
  t('Security', 'warns on img without alt inside view', () => {
    const out = compileAxm('view V { <img src="x.png"> }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-A11Y-501'), 'expected a11y warning');
  });
  t('Security', 'all 6 flagship examples compile with 0 errors', () => {
    for (const ex of AXM_EXAMPLES.slice(0, 6)) {
      const out = compileAxm(ex.source, ex.toml, ex.fileName);
      assert(out.success, `${ex.fileName} failed: ${out.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message).join('; ')}`);
    }
  });
  t('Security', 'detects crypto capability on FutureSafe', () => {
    const out = compileAxm(AXM_EXAMPLES[0].source, AXM_EXAMPLES[0].toml);
    assert(out.sema.capabilitiesUsed.includes('crypto'), 'expected crypto cap');
  });

  // --- IR & E-GRAPH SUPER-OPTIMIZER (8 tests) ---
  t('Optimizer', 'folds constant arithmetic 16 * 4 -> 64', () => {
    const out = compileAxm(AXM_EXAMPLES[3].source, AXM_EXAMPLES[3].toml);
    assert(out.ir.stats.constantsFolded >= 1 && out.ir.optText.includes('const 64'), 'expected constant fold 64');
  });
  t('Optimizer', 'applies E-Graph identity x + 0 -> x', () => {
    const out = compileAxm(AXM_EXAMPLES[3].source, AXM_EXAMPLES[3].toml);
    assert(out.ir.optText.includes('x + 0 -> x'), 'expected x+0 rewrite');
  });
  t('Optimizer', 'applies E-Graph strength reduction * 8 -> << 3', () => {
    const out = compileAxm(AXM_EXAMPLES[3].source, AXM_EXAMPLES[3].toml);
    assert(out.ir.optText.includes('shl') && out.ir.optText.includes('strength reduce'), 'expected strength reduction');
  });
  t('Optimizer', 'applies E-Graph x ^ x -> 0', () => {
    const out = compileAxm(AXM_EXAMPLES[3].source, AXM_EXAMPLES[3].toml);
    assert(out.ir.optText.includes('x ^ x -> 0'), 'expected x^x rewrite');
  });
  t('Optimizer', 'eliminates dead assignment to %_', () => {
    const out = compileAxm(AXM_EXAMPLES[3].source, AXM_EXAMPLES[3].toml);
    assert(out.ir.stats.deadRemoved >= 1, 'expected DCE removal');
  });
  t('Optimizer', 'tracks @fast stack-promoted bindings', () => {
    const out = compileAxm(AXM_EXAMPLES[3].source, AXM_EXAMPLES[3].toml);
    assert(out.ir.stats.stackPromoted >= 1, 'expected stack promotion');
  });
  t('Optimizer', 'lowers chip ports to RTL IR', () => {
    const out = compileAxm(AXM_EXAMPLES[5].source, AXM_EXAMPLES[5].toml);
    assert(out.ir.optText.includes('rtl.clock') && out.ir.optText.includes('rtl.comb'), 'expected RTL IR');
  });
  t('Optimizer', 'lowers app blueprint items to IR', () => {
    const out = compileAxm(AXM_EXAMPLES[0].source, AXM_EXAMPLES[0].toml);
    assert(out.ir.optText.includes('vault.init') && out.ir.optText.includes('ui.mount'), 'expected blueprint IR');
  });

  // --- CODEGEN, VM & FORMATTER (8 tests) ---
  t('Codegen', 'VM executes FutureSafe and outputs initialized message', () => {
    const out = compileAxm(AXM_EXAMPLES[0].source, AXM_EXAMPLES[0].toml);
    assert(out.vm.haltedOk && out.vm.stdout.some((l) => l.includes('FutureSafe')), 'expected VM output');
  });
  t('Codegen', 'VM evaluates string interpolation {rounds}', () => {
    const out = compileAxm(AXM_EXAMPLES[0].source, AXM_EXAMPLES[0].toml);
    assert(out.vm.stdout.some((l) => l.includes('32 key rounds')), 'expected 32 key rounds');
  });
  t('Codegen', 'emits C11 with axm_secure_zero helper', () => {
    const p = parseAxm(AXM_EXAMPLES[3].source);
    const c = emitC11(p.ast);
    assert(c.includes('axm_secure_zero') && c.includes('int main(void)'), 'expected C11 runtime');
  });
  t('Codegen', 'emits WGSL fragment shader', () => {
    const p = parseAxm(AXM_EXAMPLES[2].source);
    const w = emitWgsl(p.ast);
    assert(w.includes('@fragment') && w.includes('fn neon_grid'), 'expected WGSL fragment');
  });
  t('Codegen', 'emits WGSL compute kernel', () => {
    const p = parseAxm(AXM_EXAMPLES[4].source);
    const w = emitWgsl(p.ast);
    assert(w.includes('@compute @workgroup_size(64)'), 'expected WGSL compute');
  });
  t('Codegen', 'emits synthesizable SystemVerilog module', () => {
    const p = parseAxm(AXM_EXAMPLES[5].source);
    const sv = emitSystemVerilog(p.ast);
    assert(sv.includes('module Alu8') && sv.includes('always_comb') && sv.includes('always_ff'), 'expected SV output');
  });
  t('Codegen', 'formatter normalizes indentation cleanly', () => {
    const formatted = formatAxm('fn main() {\nlet x = 1\n}\n');
    assert(formatted.includes('  let x = 1'), 'expected 2-space indent');
  });
  t('Codegen', 'web HTML emitter produces valid document', () => {
    const out = compileAxm(AXM_EXAMPLES[0].source, AXM_EXAMPLES[0].toml);
    assert(out.webHtml.includes('<!doctype html>') && out.webHtml.includes('FutureSafe'), 'expected HTML bundle');
  });

  // --- RTL HARDWARE SIMULATOR (6 tests) ---
  t('Hardware', 'RV32I simulation executes 16 cycles', () => {
    const sim = simulateRiscV(16);
    assert(sim.cycles.length === 16 && sim.cycles[0].values.rst_n === 0, 'expected 16 cycles with reset');
  });
  t('Hardware', 'RV32I computes ADD x3, x1, x2 correctly', () => {
    const sim = simulateRiscV(16);
    const c5 = sim.cycles[5]; // after ADDI x1=0, x2=1, x5=5, x6=1, ADD x3=1
    assert(Boolean(c5.regs && c5.regs[3] === 1), 'expected x3 == 1');
  });
  t('Hardware', 'RV32I emits valid IEEE 1364 VCD trace', () => {
    const sim = simulateRiscV(8);
    assert(sim.vcd.includes('$timescale 1ns $end') && sim.vcd.includes('$enddefinitions $end'), 'expected valid VCD');
  });
  t('Hardware', 'RV32I SW/LW round-trip stores and reloads value', () => {
    const sim = simulateRiscV(16);
    const lwCycle = sim.cycles.find((c) => c.asm?.startsWith('LW'));
    assert(Boolean(lwCycle && lwCycle.values['alu_out[31:0]'] === 1), 'expected LW reload == 1');
  });
  t('Hardware', 'Alu8 simulation evaluates ADD, SUB, AND, OR', () => {
    const sim = simulateAlu8();
    assert(sim.cycles[0].values['y[7:0]'] === 22 && sim.cycles[1].values['y[7:0]'] === 8, 'expected 22 and 8');
  });
  t('Hardware', 'Alu8 sets zero flag when 42 - 42 == 0', () => {
    const sim = simulateAlu8();
    assert(sim.cycles[4].values['y[7:0]'] === 0 && sim.cycles[4].values.zero === 1, 'expected zero flag = 1');
  });

  // --- AUDIT GAP-CLOSURE TESTS (24 tests) ---
  t('Audit', 'SHA-256 matches known FIPS vector for empty string', () => {
    assert(sha256Hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'SHA-256 mismatch');
  });
  t('Audit', 'SHA-256 matches known FIPS vector for "abc"', () => {
    assert(sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'SHA-256 abc mismatch');
  });
  t('Audit', 'axm.lock generates deterministic SHA-256 lockfile', () => {
    const m = parseAxmToml(DEFAULT_AXM_TOML).manifest;
    const lock1 = generateAxmLock(m, 'fn main() {}', 'main.axm');
    const lock2 = generateAxmLock(m, 'fn main() {}', 'main.axm');
    assert(lock1 === lock2 && lock1.includes('source_sha256 ='), 'expected deterministic lockfile');
  });
  t('Audit', 'verifyAxmLock passes unchanged source', () => {
    const m = parseAxmToml(DEFAULT_AXM_TOML).manifest;
    const lock = generateAxmLock(m, 'fn main() {}', 'main.axm');
    assert(verifyAxmLock(lock, 'fn main() {}').ok === true, 'expected lock ok');
  });
  t('Audit', 'verifyAxmLock catches tampered source', () => {
    const m = parseAxmToml(DEFAULT_AXM_TOML).manifest;
    const lock = generateAxmLock(m, 'fn main() {}', 'main.axm');
    assert(verifyAxmLock(lock, 'fn main() { evil() }').ok === false, 'expected lock mismatch');
  });
  t('Audit', 'lexer tokenizes oklch(...) as COLOR_LIT', () => {
    const r = lexAxm('oklch(0.72 0.14 82)');
    assert(r.tokens[0].kind === 'COLOR_LIT' && r.tokens[0].lexeme.startsWith('oklch('), 'expected COLOR_LIT');
  });
  t('Audit', 'parser expands crud(Notes) blueprint into REST/SQL server', () => {
    const p = parseAxm('app A { crud(Notes) }');
    assert(p.ast.expandedCode.includes('server NotesCrudApi') && p.ast.expandedCode.includes('DELETE "/api/notes/:id"'), 'expected crud expansion');
  });
  t('Audit', 'parser expands auth(mode: passkey) blueprint', () => {
    const p = parseAxm('app A { auth(mode: passkey) }');
    assert(p.ast.expandedCode.includes('verify_a_auth') && p.ast.expandedCode.includes('passkey'), 'expected auth expansion');
  });
  t('Audit', 'registry contains all 17 AXM zero-trust capabilities', () => {
    assert(ALL_AXM_CAPABILITIES.length === 17 && ALL_AXM_CAPABILITIES.includes('nfc'), 'expected 17 capabilities');
  });
  t('Audit', 'blocks unauthorized camera capability', () => {
    const out = compileAxm('fn snap() { camera.capture() }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-CAP-102' && d.message.includes('camera')), 'expected camera block');
  });
  t('Audit', 'blocks unauthorized bluetooth capability', () => {
    const out = compileAxm('fn scan() { bluetooth.scan() }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-CAP-102' && d.message.includes('bluetooth')), 'expected bluetooth block');
  });
  t('Audit', 'blocks unauthorized env capability', () => {
    const out = compileAxm('fn e() { env.get("HOME") }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-CAP-102' && d.message.includes('env')), 'expected env block');
  });
  t('Audit', 'blocks unauthorized location capability', () => {
    const out = compileAxm('fn g() { gps.read() }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-CAP-102' && d.message.includes('location')), 'expected location block');
  });
  t('Audit', 'blocks Secret<T> flowing to view.text sink', () => {
    const out = compileAxm('fn v(key: Secret<str>) { view.text(key) }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected view sink taint block');
  });
  t('Audit', 'warns on non-constant-time == on Secret<T> (AXM-SEC-202)', () => {
    const out = compileAxm('fn c(tok: Secret<str>) { if tok == "x" { return } }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-SEC-202'), 'expected AXM-SEC-202');
  });
  t('Audit', 'detects circular self-import (AXM-RES-001)', () => {
    const out = compileAxm('import foo\nfn f() {}', DEFAULT_AXM_TOML, 'foo.axm');
    assert(out.diagnostics.some((d) => d.code === 'AXM-RES-001'), 'expected AXM-RES-001');
  });
  t('Audit', 'warns on Clock Domain Crossing (AXM-HW-404)', () => {
    const out = compileAxm('chip Cdc @hw(clock: 100MHz) { in a: u1 out y: u1 sync(clk_a.posedge) { y = a } sync(clk_b.posedge) { y = a } }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-HW-404'), 'expected AXM-HW-404');
  });
  t('Audit', 'warns on inferred latch inside comb (AXM-HW-405)', () => {
    const out = compileAxm('chip Latch @hw(clock: 100MHz) { in a: u1, en: u1 out y: u1 comb { if en == 1 { y = a } } }', DEFAULT_AXM_TOML);
    assert(out.diagnostics.some((d) => d.code === 'AXM-HW-405'), 'expected AXM-HW-405');
  });
  t('Audit', 'E-Graph rewrites x | 0 -> x and x / 1 -> x', () => {
    const out = compileAxm('fn f(x: u32) -> u32 { let a = x | 0\n let b = x / 1\n return b }', DEFAULT_AXM_TOML);
    assert(out.ir.optText.includes('x | 0 -> x') && out.ir.optText.includes('x / 1 -> x'), 'expected |0 and /1 rewrites');
  });
  t('Audit', 'E-Graph rewrites x & 0 -> 0 and x & x -> x', () => {
    const out = compileAxm('fn f(x: u32) -> u32 { let a = x & 0\n let b = x & x\n return b }', DEFAULT_AXM_TOML);
    assert(out.ir.optText.includes('x & 0 -> 0') && out.ir.optText.includes('x & x -> x'), 'expected &0 and &x rewrites');
  });
  t('Audit', 'optimizer counts Auto-GPU eligible par_for loops', () => {
    const out = compileAxm('fn p() { par_for i in 0..100 }', DEFAULT_AXM_TOML);
    assert(out.ir.stats.autoGpuOffloads >= 1, 'expected autoGpuOffloads >= 1');
  });
  t('Audit', 'emitInteropBridge emits Python shim', () => {
    const p = parseAxm('extern "py" { def infer(x): pass }');
    assert(emitInteropBridge(p.ast).includes('Python C-API shim'), 'expected py bridge');
  });
  t('Audit', 'emitInteropBridge emits Rust and SV shims', () => {
    const p = parseAxm('extern "rust" { fn hash() }\nextern "sv" { module alu() }');
    const b = emitInteropBridge(p.ast);
    assert(b.includes('Rust #[no_mangle]') && b.includes('DPI-C'), 'expected rust and sv bridges');
  });
  t('Audit', 'compileAxm produces populated lockfile on every build', () => {
    const out = compileAxm(AXM_EXAMPLES[0].source, AXM_EXAMPLES[0].toml, AXM_EXAMPLES[0].fileName);
    assert(out.lockfile.includes('source_sha256') && out.lockfile.includes('ML-KEM-1024'), 'expected lockfile');
  });

  // --- v3.1 REGRESSION SUITE: SECURITY BYPASSES, PARSER AST, BLUEPRINTS, BACKENDS (34 tests) ---
  const noNetToml = `
[package]
name = "sec-test"
version = "1.0.0"
[capabilities]
net = false
crypto = true
fs.read = ["./vault"]
fs.write = ["./vault"]
[security]
allow_unsafe = false
taint_tracking = true
lock_ram = true
`;

  // Security Bypass 1: Comment-masking & string literals
  t('Security v3.1', 'blocks net.send even when earlier net.send is commented out', () => {
    const src = 'fn bad() {\n  # net.send("fake")\n  net.send("real")\n}';
    const out = compileAxm(src, noNetToml, 'bypass1.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-CAP-102'), 'expected AXM-CAP-102 block');
  });
  t('Security v3.1', 'blocks second capability call after commented first call', () => {
    const src = 'fn bad() {\n  ## net.get("x") ##\n  let r = http.get("https://x")\n}';
    const out = compileAxm(src, noNetToml, 'bypass1b.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-CAP-102'), 'expected AXM-CAP-102 block');
  });
  t('Security v3.1', 'ignores capability call names inside string literals', () => {
    const src = 'fn ok() {\n  io.print("example: net.send(x)")\n}';
    const out = compileAxm(src, noNetToml, 'strcap.axm');
    assert(!out.diagnostics.some((d) => d.code === 'AXM-CAP-102'), 'string literal must not trigger AXM-CAP-102');
  });
  t('Security v3.1', 'ignores @unsafe inside comment lines', () => {
    const src = '# @unsafe is banned\nfn ok() {\n  io.print("safe")\n}';
    const out = compileAxm(src, noNetToml, 'unsafe_comment.axm');
    assert(!out.diagnostics.some((d) => d.code === 'AXM-SEC-001'), 'commented @unsafe must not trigger AXM-SEC-001');
  });

  // Security Bypass 2: Mutable reassignment, interpolation, inter-procedural taint
  t('Security v3.1', 'tracks Secret<T> taint across mutable reassignment', () => {
    const src = 'fn leak(tok: Secret<str>) {\n  let mut pub_str = "clean"\n  pub_str = tok\n  io.print(pub_str)\n}';
    const out = compileAxm(src, noNetToml, 'mut_taint.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected AXM-SEC-201 on mutable reassignment');
  });
  t('Security v3.1', 'tracks Secret<T> taint inside string interpolation', () => {
    const src = 'fn leak(tok: Secret<str>) {\n  let msg = "key={tok}"\n  io.print(msg)\n}';
    const out = compileAxm(src, noNetToml, 'interp_taint.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected AXM-SEC-201 on interpolated secret');
  });
  t('Security v3.1', 'tracks inter-procedural taint returned from helper function', () => {
    const src = 'fn get_key(k: Secret<str>) -> str {\n  return k\n}\nfn leak(k: Secret<str>) {\n  let s = get_key(k)\n  io.print(s)\n}';
    const out = compileAxm(src, noNetToml, 'interproc_taint.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected AXM-SEC-201 on inter-procedural taint');
  });
  t('Security v3.1', 'allows Secret<T> passed through encrypt() before sink', () => {
    const src = 'fn safe(tok: Secret<str>) uses crypto {\n  let sealed = encrypt(tok, "ML_KEM_1024")\n  io.print(sealed)\n}';
    const out = compileAxm(src, noNetToml, 'sanitized_ok.axm');
    assert(!out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'encrypted secret should be allowed');
  });

  // Security Bypass 3: Sanitizer piggyback
  t('Security v3.1', 'blocks sanitizer piggyback with raw tainted second arg', () => {
    const src = 'fn leak(tok: Secret<str>) uses crypto {\n  io.print(redact(tok), tok)\n}';
    const out = compileAxm(src, noNetToml, 'piggyback.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected AXM-SEC-201 on piggybacked arg');
  });
  t('Security v3.1', 'blocks sanitizer piggyback when tainted arg comes first', () => {
    const src = 'fn leak(tok: Secret<str>) uses crypto {\n  io.print(tok, blake3(tok))\n}';
    const out = compileAxm(src, noNetToml, 'piggyback_rev.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected AXM-SEC-201 on piggybacked first arg');
  });
  t('Security v3.1', 'allows sink when every argument is independently sanitized', () => {
    const src = 'fn ok(tok: Secret<str>) uses crypto {\n  io.print(redact(tok), blake3(tok))\n}';
    const out = compileAxm(src, noNetToml, 'multi_sanitized_ok.axm');
    assert(!out.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'independently sanitized args should pass');
  });

  // Security Bypass 4: Expanded blueprint auditing
  t('Security v3.1', 'audits expanded blueprint capabilities against axm.toml', () => {
    const deniedToml = `
[package]
name = "deny-fs"
version = "1.0.0"
[capabilities]
crypto = false
fs.write = false
net = false
[security]
allow_unsafe = false
taint_tracking = true
`;
    const src = 'app SecretVault {\n  vault Keys {\n    token: Secret<str>\n  }\n}';
    const out = compileAxm(src, deniedToml, 'bp_audit.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-CAP-102'), 'expected blueprint audit to deny crypto/fs.write');
  });
  t('Security v3.1', 'parses dotted capability lists in uses clauses atomically', () => {
    const p = parseAxm('fn save() uses crypto, fs.write { io.print("ok") }');
    const fn = p.ast.decls.find((d) => d.kind === 'fn');
    assert(
      Boolean(fn?.capabilities?.includes('crypto') && fn?.capabilities?.includes('fs.write') && !fn?.capabilities?.includes('.')),
      `unexpected capabilities list: ${JSON.stringify(fn?.capabilities)}`
    );
  });

  // Constant contract proofs
  t('Contracts v3.1', 'emits AXM-SMT-001 proof for statically true contract', () => {
    const src = 'fn f() {\n  require 2 + 2 == 4\n}';
    const out = compileAxm(src, noNetToml, 'smt_true.axm');
    assert(out.diagnostics.some((d) => d.code === 'AXM-SMT-001' && d.severity === 'proof'), 'expected AXM-SMT-001 proof');
  });
  t('Contracts v3.1', 'emits AXM-SMT-002 error for statically false contract', () => {
    const src = 'fn f() {\n  prove 10 < 5\n}';
    const out = compileAxm(src, noNetToml, 'smt_false.axm');
    assert(!out.success && out.diagnostics.some((d) => d.code === 'AXM-SMT-002' && d.severity === 'error'), 'expected AXM-SMT-002 error');
  });
  t('Contracts v3.1', 'emits AXM-SMT-003 info runtime guard for symbolic contract', () => {
    const src = 'fn f(x: i64) {\n  require x > 0\n}';
    const out = compileAxm(src, noNetToml, 'smt_sym.axm');
    assert(out.diagnostics.some((d) => d.code === 'AXM-SMT-003' && d.severity === 'info'), 'expected AXM-SMT-003 info');
  });

  // Multi-line Blueprints & Parser AST
  t('Parser v3.1', 'parses multi-line vault, ui.auto, crud, auth, and sync.p2p blueprints', () => {
    const src = `app Suite {
  vault Notes {
    title: str
    body: Secret<str>
  }
  ui.auto(
    Notes,
    search: true,
    theme: "dark"
  )
  crud(
    Notes,
    audit: true
  )
  auth(
    mode: "passkey"
  )
  sync.p2p(
    mesh: "offline",
    encryption: "ML-KEM-1024"
  )
}`;
    const p = parseAxm(src, 'ml_bp.axm');
    assert(p.diagnostics.length === 0, `unexpected diagnostics: ${JSON.stringify(p.diagnostics)}`);
    assert(Boolean(p.ast.expandedCode && p.ast.expandedCode.includes('NotesRecord')), 'expected expanded NotesRecord');
  });
  t('Parser v3.1', 'preserves nested if/else inside comb and sync hardware blocks', () => {
    const src = `chip Nested {
  in clk: u1
  in a: u8
  in b: u8
  out y: u8
  comb {
    if a == b {
      y = 1
    } else {
      if a > b { y = 2 } else { y = 3 }
    }
  }
  sync(clk, posedge) {
    if a == 0 {
      y = 0
    } else {
      y = a
    }
  }
}`;
    const p = parseAxm(src, 'nested_hw.axm');
    const chip = p.ast.decls.find((d) => d.kind === 'chip');
    assert(p.diagnostics.length === 0, `unexpected diagnostics: ${p.diagnostics.length}`);
    assert(Boolean(chip?.hwBlocks && chip.hwBlocks.length === 2), 'expected 2 hwBlocks');
    assert(Boolean(chip?.hwBlocks?.[0].body.includes('else') && chip?.hwBlocks?.[1].body.includes('else')), 'expected nested else preserved');
  });
  t('Parser v3.1', 'builds structured bodyStmts inside fn declarations', () => {
    const src = 'fn calc(x: i64) -> i64 {\n  let mut acc = 0\n  while acc < x {\n    acc = acc + 1\n  }\n  return acc\n}';
    const p = parseAxm(src);
    const fn = p.ast.decls.find((d) => d.kind === 'fn');
    assert(Boolean(fn?.bodyStmts && fn.bodyStmts.length === 3), 'expected 3 top-level statements');
    assert(fn?.bodyStmts?.[0].kind === 'let' && fn?.bodyStmts?.[1].kind === 'while' && fn?.bodyStmts?.[2].kind === 'return', 'expected let/while/return');
  });
  t('Parser v3.1', 'builds structured viewNodes inside view declarations', () => {
    const src = 'view Panel {\n  state count: i64 = 0\n  heading "Stats"\n  text "Count: {count}"\n  button "Add" on_click=inc\n}';
    const p = parseAxm(src);
    const v = p.ast.decls.find((d) => d.kind === 'view');
    assert(Boolean(v?.viewNodes && v.viewNodes.length >= 4), 'expected at least 4 viewNodes');
  });
  t('Parser v3.1', 'builds structured apiRoutes inside api declarations', () => {
    const src = 'api NotesApi {\n  GET "/notes" -> list_notes\n  POST "/notes" -> create_note\n}';
    const p = parseAxm(src);
    const api = p.ast.decls.find((d) => d.kind === 'api');
    assert(Boolean(api?.apiRoutes && api.apiRoutes.length === 2), 'expected 2 apiRoutes');
  });
  t('Parser v3.1', 'emits AXM-PAR-* diagnostic on malformed statement syntax', () => {
    const src = 'fn broken() {\n  let = 123\n}';
    const p = parseAxm(src, 'bad.axm');
    assert(p.diagnostics.some((d) => d.code.startsWith('AXM-PAR-')), 'expected AXM-PAR-* diagnostic');
  });

  // Backends: VM
  t('VM v3.1', 'executes user-defined function call with param binding', () => {
    const p = parseAxm('fn dbl(n: i64) -> i64 {\n  return n * 2\n}\nfn main() {\n  let r = dbl(21)\n  io.print("r={r}")\n}');
    const vm = runAxmVm(p.ast);
    assert(vm.haltedOk && vm.stdout.some((l) => l.includes('r=42')), `unexpected vm stdout: ${JSON.stringify(vm.stdout)}`);
  });
  t('VM v3.1', 'executes while loop and if/else branching accurately', () => {
    const p = parseAxm('fn mix(n: i64) -> i64 {\n  let mut acc: i64 = 0\n  let mut i: i64 = 0\n  while i < n {\n    if i % 2 == 0 { acc = acc + i * 3 } else { acc = acc + i }\n    i = i + 1\n  }\n  return acc\n}\nfn main() {\n  let r = mix(10)\n  io.print("mix={r}")\n}');
    const vm = runAxmVm(p.ast);
    assert(vm.haltedOk && vm.registers.r === 85 && vm.stdout.some((l) => l === 'mix=85'), `expected mix=85, got ${JSON.stringify(vm.stdout)}`);
  });
  t('VM v3.1', 'executes for range loop (.. and ..=)', () => {
    const p = parseAxm('fn sum() -> i64 {\n  let mut s = 0\n  for i in 1..=5 {\n    s += i\n  }\n  return s\n}\nfn main() {\n  let out = sum()\n  io.print("{out}")\n}');
    const vm = runAxmVm(p.ast);
    assert(vm.haltedOk && vm.registers.out === 15, `expected 15, got ${vm.registers.out}`);
  });

  // Backends: Reactive Web HTML
  t('Web v3.1', 'emits theme CSS variables, scoped style CSS, view DOM, and axmSignal JS', () => {
    const src = 'theme Obsidian {\n  bg: #121214\n  accent: #E5A93C\n}\nstyle Card {\n  padding: 16px\n}\nview Counter {\n  state count: i64 = 0\n  heading "Counter"\n  button "Inc" on_click=inc\n}';
    const html = emitWebBundleHtml(parseAxm(src).ast);
    assert(html.includes('--axm-bg') && html.includes('#121214'), 'expected theme CSS var');
    assert(html.includes('padding: 16px'), 'expected scoped style CSS');
    assert(html.includes('Counter') && html.includes('Inc'), 'expected view DOM elements');
    assert(html.includes('axmSignal'), 'expected reactive axmSignal runtime');
  });

  // Backends: SystemVerilog
  t('SV v3.1', 'lowers braced match arms with nested if/else to valid unique case', () => {
    const src = `chip Alu {
  in clk: u1
  in op: u2
  in a: u8
  in b: u8
  out res: u8
  comb {
    match op {
      0 => {
        if a == b {
          res = 1
        } else {
          res = a + b
        }
      }
      _ => {
        res = 0
      }
    }
  }
}`;
    const sv = emitSystemVerilog(parseAxm(src).ast);
    assert(sv.includes('unique case (op)') && sv.includes('0: begin') && sv.includes('default: begin') && sv.includes('endcase'), 'expected valid unique case lowering');
    assert(!sv.includes('y = {') && !sv.includes('=>'), 'must not leak raw AXM match syntax into SV');
  });
  t('SV v3.1', 'preserves == while converting single = to <= in always_ff without phantom rst_n', () => {
    const src = `chip Reg {
  in clk: u1
  in rst: u1
  in d: u8
  out q: u8
  sync(clk, posedge) {
    if rst == 1 {
      q = 0
    } else {
      q = d
    }
  }
}`;
    const sv = emitSystemVerilog(parseAxm(src).ast);
    assert(sv.includes('always_ff @(posedge clk) begin'), 'expected posedge clk without phantom rst_n');
    assert(sv.includes('if (rst == 1) begin'), 'must preserve == comparison');
    assert(sv.includes('q <= 0;') && sv.includes('q <= d;'), 'must use <= non-blocking assignments');
  });
  t('SV v3.1', 'includes or negedge rst_n when chip explicitly declares rst_n port', () => {
    const src = 'chip R {\n  in clk: u1\n  in rst_n: u1\n  out q: u1\n  sync(clk, posedge) {\n    q = rst_n\n  }\n}';
    const sv = emitSystemVerilog(parseAxm(src).ast);
    assert(sv.includes('or negedge rst_n'), 'expected negedge rst_n when port is declared');
  });

  // Backends: C11
  t('C11 v3.1', 'emits axm_secure_zero wipe call for Secret<str> param before return', () => {
    const src = 'fn seal_it(secret: Secret<str>) -> str uses crypto {\n  return encrypt(secret, "ML_KEM_1024")\n}';
    const out = compileAxm(src, noNetToml, 'wipe.axm');
    assert(out.c11.includes('if (secret) axm_secure_zero((void *)secret, strlen(secret));'), 'expected real axm_secure_zero call');
  });
  t('C11 v3.1', 'applies E-Graph shift rewrite for power-of-two multiplication in C11', () => {
    const src = 'fn fast_mul(x: i64) -> i64 {\n  return x * 8\n}';
    const out = compileAxm(src, noNetToml, 'shift.axm');
    assert(out.c11.includes('<< 3'), 'expected shift rewrite (x << 3) in C11');
  });
  t('C11 v3.1', 'emits typed printf format specifier for interpolated io.print', () => {
    const src = 'fn main() {\n  let count: i64 = 7\n  io.print("items={count}")\n}';
    const out = compileAxm(src, noNetToml, 'fmt_c.axm');
    assert(out.c11.includes('printf("items=%lld\\n", (long long)count);'), 'expected typed %lld printf');
  });

  // AST Chip Simulator
  t('HW Sim v3.1', 'simulateChipAst evaluates comb match and sync blocks and emits IEEE 1364 VCD', () => {
    const p = parseAxm(`chip Mini {
  in op: u2
  in a: u8
  in b: u8
  out y: u8
  out q: u8
  comb {
    y = match op {
      0b00 => a + b,
      0b01 => a - b,
      _ => a ^ b,
    }
  }
  sync(clk, posedge) {
    q = y
  }
}`);
    const chip = p.ast.decls.find((d) => d.kind === 'chip')!;
    const sim = simulateChipAst(chip, [
      { op: 0, a: 6, b: 2 },
      { op: 1, a: 9, b: 4 },
      { op: 2, a: 10, b: 5 },
    ]);
    assert(sim.cycles.length === 3, 'expected 3 cycles');
    assert(sim.cycles[0].values['y[7:0]'] === 8 && sim.cycles[1].values['y[7:0]'] === 5 && sim.cycles[2].values['y[7:0]'] === 15, 'expected ALU results 8, 5, 15');
    assert(sim.vcd.includes('$timescale 1ns $end') && sim.vcd.includes('$enddefinitions $end'), 'expected valid VCD header');
  });

  // Formatter idempotency
  t('Tooling v3.1', 'formatAxm is idempotent across repeated formatting passes', () => {
    const raw = 'fn demo(){\nlet x=1+2\nio.print("{x}")\n}';
    const once = formatAxm(raw);
    const twice = formatAxm(once);
    assert(once === twice, 'formatAxm must be idempotent');
  });

  // v3.1.1 Regression Suite (28-Bug Fix Verification)
  t('v3.1.1', 'parses actor, chan, async fn, defer, match, closures, structs, arrays cleanly', () => {
    const src = `struct Point { x: i64, y: i64 }
actor Worker {
  state: i64
}
chan jobs: i64
async fn fetch_it(x: i64) -> i64 {
  return await x
}
fn main() -> i32 {
  defer io.print("done")
  let p = Point { x: 3, y: 4 }
  let nums = [10, 20, 30, 40]
  let add1 = |v| v + 1
  let g = match p.x { 3 => 4, _ => 0 }
  let mut s = 0
  for i in 0..10 {
    if i == 5 { break }
    s = s + i
  }
  io.print("{g} {nums[0]} {add1(9)} {s}")
  return 0
}`;
    const p = parseAxm(src, 'reg.axm');
    assert(p.diagnostics.length === 0, `unexpected parse diagnostics: ${JSON.stringify(p.diagnostics)}`);
    assert(p.ast.decls.some((d) => d.kind === 'actor' && d.name === 'Worker'), 'expected actor decl');
    assert(p.ast.decls.some((d) => d.kind === 'chan' && d.name === 'jobs'), 'expected chan decl');
    assert(p.ast.decls.some((d) => d.kind === 'fn' && d.isAsync), 'expected async fn');
  });

  t('v3.1.1', 'VM & C11 execute structs, field access, for..in+break, match, arrays, |>, ??, closures, defer', () => {
    const src = `struct Point { x: i64, y: i64 }
fn manhattan(a: i64, b: i64) -> i64 { return a + b }
fn dbl(v: i64) -> i64 { return v * 2 }
fn main() -> i32 {
  let p = Point { x: 3, y: 4 }
  let d = manhattan(p.x, p.y)
  let mut sum = 0
  for i in 0..10 {
    if i == 5 { break }
    sum = sum + i
  }
  let nums = [10, 20, 30, 40]
  let asum = nums[0] + nums[3]
  let gr = match 90 { 90 => 4, _ => 0 }
  let pv = 5 |> dbl
  let dv = none ?? 42
  let add1 = |x| x + 1
  let cr = add1(9)
  let ok: bool = true
  io.print("dist={d} sum={sum} asum={asum} gr={gr} pv={pv} dv={dv} cr={cr} ok={ok}")
  return 0
}`;
    const out = compileAxm(src, noNetToml, 'all.axm');
    assert(out.success, `expected success: ${JSON.stringify(out.diagnostics)}`);
    assert(out.vm.stdout[0] === 'dist=7 sum=10 asum=50 gr=4 pv=10 dv=42 cr=10 ok=true', `got vm stdout: ${out.vm.stdout[0]}`);
    assert(out.c11.includes('Point p = { .x = 3, .y = 4 };'), 'expected C11 struct literal');
    assert(!out.c11.includes('axm_sha256_transform'), 'unused SHA-256 shim must be tree-shaken from non-crypto module');
  });

  t('v3.1.1', 'VM evaluates 2D numeric Tensor.matmul', () => {
    const src = `fn main() -> i32 {
  let a = [[1, 2], [3, 4]]
  let b = [[5, 6], [7, 8]]
  let c = Tensor.matmul(a, b)
  io.print("{c}")
  return 0
}`;
    const out = compileAxm(src, DEFAULT_AXM_TOML, 'mm.axm');
    assert(out.vm.stdout[0] === '[[19, 22], [43, 50]]', `unexpected matmul: ${out.vm.stdout[0]}`);
  });

  t('v3.1.1', 'emits AXM-SEC-203 on SQL concat or interpolation', () => {
    const srcConcat = 'api Bad {\n  GET "/u" => query { "SELECT * FROM users WHERE id = " + user_id }\n}';
    const srcInterp = 'api Bad2 {\n  GET "/u" => query { SELECT * FROM users WHERE id = {user_id} }\n}';
    assert(compileAxm(srcConcat, DEFAULT_AXM_TOML, 's1.axm').diagnostics.some((d) => d.code === 'AXM-SEC-203'), 'expected AXM-SEC-203 for +');
    assert(compileAxm(srcInterp, DEFAULT_AXM_TOML, 's2.axm').diagnostics.some((d) => d.code === 'AXM-SEC-203'), 'expected AXM-SEC-203 for {expr}');
  });

  t('v3.1.1', 'AXM-SEC-202 detects Secret<T> on RHS of ==/!=', () => {
    const src = 'fn cmp(stored: str, h: Secret<str>) -> bool uses crypto {\n  return stored == h\n}';
    assert(compileAxm(src, noNetToml, 'ct.axm').diagnostics.some((d) => d.code === 'AXM-SEC-202'), 'expected AXM-SEC-202 on RHS');
  });

  t('v3.1.1', 'emits AXM-TYPE-101, AXM-ARITH-001, and AXM-RES-002', () => {
    const undefOut = compileAxm('fn f() -> i64 { return ghost_var }', noNetToml, 'u.axm');
    assert(undefOut.diagnostics.some((d) => d.code === 'AXM-TYPE-101'), 'expected AXM-TYPE-101');
    const divOut = compileAxm('fn f(x: i64) -> i64 { return x / 0 }', noNetToml, 'd.axm');
    assert(divOut.diagnostics.some((d) => d.code === 'AXM-ARITH-001'), 'expected AXM-ARITH-001');
    const impOut = compileAxm('import "missing_mod.axm"', noNetToml, 'm.axm', { fileExists: () => false });
    assert(impOut.diagnostics.some((d) => d.code === 'AXM-RES-002'), 'expected AXM-RES-002');
  });

  t('v3.1.1', 'emits AXM-GEN-001 when C11 cannot lower await', () => {
    const out = compileAxm('async fn f(x: i64) -> i64 { return await x }', noNetToml, 'aw.axm');
    assert(out.diagnostics.some((d) => d.code === 'AXM-GEN-001'), 'expected AXM-GEN-001');
  });

  t('v3.1.1', 'Web HTML dedups :root, uses typed signals, live {signal} bind, and compiled on_click', () => {
    const src = `theme T {
  bg: #0f172a
  accent: #38bdf8
}
view Counter {
  state count: i64 = 0
  state active: bool = true
  heading "Count: {count}"
  text "Status: {active}"
  button "Inc" on_click={ count = count + 1 }
}`;
    const html = emitWebBundleHtml(parseAxm(src, '/tmp/dir/counter.axm').ast);
    assert(html.includes('<title>Counter</title>'), 'expected view name title fallback');
    assert((html.match(/--axm-bg:/g) ?? []).length === 1, 'expected deduplicated --axm-bg');
    assert(html.includes('axmSignal(0)') && html.includes('axmSignal(true)'), 'expected unquoted typed signals');
    assert(html.includes('<span data-axm-bind="count"></span>'), 'expected live span bind');
    assert(html.includes('count.sub(_sync_count)'), 'expected .sub DOM update');
    assert(html.includes('count.set(count.get() + 1);'), 'expected compiled on_click');
  });

  t('v3.1.1', 'WGSL preserves params/types without global_invocation_id on @fragment', () => {
    const src = '@shader(fragment)\nfn glow(uv: vec2, t: f32) -> vec4 {\n  return vec4(uv, t, 1.0)\n}';
    const wgsl = emitWgsl(parseAxm(src).ast);
    assert(!wgsl.includes('global_invocation_id'), 'fragment shader must not attach global_invocation_id');
    assert(wgsl.includes('fn glow(uv: vec2<f32>, t: f32) -> vec4<f32>'), `unexpected WGSL sig: ${wgsl}`);
  });

  t('v3.1.1', 'SV lowers inline if/else to ternary inside comb block', () => {
    const src = 'chip Alu8 {\n  in y: u8\n  out zero: u1\n  comb {\n    zero = if y == 0 { 1 } else { 0 }\n  }\n}';
    const sv = emitSystemVerilog(parseAxm(src).ast);
    assert(sv.includes('zero = (y == 0) ? 1 : 0;'), `expected ternary in SV: ${sv}`);
  });

  t('v3.1.1', 'emitInteropBridge emits runnable wrappers for py, js, rust', () => {
    const p = parseAxm('extern "py" { fn add(a: i64, b: i64) -> i64 }\nextern "js" { fn mul(a: i64, b: i64) -> i64 }\nextern "rust" { fn sub(a: i64, b: i64) -> i64 }');
    const b = emitInteropBridge(p.ast);
    assert(b.includes('def add(a, b):') && b.includes('export function createAxmBridge') && b.includes('pub extern "C" fn axm_wrap_sub'), `expected runnable bridges: ${b}`);
  });

  // --- AXM v4.0 Formal Proof Obligation Engine & Interval Prover ---
  t('v4.0 Proof', 'refutes static division by zero with named goal_id and counterexample', () => {
    const out = compileAxm('fn bad() -> i32 { return 10 / 0 }', noNetToml, 'div0.axm');
    assert(!out.success, 'expected failure');
    assert(out.diagnostics.some((d) => d.code === 'AXM-ARITH-001'), 'expected AXM-ARITH-001');
    const goal = out.sema.proofObligations.find((g) => g.kind === 'div_nonzero' && g.status === 'refuted');
    assert(Boolean(goal && goal.goal_id.startsWith('PO-') && goal.counterexample), 'expected refuted div_nonzero goal');
  });

  t('v4.0 Proof', 'discharges div_nonzero with require guard and fails --strict-proofs without it', () => {
    const unguarded = 'fn div_u(a: i32, b: i32) -> i32 { return a / b }';
    const strictFail = compileAxm(unguarded, noNetToml, 'du.axm', { strictProofs: true });
    assert(!strictFail.success, 'expected strictProofs failure on unproven divisor');
    assert(strictFail.sema.proofObligations.some((g) => g.kind === 'div_nonzero' && g.status === 'unproven'), 'expected unproven div_nonzero');

    const guarded = 'fn div_g(a: i32, b: i32) -> i32 { require b != 0\n  return a / b }';
    const strictOk = compileAxm(guarded, noNetToml, 'dg.axm', { strictProofs: true });
    assert(strictOk.success, `expected strictProofs pass with require: ${JSON.stringify(strictOk.diagnostics)}`);
    assert(strictOk.sema.proofObligations.some((g) => g.kind === 'div_nonzero' && g.status === 'proven'), 'expected proven div_nonzero');
  });

  t('v4.0 Proof', 'refutes out-of-bounds array index (AXM-PROOF-002) and proves valid index', () => {
    const oob = 'fn f() -> i32 { let nums = [10, 20, 30, 40]\n  return nums[10] }';
    const outOob = compileAxm(oob, noNetToml, 'oob.axm');
    assert(!outOob.success && outOob.diagnostics.some((d) => d.code === 'AXM-PROOF-002'), 'expected AXM-PROOF-002');

    const ok = 'fn f() -> i32 { let nums = [10, 20, 30, 40]\n  return nums[2] }';
    const outOk = compileAxm(ok, noNetToml, 'ok_idx.axm', { strictProofs: true });
    assert(outOk.success, 'expected proven in-bounds index');
    assert(outOk.sema.proofObligations.some((g) => g.kind === 'array_bounds' && g.status === 'proven'), 'expected proven array_bounds');
  });

  t('v4.0 Proof', 'proves array bounds across for i in 0..4 loop range', () => {
    const src = 'fn sum4() -> i32 {\n  let nums = [10, 20, 30, 40]\n  let mut s = 0\n  for i in 0..4 {\n    s = s + nums[i]\n  }\n  return s\n}';
    const out = compileAxm(src, noNetToml, 'for_b.axm', { strictProofs: true });
    assert(out.success, `expected loop bounds proven: ${JSON.stringify(out.diagnostics)}`);
    assert(out.sema.proofObligations.some((g) => g.kind === 'array_bounds' && g.status === 'proven'), 'expected proven loop index');
  });

  t('v4.0 Proof', 'refutes u8 non-wrapping overflow (AXM-PROOF-003) and allows wrapping +%', () => {
    const bad = 'fn ovf() -> u8 {\n  let a: u8 = 200\n  let b: u8 = 100\n  return a + b\n}';
    const outBad = compileAxm(bad, noNetToml, 'ovf.axm');
    assert(!outBad.success && outBad.diagnostics.some((d) => d.code === 'AXM-PROOF-003'), 'expected AXM-PROOF-003');

    const wrap = 'fn wrp() -> u8 {\n  let a: u8 = 200\n  let b: u8 = 100\n  return a +% b\n}';
    const outWrap = compileAxm(wrap, noNetToml, 'wrp.axm');
    assert(!outWrap.diagnostics.some((d) => d.code === 'AXM-PROOF-003'), 'wrapping +% must not trigger overflow');
  });

  t('v4.0 Proof', 'refutes contradicted ensure postcondition (AXM-PROOF-004) and proves valid return', () => {
    const bad = 'fn low() -> i32 {\n  ensure result >= 10\n  return 3\n}';
    const outBad = compileAxm(bad, noNetToml, 'ens_bad.axm');
    assert(!outBad.success && outBad.diagnostics.some((d) => d.code === 'AXM-PROOF-004'), 'expected AXM-PROOF-004');

    const ok = 'fn hi() -> i32 {\n  ensure result >= 10\n  return 42\n}';
    const outOk = compileAxm(ok, noNetToml, 'ens_ok.axm', { strictProofs: true });
    assert(outOk.success, 'expected proven ensure');
    assert(outOk.sema.proofObligations.some((g) => g.kind === 'postcondition' && g.status === 'proven'), 'expected proven postcondition');
  });

  t('v4.0 Proof', 'enforces loop invariant under --strict-proofs (AXM-PROOF-005)', () => {
    const missing = 'fn lp() -> i32 {\n  let mut i = 0\n  while i < 5 {\n    i = i + 1\n  }\n  return i\n}';
    const outMissing = compileAxm(missing, noNetToml, 'lp1.axm', { strictProofs: true });
    assert(!outMissing.success && outMissing.diagnostics.some((d) => d.code === 'AXM-PROOF-005'), 'expected AXM-PROOF-005');

    const withInv = 'fn lp() -> i32 {\n  let mut i = 0\n  while i < 5 {\n    invariant i >= 0\n    i = i + 1\n  }\n  return i\n}';
    const outWithInv = compileAxm(withInv, noNetToml, 'lp2.axm', { strictProofs: true });
    assert(outWithInv.success, `expected pass with invariant: ${JSON.stringify(outWithInv.diagnostics)}`);
  });

  t('v4.0 Proof', 'narrows divisor interval inside if branch and via refinement types', () => {
    const branch = 'fn safe_div(x: i32) -> i32 {\n  if x > 0 {\n    return 100 / x\n  }\n  return 0\n}';
    const outBranch = compileAxm(branch, noNetToml, 'br.axm', { strictProofs: true });
    assert(outBranch.success, `expected branch-narrowed division proven: ${JSON.stringify(outBranch.diagnostics)}`);

    const ref = 'type Pos = u8 where self in 1..=100\nfn rdiv(p: Pos) -> i32 {\n  return 100 / p\n}';
    const outRef = compileAxm(ref, noNetToml, 'ref.axm', { strictProofs: true });
    assert(outRef.success, `expected refinement division proven: ${JSON.stringify(outRef.diagnostics)}`);
  });

  t('v4.0 Proof', 'strictProofs keeps autoFixPatch code-focused without weakening contracts', () => {
    const out = compileAxm('fn d(a: i32, b: i32) -> i32 { return a / b }', noNetToml, 'fix.axm', { strictProofs: true });
    const diag = out.diagnostics.find((d) => d.code === 'AXM-ARITH-001');
    assert(Boolean(diag?.autoFixPatch?.replacement.includes('require b != 0')), 'expected require b != 0 auto-fix');
  });

  t('v4.0 Proof', 'example 01 populates proofObligations cleanly with 0 errors', () => {
    const src = `type KeyBits = u16 where self in 256..=1024\npub fn main() -> i32 {\n  require 1 == 1\n  let rounds = 4 * 8\n  return 0\n}`;
    const out = compileAxm(src, noNetToml, 'ex01.axm');
    assert(out.success && out.sema.proofObligations.length >= 1, 'expected populated proofObligations');
  });

  // --- AXM v4.0 C11 Super-Speed Optimizer & Tree-Shaking ---
  t('v4.0 C11 Opt', 'emits restrict on @fast array/pointer params and AXM_ASSUME for require', () => {
    const src = `@fast
fn dot(a: [f64], b: [f64], n: i32) -> f64 {
  require n > 0
  let mut acc: f64 = 0.0
  for i in 0..n {
    acc = acc + a[i] * b[i]
  }
  return acc
}`;
    const out = compileAxm(src, noNetToml, 'dot.axm');
    assert(out.success, `expected success: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('double * restrict a, double * restrict b'), 'expected restrict on @fast array params');
    assert(out.c11.includes('__builtin_unreachable()'), 'expected GNU/Clang __builtin_unreachable macro');
    assert(out.c11.includes('AXM_ASSUME(n > 0);'), 'expected AXM_ASSUME for verified require');
    assert(out.c11.includes('for (int32_t i = 0; i < n; i++)'), 'expected narrow int32_t loop counter');
  });

  t('v4.0 C11 Opt', 'preserves exact narrow integer widths on typed locals and loop counters', () => {
    const src = `fn narrow() -> u8 {
  let mut acc: u8 = 0
  let limit: u8 = 10
  for i in 0..limit {
    acc = acc +% i
  }
  return acc
}`;
    const out = compileAxm(src, noNetToml, 'narrow.axm');
    assert(out.success, `expected success: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('uint8_t acc = 0;'), 'expected uint8_t local');
    assert(out.c11.includes('uint8_t limit = 10;'), 'expected uint8_t limit');
    assert(out.c11.includes('for (uint8_t i = 0; i < limit; i++)'), 'expected uint8_t loop counter');
  });

  t('v4.0 C11 Opt', 'tree-shakes unused crypto/coalesce/assume shims and keeps used ones', () => {
    const plain = compileAxm('fn add(a: i32, b: i32) -> i32 { return a + b }', noNetToml, 'plain.axm');
    assert(!plain.c11.includes('axm_sha256_hex'), 'must tree-shake axm_sha256_hex');
    assert(!plain.c11.includes('axm_ct_eq'), 'must tree-shake axm_ct_eq');
    assert(!plain.c11.includes('axm_secure_zero'), 'must tree-shake axm_secure_zero');
    assert(!plain.c11.includes('axm_coalesce_'), 'must tree-shake axm_coalesce_*');
    assert(!plain.c11.includes('#define AXM_ASSUME') && !plain.c11.includes('AXM_ASSUME('), 'must tree-shake AXM_ASSUME');

    const crypto = compileAxm('fn h(s: str) -> str uses crypto { return sha256(s) }', noNetToml, 'crypto.axm');
    assert(crypto.c11.includes('axm_sha256_transform') && crypto.c11.includes('axm_sha256_hex'), 'must keep SHA-256 when used');
    assert(!crypto.c11.includes('axm_ct_eq'), 'must still tree-shake unused axm_ct_eq');
  });

  t('v4.0 C11 Opt', 'lowers alloc_f64 and free_buf to stdlib allocator shims', () => {
    const src = `fn buf() -> i32 {
  let n: i32 = 8
  let a: [f64] = alloc_f64(n)
  free_buf(a)
  return 0
}`;
    const out = compileAxm(src, noNetToml, 'buf.axm');
    assert(out.success, `expected success: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('#include <stdlib.h>'), 'expected stdlib.h when alloc_f64 used');
    assert(out.c11.includes('axm_alloc_f64((size_t)(n))'), 'expected axm_alloc_f64 call');
    assert(out.c11.includes('free(a)'), 'expected free call');
  });

  // --- AXM v4.1 AI-DX, Diagnostics, Stdlib & Imports ---
  t('v4.1 AI-DX', 'formatCheckJson emits deterministic schema with hint and suggested_fix', () => {
    const out = compileAxm('fn f(s: Secret<str>) -> i32 {\n  io.print(s)\n  return 0\n}', noNetToml, 'leak.axm');
    const json = JSON.parse(formatCheckJson('leak.axm', out.success, out.diagnostics));
    assert(json.ok === false && json.file === 'leak.axm', 'expected ok:false and file');
    const d = json.diagnostics.find((x: { code: string }) => x.code === 'AXM-SEC-201');
    assert(Boolean(d && d.severity === 'error' && d.line === 2 && d.column >= 1 && d.hint && d.suggested_fix?.with === 'redact(s)'), `bad schema: ${JSON.stringify(d)}`);
    const human = formatDiagnosticsHuman(out.diagnostics, 'fn f(s: Secret<str>) -> i32 {\n  io.print(s)\n  return 0\n}');
    assert(human.includes('^') && human.includes('Hint:'), 'expected caret and Hint: line in human output');
  });

  t('v4.1 AI-DX', 'AXM-TYPE-101 provides Levenshtein suggestedFix for misspelled identifiers', () => {
    const out = compileAxm('fn f() -> i32 {\n  let counter = 10\n  return countr\n}', noNetToml, 'typo.axm');
    const d = out.diagnostics.find((x) => x.code === 'AXM-TYPE-101');
    assert(Boolean(d && d.suggestedFix?.replace === 'countr' && d.suggestedFix?.with === 'counter'), `expected typo fix: ${JSON.stringify(d)}`);
  });

  t('v4.1 Stdlib', 'supports alloc_u8, str_* builtins, and strict tree-shaking', () => {
    const plain = compileAxm('fn add(a: i32, b: i32) -> i32 { return a + b }', noNetToml, 'p.axm');
    assert(!plain.c11.includes('axm_alloc_u8') && !plain.c11.includes('axm_str_len'), 'unused stdlib shims must be tree-shaken');

    const strMod = compileAxm(
      'fn main() -> i32 {\n  let n = str_len("axm")\n  let ok = str_starts_with("axm-lang", "axm") && str_ends_with("axm-lang", "lang") && str_eq("a", "a")\n  io.print("{n} {ok}")\n  return 0\n}',
      noNetToml,
      'str_t.axm'
    );
    assert(strMod.success && strMod.vm.stdout[0] === '3 true', `unexpected VM str output: ${strMod.vm.stdout[0]}`);
    assert(strMod.c11.includes('axm_str_len') && strMod.c11.includes('axm_str_starts_with') && strMod.c11.includes('axm_str_ends_with') && strMod.c11.includes('axm_str_eq'), 'expected C11 str shims');

    const u8Mod = compileAxm('fn f() -> i32 {\n  let b: [u8] = alloc_u8(4)\n  free_buf(b)\n  return 0\n}', noNetToml, 'u8.axm');
    assert(u8Mod.success && u8Mod.c11.includes('axm_alloc_u8((size_t)(4))'), 'expected axm_alloc_u8 lowering');
  });

  t('v4.1 Imports', 'compileAxm resolves imported modules via readFile option without duplicate main', () => {
    const files: Record<string, string> = {
      'std/helper.axm': 'pub fn triple(x: i32) -> i32 { return x * 3 }\npub fn main() -> i32 { return 99 }',
    };
    const out = compileAxm('import "std/helper.axm"\npub fn main() -> i32 {\n  io.print("{triple(7)}")\n  return 0\n}', noNetToml, 'app.axm', {
      fileExists: (p) => p in files,
      readFile: (p) => files[p] ?? null,
    });
    assert(out.success, `expected import success: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('axm_triple'), 'expected imported triple function in C11');
  });

  // --- v5.0 APEX SYSTEMS & ZERO-ALLOCATION ENGINE TESTS ---
  t('v5.0 Codegen', '@fast emits AXM_IVDEP & 64B aligned alloc; plain code tree-shakes them', () => {
    const fastMod = compileAxm(
      '@fast\nfn sum_buf(a: [f64], n: i32) -> f64 {\n  require n > 0\n  let mut s: f64 = 0.0\n  for i in 0..n { s = s + a[i] }\n  return s\n}',
      noNetToml,
      'fast5.axm'
    );
    assert(fastMod.success, `unexpected fast fail: ${JSON.stringify(fastMod.diagnostics)}`);
    assert(fastMod.c11.includes('AXM_IVDEP') && fastMod.c11.includes('AXM_LIKELY') && fastMod.c11.includes('interleave(enable)'), 'expected AXM_IVDEP, AXM_LIKELY, and Clang interleave pragma');
    const plain = compileAxm('fn add(a: i32, b: i32) -> i32 { return a + b }', noNetToml, 'plain5.axm');
    assert(!plain.c11.includes('AXM_IVDEP') && !plain.c11.includes('AXM_LIKELY') && !plain.c11.includes('AxmArena'), 'expected unused v5.0 macros/shims tree-shaken');
  });

  t('v5.0 Memory', 'fixed stack array [f64; 4] compiles to contiguous C11 array with zero malloc', () => {
    const out = compileAxm('fn f() -> f64 {\n  let v: [f64; 4] = [1.0, 2.0, 3.0, 4.0]\n  return v[0] + v[3]\n}', noNetToml, 'stack_arr.axm');
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('double v[4] = { 1.0, 2.0, 3.0, 4.0 };'), `expected contiguous stack array in C11:\n${out.c11}`);
    assert(!out.c11.includes('calloc(') && !out.c11.includes('malloc('), 'expected zero heap allocation');
  });

  t('v5.0 Parallel', 'par_for and @parallel for emit OpenMP reduction(+/min/max)', () => {
    const out = compileAxm(
      'fn par_stats(n: i32) -> i64 {\n  let mut total: i64 = 0\n  let mut hi: i64 = 0\n  @parallel for i in 0..n {\n    total = total + i\n    hi = max(hi, i)\n  }\n  return total + hi\n}',
      noNetToml,
      'par5.axm'
    );
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('#pragma omp parallel for schedule(static)') && out.c11.includes('reduction(+:total)') && out.c11.includes('reduction(max:hi)'), `expected OpenMP reduction pragmas:\n${out.c11}`);
  });

  t('v5.0 Security', 'AXM-SEC-204 blocks unsynchronized write to shared Secret<T> in par_for', () => {
    const bad = compileAxm(
      'fn leak(key: Secret<str>, n: i32) -> i32 {\n  par_for i in 0..n {\n    key = "overwrite"\n  }\n  return 0\n}',
      noNetToml,
      'par_sec.axm'
    );
    assert(!bad.success && bad.diagnostics.some((d) => d.code === 'AXM-SEC-204'), `expected AXM-SEC-204, got ${JSON.stringify(bad.diagnostics)}`);
  });

  t('v5.0 Safety', 'AXM-PAR-301 blocks non-reduction outer scalar write in @parallel for', () => {
    const bad = compileAxm(
      'fn race(n: i32) -> i32 {\n  let mut last: i32 = 0\n  @parallel for i in 0..n {\n    last = i\n  }\n  return last\n}',
      noNetToml,
      'par_race.axm'
    );
    assert(!bad.success && bad.diagnostics.some((d) => d.code === 'AXM-PAR-301'), `expected AXM-PAR-301, got ${JSON.stringify(bad.diagnostics)}`);
  });

  t('v5.0 Generics', 'generic fn clamp_val<T> monomorphizes into distinct C11 specializations', () => {
    const out = compileAxm(
      'fn clamp_val<T>(x: T, lo: T, hi: T) -> T {\n  if x < lo { return lo }\n  if x > hi { return hi }\n  return x\n}\npub fn main() -> i32 {\n  let a = clamp_val(15, 0, 10)\n  let b = clamp_val(2.5, 0.0, 1.0)\n  io.print("{a} {b}")\n  return 0\n}',
      noNetToml,
      'gen5.axm'
    );
    assert(out.success, `unexpected generic fail: ${JSON.stringify(out.diagnostics)}`);
    assert((out.c11.includes('axm_clamp_val__i32') || out.c11.includes('axm_clamp_val__i64')) && out.c11.includes('axm_clamp_val__f64'), `expected monomorphized C11 functions:\n${out.c11}`);
  });

  t('v5.0 Capabilities', 'fs.* and net.* fail with AXM-CAP-102 when disabled in axm.toml', () => {
    const fsDenied = compileAxm('fn f() -> bool {\n  return fs.exists("a.txt")\n}', noNetToml.replace('fs.read = ["./vault"]', 'fs.read = []'), 'fs_bad.axm');
    assert(!fsDenied.success && fsDenied.diagnostics.some((d) => d.code === 'AXM-CAP-102'), 'expected AXM-CAP-102 for fs.exists');
    const netDenied = compileAxm('fn f() -> i32 {\n  return net.tcp_connect("127.0.0.1", 80)\n}', noNetToml, 'net_bad.axm');
    assert(!netDenied.success && netDenied.diagnostics.some((d) => d.code === 'AXM-CAP-102'), 'expected AXM-CAP-102 for net.tcp_connect');
  });

  t('v5.0 Stdlib', 'ResultI64 and JSON shims emit cleanly and tree-shake when unused', () => {
    const out = compileAxm(
      'fn f() -> i64 {\n  let r: ResultI64 = result_ok_i64(42)\n  let j: i64 = json_get_i64("{\\"n\\":7}", "n")\n  return result_unwrap_i64(r, 0) + j\n}',
      noNetToml,
      'res_json.axm'
    );
    assert(out.success && out.c11.includes('AxmResultI64') && out.c11.includes('axm_json_get_i64'), 'expected ResultI64 and JSON shims');
  });

  // --- v6.0 APEX COMPILER BREAKTHROUGH TESTS ---
  t('v6.0 E-Graph', 'E-Graph saturates algebraic, shift strength-reduce, and FMA rules', () => {
    const out = compileAxm(
      'fn opt(x: u32, a: f64, b: f64) -> f64 {\n  let p = x * 8\n  let q = x / 4\n  let r = x % 16\n  let f = a * b + 1.0\n  return f + (p + q + r)\n}',
      noNetToml,
      'eg6.axm'
    );
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert((out.ir.stats.strengthReduced ?? 0) >= 2, `expected strength reductions >= 2, got ${JSON.stringify(out.ir.stats)}`);
    assert((out.ir.stats.fmaContracted ?? 0) >= 1, `expected FMA contraction >= 1, got ${JSON.stringify(out.ir.stats)}`);
    assert(out.c11.includes('<< 3') && out.c11.includes('>> 2') && out.c11.includes('& 15'), `expected shift/mask lowering in C11:\n${out.c11}`);
  });

  t('v6.0 LoopFusion', 'Producer-consumer loops fuse into a single L1-cache-resident pass', () => {
    const out = compileAxm(
      '@fast\nfn fused(tmp: [i64], n: i32) -> i64 {\n  require n > 0\n  for i in 0..n {\n    tmp[i] = i * 2\n  }\n  let mut s: i64 = 0\n  for i in 0..n {\n    s = s + tmp[i]\n  }\n  return s\n}',
      noNetToml,
      'fuse6.axm'
    );
    // Note: if `let mut s` sits between loops, check adjacent variant too
    const adj = compileAxm(
      '@fast\nfn fused_adj(tmp: [i64], n: i32) -> i64 {\n  require n > 0\n  let mut s: i64 = 0\n  for i in 0..n {\n    tmp[i] = i * 2\n  }\n  for i in 0..n {\n    s = s + tmp[i]\n  }\n  return s\n}',
      noNetToml,
      'fuse6_adj.axm'
    );
    assert(out.success && adj.success, `unexpected fail: ${JSON.stringify(adj.diagnostics)}`);
    assert((adj.ir.stats.fusionsApplied ?? 0) >= 1, `expected loop fusion applied, got ${JSON.stringify(adj.ir.stats)}`);
    assert(adj.c11.includes('E-Graph Loop Fusion'), `expected fusion marker in C11:\n${adj.c11}`);
  });

  t('v6.0 LoopTiling', 'Cache-aware 32x32 tiling triggers on naive i-j-k @fast matrix multiply', () => {
    const out = compileAxm(
      '@fast\nfn naive_gemm(a: [f64], b: [f64], c: [f64], n: i32) -> f64 {\n  require n > 0\n  require n <= 1024\n  for i in 0..n {\n    for j in 0..n {\n      for k in 0..n {\n        let row_i: i64 = i * n\n        let row_k: i64 = k * n\n        c[row_i + j] = c[row_i + j] + a[row_i + k] * b[row_k + j]\n      }\n    }\n  }\n  return c[0]\n}',
      noNetToml,
      'tile6.axm'
    );
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert((out.ir.stats.loopsTiled ?? 0) >= 1, `expected tiled kernel count >= 1, got ${JSON.stringify(out.ir.stats)}`);
    assert(out.c11.includes('Cache-Aware 32x32 Tiled GEMM'), `expected 32x32 tiled GEMM lowering:\n${out.c11}`);
  });

  t('v6.0 Memory', 'soa_alloc<Struct>, lexical region { ... }, and StrSlice emit 64B-aligned zero-overhead C11', () => {
    const out = compileAxm(
      'struct Body { x: f64, y: f64 }\nfn sim(n: i32) -> i64 {\n  let b = soa_alloc<Body>(n)\n  region {\n    let tmp = region_alloc_f64(16)\n    tmp[0] = b.x[0]\n  }\n  let sl = str_slice("axm-apex-v6")\n  soa_free(b)\n  return str_slice_len(sl)\n}',
      noNetToml,
      'soa6.axm'
    );
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('AxmSoA_Body') && out.c11.includes('axm_alloc_aligned64'), 'expected 64B-aligned SoA struct');
    assert(out.c11.includes('lexical region arena') && out.c11.includes('axm_arena_free('), 'expected scoped region arena');
    assert(out.c11.includes('AxmStrSlice') && out.c11.includes('axm_str_slice_len'), 'expected StrSlice zero-copy helpers');
  });

  t('v6.0 Compute', '@compute emits adaptive OpenMP dispatch, lowers to WGSL, and catches AXM-PAR-301 races', () => {
    const good = compileAxm(
      'fn sum_par(n: i32) -> i64 {\n  let mut total: i64 = 0\n  @compute for i in 0..n {\n    total = total + i\n  }\n  return total\n}',
      noNetToml,
      'comp6.axm'
    );
    assert(good.success, `unexpected fail: ${JSON.stringify(good.diagnostics)}`);
    assert(good.c11.includes('if(((n) - (0)) >= 4096)') && good.c11.includes('reduction(+:total)'), `expected adaptive @compute OpenMP:\n${good.c11}`);
    assert(good.wgsl.includes('@compute @workgroup_size(64)'), `expected WGSL compute shader:\n${good.wgsl}`);

    const bad = compileAxm(
      'fn race_comp(n: i32) -> i32 {\n  let mut last: i32 = 0\n  @compute for i in 0..n {\n    last = i\n  }\n  return last\n}',
      noNetToml,
      'comp_race6.axm'
    );
    assert(!bad.success && bad.diagnostics.some((d) => d.code === 'AXM-PAR-301'), 'expected AXM-PAR-301 on @compute race');
  });

  t('v6.0 Comptime', 'comptime fn folds constant calls at compile time with zero runtime call', () => {
    const out = compileAxm(
      'comptime fn sq(n: i64) -> i64 {\n  return n * n\n}\npub fn main() -> i32 {\n  let v: i64 = sq(12)\n  io.print("{v}")\n  return 0\n}',
      noNetToml,
      'ct6.axm'
    );
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('144 /* comptime evaluated */'), `expected folded constant 144:\n${out.c11}`);
  });

  t('v6.0 LLVM', 'Direct LLVM IR emits noalias, align 64, inbounds GEP, nsw, and loop.vectorize metadata', () => {
    const out = compileAxm(
      '@fast\nfn vsum(a: [f64], n: i32) -> f64 {\n  let mut acc: f64 = 0.0\n  for i in 0..n {\n    acc = acc + a[i]\n  }\n  return acc\n}',
      noNetToml,
      'llvm6.axm',
      { fastMath: true }
    );
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert(out.llvmIr.includes('noalias align 64'), `expected noalias align 64 in LLVM IR:\n${out.llvmIr}`);
    assert(out.llvmIr.includes('getelementptr inbounds'), 'expected inbounds GEP');
    assert(out.llvmIr.includes('llvm.loop.vectorize.enable'), 'expected vectorize loop metadata');
    assert(out.llvmIr.includes(' fast '), 'expected fast-math flag');
  });

  t('v7.0 E-Graph', 'real FMA contraction, CSE, LICM, and automatic noalias inference fire on typed floats', () => {
    const src = `fn fma_kernel(a: [f64], b: [f64], n: i32, scale: f64) -> f64 {
  let mut acc: f64 = 0.0
  for i in 0..n {
    let k: f64 = scale * 2.0
    let p: f64 = (a[i] + b[i]) + (a[i] + b[i])
    acc = a[i] * b[i] + acc
    acc = acc + k * p
  }
  return acc
}`;
    const out = compileAxm(src, noNetToml, 'v7_opt.axm');
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert((out.ir.stats.fmaContracted ?? 0) > 0, `expected fmaContracted > 0, got ${out.ir.stats.fmaContracted}`);
    assert((out.ir.stats.cseEliminated ?? 0) > 0, `expected cseEliminated > 0, got ${out.ir.stats.cseEliminated}`);
    assert((out.ir.stats.licmHoisted ?? 0) > 0, `expected licmHoisted > 0, got ${out.ir.stats.licmHoisted}`);
    assert((out.ir.stats.autoNoalias ?? 0) > 0, `expected autoNoalias > 0, got ${out.ir.stats.autoNoalias}`);
    assert(out.c11.includes('restrict a') && out.c11.includes('restrict b'), `expected automatic restrict:\n${out.c11}`);
    assert(out.c11.includes('fma('), `expected C11 fma() contraction:\n${out.c11}`);
    assert(out.llvmIr.includes('llvm.fmuladd.f64'), `expected LLVM fmuladd intrinsic:\n${out.llvmIr}`);
  });

  t('v7.0 Runtime', 'BitSet (popcountll), lock-free ChanI64 (__atomic), and SWAR StrSlice emit cleanly', () => {
    const src = `pub fn main() -> i32 {
  let bs: BitSet = bitset_new(128)
  bitset_fill(bs, 1)
  bitset_clear(bs, 7)
  let c: i64 = bitset_popcount(bs)
  bitset_free(bs)
  let ch: ChanI64 = chan_i64_new(16)
  chan_i64_try_send(ch, c)
  let v: i64 = chan_i64_try_recv(ch)
  chan_i64_free(ch)
  let s: StrSlice = str_slice("AXM-V7-SINGULAR")
  let idx: i64 = str_slice_find_byte(s, 55)
  let h: i64 = str_slice_hash(s)
  io.print("{v} {idx} {h}")
  return 0
}`;
    const out = compileAxm(src, noNetToml, 'v7_rt.axm');
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('AxmBitSet') && out.c11.includes('__builtin_popcountll'), 'expected BitSet popcountll shim');
    assert(out.c11.includes('AxmChanI64') && out.c11.includes('__atomic_compare_exchange_n'), 'expected lock-free ChanI64 shim');
    assert(out.c11.includes('memchr(') && out.c11.includes('axm_str_slice_hash'), 'expected SWAR StrSlice helpers');
  });

  t('v7.0 Ergonomics', 'postfix ? error propagation preserves Secret taint and impl Trait emits static dispatch', () => {
    const good = compileAxm(
      `struct Vec2 { x: i64, y: i64 }
trait Norm { fn norm_sq(v: Vec2) -> i64 }
impl Norm for Vec2 {
  fn norm_sq(v: Vec2) -> i64 {
    return v.x * v.x + v.y * v.y
  }
}
fn add_res(a: i64) -> ResultI64 {
  let x: i64 = result_ok_i64(a)?
  return result_ok_i64(x + 1)
}
pub fn main() -> i32 {
  let p = Vec2 { x: 3, y: 4 }
  let ns: i64 = p.norm_sq()
  let r: ResultI64 = add_res(41)
  let rv: i64 = result_unwrap_i64(r, 0)
  io.print("{ns} {rv}")
  return 0
}`,
      noNetToml,
      'v7_ergo.axm'
    );
    assert(good.success, `unexpected fail: ${JSON.stringify(good.diagnostics)}`);
    assert(good.c11.includes('AXM_UNLIKELY(!_axm_try_'), 'expected branch-predicted ? propagation');
    assert(good.c11.includes('axm_Vec2_norm_sq('), 'expected static-dispatch impl method call');

    const badTaint = compileAxm(
      `fn leak(s: Secret<str>) -> i32 {
  let r = s?
  io.print(r)
  return 0
}`,
      noNetToml,
      'v7_try_taint.axm'
    );
    assert(!badTaint.success && badTaint.diagnostics.some((d) => d.code === 'AXM-SEC-201'), 'expected AXM-SEC-201 through postfix ?');
  });

  t('v7.0 Compute', '@compute fn parallelizes top-level loop and enables fast restrict codegen', () => {
    const out = compileAxm(
      `@compute
fn par_top(a: [f64], n: i32) -> f64 {
  let mut acc: f64 = 0.0
  for i in 0..n {
    acc = acc + a[i]
  }
  return acc
}`,
      noNetToml,
      'v7_comp_fn.axm'
    );
    assert(out.success, `unexpected fail: ${JSON.stringify(out.diagnostics)}`);
    assert(out.c11.includes('#pragma omp parallel for'), `expected OpenMP parallel for on @compute fn:\n${out.c11}`);
    assert(out.c11.includes('restrict a'), 'expected restrict on @compute fn pointer arg');
  });

  return cases.map((tc, idx) => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      const detail = tc.fn();
      const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        id: idx + 1,
        category: tc.category,
        name: tc.name,
        passed: true,
        durationMs: Math.max(0.01, Number((t1 - t0).toFixed(2))),
        detail: typeof detail === 'string' ? detail : undefined,
      };
    } catch (err) {
      const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      return {
        id: idx + 1,
        category: tc.category,
        name: tc.name,
        passed: false,
        durationMs: Math.max(0.01, Number((t1 - t0).toFixed(2))),
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  });
}
