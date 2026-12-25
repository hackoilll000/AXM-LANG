/**
 * AXM Automated Unit Test Suite (84 Real Executable Tests)
 * Covers Lexer, Domain Literals, Manifest Parser, Parser, Blueprint Expander,
 * Sema/Security/Taint/Capabilities, @fast/@bare/@hw, IR Optimizer, Codegen, and RTL Simulation.
 */

import { lexAxm } from './lexer';
import { parseAxm } from './parser';
import { DEFAULT_AXM_TOML, ALL_AXM_CAPABILITIES, generateAxmLock, parseAxmToml, sha256Hex, verifyAxmLock } from './manifest';
import { compileAxm } from './compiler';
import { formatAxm, emitInteropBridge, emitSystemVerilog, emitWgsl, emitC11 } from './codegen';
import { simulateAlu8, simulateRiscV } from './hwSim';
import { AXM_EXAMPLES } from './examples';
import { formatDiagnosticsJson } from './diagnostics';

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
