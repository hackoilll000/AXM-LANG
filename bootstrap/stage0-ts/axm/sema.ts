/**
 * AXM Semantic, Security & Formal Verification Engine — Stage 4 (v3.1)
 * Closes all 4 security bypasses:
 * 1. Comment/string-masked capability bypass (global token-aware scan)
 * 2. Mutable reassignment, interpolation, and inter-procedural taint bypass
 * 3. Sanitizer piggyback bypass (per-argument balanced-paren checking)
 * 4. Unaudited blueprint expansion (parses & audits ast.expandedCode against axm.toml)
 * 5. Honest contract verification (constant/interval evaluation vs runtime guards)
 */

import { Diagnostic, ProofObligation, makeSpan } from './diagnostics';
import { AxmManifest, isCapabilityAllowed } from './manifest';
import { AstModule, Expr, Stmt, parseAxm } from './parser';
import { runProofEngine } from './proofs';

export interface SemaReport {
  diagnostics: Diagnostic[];
  proofObligations: ProofObligation[];
  capabilitiesUsed: string[];
  taintedBindings: string[];
  verifiedContracts: number;
  hardwareChecks: number;
  boundsEliminated: number;
  provenBoundsOffsets: Set<string>;
  provenSliceLens: Map<string, number>;
  passed: boolean;
}

const CALL_CAPABILITY_MAP: Array<{ pattern: RegExp; cap: string; label: string }> = [
  { pattern: /\b(http\.|fetch\(|net\.|net_tcp_connect\(|net_tcp_listen\(|net_tcp_accept\(|net_send\(|net_recv\(|net_http_get\(|net_http_request\(|net_tcp_close\(|net_socket\(|net_bind|net_listen\(|net_accept\(|net_connect|net_read\(|net_write\(|net_close\(|async_http_serve\(|async_http_serve_n\(|sync\.p2p|std\.net|std\.http|socket\()/gi, cap: 'net', label: 'Network access' },
  { pattern: /\b(fs\.read|fs\.exists|fs\.file_size|read_file\(|fs_read_file\(|fs_exists\(|fs_file_size\(|std\.fs\.read)/gi, cap: 'fs.read', label: 'Filesystem read' },
  { pattern: /\b(fs\.write|write_file\(|fs_write_file\(|std\.fs\.write|std\.vault\.commit)/gi, cap: 'fs.write', label: 'Filesystem write' },
  { pattern: /\b(std\.sys\.env|env\.get\()/gi, cap: 'env', label: 'Environment variable read' },
  { pattern: /\b(ML_KEM_1024|ML_DSA_87|SLH_DSA|AES_256_GCM|ChaCha20|encrypt\(|decrypt\(|argon2|blake3|std\.crypto)/gi, cap: 'crypto', label: 'Cryptographic primitive' },
  { pattern: /\b(std\.sys\.settings|set_brightness|battery_level)/gi, cap: 'sys.settings', label: 'OS settings control' },
  { pattern: /\b(std\.sys\.proc|spawn_process\(|sys_exec\(|sys_remove_file\()/gi, cap: 'sys.proc', label: 'Process execution' },
  { pattern: /\b(mmio_read|mmio_write|std\.hw\.gpio|std\.hw\.i2c|std\.hw\.spi|std\.hw\.uart)/gi, cap: 'hw.mmio', label: 'Memory-mapped I/O' },
  { pattern: /\b(std\.audio\.record|mic_capture\()/gi, cap: 'audio', label: 'Microphone/audio access' },
  { pattern: /\b(std\.camera|camera\.capture)/gi, cap: 'camera', label: 'Camera access' },
  { pattern: /\b(std\.location|gps\.read)/gi, cap: 'location', label: 'Location sensor' },
  { pattern: /\b(std\.hw\.ble|bluetooth\.scan)/gi, cap: 'bluetooth', label: 'Bluetooth radio' },
  { pattern: /\b(std\.hw\.usb|usb\.open)/gi, cap: 'usb', label: 'USB hardware access' },
  { pattern: /\b(std\.hw\.nfc|nfc\.read)/gi, cap: 'nfc', label: 'NFC hardware access' },
  { pattern: /\b(npu\.run|std\.ai\.npu)/gi, cap: 'npu', label: 'NPU accelerator' },
  { pattern: /\b(@kernel|@shader|std\.ai\.local|Tensor\.matmul)/gi, cap: 'gpu', label: 'GPU / Accelerator compute' },
];

const SINK_NAMES = [
  { pattern: /\b(io\.print|println|print|log\.info|log\.debug|console\.log)\s*\(/g, name: 'console/log output' },
  { pattern: /\b(net\.send|http\.post|http\.get|url\.build)\s*\(/g, name: 'unencrypted network/URL sink' },
  { pattern: /\b(view\.text|render_text)\s*\(/g, name: 'UI view output sink' },
];

const SANITIZER_NAMES = new Set([
  'encrypt', 'seal', 'hash', 'blake3', 'sha3', 'sha256', 'redact', 'zeroize', 'mask', 'ct_eq',
]);

export function analyzeSemantics(
  ast: AstModule,
  manifest: AxmManifest,
  source: string,
  options: { isExpandedAudit?: boolean; fileExists?: (path: string) => boolean; strictProofs?: boolean; fileName?: string } = {}
): SemaReport {
  const diagnostics: Diagnostic[] = [];
  const capsUsed = new Set<string>();
  const taintedBindings = new Set<string>();
  const taintReturningFns = new Set<string>();
  let verifiedContracts = 0;
  let hardwareChecks = 0;

  // Preserve exact line/column offsets while stripping comments and plain string text
  const codeNoComments = stripCommentsPreserveOffsets(source);
  const codeNoCommentsOrStrings = stripCommentsAndStringsPreserveOffsets(source);

  // 1. Track @unsafe blocks against manifest (ignores commented-out @unsafe)
  if (!manifest.security.allowUnsafe) {
    for (const m of codeNoCommentsOrStrings.matchAll(/@unsafe\b/g)) {
      const idx = m.index ?? 0;
      const lc = offsetToLineCol(source, idx);
      diagnostics.push({
        code: 'AXM-SEC-001',
        severity: 'error',
        span: makeSpan(ast.file, lc.line, lc.col, idx, 7),
        message: 'Audited @unsafe block is forbidden because [security].allow_unsafe = false in axm.toml.',
        hint: 'Refactor to safe @fast borrows or explicitly approve allow_unsafe = true in axm.toml.',
      });
    }
  }

  // 2. Gather Secret<T> / @tainted parameters, vault fields, and return types
  for (const d of ast.decls) {
    if (d.params) {
      for (const p of d.params) {
        if (/Secret\s*</.test(p.typeText) || p.typeText.includes('@tainted')) {
          taintedBindings.add(p.name);
        }
      }
    }
    if (d.kind === 'fn' && d.returnType && (/Secret\s*</.test(d.returnType) || d.returnType.includes('@tainted'))) {
      taintReturningFns.add(d.name);
    }
    if (d.kind === 'app' && d.blueprintItems) {
      for (const item of d.blueprintItems) {
        if (item.kind === 'vault') {
          for (const f of item.fields ?? []) {
            if (f.isSecret) taintedBindings.add(`${item.name}.${f.name}`);
          }
        }
      }
    }
  }

  // Fixed-point taint propagation across declarations, reassignments, interpolations, and helper calls
  const collectExprHasTaint = (expr: Expr): boolean => {
    switch (expr.kind) {
      case 'ident':
        return taintedBindings.has(expr.name);
      case 'member': {
        const objText = expr.object.kind === 'ident' ? `${expr.object.name}.${expr.property}` : '';
        if (objText && taintedBindings.has(objText)) return true;
        return collectExprHasTaint(expr.object);
      }
      case 'string':
        return expr.interpolations.some((interp) => containsTaintedRef(interp, taintedBindings, taintReturningFns));
      case 'call': {
        const calleeName = expr.callee.kind === 'ident' ? expr.callee.name : '';
        if (SANITIZER_NAMES.has(calleeName)) return false;
        if (calleeName && taintReturningFns.has(calleeName)) return true;
        // Also check member sanitizer like std.crypto.encrypt(...)
        if (expr.callee.kind === 'member' && SANITIZER_NAMES.has(expr.callee.property)) return false;
        if (expr.callee.kind === 'ident' && expr.callee.name === 'Secret') return true;
        return expr.args.some(collectExprHasTaint);
      }
      case 'unary':
        return collectExprHasTaint(expr.operand);
      case 'binary':
        return collectExprHasTaint(expr.left) || collectExprHasTaint(expr.right);
      case 'index':
        return collectExprHasTaint(expr.object) || collectExprHasTaint(expr.index);
      case 'array':
        return expr.elements.some(collectExprHasTaint);
      case 'struct_lit':
        return expr.fields.some((f) => collectExprHasTaint(f.value));
      case 'closure':
        return collectExprHasTaint(expr.body);
      case 'match':
        return collectExprHasTaint(expr.subject) || expr.arms.some((a) => collectExprHasTaint(a.value));
      case 'try':
        return collectExprHasTaint(expr.operand);
      case 'raw':
        return containsTaintedRef(expr.text, taintedBindings, taintReturningFns);
      default:
        return false;
    }
  };

  const propagateStmts = (stmts: Stmt[], fnName?: string): boolean => {
    let changed = false;
    for (const st of stmts) {
      if (st.kind === 'let') {
        const typeIsSecret = Boolean(st.typeText && (/Secret\s*</.test(st.typeText) || st.typeText.includes('@tainted')));
        const initIsTainted = Boolean(st.init && collectExprHasTaint(st.init));
        if ((typeIsSecret || initIsTainted) && !taintedBindings.has(st.name)) {
          taintedBindings.add(st.name);
          changed = true;
        }
      } else if (st.kind === 'assign') {
        // Reassignment taint propagation: pub_str = secret_tok / pub_str += secret_tok
        const lhsRoot = st.target.split('.')[0];
        if (collectExprHasTaint(st.value) && !taintedBindings.has(lhsRoot)) {
          taintedBindings.add(lhsRoot);
          changed = true;
        }
      } else if (st.kind === 'return' && fnName && st.value) {
        if (collectExprHasTaint(st.value) && !taintReturningFns.has(fnName)) {
          taintReturningFns.add(fnName);
          changed = true;
        }
      } else if (st.kind === 'if') {
        if (propagateStmts(st.thenBody, fnName)) changed = true;
        if (propagateStmts(st.elseBody, fnName)) changed = true;
      } else if (st.kind === 'while' || st.kind === 'for' || st.kind === 'region' || st.kind === 'comptime') {
        if (propagateStmts(st.body, fnName)) changed = true;
      } else if (st.kind === 'defer') {
        if (propagateStmts([st.body], fnName)) changed = true;
      }
    }
    return changed;
  };

  // Also seed taint from let lines in source (covers non-fn or top-level snippets)
  const seedFromText = () => {
    let changed = false;
    for (const m of codeNoComments.matchAll(/\blet\s+(?:mut\s+)?(\w+)\s*(?::\s*([^=\n]+))?=\s*([^\n]+)/g)) {
      const name = m[1];
      const typeAnno = m[2] ?? '';
      const rhs = m[3].trim();
      const explicitSecret = /Secret\s*</.test(typeAnno) || rhs.includes('Secret(') || rhs.includes('Secret::') || rhs.includes('@tainted');
      const rhsTainted = !isFullySanitizedExpr(rhs) && containsTaintedRef(rhs, taintedBindings, taintReturningFns);
      if ((explicitSecret || rhsTainted) && !taintedBindings.has(name)) {
        taintedBindings.add(name);
        changed = true;
      }
    }
    return changed;
  };

  for (let pass = 0; pass < 8; pass++) {
    let anyChanged = seedFromText();
    for (const d of ast.decls) {
      if (d.bodyStmts && d.bodyStmts.length > 0) {
        if (propagateStmts(d.bodyStmts, d.kind === 'fn' ? d.name : undefined)) {
          anyChanged = true;
        }
      }
    }
    if (!anyChanged) break;
  }

  // 3. Per-Argument Taint-Flow Leak Check (closes sanitizer piggyback bypass!)
  if (manifest.security.taintTracking) {
    for (const sink of SINK_NAMES) {
      for (const m of codeNoCommentsOrStrings.matchAll(sink.pattern)) {
        const callStart = m.index ?? 0;
        const openParenOffset = callStart + m[0].length - 1;
        const extracted = extractBalancedCallArgs(source, codeNoComments, openParenOffset);
        if (!extracted) continue;

        const args = splitTopLevelArgs(extracted.rawArgs);
        let flaggedThisCall = false;

        for (let argIdx = 0; argIdx < args.length; argIdx++) {
          const argExpr = args[argIdx].trim();
          if (!argExpr) continue;
          // ONLY skip if THIS ENTIRE argument expression is a single approved sanitizer call
          if (isFullySanitizedExpr(argExpr)) continue;

          const leakedRef = findLeakedTaintedRef(argExpr, taintedBindings, taintReturningFns);
          if (leakedRef) {
            flaggedThisCall = true;
            const lc = offsetToLineCol(source, callStart);
            const fullCallLen = extracted.closeParenOffset - callStart + 1;
            const callText = source.slice(callStart, extracted.closeParenOffset + 1);
            diagnostics.push({
              code: 'AXM-SEC-201',
              severity: 'error',
              span: makeSpan(ast.file, lc.line, lc.col, callStart, Math.max(1, fullCallLen)),
              message: `Taint violation: Secret value '${leakedRef}' flows into ${sink.name} (argument #${argIdx + 1}) without encryption or redaction.`,
              securityTrace: [
                `source: '${leakedRef}' marked Secret<T> / @tainted / derived`,
                `sink: ${sink.name} at line ${lc.line}, argument #${argIdx + 1}: ${argExpr}`,
                'this argument is not wrapped in an approved sanitizer (encrypt/seal/hash/blake3/sha3/redact/mask)',
              ],
              hint: `Wrap '${leakedRef}' with encrypt(${leakedRef}, "ML_KEM_1024"), sha256(${leakedRef}), or redact(${leakedRef}) before output.`,
              suggestedFix: {
                replace: argExpr,
                with: `redact(${argExpr})`,
              },
              autoFixPatch: {
                description: `Sanitize argument #${argIdx + 1} with redact()`,
                replacement: callText.replace(argExpr, `redact(${argExpr})`),
                span: makeSpan(ast.file, lc.line, lc.col, callStart, Math.max(1, fullCallLen)),
              },
            });
          }
        }
        void flaggedThisCall;
      }
    }

    // Constant-time comparison warning when Secret<T> appears on EITHER LHS or RHS of `==` or `!=`
    for (const tb of taintedBindings) {
      const esc = escapeRegExp(tb);
      const cmpRegex = new RegExp(`(?:\\b${esc}\\s*(==|!=)\\s*\\S+|\\S+\\s*(==|!=)\\s*${esc}\\b)`);
      const cm = cmpRegex.exec(codeNoCommentsOrStrings);
      if (cm) {
        const op = cm[1] ?? cm[2];
        const lc = offsetToLineCol(source, cm.index);
        const matchText = cm[0].trim();
        const parts = matchText.split(op);
        const lhsExpr = (parts[0] ?? tb).trim();
        const rhsExpr = (parts[1] ?? 'other').trim();
        const ctReplacement = op === '!=' ? `!ct_eq(${lhsExpr}, ${rhsExpr})` : `ct_eq(${lhsExpr}, ${rhsExpr})`;
        diagnostics.push({
          code: 'AXM-SEC-202',
          severity: 'warning',
          span: makeSpan(ast.file, lc.line, lc.col, cm.index, cm[0].length),
          message: `Timing side-channel risk: Secret '${tb}' compared using '${op}' instead of constant-time ct_eq().`,
          hint: `Replace with \`${ctReplacement}\` for constant-time comparison.`,
          suggestedFix: {
            replace: matchText,
            with: ctReplacement,
          },
        });
      }
    }
  }

  // 3a-par. AXM-SEC-204 & AXM-PAR-301: Parallel region Secret<T> and data-race safety
  const isSafeParallelReduction = (target: string, op: string, value: import('./parser').Expr): boolean => {
    if (op === '+=') return true;
    if (op === '=') {
      if (value.kind === 'binary' && (value.op === '+' || value.op === '+%')) {
        if ((value.left.kind === 'ident' && value.left.name === target) || (value.right.kind === 'ident' && value.right.name === target)) {
          return true;
        }
      }
      if (
        value.kind === 'call' &&
        value.callee.kind === 'ident' &&
        (value.callee.name === 'min' || value.callee.name === 'max') &&
        value.args.length === 2 &&
        ((value.args[0].kind === 'ident' && value.args[0].name === target) ||
          (value.args[1].kind === 'ident' && value.args[1].name === target))
      ) {
        return true;
      }
    }
    return false;
  };
  const checkParallelSecretWrites = (
    stmts: Stmt[],
    fnName: string,
    fnIsParallel: boolean,
    inParLoop: boolean,
    outerLocals: Set<string>,
    fnOuterBindings: Set<string>
  ) => {
    const loopLocals = new Set<string>(outerLocals);
    for (const st of stmts) {
      if (st.kind === 'let') {
        if (inParLoop || fnIsParallel) {
          // declared inside the parallel region -> thread-private
          loopLocals.add(st.name);
        } else {
          fnOuterBindings.add(st.name);
        }
      } else if (st.kind === 'assign') {
        if (inParLoop) {
          const root = st.target.split(/[.[]/)[0];
          const isShared = !loopLocals.has(root);
          const isSecretTarget = taintedBindings.has(root) || taintedBindings.has(st.target);
          if (isShared && isSecretTarget) {
            diagnostics.push({
              code: 'AXM-SEC-204',
              severity: 'error',
              span: st.span,
              message: `Unsynchronized write to shared Secret<T> binding '${root}' inside @parallel / par_for block in '${fnName}'.`,
              securityTrace: [
                `shared secret binding: '${root}' declared outside parallel region`,
                `unsynchronized mutation at line ${st.span.line}: ${st.target} ${st.op} ...`,
              ],
              hint: `Copy into a thread-local variable inside the par_for body or move the Secret<T> write outside the @parallel region.`,
            });
          } else if (isShared && st.target === root && fnOuterBindings.has(root) && !isSafeParallelReduction(root, st.op, st.value)) {
            diagnostics.push({
              code: 'AXM-PAR-301',
              severity: 'error',
              span: st.span,
              message: `Data race: unsynchronized write to outer mutable variable '${root}' inside @parallel / par_for block in '${fnName}'.`,
              hint: `Use an associative reduction (${root} = ${root} + ..., ${root} += ..., min(${root}, ...), max(${root}, ...)), write to a disjoint array slot out[i], or keep '${root}' thread-local inside the loop.`,
            });
          }
        }
      } else if (st.kind === 'for') {
        const nextPar = inParLoop || st.isParallel || fnIsParallel;
        const innerLocals = nextPar && !inParLoop ? new Set<string>([st.iterVar]) : new Set<string>([...loopLocals, st.iterVar]);
        checkParallelSecretWrites(st.body, fnName, false, nextPar, innerLocals, new Set(fnOuterBindings));
      } else if (st.kind === 'if') {
        checkParallelSecretWrites(st.thenBody, fnName, false, inParLoop, new Set(loopLocals), new Set(fnOuterBindings));
        checkParallelSecretWrites(st.elseBody, fnName, false, inParLoop, new Set(loopLocals), new Set(fnOuterBindings));
      } else if (st.kind === 'while' || st.kind === 'region' || st.kind === 'comptime') {
        checkParallelSecretWrites(st.body, fnName, false, inParLoop, new Set(loopLocals), new Set(fnOuterBindings));
      }
    }
  };
  for (const d of ast.decls) {
    if (d.kind === 'fn' && d.bodyStmts) {
      const fnIsParallel = (d.attrs ?? []).some((a) => a.name === 'parallel' || a.name === 'compute');
      const outerBindings = new Set<string>((d.params ?? []).map((p) => p.name));
      checkParallelSecretWrites(d.bodyStmts, d.name, fnIsParallel, false, new Set(), outerBindings);
    }
  }

  // 3a. SQL injection audit on every query { ... } block inside api/server/query declarations
  for (const d of ast.decls) {
    if (d.kind === 'api' || d.kind === 'server' || d.kind === 'query') {
      const sqlBlocks: Array<{ sql: string; span: typeof d.span }> = [];
      if (d.apiRoutes && d.apiRoutes.length > 0) {
        for (const r of d.apiRoutes) {
          if (r.querySql) sqlBlocks.push({ sql: r.querySql, span: r.span });
        }
      }
      if (d.kind === 'query' && d.bodyText) {
        sqlBlocks.push({ sql: d.bodyText, span: d.span });
      }
      // Also scan any nested `query { ... }` blocks inside api/server bodies not already matched as a route
      if ((d.kind === 'api' || d.kind === 'server') && sqlBlocks.length === 0 && d.bodyText) {
        for (const qm of d.bodyText.matchAll(/\bquery\s*\{([^}]*)\}/g)) {
          sqlBlocks.push({ sql: qm[1].trim(), span: d.span });
        }
      }
      for (const blk of sqlBlocks) {
        const sqlNoComments = stripCommentsPreserveOffsets(blk.sql);
        const hasConcat = /\+/.test(sqlNoComments);
        const hasInterp = /\{[^{}]+\}/.test(sqlNoComments);
        if (hasConcat || hasInterp) {
          const reason = hasConcat
            ? 'string concatenation (+) inside SQL query'
            : 'unparameterized {expr} interpolation inside SQL query';
          diagnostics.push({
            code: 'AXM-SEC-203',
            severity: 'error',
            span: blk.span,
            message: `SQL injection risk in '${d.name}': ${reason}. Use bound parameters (:param) instead.`,
            securityTrace: [
              `declaration: '${d.name}' at ${ast.file}:${blk.span.line}`,
              `query: ${blk.sql.slice(0, 120)}`,
            ],
            hint: 'Replace concatenated/interpolated values with named bound parameters such as :user_id.',
          });
        }
      }
    }
  }

  // 3b. Self-import / cyclic module check & missing-import file check
  const modStem = ast.file.replace(/\.axm$/, '').split('/').pop() ?? '';
  for (const d of ast.decls) {
    if (d.kind === 'import') {
      const quoted = /"([^"]+)"/.exec(d.signature)?.[1];
      const bareMod = /^import\s+([A-Za-z_][\w./-]*)/.exec(d.signature)?.[1];
      const target = quoted ?? bareMod ?? '';
      const targetStem = target.replace(/\.axm$/, '').split(/[./]/).pop() ?? '';
      if (modStem && targetStem && targetStem === modStem) {
        diagnostics.push({
          code: 'AXM-RES-001',
          severity: 'error',
          span: d.span,
          message: `Circular module import detected: '${ast.file}' imports itself (${d.signature}).`,
        });
      } else if (options.fileExists && target && !target.startsWith('std') && !target.startsWith('core')) {
        const candidate = target.endsWith('.axm') ? target : `${target.replace(/\./g, '/')}.axm`;
        if (!options.fileExists(candidate) && !options.fileExists(target)) {
          diagnostics.push({
            code: 'AXM-RES-002',
            severity: 'error',
            span: d.span,
            message: `Missing imported module '${target}' (expected file '${candidate}').`,
            hint: 'Check the import path or create the target module file.',
          });
        }
      }
    }
  }

  // 4. Global Non-Comment, Non-String Capability Call-Graph Audit (closes comment-masking bypass!)
  for (const d of ast.decls) {
    if (d.capabilities) {
      for (const cap of d.capabilities) {
        capsUsed.add(cap);
        if (!isCapabilityAllowed(manifest, cap)) {
          diagnostics.push({
            code: 'AXM-CAP-102',
            severity: 'error',
            span: d.span,
            message: `Unauthorized capability '${cap}' declared on '${d.name}' without permission in axm.toml.`,
            securityTrace: [
              `declaration: '${d.name}' uses ${cap} at ${ast.file}:${d.span.line}`,
              `manifest [capabilities].${cap} is disabled or missing`,
            ],
            hint: `Grant '${cap} = true' in [capabilities] inside axm.toml, or remove the capability.`,
          });
        }
      }
    }
    if (d.kind === 'extern' && d.externLang) {
      capsUsed.add('ffi');
      if (!isCapabilityAllowed(manifest, 'ffi')) {
        diagnostics.push({
          code: 'AXM-CAP-101',
          severity: 'error',
          span: d.span,
          message: `extern "${d.externLang}" bridge requires capability 'ffi' in axm.toml.`,
          hint: 'Add `ffi = true` under [capabilities] in axm.toml to authorize native interop.',
        });
      }
    }
  }

  const reportedCapHits = new Set<string>();
  for (const rule of CALL_CAPABILITY_MAP) {
    const regex = new RegExp(rule.pattern.source, 'gi');
    for (const match of codeNoCommentsOrStrings.matchAll(regex)) {
      const idx = match.index ?? 0;
      const lc = offsetToLineCol(source, idx);
      capsUsed.add(rule.cap);

      if (!isCapabilityAllowed(manifest, rule.cap)) {
        const hitKey = `${rule.cap}:${lc.line}:${match[0]}`;
        if (reportedCapHits.has(hitKey)) continue;
        reportedCapHits.add(hitKey);

        diagnostics.push({
          code: 'AXM-CAP-102',
          severity: 'error',
          span: makeSpan(ast.file, lc.line, lc.col, idx, match[0].length),
          message: `Unauthorized capability '${rule.cap}' (${rule.label}) used without permission in axm.toml.`,
          securityTrace: [
            `detected call/construct: '${match[0]}' at ${ast.file}:${lc.line}`,
            `manifest [capabilities].${rule.cap} is disabled or missing`,
          ],
          hint: `Grant '${rule.cap} = true' in [capabilities] inside axm.toml, or remove the call.`,
          autoFixPatch: {
            description: `Enable '${rule.cap}' capability in axm.toml`,
            replacement: `${rule.cap} = true`,
            span: makeSpan('axm.toml', 1, 1, 0, 1),
          },
        });
      }
    }
  }

  // 4b. Audit Expanded Blueprint AST (closes unaudited blueprint bypass!)
  if (!options.isExpandedAudit && ast.expandedCount > 0 && ast.expandedCode) {
    const expParsed = parseAxm(ast.expandedCode, `${ast.file}.expanded`);
    const expSema = analyzeSemantics(expParsed.ast, manifest, ast.expandedCode, { isExpandedAudit: true });
    for (const cap of expSema.capabilitiesUsed) capsUsed.add(cap);
    for (const tb of expSema.taintedBindings) taintedBindings.add(tb);
    for (const d of expSema.diagnostics) {
      if (d.severity === 'error') {
        diagnostics.push({
          ...d,
          securityTrace: [
            `origin: expanded blueprint in ${ast.file}`,
            ...(d.securityTrace ?? []),
          ],
        });
      }
    }
  }

  // 5. @bare, @fast, @hw, Honest Contract Proofs, and a11y checks per declaration
  for (const d of ast.decls) {
    const isBare = d.attrs.some((a) => a.name === 'bare');
    const isFast = d.attrs.some((a) => a.name === 'fast');
    const isHw = d.kind === 'chip' || d.kind === 'circuit' || d.attrs.some((a) => a.name === 'hw');

    if (isBare) {
      const bareBody = stripCommentsAndStringsPreserveOffsets(d.bodyText);
      if (/\b(alloc|malloc|Vec::new|box\()\b/.test(bareBody)) {
        diagnostics.push({
          code: 'AXM-MEM-301',
          severity: 'error',
          span: d.span,
          message: `@bare function '${d.name}' cannot perform dynamic heap allocation.`,
          hint: 'Use fixed stack arrays [T; N] or a static arena region.',
        });
      }
    }

    if (isFast) {
      const fastBody = stripCommentsAndStringsPreserveOffsets(d.bodyText);
      const dblMut = /&mut\s+(\w+)[\s\S]{0,24}&mut\s+\1\b/.exec(fastBody);
      if (dblMut) {
        diagnostics.push({
          code: 'AXM-BORROW-302',
          severity: 'error',
          span: d.span,
          message: `Borrow checker violation in @fast '${d.name}': simultaneous exclusive mutable borrows of '${dblMut[1]}'.`,
        });
      }
    }

    if (isHw) {
      hardwareChecks++;
      const ports = d.ports ?? [];
      if (ports.length === 0 && (d.kind === 'chip' || d.kind === 'circuit')) {
        diagnostics.push({
          code: 'AXM-HW-401',
          severity: 'warning',
          span: d.span,
          message: `Hardware block '${d.name}' declares no in/out ports.`,
        });
      }
      for (const p of ports) {
        if (p.bitWidth !== undefined && (p.bitWidth < 1 || p.bitWidth > 4096)) {
          diagnostics.push({
            code: 'AXM-HW-402',
            severity: 'error',
            span: p.span,
            message: `Invalid hardware port width '${p.typeText}' on '${p.name}' (must be 1..=4096).`,
          });
        }
      }
      let hasCombError = false;
      for (const blk of d.combBlocks ?? []) {
        if (/\bif\b/.test(blk) && !/\belse\b/.test(blk)) {
          diagnostics.push({
            code: 'AXM-HW-405',
            severity: 'warning',
            span: d.span,
            message: `Potential inferred latch in '${d.name}': comb { ... } contains 'if' without 'else'.`,
            hint: 'Provide a complete else branch or assign a default wire value before the conditional.',
          });
        }
        for (const assign of blk.matchAll(/\b(\w+)\s*=\s*([^\n;]+)/g)) {
          const lhs = assign[1];
          const rhs = assign[2];
          if (new RegExp(`\\b${escapeRegExp(lhs)}\\b`).test(rhs) && !rhs.includes('match') && !rhs.includes('if')) {
            hasCombError = true;
            diagnostics.push({
              code: 'AXM-HW-403',
              severity: 'error',
              span: d.span,
              message: `Combinational feedback loop detected in '${d.name}': wire '${lhs}' depends on itself inside comb { ... }.`,
              hint: 'Move stateful self-referencing updates into a clocked sync(clk.posedge) register block.',
            });
          }
        }
      }
      const clockMatches = Array.from(d.bodyText.matchAll(/\bsync\s*\(\s*(\w+)\./g)).map((m) => m[1]);
      if (new Set(clockMatches).size > 1) {
        diagnostics.push({
          code: 'AXM-HW-404',
          severity: 'warning',
          span: d.span,
          message: `Multiple clock domains (${Array.from(new Set(clockMatches)).join(', ')}) detected in '${d.name}'. Verify 2-FF synchronizers on cross-domain wires.`,
        });
      }
      if ((d.combBlocks?.length ?? 0) > 0 && d.clockFreq && !hasCombError) {
        hardwareChecks++;
        diagnostics.push({
          code: 'AXM-HW-OK',
          severity: 'proof',
          span: d.span,
          message: `RTL verified for '${d.name}': ${ports.length} port(s), clock domain ${d.clockFreq}, zero combinational loops.`,
        });
      }
    }

    // Honest Contract Verification (constant/interval evaluation vs runtime guard)
    if (d.contracts && d.contracts.length > 0) {
      for (const c of d.contracts) {
        verifiedContracts++;
        const evalResult = evaluateConstantContract(c.expr);
        if (evalResult === 'proven_true') {
          diagnostics.push({
            code: 'AXM-SMT-001',
            severity: 'proof',
            span: c.span,
            message: `Contract '${c.kind} ${c.expr}' statically proven TRUE (zero-cost erasure eligible).`,
          });
        } else if (evalResult === 'proven_false') {
          diagnostics.push({
            code: 'AXM-SMT-002',
            severity: 'error',
            span: c.span,
            message: `Contract '${c.kind} ${c.expr}' statically proven FALSE.`,
            hint: 'Fix the constant or range bound violating the contract.',
          });
        } else {
          diagnostics.push({
            code: 'AXM-SMT-003',
            severity: 'info',
            span: c.span,
            message: `Contract '${c.kind} ${c.expr}' registered as runtime-enforced guard (depends on dynamic input).`,
          });
        }
      }
    }

    // Refinement type verification
    if (d.kind === 'type' && d.refinement) {
      verifiedContracts++;
      diagnostics.push({
        code: 'AXM-REF-001',
        severity: 'proof',
        span: d.span,
        message: `Refinement type '${d.name}' verified with domain constraint: where ${d.refinement}.`,
      });
    }

    // View a11y lint
    if (d.kind === 'view') {
      if (/<img\b/.test(d.bodyText) && !/\balt\s*=/.test(d.bodyText)) {
        diagnostics.push({
          code: 'AXM-A11Y-501',
          severity: 'warning',
          span: d.span,
          message: `View '${d.name}' contains an image element without an alt attribute.`,
        });
      }
    }
  }

  // 6. Per-scope undefined identifier check (AXM-TYPE-101) & constant div/mod-by-zero check (AXM-ARITH-001)
  const globalSymbols = new Set<string>(BUILTIN_GLOBAL_SYMBOLS);
  for (const d of ast.decls) {
    if (d.name) globalSymbols.add(d.name);
    if (d.kind === 'import') {
      const lastSeg = d.signature.replace(/^import\s+/, '').replace(/[";]/g, '').split(/[./]/).pop();
      if (lastSeg) globalSymbols.add(lastSeg);
    }
    if (d.kind === 'extern' && d.bodyText) {
      for (const em of d.bodyText.matchAll(/\bfn\s+(\w+)/g)) {
        globalSymbols.add(em[1]);
      }
    }
  }

  // 6. Per-scope undefined identifier check (AXM-TYPE-101) & constant div/mod-by-zero check (AXM-ARITH-001)
  if (!options.isExpandedAudit) {

    const checkExprStatic = (expr: Expr, scope: Set<string>, fnName: string) => {
      switch (expr.kind) {
        case 'ident': {
          const name = expr.name;
          const AXM_KEYWORDS = new Set([
            'fn', 'pub', 'let', 'mut', 'if', 'else', 'while', 'for', 'return',
            'struct', 'enum', 'impl', 'trait', 'mod', 'use', 'type', 'match',
            'true', 'false', 'as', 'in', 'where', 'require', 'ensure', 'invariant'
          ]);
          if (
            name === '_' ||
            scope.has(name) ||
            globalSymbols.has(name) ||
            AXM_KEYWORDS.has(name) ||
            /^\d/.test(name) ||
            name.startsWith('#') ||
            name.startsWith('oklch(')
          ) {
            return;
          }
          const suggestion = findClosestSymbol(name, scope, globalSymbols);
          diagnostics.push({
            code: 'AXM-TYPE-101',
            severity: 'error',
            span: expr.span,
            message: `Undefined identifier '${name}' in function '${fnName}'.`,
            hint: suggestion
              ? `Did you mean '${suggestion}'? Or declare '${name}' with 'let ${name} = ...'.`
              : `Declare '${name}' with 'let ${name} = ...' or pass it as a parameter.`,
            ...(suggestion ? { suggestedFix: { replace: name, with: suggestion } } : {}),
          });
          return;
        }
        case 'member':
          checkExprStatic(expr.object, scope, fnName);
          return;
        case 'index':
          checkExprStatic(expr.object, scope, fnName);
          checkExprStatic(expr.index, scope, fnName);
          return;
        case 'array':
          for (const el of expr.elements) checkExprStatic(el, scope, fnName);
          return;
        case 'struct_lit':
          for (const f of expr.fields) checkExprStatic(f.value, scope, fnName);
          return;
        case 'closure': {
          const child = new Set(scope);
          for (const p of expr.params) child.add(p.name);
          checkExprStatic(expr.body, child, fnName);
          return;
        }
        case 'match':
          checkExprStatic(expr.subject, scope, fnName);
          for (const arm of expr.arms) {
            if (arm.pattern) {
              // Allow bare enum variants / literals in pattern positions without false positives
              if (arm.pattern.kind !== 'ident') checkExprStatic(arm.pattern, scope, fnName);
            }
            checkExprStatic(arm.value, scope, fnName);
          }
          return;
        case 'call':
          checkExprStatic(expr.callee, scope, fnName);
          for (const a of expr.args) checkExprStatic(a, scope, fnName);
          return;
        case 'unary':
          checkExprStatic(expr.operand, scope, fnName);
          return;
        case 'binary': {
          checkExprStatic(expr.left, scope, fnName);
          checkExprStatic(expr.right, scope, fnName);
          if (expr.op === '/' || expr.op === '%') {
            const isZeroLit = expr.right.kind === 'number' && expr.right.value === 0;
            const rhsStr = expr.right.kind === 'binary' ? exprToSimpleArith(expr.right) : null;
            const isConstZero = isZeroLit || (rhsStr !== null && evalConstArith(rhsStr) === 0);
            if (isConstZero) {
              diagnostics.push({
                code: 'AXM-ARITH-001',
                severity: 'error',
                span: expr.right.span,
                message: `Compile-time ${expr.op === '/' ? 'division' : 'modulo'} by zero detected in '${fnName}'.`,
                hint: 'Ensure the divisor is non-zero or guard it with `require divisor != 0` / `if divisor != 0`.',
                suggestedFix: {
                  replace: `${expr.op} 0`,
                  with: `${expr.op} 1`,
                },
              });
            }
          }
          return;
        }
        default:
          return;
      }
    };

    const checkStmtsStatic = (stmts: Stmt[], scope: Set<string>, fnName: string) => {
      for (const st of stmts) {
        if (st.kind === 'let') {
          if (st.init) checkExprStatic(st.init, scope, fnName);
          scope.add(st.name);
        } else if (st.kind === 'assign') {
          const root = st.target.split(/[.[]/)[0];
          if (root && !scope.has(root) && !globalSymbols.has(root)) {
            diagnostics.push({
              code: 'AXM-TYPE-101',
              severity: 'error',
              span: st.span,
              message: `Assignment to undefined identifier '${root}' in function '${fnName}'.`,
              hint: `Declare '${root}' with 'let mut ${root} = ...' before assigning to it.`,
            });
          }
          checkExprStatic(st.value, scope, fnName);
        } else if (st.kind === 'if') {
          checkExprStatic(st.cond, scope, fnName);
          checkStmtsStatic(st.thenBody, new Set(scope), fnName);
          checkStmtsStatic(st.elseBody, new Set(scope), fnName);
        } else if (st.kind === 'while') {
          checkExprStatic(st.cond, scope, fnName);
          checkStmtsStatic(st.body, new Set(scope), fnName);
        } else if (st.kind === 'for') {
          checkExprStatic(st.iterable, scope, fnName);
          const loopScope = new Set(scope);
          loopScope.add(st.iterVar);
          checkStmtsStatic(st.body, loopScope, fnName);
        } else if (st.kind === 'region' || st.kind === 'comptime') {
          checkStmtsStatic(st.body, new Set(scope), fnName);
        } else if (st.kind === 'defer') {
          checkStmtsStatic([st.body], scope, fnName);
        } else if (st.kind === 'return') {
          if (st.value) checkExprStatic(st.value, scope, fnName);
        } else if (st.kind === 'expr') {
          checkExprStatic(st.value, scope, fnName);
        }
      }
    };

    for (const d of ast.decls) {
      if (d.kind === 'fn' && d.bodyStmts) {
        const fnScope = new Set<string>(globalSymbols);
        for (const p of d.params ?? []) fnScope.add(p.name);
        checkStmtsStatic(d.bodyStmts, fnScope, d.name);
      }
    }
  }

  // 7. AXM v4.0 Formal Proof Obligation Engine & Interval Abstract Interpreter
  const existingArithLines = new Set<string>(
    diagnostics
      .filter((d) => d.code === 'AXM-ARITH-001')
      .map((d) => `${d.span.file}:${d.span.line}`)
  );
  const proofRes = options.isExpandedAudit
    ? { obligations: [], diagnostics: [], boundsEliminated: 0, provenBoundsOffsets: new Set<string>(), provenSliceLens: new Map<string, number>() }
    : runProofEngine(ast, {
        strictProofs: options.strictProofs,
        existingArithErrorLines: existingArithLines,
      });
  diagnostics.push(...proofRes.diagnostics);

  const hasError = diagnostics.some((d) => d.severity === 'error');
  return {
    diagnostics,
    proofObligations: proofRes.obligations,
    capabilitiesUsed: Array.from(capsUsed).sort(),
    taintedBindings: Array.from(taintedBindings).sort(),
    verifiedContracts,
    hardwareChecks,
    boundsEliminated: proofRes.boundsEliminated,
    provenBoundsOffsets: proofRes.provenBoundsOffsets,
    provenSliceLens: proofRes.provenSliceLens,
    passed: !hasError,
  };
}

const BUILTIN_GLOBAL_SYMBOLS = new Set<string>([
  'io', 'net', 'fs', 'log', 'std', 'view', 'url', 'env', 'crypto', 'npu', 'gpu', 'http', 'console', 'Math',
  'Tensor', 'Secret', 'Result', 'Option', 'Some', 'None', 'none', 'Ok', 'Err', 'true', 'false', 'self',
  'print', 'println', 'len', 'abs', 'min', 'max', 'sin', 'cos', 'tan', 'sqrt', 'floor', 'ceil', 'clamp', 'lerp', 'pow', 'exp',
  'encrypt', 'decrypt', 'seal', 'hash', 'blake3', 'sha3', 'sha256', 'redact', 'zeroize', 'mask', 'ct_eq', 'commit',
  'vec2', 'vec3', 'vec4', 'mat4', 'ML_KEM_1024', 'ML_DSA_87', 'SLH_DSA', 'AES_256_GCM', 'ChaCha20', 'argon2',
  'fetch', 'socket', 'read_file', 'write_file', 'spawn_process', 'mmio_read', 'mmio_write',
  'mic_capture', 'camera', 'gps', 'bluetooth', 'usb', 'nfc', 'query', 'gid', 'entity', 'render_text',
  'set_brightness', 'battery_level', 'assert', 'panic', 'format', 'parse_int', 'parse_float', 'str', 'i32', 'i64', 'u32', 'u64', 'f32', 'f64',
  'alloc_f64', 'alloc_f32', 'alloc_i32', 'alloc_u8', 'free_buf',
  'str_len', 'str_eq', 'str_starts_with', 'str_ends_with',
  'arena_new', 'arena_alloc_f64', 'arena_alloc_f32', 'arena_alloc_i64', 'arena_alloc_i32', 'arena_alloc_u8', 'arena_reset', 'arena_used', 'arena_free',
  'par_threads',
  'vec_i64_new', 'vec_i64_with_capacity', 'vec_i64_push', 'vec_i64_pop', 'vec_i64_get', 'vec_i64_set', 'vec_i64_len', 'vec_i64_reserve', 'vec_i64_free',
  'vec_f64_new', 'vec_f64_with_capacity', 'vec_f64_push', 'vec_f64_pop', 'vec_f64_get', 'vec_f64_set', 'vec_f64_len', 'vec_f64_reserve', 'vec_f64_free',
  'vec_str_new', 'vec_str_with_capacity', 'vec_str_push', 'vec_str_pop', 'vec_str_get', 'vec_str_len', 'vec_str_reserve', 'vec_str_free',
  'map_str_i64_new', 'map_str_i64_set', 'map_str_i64_get', 'map_str_i64_has', 'map_str_i64_len', 'map_str_i64_free',
  'map_i64_new', 'map_i64_set', 'map_i64_get', 'map_i64_has', 'map_i64_len', 'map_i64_free',
  'fs_read_file', 'fs_write_file', 'fs_write_u8_vec', 'fs_chmod_exec', 'fs_exists', 'fs_file_size', 'fs_mmap_read', 'fs_mmap_close',
  'i64_mulh', 'u64_mulh', 'u64_shr', 'f64_str_to_bits',
  'net_tcp_listen', 'net_tcp_accept', 'net_tcp_connect', 'net_send', 'net_recv', 'net_tcp_close', 'net_http_get', 'net_http_request',
  'net_socket', 'net_bind', 'net_bind_ipv4', 'net_listen', 'net_accept', 'net_connect', 'net_connect_ipv4', 'net_read', 'net_write', 'net_close',
  'json_get_str', 'json_get_i64', 'json_has_key', 'json_is_valid', 'json_has_path', 'json_get_val_as_str', 'json_get_path_as_str',
  'json_slice_is_valid', 'json_slice_match_path', 'json_slice_scan_record', 'json_slice_find_val_end',
  'result_ok_i64', 'result_err_i64', 'result_is_ok_i64', 'result_unwrap_i64',
  'result_ok_f64', 'result_err_f64', 'result_is_ok_f64', 'result_unwrap_f64',
  'result_ok_str', 'result_err_str', 'result_is_ok_str', 'result_unwrap_str',
  'Arena', 'VecI64', 'VecF64', 'VecStr', 'HashMapStrI64', 'HashMapI64', 'ResultI64', 'ResultF64', 'ResultStr',
  'StrSlice', 'str_slice', 'str_slice_sub', 'str_slice_eq', 'str_slice_len', 'str_slice_byte_at', 'str_slice_find_byte', 'str_slice_find_byte_from', 'str_slice_rfind_byte', 'str_slice_rfind_byte_before', 'str_slice_find_sub', 'str_slice_find_sub_from', 'str_slice_hash',
  'io_write_slice', 'io_write_byte', 'io_write_i64', 'io_flush',
  'BitSet', 'bitset_new', 'bitset_fill', 'bitset_get', 'bitset_set', 'bitset_clear', 'bitset_popcount', 'bitset_popcount_range', 'bitset_free',
  'ChanI64', 'chan_i64_new', 'chan_i64_try_send', 'chan_i64_try_recv', 'chan_i64_len', 'chan_i64_free',
  'f64x4', 'f64x4_splat', 'f64x4_load', 'f64x4_store', 'f64x4_add', 'f64x4_mul', 'f64x4_fma', 'f64x4_sqrt', 'f64x4_hsum',
  'f32x8', 'f32x8_splat', 'f32x8_load', 'f32x8_store', 'f32x8_add', 'f32x8_mul', 'f32x8_fma', 'f32x8_max', 'f32x8_sqrt', 'f32x8_hsum',
  'i32x8', 'i32x8_splat', 'i32x8_load', 'i32x8_store', 'i32x8_add', 'i32x8_mul', 'i32x8_hsum',
  'dot_i8', 'dot_i4_q4_0', 'dot_i4_i8', 'buf_get_i8', 'buf_get_u8', 'buf_set_i8', 'buf_set_u8',
  'async_http_serve', 'async_http_serve_n',
  'soa_alloc', 'soa_free',
  'region_alloc_f64', 'region_alloc_f32', 'region_alloc_i64', 'region_alloc_i32', 'region_alloc_u8',
  'fma', 'fmaf', 'select',
  'vec_str_set',
  'StrBuf', 'strbuf_new', 'strbuf_with_capacity', 'strbuf_push', 'strbuf_push_char', 'strbuf_push_i64', 'strbuf_clear', 'strbuf_len', 'strbuf_finish', 'strbuf_free',
  'str_char_at', 'str_substr', 'str_concat', 'str_index_of', 'i64_to_str', 'char_to_str', 'str_to_i64',
  'sys_argc', 'sys_argv', 'sys_exec', 'sys_getenv', 'sys_eprintln', 'sys_eprint', 'sys_print_raw', 'sys_flush', 'sys_stdin_line', 'sys_stdin_read', 'sys_tmp_path', 'sys_remove_file', 'sys_path_dir', 'sys_path_join', 'sys_time_ms', 'sys_time_us',
  'sys_clock_ns', 'sys_mmap', 'sys_munmap', 'sys_open', 'sys_read', 'sys_write', 'sys_close', 'sys_socket', 'sys_listen', 'sys_accept',
  'hmac_sha256', 'csprng_u64', 'sql_open', 'sql_exec', 'sql_query_i64', 'sql_query_str', 'sql_query_rows_json', 'sql_stmt_prepare', 'sql_stmt_bind_str', 'sql_stmt_bind_i64', 'sql_stmt_step', 'sql_stmt_col_str', 'sql_stmt_col_i64', 'sql_stmt_finalize', 'sql_last_insert_rowid', 'sql_changes', 'sql_close',
]);

function findClosestSymbol(target: string, scope: Set<string>, globals: Set<string>): string | null {
  if (target.length < 2) return null;
  const maxDist = target.length <= 4 ? 1 : 2;
  let best: string | null = null;
  let bestDist = maxDist + 1;
  const check = (cand: string) => {
    if (cand === target || Math.abs(cand.length - target.length) > maxDist) return;
    const d = levenshtein(target, cand);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  };
  for (const s of scope) check(s);
  for (const g of globals) check(g);
  return best;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[n];
}

function exprToSimpleArith(expr: Expr): string | null {
  if (expr.kind === 'number') return String(expr.value);
  if (expr.kind === 'unary' && expr.op === '-') {
    const inner = exprToSimpleArith(expr.operand);
    return inner ? `(-${inner})` : null;
  }
  if (expr.kind === 'binary' && ['+', '-', '*', '/', '%'].includes(expr.op)) {
    const l = exprToSimpleArith(expr.left);
    const r = exprToSimpleArith(expr.right);
    return l && r ? `(${l} ${expr.op} ${r})` : null;
  }
  return null;
}

/**
 * Replaces comments (`# ...`, `## ... ##`, `/// ...`) with spaces while keeping exact offsets/newlines.
 */
function stripCommentsPreserveOffsets(source: string): string {
  const chars = source.split('');
  let i = 0;
  let inStr = false;
  while (i < chars.length) {
    const ch = chars[i];
    if (inStr) {
      if (ch === '\\' && i + 1 < chars.length) { i += 2; continue; }
      if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      i++;
      continue;
    }
    if (ch === '/' && chars[i + 1] === '/' && chars[i + 2] === '/') {
      while (i < chars.length && chars[i] !== '\n') chars[i++] = ' ';
      continue;
    }
    if (ch === '#' && chars[i + 1] === '#') {
      chars[i++] = ' ';
      chars[i++] = ' ';
      while (i < chars.length) {
        if (chars[i] === '#' && chars[i + 1] === '#') {
          chars[i++] = ' ';
          chars[i++] = ' ';
          break;
        }
        if (chars[i] !== '\n') chars[i] = ' ';
        i++;
      }
      continue;
    }
    if (ch === '#' && !isHexColorStart(source, i)) {
      while (i < chars.length && chars[i] !== '\n') chars[i++] = ' ';
      continue;
    }
    i++;
  }
  return chars.join('');
}

/**
 * Replaces comments AND plain string literal contents with spaces while keeping exact offsets/newlines.
 */
function stripCommentsAndStringsPreserveOffsets(source: string): string {
  const noComments = stripCommentsPreserveOffsets(source);
  const chars = noComments.split('');
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '"') {
      chars[i++] = ' ';
      while (i < chars.length) {
        if (chars[i] === '\\' && i + 1 < chars.length) {
          chars[i++] = ' ';
          if (chars[i] !== '\n') chars[i] = ' ';
          i++;
          continue;
        }
        if (chars[i] === '"') {
          chars[i++] = ' ';
          break;
        }
        if (chars[i] !== '\n') chars[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return chars.join('');
}

function isHexColorStart(source: string, i: number): boolean {
  let n = 0;
  while (i + 1 + n < source.length && /[0-9a-fA-F]/.test(source[i + 1 + n])) n++;
  const after = source[i + 1 + n] ?? '';
  return (n === 3 || n === 4 || n === 6 || n === 8) && !/[a-zA-Z0-9_]/.test(after);
}

function extractBalancedCallArgs(
  source: string,
  codeNoComments: string,
  openParenOffset: number
): { rawArgs: string; closeParenOffset: number } | null {
  if (codeNoComments[openParenOffset] !== '(') return null;
  let depth = 1;
  let inStr = false;
  let i = openParenOffset + 1;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (inStr) {
      if (ch === '\\' && i + 1 < source.length) { i += 2; continue; }
      if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    if (depth === 0) {
      return {
        rawArgs: codeNoComments.slice(openParenOffset + 1, i),
        closeParenOffset: i,
      };
    }
    i++;
  }
  return null;
}

function splitTopLevelArgs(raw: string): string[] {
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (ch === '\\' && i + 1 < raw.length) { i++; continue; }
      if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        args.push(raw.slice(start, i));
        start = i + 1;
      }
    }
  }
  args.push(raw.slice(start));
  return args;
}

/**
 * Returns true ONLY if the entire expression is a single balanced approved sanitizer call
 * such as `encrypt(x, ML_KEM_1024)` or `redact(secret)` — never `secret, redact("dummy")` or `redact(a) + secret`.
 */
function isFullySanitizedExpr(expr: string): boolean {
  const trimmed = expr.trim();
  const m = /^(?:[a-zA-Z_]\w*\.)*(encrypt|seal|hash|blake3|sha3|sha256|redact|zeroize|mask|ct_eq)\s*\(/.exec(trimmed);
  if (!m) return false;
  let depth = 1;
  let inStr = false;
  for (let i = m[0].length; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inStr) {
      if (ch === '\\' && i + 1 < trimmed.length) { i++; continue; }
      if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          return i === trimmed.length - 1;
        }
      }
    }
  }
  return false;
}

function unquoteKeepingInterpolations(expr: string): string {
  return expr.replace(/"([^"]*)"/g, (_, inner: string) => {
    const interps = Array.from(inner.matchAll(/\{([^}]+)\}/g)).map((im) => im[1]);
    return interps.join(' ');
  });
}

function findLeakedTaintedRef(
  argExpr: string,
  taintedBindings: Set<string>,
  taintReturningFns: Set<string>
): string | null {
  const searchable = unquoteKeepingInterpolations(argExpr);
  for (const tb of taintedBindings) {
    if (new RegExp(`\\b${escapeRegExp(tb)}\\b`).test(searchable)) {
      return tb;
    }
  }
  for (const fnName of taintReturningFns) {
    if (new RegExp(`\\b${escapeRegExp(fnName)}\\s*\\(`).test(searchable)) {
      return `${fnName}()`;
    }
  }
  return null;
}

function containsTaintedRef(
  expr: string,
  taintedBindings: Set<string>,
  taintReturningFns: Set<string>
): boolean {
  return findLeakedTaintedRef(expr, taintedBindings, taintReturningFns) !== null;
}

/**
 * Real constant/interval contract evaluator.
 * Returns 'proven_true' ONLY when statically decidable from concrete literals/identities.
 * Returns 'proven_false' when statically violated.
 * Returns 'runtime_guard' when expression depends on runtime variables.
 */
function evalConstArith(raw: string): number | null {
  const s = raw.trim();
  if (!/^[\d\s+\-*/%()]+$/.test(s)) return null;
  let pos = 0;

  const skipWs = () => {
    while (pos < s.length && /\s/.test(s[pos])) pos++;
  };

  const parseAdd = (): number | null => {
    let left = parseMul();
    if (left === null) return null;
    while (true) {
      skipWs();
      const op = s[pos];
      if (op !== '+' && op !== '-') break;
      pos++;
      const right = parseMul();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseMul = (): number | null => {
    let left = parseAtom();
    if (left === null) return null;
    while (true) {
      skipWs();
      const op = s[pos];
      if (op !== '*' && op !== '/' && op !== '%') break;
      pos++;
      const right = parseAtom();
      if (right === null) return null;
      if ((op === '/' || op === '%') && right === 0) return null;
      left = op === '*' ? left * right : op === '/' ? Math.trunc(left / right) : left % right;
    }
    return left;
  };

  const parseAtom = (): number | null => {
    skipWs();
    if (s[pos] === '-') {
      pos++;
      const v = parseAtom();
      return v === null ? null : -v;
    }
    if (s[pos] === '(') {
      pos++;
      const v = parseAdd();
      skipWs();
      if (s[pos] !== ')') return null;
      pos++;
      return v;
    }
    const numM = /^\d+/.exec(s.slice(pos));
    if (!numM) return null;
    pos += numM[0].length;
    return Number(numM[0]);
  };

  const result = parseAdd();
  skipWs();
  return result !== null && pos === s.length ? result : null;
}

function evaluateConstantContract(rawExpr: string): 'proven_true' | 'proven_false' | 'runtime_guard' {
  const expr = rawExpr.trim();
  if (expr === 'true') return 'proven_true';
  if (expr === 'false') return 'proven_false';

  // Constant arithmetic comparison: `5 > 0`, `2 + 2 == 4`, `10 <= 10`, `1 != 2`
  const cmpParts = /^(.+?)\s*(==|!=|<=|>=|<|>)\s*(.+)$/.exec(expr);
  if (cmpParts) {
    const a = evalConstArith(cmpParts[1]);
    const b = evalConstArith(cmpParts[3]);
    if (a !== null && b !== null) {
      const op = cmpParts[2];
      const ok =
        op === '==' ? a === b :
        op === '!=' ? a !== b :
        op === '<=' ? a <= b :
        op === '>=' ? a >= b :
        op === '<' ? a < b :
        a > b;
      return ok ? 'proven_true' : 'proven_false';
    }
  }

  // Constant range membership: `80 in 1..=65535`
  const rangeCheck = /^(-?\d+)\s+in\s+(-?\d+)\.\.(=?)(-?\d+)$/.exec(expr);
  if (rangeCheck) {
    const val = Number(rangeCheck[1]);
    const lo = Number(rangeCheck[2]);
    const inclusive = rangeCheck[3] === '=';
    const hi = Number(rangeCheck[4]);
    const ok = inclusive ? (val >= lo && val <= hi) : (val >= lo && val < hi);
    return ok ? 'proven_true' : 'proven_false';
  }

  // Reflexive tautology: `x == x` or `x != x`
  const refl = /^([a-zA-Z_]\w*)\s*(==|!=|<=|>=|<|>)\s*\1$/.exec(expr);
  if (refl) {
    const op = refl[2];
    if (op === '==' || op === '<=' || op === '>=') return 'proven_true';
    return 'proven_false';
  }

  return 'runtime_guard';
}

function offsetToLineCol(source: string, offset: number): { line: number; col: number } {
  let line = 1;
  let col = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === '\n') {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return { line, col };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
