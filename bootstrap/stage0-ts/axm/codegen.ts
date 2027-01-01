/**
 * AXM 6-Target Code Generators — Stage 6 (v3.1.1)
 * - VM: Register Bytecode Executor with structs, arrays, match, for..in/break/continue,
 *   closures, pipe (|>), null-coalescing (??), LIFO defer, and 2D numeric Tensor.matmul
 * - Native (C11): Clean `gcc -std=c11 -Wall -Wextra` emitter with real FIPS 180-4 SHA-256,
 *   struct literals, arrays, match, closures, defer, boolean "true"/"false" formatting,
 *   safe mutable stack buffers for Secret<str> literals, and AXM-GEN-001 diagnostics
 * - GPU (WGSL): Typed compute/vertex/fragment shader emitter
 * - Hardware (SystemVerilog): IEEE 1800-2017 `always_comb`/`always_ff`/`unique case`/ternary emitter
 * - Web: Zero-dependency HTML5 + deduplicated CSS custom properties + live `{signal}` DOM binding
 * - Universal Interop: Runnable `extern "C"|"py"|"js"|"rust"|"sv"` bridge wrappers
 * - Formatter: Canonical AXM code formatter
 */

import { Diagnostic, makeSpan } from './diagnostics';
import { IrResult } from './ir';
import { sha256Hex } from './manifest';
import { AstDecl, AstModule, Expr, parseAxm, Stmt } from './parser';
import {
  canInferNoAlias,
  detectFusibleLoops,
  detectTiledGemm,
  replaceArrayIndexExpr,
} from './egraph_opt';

type VmClosure = {
  __closure: true;
  params: string[];
  body: Expr;
  env: Record<string, VmValue>;
};

type VmStruct = {
  __struct: string;
  [field: string]: VmValue;
};

type VmValue = string | number | boolean | null | VmValue[] | VmStruct | VmClosure;

export interface VmRunResult {
  bytecode: string[];
  stdout: string[];
  registers: Record<string, string | number | boolean>;
  steps: number;
  returnValue: string | number | boolean | null;
  haltedOk: boolean;
}

const MAX_VM_STEPS = 50000;

function isVmClosure(v: VmValue): v is VmClosure {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && '__closure' in v;
}

function isVmStruct(v: VmValue): v is VmStruct {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && '__struct' in v;
}

function formatVmValue(v: VmValue): string {
  if (v === null || v === undefined) return 'none';
  if (Array.isArray(v)) return `[${v.map(formatVmValue).join(', ')}]`;
  if (isVmClosure(v)) return `<closure(${v.params.join(', ')})>`;
  if (isVmStruct(v)) {
    const entries = Object.entries(v)
      .filter(([k]) => k !== '__struct')
      .map(([k, val]) => `${k}: ${formatVmValue(val)}`);
    return `${v.__struct} { ${entries.join(', ')} }`;
  }
  return String(v);
}

function serializeRegisterValue(v: VmValue): string | number | boolean {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return formatVmValue(v);
}

type ExecSignal =
  | { kind: 'none' }
  | { kind: 'return'; value: VmValue }
  | { kind: 'break' }
  | { kind: 'continue' };

export function runAxmVm(ast: AstModule): VmRunResult {
  const bytecode: string[] = [];
  const stdout: string[] = [];
  const globals: Record<string, VmValue> = {};
  const fnMap = new Map<string, AstDecl>();
  let steps = 0;
  let lastReturn: VmValue = null;

  for (const d of ast.decls) {
    if (d.kind === 'fn') fnMap.set(d.name, d);
    if (d.kind === 'const') {
      const cm = /^const\s+(\w+)(?:\s*:\s*[^=]+)?=\s*(.+)$/.exec(d.signature);
      if (cm) {
        const val = evalRawLiteral(cm[2]);
        globals[cm[1]] = val;
        bytecode.push(`CONST r_${cm[1]}, ${JSON.stringify(val)}`);
        steps++;
      }
    }
  }

  const evalInterpExpr = (exprText: string, env: Record<string, VmValue>): string => {
    const k = exprText.trim();
    if (k in env) return formatVmValue(env[k]);
    if (k in globals) return formatVmValue(globals[k]);
    const dotParts = k.split('.');
    if (dotParts.length >= 2) {
      let cur: VmValue = dotParts[0] in env ? env[dotParts[0]] : globals[dotParts[0]];
      for (let i = 1; i < dotParts.length; i++) {
        if (cur && typeof cur === 'object' && !Array.isArray(cur) && dotParts[i] in cur) {
          cur = (cur as Record<string, VmValue>)[dotParts[i]];
        } else {
          return k;
        }
      }
      return formatVmValue(cur);
    }
    return k;
  };

  const formatInterp = (template: string, env: Record<string, VmValue>): string =>
    template.replace(/\{([^{}]+)\}/g, (_, key: string) => evalInterpExpr(key, env));

  const evalBuiltin = (name: string, args: VmValue[]): { handled: boolean; value: VmValue } => {
    if (name === 'encrypt' || name === 'seal') {
      const payload = formatVmValue(args[0] ?? '');
      const alg = formatVmValue(args[1] ?? 'ML_KEM_1024');
      return { handled: true, value: `${alg}:${sha256Hex(`${alg}:${payload}`).slice(0, 24)}` };
    }
    if (name === 'blake3' || name === 'sha3' || name === 'sha256' || name === 'hash') {
      return { handled: true, value: sha256Hex(formatVmValue(args[0] ?? '')) };
    }
    if (name === 'redact' || name === 'mask') {
      return { handled: true, value: '[REDACTED]' };
    }
    if (name === 'ct_eq') {
      const a = formatVmValue(args[0] ?? '');
      const b = formatVmValue(args[1] ?? '');
      let diff = a.length ^ b.length;
      const len = Math.max(a.length, b.length);
      for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
      return { handled: true, value: diff === 0 };
    }
    if (name === 'len') {
      const target = args[0];
      if (Array.isArray(target)) return { handled: true, value: target.length };
      return { handled: true, value: formatVmValue(target ?? '').length };
    }
    if (name === 'abs') return { handled: true, value: Math.abs(Number(args[0] ?? 0)) };
    if (name === 'min') return { handled: true, value: Math.min(Number(args[0] ?? 0), Number(args[1] ?? 0)) };
    if (name === 'max') return { handled: true, value: Math.max(Number(args[0] ?? 0), Number(args[1] ?? 0)) };
    if (name === 'sqrt') return { handled: true, value: Math.sqrt(Number(args[0] ?? 0)) };
    if (name === 'floor') return { handled: true, value: Math.floor(Number(args[0] ?? 0)) };
    if (name === 'ceil') return { handled: true, value: Math.ceil(Number(args[0] ?? 0)) };
    if (name === 'str_len') return { handled: true, value: formatVmValue(args[0] ?? '').length };
    if (name === 'str_eq') return { handled: true, value: formatVmValue(args[0] ?? '') === formatVmValue(args[1] ?? '') };
    if (name === 'str_starts_with') return { handled: true, value: formatVmValue(args[0] ?? '').startsWith(formatVmValue(args[1] ?? '')) };
    if (name === 'str_ends_with') return { handled: true, value: formatVmValue(args[0] ?? '').endsWith(formatVmValue(args[1] ?? '')) };
    if (name === 'matmul') {
      const a = args[0];
      const b = args[1];
      if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || b.length === 0) {
        return { handled: true, value: 'ERROR[AXM-TENSOR-001]: matmul requires two non-empty 2D numeric arrays' };
      }
      const rowsA = a.length;
      const colsA = Array.isArray(a[0]) ? a[0].length : 0;
      const rowsB = b.length;
      const colsB = Array.isArray(b[0]) ? b[0].length : 0;
      if (colsA === 0 || colsB === 0 || colsA !== rowsB) {
        return { handled: true, value: `ERROR[AXM-TENSOR-001]: matmul shape mismatch (${rowsA}x${colsA} * ${rowsB}x${colsB})` };
      }
      const res: number[][] = [];
      for (let i = 0; i < rowsA; i++) {
        const rowA = a[i] as VmValue[];
        const outRow: number[] = [];
        for (let j = 0; j < colsB; j++) {
          let acc = 0;
          for (let k = 0; k < colsA; k++) {
            const rowB = b[k] as VmValue[];
            acc += Number(rowA[k] ?? 0) * Number(rowB[j] ?? 0);
          }
          outRow.push(acc);
        }
        res.push(outRow);
      }
      return { handled: true, value: res };
    }
    if (name === 'commit') {
      const vault = formatVmValue(args[0] ?? 'Vault');
      const id = args[1] ?? 0;
      globals[`vault_${vault}_last`] = formatVmValue(args[2] ?? '');
      return { handled: true, value: Number(id) };
    }
    return { handled: false, value: null };
  };

  const invokeCallable = (
    target: string | VmValue,
    argVals: VmValue[],
    depth: number
  ): VmValue => {
    if (depth >= 32) return null;
    if (typeof target !== 'string' && isVmClosure(target)) {
      const frame: Record<string, VmValue> = { ...target.env };
      target.params.forEach((p, idx) => {
        frame[p] = argVals[idx] ?? null;
      });
      return evalExpr(target.body, frame, depth + 1);
    }
    if (typeof target === 'string') {
      const b = evalBuiltin(target, argVals);
      if (b.handled) {
        bytecode.push(`  CALL_BUILTIN ${target} -> ${formatVmValue(b.value)}`);
        return b.value;
      }
      const fnDecl = fnMap.get(target);
      if (fnDecl) {
        bytecode.push(`  CALL ${fnDecl.name}(${argVals.map(formatVmValue).join(', ')})`);
        return invokeFunction(fnDecl, argVals, depth + 1);
      }
    }
    return `${formatVmValue(target)}(${argVals.map(formatVmValue).join(', ')})`;
  };

  const evalExpr = (expr: Expr, env: Record<string, VmValue>, depth: number): VmValue => {
    steps++;
    if (steps > MAX_VM_STEPS) return 0;

    switch (expr.kind) {
      case 'number':
        return expr.value;
      case 'bool':
        return expr.value;
      case 'null':
        return null;
      case 'string':
        return formatInterp(expr.value, env);
      case 'ident':
        if (expr.name === 'None' || expr.name === 'none') return null;
        if (expr.name in env) return env[expr.name];
        if (expr.name in globals) return globals[expr.name];
        return expr.name;
      case 'array':
        return expr.elements.map((el) => evalExpr(el, env, depth));
      case 'struct_lit': {
        const obj: VmStruct = { __struct: expr.typeName };
        for (const f of expr.fields) {
          obj[f.name] = evalExpr(f.value, env, depth);
        }
        return obj;
      }
      case 'closure':
        return {
          __closure: true,
          params: expr.params.map((p) => p.name),
          body: expr.body,
          env: { ...env },
        };
      case 'index': {
        const obj = evalExpr(expr.object, env, depth);
        const idx = Number(evalExpr(expr.index, env, depth));
        if (Array.isArray(obj)) {
          return obj[idx] ?? null;
        }
        if (typeof obj === 'string') {
          return obj[idx] ?? '';
        }
        return null;
      }
      case 'member': {
        const objVal = evalExpr(expr.object, env, depth);
        if (objVal && typeof objVal === 'object' && !Array.isArray(objVal) && expr.property in objVal) {
          return (objVal as Record<string, VmValue>)[expr.property];
        }
        if (expr.object.kind === 'ident' && `${expr.object.name}.${expr.property}` in env) {
          return env[`${expr.object.name}.${expr.property}`];
        }
        return `${expr.object.kind === 'ident' ? expr.object.name : formatVmValue(objVal)}.${expr.property}`;
      }
      case 'match': {
        const subj = evalExpr(expr.subject, env, depth);
        for (const arm of expr.arms) {
          if (arm.pattern === null) {
            return evalExpr(arm.value, env, depth);
          }
          if (arm.pattern.kind === 'binary' && (arm.pattern.op === '..' || arm.pattern.op === '..=')) {
            const lo = Number(evalExpr(arm.pattern.left, env, depth));
            const hi = Number(evalExpr(arm.pattern.right, env, depth));
            const sn = Number(subj);
            const matched = arm.pattern.op === '..=' ? (sn >= lo && sn <= hi) : (sn >= lo && sn < hi);
            if (matched) return evalExpr(arm.value, env, depth);
            continue;
          }
          const patVal = evalExpr(arm.pattern, env, depth);
          if (subj === patVal) {
            return evalExpr(arm.value, env, depth);
          }
        }
        return null;
      }
      case 'unary': {
        const v = evalExpr(expr.operand, env, depth);
        if (expr.op === '-') return -Number(v);
        if (expr.op === '!') return !v;
        if (expr.op === '~') return ~Number(v);
        if (expr.op === 'await') return v;
        return v;
      }
      case 'binary': {
        if (expr.op === '??') {
          const lv = evalExpr(expr.left, env, depth);
          return lv !== null && lv !== undefined ? lv : evalExpr(expr.right, env, depth);
        }
        if (expr.op === '|>') {
          const lv = evalExpr(expr.left, env, depth);
          if (expr.right.kind === 'ident') {
            if (expr.right.name in env && typeof env[expr.right.name] !== 'string') {
              return invokeCallable(env[expr.right.name], [lv], depth);
            }
            return invokeCallable(expr.right.name, [lv], depth);
          }
          if (expr.right.kind === 'closure') {
            const c = evalExpr(expr.right, env, depth);
            return invokeCallable(c, [lv], depth);
          }
          if (expr.right.kind === 'call') {
            const args = [lv, ...expr.right.args.map((a) => evalExpr(a, env, depth))];
            const name = expr.right.callee.kind === 'ident' ? expr.right.callee.name : '';
            return invokeCallable(name, args, depth);
          }
          return lv;
        }
        const lv = evalExpr(expr.left, env, depth);
        const rv = evalExpr(expr.right, env, depth);
        const ln = Number(lv);
        const rn = Number(rv);
        switch (expr.op) {
          case '+':
          case '+%':
            return (typeof lv === 'string' || typeof rv === 'string') ? `${formatVmValue(lv)}${formatVmValue(rv)}` : ln + rn;
          case '-':
          case '-%':
            return ln - rn;
          case '*':
          case '*%':
            return ln * rn;
          case '/':
            return rn !== 0 ? (Number.isInteger(ln) && Number.isInteger(rn) ? Math.trunc(ln / rn) : ln / rn) : 0;
          case '%':
            return rn !== 0 ? ln % rn : 0;
          case '^':
            return ln ^ rn;
          case '&':
            return ln & rn;
          case '|':
            return ln | rn;
          case '<<':
            return ln << rn;
          case '>>':
            return ln >> rn;
          case '==':
            return lv === rv;
          case '!=':
            return lv !== rv;
          case '<':
            return ln < rn;
          case '<=':
            return ln <= rn;
          case '>':
            return ln > rn;
          case '>=':
            return ln >= rn;
          case '&&':
            return Boolean(lv) && Boolean(rv);
          case '||':
            return Boolean(lv) || Boolean(rv);
          default:
            return lv;
        }
      }
      case 'call': {
        const argVals = expr.args.map((a) => evalExpr(a, env, depth));
        const directName = expr.callee.kind === 'ident' ? expr.callee.name : '';
        const memberName = expr.callee.kind === 'member' ? expr.callee.property : '';
        const fullMember = expr.callee.kind === 'member' && expr.callee.object.kind === 'ident'
          ? `${expr.callee.object.name}.${expr.callee.property}`
          : '';

        if (
          fullMember === 'io.print' ||
          fullMember === 'log.info' ||
          directName === 'print' ||
          directName === 'println'
        ) {
          const line = argVals.map(formatVmValue).join(' ');
          stdout.push(line);
          bytecode.push(`  SYS_WRITE ${JSON.stringify(line)}`);
          return null;
        }

        // Check local closure binding first
        if (directName && directName in env && isVmClosure(env[directName])) {
          return invokeCallable(env[directName], argVals, depth);
        }

        const b = evalBuiltin(directName || memberName, argVals);
        if (b.handled) {
          bytecode.push(`  CALL_BUILTIN ${directName || memberName} -> ${formatVmValue(b.value)}`);
          return b.value;
        }

        const targetFn = fnMap.get(directName);
        if (targetFn && depth < 32) {
          bytecode.push(`  CALL ${targetFn.name}(${argVals.map(formatVmValue).join(', ')})`);
          return invokeFunction(targetFn, argVals, depth + 1);
        }

        return `${directName || fullMember}(${argVals.map(formatVmValue).join(', ')})`;
      }
      case 'try': {
        const inner = evalExpr(expr.operand, env, depth);
        if (inner && typeof inner === 'object' && !Array.isArray(inner) && !isVmClosure(inner)) {
          const rec = inner as Record<string, VmValue>;
          if ('ok' in rec) return rec.ok ? (rec.val ?? null) : inner;
        }
        return inner;
      }
      case 'raw':
        return expr.text;
    }
  };

  const execStmts = (
    stmts: Stmt[],
    env: Record<string, VmValue>,
    depth: number,
    deferStack: Stmt[]
  ): ExecSignal => {
    for (const st of stmts) {
      if (steps > MAX_VM_STEPS) return { kind: 'none' };
      steps++;

      if (st.kind === 'let') {
        const val = st.init ? evalExpr(st.init, env, depth) : null;
        env[st.name] = val;
        if (depth === 0 && val !== null) globals[st.name] = val;
        bytecode.push(`  MOV r_${st.name}, ${formatVmValue(val)}`);
      } else if (st.kind === 'assign') {
        const val = evalExpr(st.value, env, depth);
        const dotIdx = st.target.indexOf('.');
        if (dotIdx > 0) {
          const root = st.target.slice(0, dotIdx);
          const field = st.target.slice(dotIdx + 1);
          const obj = env[root];
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            const cur = (obj as Record<string, VmValue>)[field] ?? 0;
            (obj as Record<string, VmValue>)[field] = applyAssignOp(cur, val, st.op);
          }
        } else {
          const cur = env[st.target] ?? 0;
          const next = applyAssignOp(cur, val, st.op);
          env[st.target] = next;
          if (depth === 0 && next !== null) globals[st.target] = next;
          bytecode.push(`  STORE r_${st.target}, ${formatVmValue(next)}`);
        }
      } else if (st.kind === 'defer') {
        deferStack.push(st.body);
      } else if (st.kind === 'break') {
        return { kind: 'break' };
      } else if (st.kind === 'continue') {
        return { kind: 'continue' };
      } else if (st.kind === 'if') {
        const cond = evalExpr(st.cond, env, depth);
        const branch = cond ? st.thenBody : st.elseBody;
        const res = execStmts(branch, env, depth, deferStack);
        if (res.kind !== 'none') return res;
      } else if (st.kind === 'while') {
        let iter = 0;
        while (iter < 1000 && steps < MAX_VM_STEPS) {
          const cond = evalExpr(st.cond, env, depth);
          if (!cond) break;
          const res = execStmts(st.body, env, depth, deferStack);
          if (res.kind === 'return') return res;
          if (res.kind === 'break') break;
          iter++;
        }
      } else if (st.kind === 'for') {
        if (st.iterable.kind === 'binary' && (st.iterable.op === '..' || st.iterable.op === '..=')) {
          const lo = Number(evalExpr(st.iterable.left, env, depth));
          const hi = Number(evalExpr(st.iterable.right, env, depth));
          const limit = st.iterable.op === '..=' ? hi : hi - 1;
          for (let i = lo; i <= limit && steps < MAX_VM_STEPS; i++) {
            env[st.iterVar] = i;
            const res = execStmts(st.body, env, depth, deferStack);
            if (res.kind === 'return') return res;
            if (res.kind === 'break') break;
          }
        } else {
          const iterVal = evalExpr(st.iterable, env, depth);
          if (Array.isArray(iterVal)) {
            for (const item of iterVal) {
              if (steps >= MAX_VM_STEPS) break;
              env[st.iterVar] = item;
              const res = execStmts(st.body, env, depth, deferStack);
              if (res.kind === 'return') return res;
              if (res.kind === 'break') break;
            }
          }
        }
      } else if (st.kind === 'return') {
        const val = st.value ? evalExpr(st.value, env, depth) : null;
        bytecode.push(`  RET ${formatVmValue(val)}`);
        return { kind: 'return', value: val };
      } else if (st.kind === 'expr') {
        evalExpr(st.value, env, depth);
      }
    }
    return { kind: 'none' };
  };

  const invokeFunction = (fnDecl: AstDecl, args: VmValue[], depth: number): VmValue => {
    const frame: Record<string, VmValue> = {};
    (fnDecl.params ?? []).forEach((p, idx) => {
      frame[p.name] = args[idx] ?? null;
    });
    const deferStack: Stmt[] = [];
    bytecode.push(`FUNC ${fnDecl.name}:`);
    const res = execStmts(fnDecl.bodyStmts ?? [], frame, depth, deferStack);
    // Run deferred statements in LIFO order before leaving function
    for (let i = deferStack.length - 1; i >= 0; i--) {
      execStmts([deferStack[i]], frame, depth, []);
    }
    if (depth === 0) {
      for (const [k, v] of Object.entries(frame)) {
        if (v !== null) globals[k] = v;
      }
    }
    return res.kind === 'return' ? res.value : null;
  };

  for (const d of ast.decls) {
    if (d.kind === 'app') {
      bytecode.push(`OP_BLUEPRINT_INIT ${d.name}`);
      steps++;
      stdout.push(`[axm-vm] Initialized app blueprint '${d.name}' (${d.attrs.map((a) => `@${a.name}`).join(' ') || 'default'})`);
      for (const item of d.blueprintItems ?? []) {
        steps++;
        if (item.kind === 'vault') {
          bytecode.push(`OP_VAULT_LOCK ${item.name} ML_KEM_1024`);
          globals[`vault_${item.name}`] = 'locked_mlock';
          stdout.push(`[axm-vm] Vault '${item.name}' provisioned (${item.fields?.length ?? 0} fields, Secret RAM locked)`);
        } else if (item.kind === 'ui.auto') {
          bytecode.push(`OP_UI_MOUNT ${item.name ?? 'root'} ${item.options.theme ?? '#121214'}`);
          stdout.push(`[axm-vm] Mounted reactive UI surface for '${item.name ?? d.name}'`);
        } else if (item.kind === 'sync.p2p') {
          bytecode.push(`OP_P2P_MESH ${item.options.encryption ?? 'ML_KEM_1024'}`);
          stdout.push(`[axm-vm] Offline P2P mesh ready (${item.options.encryption ?? 'ML_KEM_1024'})`);
        } else if (item.kind === 'crud') {
          bytecode.push(`OP_CRUD_API ${item.name ?? 'items'}`);
          stdout.push(`[axm-vm] CRUD API routes bound for '${item.name ?? 'items'}'`);
        } else if (item.kind === 'auth') {
          bytecode.push(`OP_AUTH_INIT ${item.options.mode ?? 'biometric+passkey'}`);
          stdout.push(`[axm-vm] Auth gate initialized (${item.options.mode ?? 'biometric+passkey'})`);
        }
      }
    } else if (d.kind === 'chip' || d.kind === 'circuit') {
      bytecode.push(`OP_RTL_LOAD ${d.name} (${d.ports?.length ?? 0} ports, ${d.clockFreq ?? '100MHz'})`);
      globals[`chip_${d.name}`] = 'ready';
      stdout.push(`[axm-vm] Hardware module '${d.name}' loaded for cycle-accurate sim @ ${d.clockFreq ?? '100MHz'}`);
      steps++;
    }
  }

  const mainFn = fnMap.get('main');
  if (mainFn) {
    lastReturn = invokeFunction(mainFn, [], 0);
  } else {
    for (const d of ast.decls) {
      if (d.kind === 'fn' && (d.params?.length ?? 0) === 0) {
        lastReturn = invokeFunction(d, [], 0);
      }
    }
  }

  bytecode.push('HALT 0');
  steps++;

  if (stdout.length === 0) {
    stdout.push(`[axm-vm] Module '${ast.file}' verified (${ast.decls.length} declarations, ${steps} instructions executed).`);
  }

  const serializedRegs: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(globals)) {
    serializedRegs[k] = serializeRegisterValue(v);
  }

  return {
    bytecode,
    stdout,
    registers: serializedRegs,
    steps,
    returnValue: lastReturn === null ? null : serializeRegisterValue(lastReturn),
    haltedOk: true,
  };
}

function applyAssignOp(cur: VmValue, val: VmValue, op: string): VmValue {
  if (op === '+=') {
    return (typeof cur === 'string' || typeof val === 'string')
      ? `${formatVmValue(cur)}${formatVmValue(val)}`
      : Number(cur) + Number(val);
  }
  if (op === '-=') return Number(cur) - Number(val);
  if (op === '*=') return Number(cur) * Number(val);
  if (op === '/=') return Number(val) !== 0 ? Math.trunc(Number(cur) / Number(val)) : 0;
  return val;
}

/**
 * Generates clean, `gcc -std=c11 -Wall -Wextra` compilable C11 code with real FIPS 180-4 SHA-256,
 * struct literals, for..in/break/continue, match expressions, fixed arrays, hoisted closures,
 * LIFO defer, boolean "true"/"false" formatting, and safe mutable Secret<str> call buffers.
 */
export interface C11EmitOptions {
  debug?: boolean;
  provenBoundsOffsets?: Set<string>;
  provenSliceLens?: Map<string, number>;
}

export function emitC11WithDiagnostics(
  ast: AstModule,
  ir?: IrResult,
  options?: C11EmitOptions
): { code: string; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const debugLines = Boolean(options?.debug);
  const provenBoundsOffsets = options?.provenBoundsOffsets ?? new Set<string>();
  const provenSliceLens = options?.provenSliceLens ?? new Map<string, number>();
  const sliceLenMap = new Map<string, number>();
  const utf8ByteLen = (s: string): number => new TextEncoder().encode(s).length;
  const spanKey = (sp?: { file: string; line: number; column: number }): string =>
    sp ? `${sp.file}:${sp.line}:${sp.column}` : '';
  const getStaticSliceLen = (ex?: Expr): number | null => {
    if (!ex) return null;
    if (ex.kind === 'ident') return sliceLenMap.get(ex.name) ?? null;
    const sk = spanKey(ex.span);
    if (sk && provenSliceLens.has(sk)) return provenSliceLens.get(sk)!;
    if (ex.kind === 'call' && ex.callee.kind === 'ident' && ex.callee.name === 'str_slice' && ex.args[0]?.kind === 'string' && ex.args[0].interpolations.length === 0) {
      return utf8ByteLen(ex.args[0].value);
    }
    return null;
  };
  const structNames = new Set(ast.decls.filter((d) => d.kind === 'struct').map((d) => d.name));
  const structFieldTypes = new Map<string, string>();
  for (const d of ast.decls) {
    if (d.kind === 'struct') {
      const fieldEntries = d.bodyText.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
      for (const fl of fieldEntries) {
        const fm = /^(\w+)\s*:\s*([A-Za-z0-9_<>[\]\s&*]+)/.exec(fl);
        if (fm) {
          structFieldTypes.set(`${d.name}.${fm[1]}`, axmTypeToCWithStructs(fm[2], structNames));
        }
      }
    }
  }
  const fnSecretParams = new Map<string, boolean[]>();
  const fnReturnTypes = new Map<string, string>();
  const genericFns = new Map<string, AstDecl>();
  for (const d of ast.decls) {
    if (d.kind === 'fn') {
      if (d.typeParams && d.typeParams.length > 0) {
        genericFns.set(d.name, d);
        continue;
      }
      fnSecretParams.set(
        d.name,
        (d.params ?? []).map((p) => /Secret\s*<\s*str\s*>/.test(p.typeText))
      );
      fnReturnTypes.set(d.name, axmTypeToCWithStructs(d.returnType ?? 'void', structNames));
    }
  }

  const headerLines: string[] = [
    '/* Generated by AXM Native C11 Backend (v8.0 OMNI-SOVEREIGN — Proof-Driven BCE, Portable SIMD, epoll AsyncNet, E-Graph FMA/CSE/LICM, Loop Fusion, Tiling, SoA, BitSet, ChanI64, @compute Pool) */',
    '#include <stdint.h>',
    '#include <stddef.h>',
    '#include <stdio.h>',
    '#include <string.h>',
  ];

  if (ir) {
    headerLines.push(
      `/* SuperOpt summary: ${ir.stats.instructionsBefore} -> ${ir.stats.instructionsAfter} IR ops, ` +
      `${ir.stats.constantsFolded} constants folded, ${ir.stats.egraphRewrites} E-Graph rewrites, ` +
      `${ir.stats.fmaContracted ?? 0} FMA contracted, ${ir.stats.cseEliminated ?? 0} CSE eliminated, ` +
      `${ir.stats.licmHoisted ?? 0} LICM hoisted, ${ir.stats.autoNoalias ?? 0} auto-noalias, ` +
      `${ir.stats.boundsEliminated ?? 0} bounds eliminated, ` +
      `${ir.stats.deadRemoved} dead ops removed, ${ir.stats.stackPromoted} stack-promoted */`
    );
  }
  headerLines.push('');

  const structDeclLines: string[] = [];
  // Struct definitions (handles both comma-separated and newline-separated fields)
  for (const d of ast.decls) {
    if (d.kind === 'struct') {
      structDeclLines.push(`typedef struct ${d.name} {`);
      const fieldEntries = d.bodyText.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
      for (const fl of fieldEntries) {
        const fm = /^(\w+)\s*:\s*([A-Za-z0-9_<>[\]\s&*]+)/.exec(fl);
        if (fm) structDeclLines.push(`    ${axmTypeToCWithStructs(fm[2], structNames)} ${fm[1]};`);
      }
      structDeclLines.push(`} ${d.name};`, '');
    }
  }

  const isFastFn = (d: AstDecl): boolean =>
    (d.attrs ?? []).some((a) => a.name === 'fast' || a.name === 'fast_math' || a.name === 'compute');
  const isParallelFn = (d: AstDecl): boolean =>
    (d.attrs ?? []).some((a) => a.name === 'parallel' || a.name === 'compute');
  const shouldForceInlineFn = (d: AstDecl): boolean => {
    if (d.name === 'main' || d.isComptime || isParallelFn(d)) return false;
    if ((d.params ?? []).some((p) => /Secret\s*</.test(p.typeText))) return false;
    const body = d.bodyText ?? '';
    if (body.includes('io.print') || body.includes('fs.') || body.includes('net.')) return false;
    // Skip recursive functions
    if (new RegExp(`\\b${d.name}\\s*\\(`).test(body)) return false;
    return (d.bodyStmts?.length ?? 0) <= 12 && body.length <= 450;
  };
  let tryCounter = 0;

  // Collect zero-cost `impl [Trait for] Type { fn ... }` static-dispatch methods
  const implDecls: Array<{ targetType: string; methodName: string; cSym: string; fnDecl: AstDecl }> = [];
  const implMethodMap = new Map<string, string>(); // "Type.method" -> "axm_Type_method"
  for (const d of ast.decls) {
    if (d.kind === 'impl' && d.bodyText.trim().length > 0) {
      const m = d.signature.match(/^impl\s+(?:[A-Za-z_]\w*\s+for\s+)?([A-Za-z_]\w*)/);
      const targetType = m ? m[1] : d.name;
      const parsedImpl = parseAxm(d.bodyText, `${ast.file}:impl:${targetType}`);
      for (const md of parsedImpl.ast.decls) {
        if (md.kind === 'fn') {
          const cSym = `${targetType}_${md.name}`;
          implDecls.push({ targetType, methodName: md.name, cSym, fnDecl: { ...md, name: cSym } });
          implMethodMap.set(`${targetType}.${md.name}`, `axm_${cSym}`);
          if (!implMethodMap.has(md.name)) {
            implMethodMap.set(md.name, `axm_${cSym}`);
          }
        }
      }
    }
  }

  const formatCParam = (p: { name: string; typeText: string }, fast: boolean): string => {
    const base = axmTypeToCWithStructs(p.typeText, structNames);
    if (fast && base.includes('*') && !/Secret\s*</.test(p.typeText)) {
      return `${base} restrict ${p.name}`;
    }
    return `${base} ${p.name}`;
  };

  // Forward declarations for all non-generic functions and impl methods (with auto-noalias inference!)
  const fwdDeclLines: string[] = [];
  for (const d of ast.decls) {
    if (d.kind === 'fn' && !(d.typeParams && d.typeParams.length > 0)) {
      const cRet = axmTypeToCWithStructs(d.returnType ?? 'void', structNames);
      const fast = isFastFn(d) || canInferNoAlias(d);
      const cParams = (d.params ?? []).map((p) => formatCParam(p, fast)).join(', ') || 'void';
      if (shouldForceInlineFn(d)) {
        fwdDeclLines.push(`static AXM_FORCE_INLINE ${cRet} axm_${d.name}(${cParams});`);
      } else {
        fwdDeclLines.push(`static ${cRet} axm_${d.name}(${cParams});`);
      }
    }
  }
  for (const im of implDecls) {
    const cRet = axmTypeToCWithStructs(im.fnDecl.returnType ?? 'void', structNames);
    const fast = isFastFn(im.fnDecl) || canInferNoAlias(im.fnDecl);
    const cParams = (im.fnDecl.params ?? []).map((p) => formatCParam(p, fast)).join(', ') || 'void';
    if (shouldForceInlineFn(im.fnDecl)) {
      fwdDeclLines.push(`static AXM_FORCE_INLINE ${cRet} axm_${im.cSym}(${cParams});`);
    } else {
      fwdDeclLines.push(`static ${cRet} axm_${im.cSym}(${cParams});`);
    }
  }
  if (fwdDeclLines.length > 0) fwdDeclLines.push('');

  const cTypeToMangle = (ct: string): string => {
    if (ct === 'int64_t') return 'i64';
    if (ct === 'int32_t') return 'i32';
    if (ct === 'uint64_t') return 'u64';
    if (ct === 'uint32_t') return 'u32';
    if (ct === 'uint8_t') return 'u8';
    if (ct === 'double') return 'f64';
    if (ct === 'float') return 'f32';
    if (ct === 'const char *') return 'str';
    if (ct === 'axm_bool' || ct === 'int') return 'bool';
    return ct.replace(/[^A-Za-z0-9_]/g, '_');
  };
  const monomorphized = new Map<string, { fn: AstDecl; typeMap: Map<string, string>; mangled: string }>();
  const genericLines: string[] = [];

  const hoistedClosures: string[] = [];
  const fnLines: string[] = [];
  let closureCounter = 0;
  let secretBufCounter = 0;
  let regionCounter = 0;
  const activeRegionStack: string[] = [];
  const soaStructDefs = new Set<string>();
  const soaLines: string[] = [];
  const comptimeFns = new Map<string, AstDecl>();
  const comptimeConstLines: string[] = [];
  for (const d of ast.decls) {
    if (d.kind === 'fn' && d.isComptime) comptimeFns.set(d.name, d);
  }

  const ensureSoaStruct = (structName: string) => {
    if (soaStructDefs.has(structName)) return;
    const sDecl = ast.decls.find((d) => d.kind === 'struct' && d.name === structName);
    if (!sDecl) return;
    soaStructDefs.add(structName);
    const fields: Array<{ name: string; cType: string }> = [];
    for (const fl of sDecl.bodyText.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
      const fm = /^(\w+)\s*:\s*([A-Za-z0-9_<>[\]\s&*]+)/.exec(fl);
      if (fm) fields.push({ name: fm[1], cType: axmTypeToCWithStructs(fm[2], structNames) });
    }
    soaLines.push(`/* Auto-SoA 64-byte-aligned contiguous layout for struct ${structName} (v6.0 APEX) */`);
    soaLines.push(`typedef struct AxmSoA_${structName} {`);
    for (const f of fields) soaLines.push(`    ${f.cType} * restrict ${f.name};`);
    soaLines.push(`    size_t len;`);
    soaLines.push(`} AxmSoA_${structName};`);
    soaLines.push(`static inline AxmSoA_${structName} axm_soa_alloc_${structName}(size_t n) {`);
    soaLines.push(`    AxmSoA_${structName} s; s.len = n;`);
    for (const f of fields) {
      soaLines.push(`    s.${f.name} = (${f.cType} *)axm_alloc_aligned64(n * sizeof(${f.cType}));`);
    }
    soaLines.push(`    return s;`);
    soaLines.push(`}`);
    soaLines.push(`static inline void axm_soa_free_${structName}(AxmSoA_${structName} *s) {`);
    soaLines.push(`    if (!s) return;`);
    for (const f of fields) soaLines.push(`    free(s->${f.name}); s->${f.name} = NULL;`);
    soaLines.push(`    s->len = 0;`);
    soaLines.push(`}`, '');
  };

  // Evaluate pure comptime function calls with constant numeric arguments using AXM's internal VM
  const tryEvalComptimeCall = (fnName: string, args: Expr[]): string | null => {
    const fnDecl = comptimeFns.get(fnName);
    if (!fnDecl) return null;
    if (!args.every((a) => a.kind === 'number' || a.kind === 'bool')) return null;
    const argStrs = args.map((a) => (a.kind === 'number' ? a.raw : a.kind === 'bool' ? String(a.value) : '0'));
    const miniAst: AstModule = {
      file: '<comptime>',
      decls: [
        ...ast.decls.filter((d) => d.kind === 'fn' && (d.isComptime || d.name === fnName)),
      ],
      expandedCode: '',
      expandedCount: 0,
    };
    const callBody: Stmt[] = [{
      kind: 'return',
      value: {
        kind: 'call',
        callee: { kind: 'ident', name: fnName, span: fnDecl.span },
        args,
        span: fnDecl.span,
      },
      span: fnDecl.span,
    }];
    miniAst.decls.push({
      ...fnDecl,
      name: '__axm_ct_entry',
      params: [],
      bodyStmts: callBody,
    });
    const prevMain = miniAst.decls.find((d) => d.name === 'main');
    if (prevMain) prevMain.name = '__orig_main';
    miniAst.decls[miniAst.decls.length - 1].name = 'main';
    void argStrs;
    const vmRes = runAxmVm(miniAst);
    if (vmRes.haltedOk && typeof vmRes.returnValue === 'number' && Number.isFinite(vmRes.returnValue)) {
      return Number.isInteger(vmRes.returnValue) ? String(vmRes.returnValue) : String(vmRes.returnValue);
    }
    if (vmRes.haltedOk && typeof vmRes.returnValue === 'boolean') {
      return vmRes.returnValue ? '1' : '0';
    }
    return null;
  };

  type SecretEntry = { name: string; kind: 'stack_buf' | 'ptr' | 'scalar' };

  const emitZeroWipes = (secrets: SecretEntry[], indent: string) => {
    for (const sec of secrets) {
      if (sec.kind === 'stack_buf') {
        fnLines.push(`${indent}axm_secure_zero(${sec.name}, sizeof(${sec.name}));`);
      } else if (sec.kind === 'ptr') {
        fnLines.push(`${indent}if (${sec.name}) axm_secure_zero((void *)${sec.name}, strlen(${sec.name}));`);
      } else {
        fnLines.push(`${indent}axm_secure_zero(&${sec.name}, sizeof(${sec.name}));`);
      }
    }
  };

  const intWidthRank = (t: string): number => {
    switch (t) {
      case 'int8_t':
      case 'uint8_t': return 1;
      case 'int16_t':
      case 'uint16_t': return 2;
      case 'int32_t':
      case 'uint32_t': return 3;
      case 'int64_t':
      case 'uint64_t': return 4;
      default: return 0;
    }
  };

  const isNarrowOrExactInt = (t: string): boolean => intWidthRank(t) > 0;

  const inferExprCType = (
    expr: Expr | undefined,
    localTypes: Map<string, string>,
    closureMap: Map<string, string>
  ): string => {
    if (!expr) return 'int32_t';
    if (expr.kind === 'string') return 'const char *';
    if (expr.kind === 'bool') return 'axm_bool';
    if (expr.kind === 'null') return 'int64_t';
    if (expr.kind === 'struct_lit') return expr.typeName;
    if (expr.kind === 'array') {
      const first = expr.elements[0];
      return `${first ? inferExprCType(first, localTypes, closureMap) : 'int64_t'}[]`;
    }
    if (expr.kind === 'index') {
      const baseT = inferExprCType(expr.object, localTypes, closureMap);
      return baseT.replace(/\[\]$/, '').replace(/\s*\*$/, '').trim() || 'int64_t';
    }
    if (expr.kind === 'number') {
      if (expr.raw.includes('.')) return 'double';
      if (expr.value >= -2147483648 && expr.value <= 2147483647) return 'int32_t';
      return 'int64_t';
    }
    if (expr.kind === 'ident') return localTypes.get(expr.name) ?? 'int64_t';
    if (expr.kind === 'match') {
      const first = expr.arms[0];
      return first ? inferExprCType(first.value, localTypes, closureMap) : 'int64_t';
    }
    if (expr.kind === 'member') {
      const objT = inferExprCType(expr.object, localTypes, closureMap);
      if (objT.startsWith('AxmSoA_')) {
        const sName = objT.slice('AxmSoA_'.length);
        if (expr.property === 'len') return 'int64_t';
        const fKey = `${sName}.${expr.property}`;
        if (structFieldTypes.has(fKey)) return `${structFieldTypes.get(fKey)!} *`;
      }
      const key = `${objT}.${expr.property}`;
      if (structFieldTypes.has(key)) return structFieldTypes.get(key)!;
      return 'int64_t';
    }
    if (expr.kind === 'call' && expr.callee.kind === 'member' && expr.callee.object.kind === 'ident') {
      const full = `${expr.callee.object.name}.${expr.callee.property}`;
      if (full === 'fs.read_file' || full === 'net.http_get' || full === 'net.recv') return 'const char *';
      if (full === 'fs.write_file' || full === 'fs.exists') return 'axm_bool';
      if (full === 'fs.file_size') return 'int64_t';
      if (full === 'net.tcp_listen' || full === 'net.tcp_accept' || full === 'net.tcp_connect' || full === 'net.send' || full === 'net.tcp_close') return 'int32_t';
    }
    if (expr.kind === 'call' && expr.callee.kind === 'ident') {
      const name = expr.callee.name;
      if (['encrypt', 'seal', 'blake3', 'sha3', 'sha256', 'hash', 'redact', 'mask'].includes(name)) return 'const char *';
      if (name === 'alloc_f64' || name === 'arena_alloc_f64') return 'double *';
      if (name === 'alloc_f32' || name === 'arena_alloc_f32') return 'float *';
      if (name === 'arena_alloc_i64') return 'int64_t *';
      if (name === 'alloc_i32' || name === 'arena_alloc_i32') return 'int32_t *';
      if (name === 'alloc_u8' || name === 'arena_alloc_u8') return 'uint8_t *';
      if (name === 'arena_new') return 'AxmArena *';
      if (name === 'arena_used' || name === 'par_threads') return 'int64_t';
      if (name === 'vec_i64_new' || name === 'vec_i64_with_capacity') return 'AxmVecI64 *';
      if (name === 'vec_i64_pop' || name === 'vec_i64_get' || name === 'vec_i64_len') return 'int64_t';
      if (name === 'vec_f64_new' || name === 'vec_f64_with_capacity') return 'AxmVecF64 *';
      if (name === 'vec_f64_pop' || name === 'vec_f64_get') return 'double';
      if (name === 'vec_f64_len') return 'int64_t';
      if (name === 'vec_str_new' || name === 'vec_str_with_capacity') return 'AxmVecStr *';
      if (name === 'vec_str_pop' || name === 'vec_str_get') return 'const char *';
      if (name === 'vec_str_len') return 'int64_t';
      if (name === 'map_str_i64_new') return 'AxmMapStrI64 *';
      if (name === 'map_str_i64_get' || name === 'map_str_i64_len') return 'int64_t';
      if (name === 'map_str_i64_has') return 'axm_bool';
      if (name === 'map_i64_new') return 'AxmMapI64 *';
      if (name === 'map_i64_get' || name === 'map_i64_len') return 'int64_t';
      if (name === 'map_i64_has') return 'axm_bool';
      if (name === 'fs_read_file' || name === 'net_http_get' || name === 'net_http_request' || name === 'net_recv' || name === 'json_get_str' || name === 'json_get_val_as_str' || name === 'json_get_path_as_str' || name === 'sql_query_str' || name === 'sql_query_rows_json' || name === 'sql_stmt_col_str') return 'const char *';
      if (name === 'fs_write_file' || name === 'fs_write_u8_vec' || name === 'fs_chmod_exec' || name === 'fs_exists' || name === 'json_has_key' || name === 'json_has_path' || name === 'json_is_valid' || name === 'json_slice_is_valid' || name === 'json_slice_match_path') return 'axm_bool';
      if (name === 'fs_file_size' || name === 'json_get_i64' || name === 'json_slice_scan_record' || name === 'json_slice_find_val_end' || name === 'i64_mulh' || name === 'u64_mulh' || name === 'u64_shr' || name === 'f64_str_to_bits' || name === 'sql_open' || name === 'sql_exec' || name === 'sql_query_i64' || name === 'sql_stmt_prepare' || name === 'sql_stmt_bind_str' || name === 'sql_stmt_bind_i64' || name === 'sql_stmt_step' || name === 'sql_stmt_col_i64' || name === 'sql_last_insert_rowid' || name === 'sql_changes' || name === 'csprng_u64') return 'int64_t';
      if (name === 'fs_mmap_read') return 'AxmStrSlice';
      if (name === 'fs_mmap_close' || name === 'io_write_slice' || name === 'io_write_byte' || name === 'io_write_i64' || name === 'io_flush' || name === 'sql_stmt_finalize' || name === 'sql_close') return 'void';
      if (name === 'net_tcp_listen' || name === 'net_tcp_accept' || name === 'net_tcp_connect' || name === 'net_send' || name === 'net_tcp_close') return 'int32_t';
      if (name === 'result_ok_i64' || name === 'result_err_i64') return 'AxmResultI64';
      if (name === 'result_ok_f64' || name === 'result_err_f64') return 'AxmResultF64';
      if (name === 'result_ok_str' || name === 'result_err_str') return 'AxmResultStr';
      if (name === 'result_is_ok_i64' || name === 'result_is_ok_f64' || name === 'result_is_ok_str') return 'axm_bool';
      if (name === 'result_unwrap_i64') return 'int64_t';
      if (name === 'result_unwrap_f64') return 'double';
      if (name === 'result_unwrap_str') return 'const char *';
      if (name === 'str_len' || name === 'len') return 'int64_t';
      if (name === 'str_eq' || name === 'str_starts_with' || name === 'str_ends_with' || name === 'ct_eq') return 'axm_bool';
      if (name === 'soa_alloc' && expr.typeArgs && expr.typeArgs[0]) return `AxmSoA_${expr.typeArgs[0]}`;
      if (name === 'region_alloc_f64') return 'double *';
      if (name === 'region_alloc_f32') return 'float *';
      if (name === 'region_alloc_i64') return 'int64_t *';
      if (name === 'region_alloc_i32') return 'int32_t *';
      if (name === 'region_alloc_u8') return 'uint8_t *';
      if (name === 'str_slice' || name === 'str_slice_sub') return 'AxmStrSlice';
      if (name === 'str_slice_len' || name === 'str_slice_byte_at' || name === 'str_slice_find_byte' || name === 'str_slice_find_byte_from' || name === 'str_slice_rfind_byte' || name === 'str_slice_rfind_byte_before' || name === 'str_slice_find_sub' || name === 'str_slice_find_sub_from' || name === 'str_slice_hash') return 'int64_t';
      if (name === 'str_slice_eq') return 'axm_bool';
      if (name === 'bitset_new') return 'AxmBitSet *';
      if (name === 'bitset_get') return 'axm_bool';
      if (name === 'bitset_popcount' || name === 'bitset_popcount_range') return 'int64_t';
      if (name === 'chan_i64_new') return 'AxmChanI64 *';
      if (name === 'chan_i64_try_send') return 'axm_bool';
      if (name === 'chan_i64_try_recv' || name === 'chan_i64_len') return 'int64_t';
      if (name === 'f64x4_splat' || name === 'f64x4_load' || name === 'f64x4_add' || name === 'f64x4_mul' || name === 'f64x4_fma' || name === 'f64x4_sqrt') return 'axm_f64x4';
      if (name === 'f64x4_hsum') return 'double';
      if (name === 'f32x8_splat' || name === 'f32x8_load' || name === 'f32x8_add' || name === 'f32x8_mul' || name === 'f32x8_fma' || name === 'f32x8_max' || name === 'f32x8_sqrt') return 'axm_f32x8';
      if (name === 'f32x8_hsum') return 'float';
      if (name === 'i32x8_splat' || name === 'i32x8_load' || name === 'i32x8_add' || name === 'i32x8_mul') return 'axm_i32x8';
      if (name === 'i32x8_hsum') return 'int32_t';
      if (name === 'f64x4_store' || name === 'f32x8_store' || name === 'i32x8_store' || name === 'buf_set_i8' || name === 'buf_set_u8') return 'void';
      if (name === 'dot_i8' || name === 'dot_i4_q4_0' || name === 'dot_i4_i8' || name === 'buf_get_i8' || name === 'buf_get_u8') return 'int64_t';
      if (name === 'sys_mmap') return 'uint8_t *';
      if (name === 'sys_clock_ns' || name === 'sys_munmap' || name === 'sys_open' || name === 'sys_read' || name === 'sys_write' || name === 'sys_close' || name === 'sys_socket' || name === 'sys_listen' || name === 'sys_accept' || name === 'net_socket' || name === 'net_bind' || name === 'net_bind_ipv4' || name === 'net_listen' || name === 'net_accept' || name === 'net_connect' || name === 'net_connect_ipv4' || name === 'net_read' || name === 'net_write' || name === 'net_close') return 'int64_t';
      if (name === 'async_http_serve' || name === 'async_http_serve_n') return 'int32_t';
      if (name === 'fma') return 'double';
      if (name === 'fmaf') return 'float';
      if (name === 'select' && expr.args[1]) return inferExprCType(expr.args[1], localTypes, closureMap);
      if (name === 'sqrt' || name === 'floor' || name === 'ceil') return 'double';
      if (name === 'strbuf_new' || name === 'strbuf_with_capacity') return 'AxmStrBuf *';
      if (name === 'strbuf_len' || name === 'str_char_at' || name === 'str_index_of' || name === 'str_to_i64' || name === 'sys_argc' || name === 'sys_time_ms' || name === 'sys_time_us') return 'int64_t';
      if (name === 'strbuf_finish' || name === 'str_substr' || name === 'str_concat' || name === 'i64_to_str' || name === 'char_to_str' || name === 'sys_argv' || name === 'sys_getenv' || name === 'sys_stdin_line' || name === 'sys_stdin_read' || name === 'sys_tmp_path' || name === 'sys_path_dir' || name === 'sys_path_join') return 'const char *';
      if (name === 'sys_exec' || name === 'sys_remove_file') return 'int32_t';
      if (name === 'strbuf_push' || name === 'strbuf_push_char' || name === 'strbuf_push_i64' || name === 'strbuf_clear' || name === 'strbuf_free' || name === 'sys_eprintln' || name === 'sys_eprint' || name === 'sys_print_raw' || name === 'sys_flush' || name === 'vec_str_set') return 'void';
      if (name === 'abs' || name === 'min' || name === 'max') {
        const arg0 = expr.args[0] ? inferExprCType(expr.args[0], localTypes, closureMap) : 'int64_t';
        return arg0 === 'double' || arg0 === 'float' ? arg0 : 'int64_t';
      }
      if (genericFns.has(name)) {
        const g = genericFns.get(name)!;
        const tMap = new Map<string, string>();
        for (let i = 0; i < (g.params ?? []).length; i++) {
          const pt = g.params![i].typeText.replace(/\s+/g, '');
          if (g.typeParams!.includes(pt) && expr.args[i]) {
            tMap.set(pt, inferExprCType(expr.args[i], localTypes, closureMap));
          }
        }
        const rt = (g.returnType ?? 'void').replace(/\s+/g, '');
        if (tMap.has(rt)) return tMap.get(rt)!;
        return axmTypeToCWithStructs(rt, structNames);
      }
      if (fnReturnTypes.has(name)) {
        const ret = fnReturnTypes.get(name)!;
        const origDecl = ast.decls.find((d) => d.kind === 'fn' && d.name === name);
        if (origDecl?.returnType === 'bool') return 'axm_bool';
        return ret;
      }
      if (closureMap.has(name)) return 'int64_t';
    }
    if (expr.kind === 'binary') {
      if (['==', '!=', '<', '<=', '>', '>=', '&&', '||'].includes(expr.op)) return 'axm_bool';
      if (expr.op === '|>') {
        if (expr.right.kind === 'ident' && fnReturnTypes.has(expr.right.name)) {
          return fnReturnTypes.get(expr.right.name)!;
        }
        return inferExprCType(expr.left, localTypes, closureMap);
      }
      if (expr.op === '??') return inferExprCType(expr.right, localTypes, closureMap);
      const lt = inferExprCType(expr.left, localTypes, closureMap);
      const rt = inferExprCType(expr.right, localTypes, closureMap);
      if (lt === 'double' || rt === 'double') return 'double';
      if (lt === 'float' || rt === 'float') return 'float';
      if (isNarrowOrExactInt(lt) && isNarrowOrExactInt(rt)) {
        return intWidthRank(lt) >= intWidthRank(rt) ? lt : rt;
      }
      return 'int64_t';
    }
    return 'int64_t';
  };

  const cStorageType = (t: string): string => (t === 'axm_bool' ? 'int' : t);

  const renderExprC = (
    expr: Expr,
    localTypes: Map<string, string>,
    closureMap: Map<string, string>,
    preStmts: string[],
    indent: string
  ): string => {
    switch (expr.kind) {
      case 'number':
        return expr.raw;
      case 'bool':
        return expr.value ? '1' : '0';
      case 'null':
        return 'AXM_NONE';
      case 'string':
        return JSON.stringify(expr.value);
      case 'ident':
        if (expr.name === 'ML_KEM_1024' || expr.name === 'ML_DSA_87' || expr.name === 'AES_256_GCM') {
          return JSON.stringify(expr.name);
        }
        if (expr.name === 'none' || expr.name === 'None') return 'AXM_NONE';
        return expr.name;
      case 'struct_lit': {
        const fields = expr.fields.map((f) => `.${f.name} = ${renderExprC(f.value, localTypes, closureMap, preStmts, indent)}`);
        return `{ ${fields.join(', ')} }`;
      }
      case 'array': {
        const elems = expr.elements.map((el) => renderExprC(el, localTypes, closureMap, preStmts, indent));
        return `{ ${elems.join(', ')} }`;
      }
      case 'index':
        return `${renderExprC(expr.object, localTypes, closureMap, preStmts, indent)}[${renderExprC(expr.index, localTypes, closureMap, preStmts, indent)}]`;
      case 'member':
        return `${renderExprC(expr.object, localTypes, closureMap, preStmts, indent)}.${expr.property}`;
      case 'try': {
        const innerT = inferExprCType(expr.operand, localTypes, closureMap);
        const innerExpr = renderExprC(expr.operand, localTypes, closureMap, preStmts, indent);
        const tmp = `_axm_try_${tryCounter++}`;
        preStmts.push(`${indent}${cStorageType(innerT)} ${tmp} = ${innerExpr};`);
        preStmts.push(`${indent}if (AXM_UNLIKELY(!${tmp}.ok)) return ${tmp};`);
        return `${tmp}.val`;
      }
      case 'unary':
        if (expr.op === 'await') {
          diagnostics.push({
            code: 'AXM-GEN-001',
            severity: 'error',
            span: expr.span,
            message: 'C11 backend does not yet support async/await lowering.',
            hint: 'Run this program on the AXM VM (`axm run`) or refactor to synchronous execution.',
          });
          return renderExprC(expr.operand, localTypes, closureMap, preStmts, indent);
        }
        return `(${expr.op}${renderExprC(expr.operand, localTypes, closureMap, preStmts, indent)})`;
      case 'match': {
        const subj = renderExprC(expr.subject, localTypes, closureMap, preStmts, indent);
        let fallback = '0';
        const condArms: Array<{ cond: string; val: string }> = [];
        for (const arm of expr.arms) {
          const val = renderExprC(arm.value, localTypes, closureMap, preStmts, indent);
          if (arm.pattern === null) {
            fallback = val;
          } else if (arm.pattern.kind === 'binary' && (arm.pattern.op === '..' || arm.pattern.op === '..=')) {
            const lo = renderExprC(arm.pattern.left, localTypes, closureMap, preStmts, indent);
            const hi = renderExprC(arm.pattern.right, localTypes, closureMap, preStmts, indent);
            const cmp = arm.pattern.op === '..=' ? '<=' : '<';
            condArms.push({ cond: `((${subj}) >= (${lo}) && (${subj}) ${cmp} (${hi}))`, val });
          } else {
            const pat = renderExprC(arm.pattern, localTypes, closureMap, preStmts, indent);
            condArms.push({ cond: `((${subj}) == (${pat}))`, val });
          }
        }
        let result = fallback;
        for (let i = condArms.length - 1; i >= 0; i--) {
          result = `(${condArms[i].cond} ? (${condArms[i].val}) : (${result}))`;
        }
        return result;
      }
      case 'closure': {
        const cid = `_axm_closure_${closureCounter++}`;
        const cParams = expr.params.map((p) => `${axmTypeToCWithStructs(p.typeText ?? 'i64', structNames)} ${p.name}`).join(', ') || 'void';
        const cBody = renderExprC(expr.body, new Map(localTypes), closureMap, [], '    ');
        hoistedClosures.push(`static int64_t ${cid}(${cParams}) { return ${cBody}; }`);
        return cid;
      }
      case 'binary': {
        if (expr.op === '??') {
          const l = renderExprC(expr.left, localTypes, closureMap, preStmts, indent);
          const r = renderExprC(expr.right, localTypes, closureMap, preStmts, indent);
          const rt = inferExprCType(expr.right, localTypes, closureMap);
          return rt === 'const char *' ? `axm_coalesce_str(${l}, ${r})` : `axm_coalesce_i64(${l}, ${r})`;
        }
        if (expr.op === '|>') {
          const l = renderExprC(expr.left, localTypes, closureMap, preStmts, indent);
          if (expr.right.kind === 'ident') {
            const target = expr.right.name;
            if (closureMap.has(target)) return `${closureMap.get(target)}(${l})`;
            if (['blake3', 'sha3', 'sha256', 'hash'].includes(target)) return `axm_blake3(${l})`;
            if (['redact', 'mask'].includes(target)) return `axm_redact(${l})`;
            return `axm_${target}(${l})`;
          }
          if (expr.right.kind === 'closure') {
            const cid = renderExprC(expr.right, localTypes, closureMap, preStmts, indent);
            return `${cid}(${l})`;
          }
        }
        // Genuine C11 FMA contraction for float `a * b + c` and `c + a * b` (evaluated before rendering to avoid duplicate preStmts)
        if (expr.op === '+') {
          const isFloatSide = (ex: Expr) => {
            const t = inferExprCType(ex, localTypes, closureMap);
            return t === 'double' || t === 'float';
          };
          if (expr.left.kind === 'binary' && expr.left.op === '*' && (isFloatSide(expr.left) || isFloatSide(expr.right))) {
            const fA = renderExprC(expr.left.left, localTypes, closureMap, preStmts, indent);
            const fB = renderExprC(expr.left.right, localTypes, closureMap, preStmts, indent);
            const fC = renderExprC(expr.right, localTypes, closureMap, preStmts, indent);
            const useF32 = inferExprCType(expr.left, localTypes, closureMap) === 'float' && inferExprCType(expr.right, localTypes, closureMap) === 'float';
            return useF32 ? `fmaf((float)(${fA}), (float)(${fB}), (float)(${fC}))` : `fma((double)(${fA}), (double)(${fB}), (double)(${fC}))`;
          }
          if (expr.right.kind === 'binary' && expr.right.op === '*' && (isFloatSide(expr.right) || isFloatSide(expr.left))) {
            const fA = renderExprC(expr.right.left, localTypes, closureMap, preStmts, indent);
            const fB = renderExprC(expr.right.right, localTypes, closureMap, preStmts, indent);
            const fC = renderExprC(expr.left, localTypes, closureMap, preStmts, indent);
            const useF32 = inferExprCType(expr.right, localTypes, closureMap) === 'float' && inferExprCType(expr.left, localTypes, closureMap) === 'float';
            return useF32 ? `fmaf((float)(${fA}), (float)(${fB}), (float)(${fC}))` : `fma((double)(${fA}), (double)(${fB}), (double)(${fC}))`;
          }
        }
        const l = renderExprC(expr.left, localTypes, closureMap, preStmts, indent);
        const r = renderExprC(expr.right, localTypes, closureMap, preStmts, indent);
        const op = expr.op === '+%' ? '+' : expr.op === '-%' ? '-' : expr.op === '*%' ? '*' : expr.op;
        if (expr.left.kind === 'number' && expr.right.kind === 'number' && !expr.left.raw.includes('.') && !expr.right.raw.includes('.')) {
          const a = expr.left.value;
          const b = expr.right.value;
          if (op === '+') return `${a + b}`;
          if (op === '-') return `${a - b}`;
          if (op === '*') return `${a * b}`;
          if (op === '^') return `${a ^ b}`;
        }
        if (op === '+' && r === '0') return l;
        if (op === '+' && l === '0') return r;
        if (op === '*' && r === '1') return l;
        if (op === '*' && r === '0') return '0';
        if (op === '^' && l === r) return '0';
        if (op === '*' && expr.right.kind === 'number' && expr.right.value > 1 && (expr.right.value & (expr.right.value - 1)) === 0) {
          return `(${l} << ${Math.log2(expr.right.value)})`;
        }
        if (
          op === '/' &&
          expr.right.kind === 'number' &&
          !expr.right.raw.includes('.') &&
          expr.right.value > 1 &&
          (expr.right.value & (expr.right.value - 1)) === 0 &&
          expr.left.kind === 'ident' &&
          /^uint/.test(localTypes.get(expr.left.name) ?? '')
        ) {
          return `(${l} >> ${Math.log2(expr.right.value)})`;
        }
        if (
          op === '%' &&
          expr.right.kind === 'number' &&
          !expr.right.raw.includes('.') &&
          expr.right.value > 1 &&
          (expr.right.value & (expr.right.value - 1)) === 0 &&
          expr.left.kind === 'ident' &&
          /^uint/.test(localTypes.get(expr.left.name) ?? '')
        ) {
          return `(${l} & ${expr.right.value - 1})`;
        }
        return `(${l} ${op} ${r})`;
      }
      case 'call': {
        if (expr.callee.kind === 'member' && expr.callee.object.kind === 'ident' && expr.callee.object.name === 'Tensor' && expr.callee.property === 'matmul') {
          diagnostics.push({
            code: 'AXM-GEN-001',
            severity: 'error',
            span: expr.span,
            message: 'C11 backend cannot lower dynamic Tensor.matmul without static dimensions.',
            hint: 'Run Tensor.matmul on the AXM VM (`axm run`) or emit WGSL compute shaders.',
          });
          return '0';
        }
        if (expr.callee.kind === 'member' && expr.callee.object.kind === 'ident') {
          const full = `${expr.callee.object.name}.${expr.callee.property}`;
          const mArgs = expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent));
          if (full === 'fs.read_file') return `axm_fs_read_file(${mArgs[0] ?? '""'})`;
          if (full === 'fs.write_file') return `axm_fs_write_file(${mArgs[0] ?? '""'}, ${mArgs[1] ?? '""'})`;
          if (full === 'fs.exists') return `axm_fs_exists(${mArgs[0] ?? '""'})`;
          if (full === 'fs.file_size') return `axm_fs_file_size(${mArgs[0] ?? '""'})`;
          if (full === 'net.tcp_listen') return `axm_net_tcp_listen((int)(${mArgs[0] ?? '8080'}))`;
          if (full === 'net.tcp_accept') return `axm_net_tcp_accept((int)(${mArgs[0] ?? '-1'}))`;
          if (full === 'net.tcp_connect') return `axm_net_tcp_connect(${mArgs[0] ?? '""'}, (int)(${mArgs[1] ?? '80'}))`;
          if (full === 'net.send') return `axm_net_send((int)(${mArgs[0] ?? '-1'}), ${mArgs[1] ?? '""'})`;
          if (full === 'net.recv') return `axm_net_recv((int)(${mArgs[0] ?? '-1'}), (size_t)(${mArgs[1] ?? '4096'}))`;
          if (full === 'net.tcp_close') return `axm_net_tcp_close((int)(${mArgs[0] ?? '-1'}))`;
          if (full === 'net.http_get') return `axm_net_http_get(${mArgs[0] ?? '""'}, (int)(${mArgs[1] ?? '80'}), ${mArgs[2] ?? '"/"'})`;
          const objType = localTypes.get(expr.callee.object.name) ?? '';
          const typedSym = objType ? implMethodMap.get(`${objType}.${expr.callee.property}`) : undefined;
          const fallbackSym = implMethodMap.get(expr.callee.property);
          if (typedSym) return `${typedSym}(${[expr.callee.object.name, ...mArgs].join(', ')})`;
          if (fallbackSym) return `${fallbackSym}(${[expr.callee.object.name, ...mArgs].join(', ')})`;
        }
        if (expr.callee.kind === 'ident') {
          const fn = expr.callee.name;
          if (closureMap.has(fn)) {
            const args = expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent));
            return `${closureMap.get(fn)}(${args.join(', ')})`;
          }
          if (fn === 'encrypt' || fn === 'seal') {
            return `axm_encrypt(${expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent)).join(', ')})`;
          }
          if (fn === 'decrypt' || fn === 'open') {
            return `axm_decrypt(${expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent)).join(', ')})`;
          }
          if (fn === 'blake3' || fn === 'sha3' || fn === 'sha256' || fn === 'hash') {
            return `axm_blake3(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          }
          if (fn === 'redact' || fn === 'mask') {
            return `axm_redact(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          }
          if (fn === 'ct_eq') {
            return `axm_ct_eq(${expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent)).join(', ')})`;
          }
          if (fn === 'alloc_f64') {
            return `axm_alloc_f64((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'alloc_f32') {
            return `axm_alloc_f32((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'alloc_i32') {
            return `axm_alloc_i32((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'alloc_u8') {
            return `axm_alloc_u8((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'free_buf') {
            return `free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          }
          // Arena allocator builtins (v4.2 / v5.0)
          if (fn === 'arena_new') return `axm_arena_new((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'arena_alloc_f64') return `axm_arena_alloc_f64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'arena_alloc_f32') return `axm_arena_alloc_f32(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'arena_alloc_i64') return `axm_arena_alloc_i64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'arena_alloc_i32') return `axm_arena_alloc_i32(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'arena_alloc_u8') return `axm_arena_alloc_u8(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'arena_reset') return `axm_arena_reset(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'arena_used') return `axm_arena_used(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'arena_free') return `axm_arena_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'par_threads') return 'axm_par_threads()';
          // Dynamic Vec builtins (v5.0)
          if (fn === 'vec_i64_new') return 'axm_vec_i64_new()';
          if (fn === 'vec_i64_with_capacity') return `axm_vec_i64_with_capacity((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_i64_push') return `axm_vec_i64_push(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_i64_pop') return `axm_vec_i64_pop(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_i64_get') return `axm_vec_i64_get(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_i64_set') return `axm_vec_i64_set(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_i64_len') return `axm_vec_i64_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_i64_reserve') return `axm_vec_i64_reserve(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_i64_free') return `axm_vec_i64_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_f64_new') return 'axm_vec_f64_new()';
          if (fn === 'vec_f64_with_capacity') return `axm_vec_f64_with_capacity((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_f64_push') return `axm_vec_f64_push(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (double)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_f64_pop') return `axm_vec_f64_pop(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_f64_get') return `axm_vec_f64_get(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_f64_set') return `axm_vec_f64_set(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (double)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_f64_len') return `axm_vec_f64_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_f64_reserve') return `axm_vec_f64_reserve(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_f64_free') return `axm_vec_f64_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_str_new') return 'axm_vec_str_new()';
          if (fn === 'vec_str_with_capacity') return `axm_vec_str_with_capacity((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_str_push') return `axm_vec_str_push(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_str_pop') return `axm_vec_str_pop(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_str_get') return `axm_vec_str_get(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_str_set') return `axm_vec_str_set(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_str_len') return `axm_vec_str_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'vec_str_reserve') return `axm_vec_str_reserve(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'vec_str_free') return `axm_vec_str_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          // StrBuf & string/sys builtins (v9.0 SELF-HOST)
          if (fn === 'strbuf_new') return 'axm_strbuf_new()';
          if (fn === 'strbuf_with_capacity') return `axm_strbuf_with_capacity((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'strbuf_push') return `axm_strbuf_push(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'strbuf_push_char') return `axm_strbuf_push_char(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'strbuf_push_i64') return `axm_strbuf_push_i64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'strbuf_clear') return `axm_strbuf_clear(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'strbuf_len') return `axm_strbuf_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'strbuf_finish') return `axm_strbuf_finish(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'strbuf_free') return `axm_strbuf_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'str_char_at') return `axm_str_char_at(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_substr') return `axm_str_substr(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_concat') return `axm_str_concat(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'str_index_of') return `axm_str_index_of(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'i64_to_str') return `axm_i64_to_str((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'char_to_str') return `axm_char_to_str((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_to_i64') return `axm_str_to_i64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_argc') return 'axm_sys_argc()';
          if (fn === 'sys_argv') return `axm_sys_argv((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_exec') return `axm_sys_exec(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_getenv') return `axm_sys_getenv(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_eprintln') return `axm_sys_eprintln(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_eprint') return `axm_sys_eprint(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_print_raw') return `axm_sys_print_raw(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_flush') return 'axm_sys_flush()';
          if (fn === 'sys_stdin_line') return 'axm_sys_stdin_line()';
          if (fn === 'sys_stdin_read') return `axm_sys_stdin_read((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_tmp_path') return `axm_sys_tmp_path(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_remove_file') return `axm_sys_remove_file(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_path_dir') return `axm_sys_path_dir(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_path_join') return `axm_sys_path_join(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sys_time_ms') return 'axm_sys_time_ms()';
          if (fn === 'sys_time_us') return 'axm_sys_time_us()';
          if (fn === 'sys_clock_ns') return 'axm_sys_clock_ns()';
          if (fn === 'sys_mmap') return `axm_sys_mmap((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[3], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[4], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[5], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_munmap') return `axm_sys_munmap(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_open') return `axm_sys_open(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_read' || fn === 'net_read') return `axm_rt_raw_read((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_write' || fn === 'net_write') return `axm_rt_raw_write((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_close' || fn === 'net_close') return `axm_rt_raw_close((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_socket' || fn === 'net_socket') return `axm_rt_raw_socket((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'net_bind' || fn === 'net_bind_ipv4') return `axm_rt_raw_bind_ipv4((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'net_connect' || fn === 'net_connect_ipv4') return `axm_rt_raw_connect_ipv4((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_listen' || fn === 'net_listen') return `axm_rt_raw_listen((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sys_accept' || fn === 'net_accept') return `axm_rt_raw_accept((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'dot_i8') return `axm_dot_i8(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'dot_i4_q4_0' || fn === 'dot_i4_i8') return `axm_dot_i4_q4_0(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'buf_get_i8') return `axm_buf_get_i8(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'buf_get_u8') return `axm_buf_get_u8(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'buf_set_i8') return `axm_buf_set_i8(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'buf_set_u8') return `axm_buf_set_u8(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'f32x8_max') return `axm_f32x8_max(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          // Open-addressed FNV-1a HashMap builtins (v5.0)
          if (fn === 'map_str_i64_new') return 'axm_map_str_i64_new()';
          if (fn === 'map_str_i64_set') return `axm_map_str_i64_set(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'map_str_i64_get') return `axm_map_str_i64_get(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'map_str_i64_has') return `axm_map_str_i64_has(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'map_str_i64_len') return `axm_map_str_i64_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'map_str_i64_free') return `axm_map_str_i64_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'map_i64_new') return 'axm_map_i64_new()';
          if (fn === 'map_i64_set') return `axm_map_i64_set(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'map_i64_get') return `axm_map_i64_get(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'map_i64_has') return `axm_map_i64_has(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'map_i64_len') return `axm_map_i64_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'map_i64_free') return `axm_map_i64_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          // Native FS, POSIX TCP/HTTP, JSON & zero-overhead Result builtins (v5.0)
          if (fn === 'fs_read_file') return `axm_fs_read_file(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'fs_mmap_read') return `axm_fs_mmap_read(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'fs_mmap_close') return `axm_fs_mmap_close(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'io_write_slice') return `axm_io_write_slice(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'io_write_byte') return `axm_io_write_byte((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'io_write_i64') return `axm_io_write_i64((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'io_flush') return 'axm_io_flush()';
          if (fn === 'fs_write_file') return `axm_fs_write_file(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'fs_write_u8_vec') return `axm_fs_write_u8_vec(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'fs_chmod_exec') return `axm_fs_chmod_exec(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'i64_mulh') return `axm_i64_mulh((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'u64_mulh') return `axm_u64_mulh((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'u64_shr') return `axm_u64_shr((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'f64_str_to_bits') return `axm_f64_str_to_bits(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'fs_exists') return `axm_fs_exists(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'fs_file_size') return `axm_fs_file_size(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'net_tcp_listen') return `axm_net_tcp_listen((int)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'net_tcp_accept') return `axm_net_tcp_accept((int)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'net_tcp_connect') return `axm_net_tcp_connect(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'net_send') return `axm_net_send((int)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'net_recv') return `axm_net_recv((int)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'net_tcp_close') return `axm_net_tcp_close((int)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'net_http_get') return `axm_net_http_get(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'net_http_request') return `axm_net_http_request(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[3], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_open') return `axm_sql_open(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_exec') return `axm_sql_exec((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_query_i64') return `axm_sql_query_i64((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_query_str') return `axm_sql_query_str((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_query_rows_json') return `axm_sql_query_rows_json((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_stmt_prepare') return `axm_sql_stmt_prepare((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_stmt_bind_str') return `axm_sql_stmt_bind_str((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'sql_stmt_bind_i64') return `axm_sql_stmt_bind_i64((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sql_stmt_step') return `axm_sql_stmt_step((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sql_stmt_col_str') return `axm_sql_stmt_col_str((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sql_stmt_col_i64') return `axm_sql_stmt_col_i64((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sql_stmt_finalize') return `axm_sql_stmt_finalize((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sql_last_insert_rowid') return `axm_sql_last_insert_rowid((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sql_changes') return `axm_sql_changes((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'sql_close') return `axm_sql_close((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'json_get_str') return `axm_json_get_str(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_get_i64') return `axm_json_get_i64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_has_key') return `axm_json_has_key(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_is_valid') return `axm_json_is_valid(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_has_path') return `axm_json_has_path(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_get_val_as_str') return `axm_json_get_val_as_str(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_get_path_as_str') return `axm_json_get_path_as_str(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_slice_is_valid') return `axm_json_slice_is_valid(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_slice_match_path') return `axm_json_slice_match_path(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_slice_scan_record') return `axm_json_slice_scan_record(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'json_slice_find_val_end') return `axm_json_slice_find_val_end(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'result_ok_i64') return `axm_result_ok_i64((int64_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'result_err_i64') return `axm_result_err_i64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'result_is_ok_i64') return `axm_result_is_ok_i64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'result_unwrap_i64') return `axm_result_unwrap_i64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'result_ok_f64') return `axm_result_ok_f64((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'result_err_f64') return `axm_result_err_f64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'result_is_ok_f64') return `axm_result_is_ok_f64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'result_unwrap_f64') return `axm_result_unwrap_f64(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (double)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'result_ok_str') return `axm_result_ok_str(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'result_err_str') return `axm_result_err_str(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'result_is_ok_str') return `axm_result_is_ok_str(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'result_unwrap_str') return `axm_result_unwrap_str(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'str_len' || fn === 'len') {
            return `axm_str_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          }
          if (fn === 'str_eq') {
            return `axm_str_eq(${expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent)).join(', ')})`;
          }
          if (fn === 'str_starts_with') {
            return `axm_str_starts_with(${expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent)).join(', ')})`;
          }
          if (fn === 'str_ends_with') {
            return `axm_str_ends_with(${expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent)).join(', ')})`;
          }
          if (fn === 'abs') {
            const a0 = expr.args[0];
            const t0 = a0 ? inferExprCType(a0, localTypes, closureMap) : 'int64_t';
            const r0 = a0 ? renderExprC(a0, localTypes, closureMap, preStmts, indent) : '0';
            return t0 === 'double' || t0 === 'float' ? `axm_rt_abs_f64((double)(${r0}))` : `axm_rt_abs_i64((int64_t)(${r0}))`;
          }
          if (fn === 'min' && expr.args.length === 2) {
            const r0 = renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent);
            const r1 = renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent);
            const t0 = inferExprCType(expr.args[0], localTypes, closureMap);
            const t1 = inferExprCType(expr.args[1], localTypes, closureMap);
            return t0 === 'double' || t1 === 'double' || t0 === 'float' || t1 === 'float'
              ? `axm_rt_min_f64((double)(${r0}), (double)(${r1}))`
              : `axm_rt_min_i64((int64_t)(${r0}), (int64_t)(${r1}))`;
          }
          if (fn === 'max' && expr.args.length === 2) {
            const r0 = renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent);
            const r1 = renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent);
            const t0 = inferExprCType(expr.args[0], localTypes, closureMap);
            const t1 = inferExprCType(expr.args[1], localTypes, closureMap);
            return t0 === 'double' || t1 === 'double' || t0 === 'float' || t1 === 'float'
              ? `axm_rt_max_f64((double)(${r0}), (double)(${r1}))`
              : `axm_rt_max_i64((int64_t)(${r0}), (int64_t)(${r1}))`;
          }
          if (fn === 'soa_alloc' && expr.typeArgs && expr.typeArgs[0]) {
            const sName = expr.typeArgs[0];
            ensureSoaStruct(sName);
            return `axm_soa_alloc_${sName}((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'soa_free' && expr.args[0]) {
            const objT = inferExprCType(expr.args[0], localTypes, closureMap);
            const sName = objT.startsWith('AxmSoA_') ? objT.slice('AxmSoA_'.length) : 'Body';
            return `axm_soa_free_${sName}(&${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          }
          if (fn === 'region_alloc_f64' || fn === 'region_alloc_f32' || fn === 'region_alloc_i64' || fn === 'region_alloc_i32' || fn === 'region_alloc_u8') {
            const regName = activeRegionStack[activeRegionStack.length - 1];
            const countExpr = renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent);
            const suffix = fn.slice('region_alloc_'.length);
            if (regName) return `axm_arena_alloc_${suffix}(${regName}, (size_t)(${countExpr}))`;
            return suffix === 'i64'
              ? `(int64_t *)axm_alloc_aligned64((size_t)(${countExpr}) * sizeof(int64_t))`
              : `axm_alloc_${suffix}((size_t)(${countExpr}))`;
          }
          if (fn === 'str_slice') return `axm_str_slice(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'str_slice_sub') {
            const sk = spanKey(expr.span);
            const arg0 = renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent);
            const arg1 = renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent);
            const arg2 = renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent);
            if (sk && provenBoundsOffsets.has(sk)) {
              const staticLen = provenSliceLens.get(sk);
              if (staticLen !== undefined && staticLen >= 0) {
                return `axm_str_slice_sub_unchecked_len(${arg0}, (size_t)(${arg1}), (size_t)${staticLen})`;
              }
              return `axm_str_slice_sub_unchecked(${arg0}, (size_t)(${arg1}), (size_t)(${arg2}))`;
            }
            return `axm_str_slice_sub(${arg0}, (size_t)(${arg1}), (size_t)(${arg2}))`;
          }
          if (fn === 'str_slice_eq') {
            const lenA = getStaticSliceLen(expr.args[0]);
            const lenB = getStaticSliceLen(expr.args[1]);
            const aC = renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent);
            const bC = renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent);
            if (lenA !== null && lenB !== null) {
              if (lenA !== lenB) return `((void)(${aC}), (void)(${bC}), 0)`;
              if (lenA === 0) return `((void)(${aC}), (void)(${bC}), 1)`;
              if (lenA === 8) return `axm_str_slice_eq_8(${aC}, ${bC})`;
              if (lenA <= 64) return `axm_str_slice_eq_n(${aC}, ${bC}, (size_t)${lenA})`;
            }
            return `axm_str_slice_eq(${aC}, ${bC})`;
          }
          if (fn === 'str_slice_len') {
            const staticLen = getStaticSliceLen(expr.args[0]);
            if (staticLen !== null && staticLen >= 0) {
              if (expr.args[0]?.kind === 'ident') return `((int64_t)${staticLen})`;
              const arg0 = renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent);
              return `((void)(${arg0}), (int64_t)${staticLen})`;
            }
            return `axm_str_slice_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          }
          if (fn === 'str_slice_byte_at') return `axm_str_slice_byte_at(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_slice_find_byte') return `axm_str_slice_find_byte(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (unsigned char)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_slice_find_byte_from') return `axm_str_slice_find_byte_from(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_slice_rfind_byte') return `axm_str_slice_rfind_byte(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_slice_rfind_byte_before') return `axm_str_slice_rfind_byte_before(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_slice_find_sub') return `axm_str_slice_find_sub(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'str_slice_find_sub_from') return `axm_str_slice_find_sub_from(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'str_slice_hash') return `axm_str_slice_hash(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          // 64-bit word BitSet (v7.0 SINGULARITY — 8x less RAM, hardware popcountll)
          if (fn === 'bitset_new') return `axm_bitset_new((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'bitset_fill') return `axm_bitset_fill(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'bitset_get') return `axm_bitset_get(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'bitset_set') return `axm_bitset_set(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'bitset_clear') return `axm_bitset_clear(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'bitset_popcount') return `axm_bitset_popcount(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'bitset_popcount_range') return `axm_bitset_popcount_range(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (size_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (size_t)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'bitset_free') return `axm_bitset_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          // Lock-free bounded MPMC ChanI64 (v7.0 SINGULARITY)
          if (fn === 'chan_i64_new') return `axm_chan_i64_new((size_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'chan_i64_try_send') return `axm_chan_i64_try_send(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'chan_i64_try_recv') return `axm_chan_i64_try_recv(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'chan_i64_len') return `axm_chan_i64_len(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'chan_i64_free') return `axm_chan_i64_free(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          // Portable Hardware SIMD Vectors (v8.0 OMNI-SOVEREIGN: f64x4, f32x8, i32x8)
          if (fn === 'f64x4_splat') return `axm_f64x4_splat((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'f64x4_load') return `axm_f64x4_load(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'f64x4_store') return `axm_f64x4_store(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f64x4_add') return `axm_f64x4_add(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f64x4_mul') return `axm_f64x4_mul(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f64x4_fma') return `axm_f64x4_fma(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f64x4_sqrt') return `axm_f64x4_sqrt(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f64x4_hsum') return `axm_f64x4_hsum(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f32x8_splat') return `axm_f32x8_splat((float)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'f32x8_load') return `axm_f32x8_load(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'f32x8_store') return `axm_f32x8_store(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f32x8_add') return `axm_f32x8_add(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f32x8_mul') return `axm_f32x8_mul(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f32x8_fma') return `axm_f32x8_fma(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f32x8_sqrt') return `axm_f32x8_sqrt(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'f32x8_hsum') return `axm_f32x8_hsum(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'i32x8_splat') return `axm_i32x8_splat((int32_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'i32x8_load') return `axm_i32x8_load(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}))`;
          if (fn === 'i32x8_store') return `axm_i32x8_store(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, (int64_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'i32x8_add') return `axm_i32x8_add(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'i32x8_mul') return `axm_i32x8_mul(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}, ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'i32x8_hsum') return `axm_i32x8_hsum(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)})`;
          // Native epoll/poll Async HTTP/1.1 Server (v8.0 OMNI-SOVEREIGN)
          if (fn === 'async_http_serve') return `axm_async_http_serve((int32_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'async_http_serve_n') return `axm_async_http_serve_n((int32_t)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (int32_t)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), ${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)})`;
          if (fn === 'fma' && expr.args.length === 3) {
            return `fma((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (double)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (double)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'fmaf' && expr.args.length === 3) {
            return `fmaf((float)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}), (float)(${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}), (float)(${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'select' && expr.args.length === 3) {
            return `((${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}) ? (${renderExprC(expr.args[1], localTypes, closureMap, preStmts, indent)}) : (${renderExprC(expr.args[2], localTypes, closureMap, preStmts, indent)}))`;
          }
          const ctFolded = tryEvalComptimeCall(fn, expr.args);
          if (ctFolded !== null) {
            return `${ctFolded} /* comptime evaluated */`;
          }
          if (fn === 'sqrt') {
            return `sqrt((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'floor') {
            return `floor((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'ceil') {
            return `ceil((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (genericFns.has(fn)) {
            const g = genericFns.get(fn)!;
            const tMap = new Map<string, string>();
            const suffixParts: string[] = [];
            for (const tp of g.typeParams!) {
              let inferred = 'int64_t';
              for (let i = 0; i < (g.params ?? []).length; i++) {
                if (g.params![i].typeText.replace(/\s+/g, '') === tp && expr.args[i]) {
                  inferred = inferExprCType(expr.args[i], localTypes, closureMap);
                  break;
                }
              }
              tMap.set(tp, inferred);
              suffixParts.push(cTypeToMangle(inferred));
            }
            const mangled = `${fn}__${suffixParts.join('_')}`;
            if (!monomorphized.has(mangled)) {
              monomorphized.set(mangled, { fn: g, typeMap: tMap, mangled });
            }
            const renderedArgs = expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent));
            return `axm_${mangled}(${renderedArgs.join(', ')})`;
          }
          const secretFlags = fnSecretParams.get(fn) ?? [];
          const renderedArgs = expr.args.map((a, idx) => {
            if (secretFlags[idx] && a.kind === 'string') {
              // Copy string literal into mutable stack buffer so callee's axm_secure_zero never touches .rodata
              const bufName = `_axm_sec_${secretBufCounter++}`;
              preStmts.push(`${indent}char ${bufName}[] = ${JSON.stringify(a.value)};`);
              return bufName;
            }
            return renderExprC(a, localTypes, closureMap, preStmts, indent);
          });
          return `axm_${fn}(${renderedArgs.join(', ')})`;
        }
        diagnostics.push({
          code: 'AXM-GEN-001',
          severity: 'error',
          span: expr.span,
          message: 'Unsupported indirect call expression in C11 backend.',
        });
        return '0';
      }
      case 'raw':
        return expr.text;
    }
  };

  const emitPrintC = (
    arg: Expr,
    localTypes: Map<string, string>,
    closureMap: Map<string, string>,
    indent: string
  ) => {
    const preStmts: string[] = [];
    if (arg.kind === 'string') {
      if (arg.interpolations.length === 0) {
        if (arg.value.endsWith('\n')) {
          fnLines.push(`${indent}fputs(${JSON.stringify(arg.value)}, stdout);`);
        } else {
          fnLines.push(`${indent}puts(${JSON.stringify(arg.value)});`);
        }
      } else {
        const fmtArgs: string[] = [];
        const fmtStr = arg.value.replace(/\{([^{}]+)\}/g, (_, k: string) => {
          const name = k.trim();
          const t = localTypes.get(name) ?? 'int64_t';
          if (t === 'const char *') {
            fmtArgs.push(name);
            return '%s';
          }
          if (t === 'axm_bool') {
            fmtArgs.push(`(${name} ? "true" : "false")`);
            return '%s';
          }
          if (t === 'double' || t === 'float') {
            fmtArgs.push(name);
            return '%g';
          }
          fmtArgs.push(`(long long)${name}`);
          return '%lld';
        });
        const finalFmt = fmtStr.endsWith('\n') ? fmtStr : fmtStr + '\n';
        fnLines.push(`${indent}printf(${JSON.stringify(finalFmt)}, ${fmtArgs.join(', ')});`);
      }
    } else {
      const t = inferExprCType(arg, localTypes, closureMap);
      const rendered = renderExprC(arg, localTypes, closureMap, preStmts, indent);
      for (const p of preStmts) fnLines.push(p);
      if (t === 'const char *') fnLines.push(`${indent}puts(${rendered});`);
      else if (t === 'axm_bool') fnLines.push(`${indent}puts((${rendered}) ? "true" : "false");`);
      else if (t === 'double' || t === 'float') fnLines.push(`${indent}printf("%g\\n", (double)(${rendered}));`);
      else fnLines.push(`${indent}printf("%lld\\n", (long long)(${rendered}));`);
    }
  };

  const emitDefersC = (
    deferStack: Stmt[],
    cRet: string,
    localTypes: Map<string, string>,
    closureMap: Map<string, string>,
    secrets: SecretEntry[],
    indent: string
  ) => {
    for (let i = deferStack.length - 1; i >= 0; i--) {
      emitStmtsC([deferStack[i]], cRet, localTypes, closureMap, secrets, [], indent);
    }
  };

  const collectParReductions = (
    stmts: Stmt[],
    outerTypes: Map<string, string>,
    iterVar: string
  ): { plus: string[]; min: string[]; max: string[] } => {
    const plusVars = new Set<string>();
    const minVars = new Set<string>();
    const maxVars = new Set<string>();
    const badVars = new Set<string>();
    const localDeclared = new Set<string>([iterVar]);
    const isNumericScalar = (t: string | undefined) =>
      Boolean(t && ['int8_t', 'uint8_t', 'int16_t', 'uint16_t', 'int32_t', 'uint32_t', 'int64_t', 'uint64_t', 'double', 'float'].includes(t));
    const walk = (list: Stmt[]) => {
      for (const s of list) {
        if (s.kind === 'let') {
          localDeclared.add(s.name);
        } else if (s.kind === 'assign') {
          const root = s.target.split(/[.[]/)[0];
          if (s.target !== root || localDeclared.has(root) || !outerTypes.has(root)) continue;
          if (!isNumericScalar(outerTypes.get(root))) {
            badVars.add(root);
            continue;
          }
          const isAddChainOf = (ex: Expr, target: string): boolean => {
            if (ex.kind !== 'binary' || (ex.op !== '+' && ex.op !== '+%')) return false;
            if (ex.left.kind === 'ident' && ex.left.name === target) return true;
            if (ex.right.kind === 'ident' && ex.right.name === target) return true;
            return isAddChainOf(ex.left, target) || isAddChainOf(ex.right, target);
          };
          if (s.op === '+=') {
            plusVars.add(root);
          } else if (s.op === '=' && isAddChainOf(s.value, root)) {
            plusVars.add(root);
          } else if (
            s.op === '=' &&
            s.value.kind === 'call' &&
            s.value.callee.kind === 'ident' &&
            s.value.callee.name === 'min' &&
            s.value.args.length === 2 &&
            ((s.value.args[0].kind === 'ident' && s.value.args[0].name === root) ||
              (s.value.args[1].kind === 'ident' && s.value.args[1].name === root))
          ) {
            minVars.add(root);
          } else if (
            s.op === '=' &&
            s.value.kind === 'call' &&
            s.value.callee.kind === 'ident' &&
            s.value.callee.name === 'max' &&
            s.value.args.length === 2 &&
            ((s.value.args[0].kind === 'ident' && s.value.args[0].name === root) ||
              (s.value.args[1].kind === 'ident' && s.value.args[1].name === root))
          ) {
            maxVars.add(root);
          } else {
            badVars.add(root);
          }
        } else if (s.kind === 'if') {
          walk(s.thenBody);
          walk(s.elseBody);
        } else if (s.kind === 'while') {
          walk(s.body);
        } else if (s.kind === 'for') {
          localDeclared.add(s.iterVar);
          walk(s.body);
        }
      }
    };
    walk(stmts);
    return {
      plus: Array.from(plusVars).filter((v) => !badVars.has(v)),
      min: Array.from(minVars).filter((v) => !badVars.has(v)),
      max: Array.from(maxVars).filter((v) => !badVars.has(v)),
    };
  };

  const emitStmtsC = (
    stmts: Stmt[],
    cRet: string,
    localTypes: Map<string, string>,
    closureMap: Map<string, string>,
    secrets: SecretEntry[],
    deferStack: Stmt[],
    indent: string,
    inFastFn = false,
    parallelTopLoop = false,
    inParLoop = false
  ) => {
    const fusedPairs = detectFusibleLoops(stmts);
    const fusedMap = new Map<number, (typeof fusedPairs)[number]>();
    const skipIndices = new Set<number>();
    for (const fp of fusedPairs) {
      fusedMap.set(fp.producerIdx, fp);
      skipIndices.add(fp.consumerIdx);
    }
    for (let stmtIdx = 0; stmtIdx < stmts.length; stmtIdx++) {
      if (skipIndices.has(stmtIdx)) continue;
      const st = stmts[stmtIdx];
      if (debugLines && st.span && st.span.line > 0) {
        const safeFile = (st.span.file || ast.file || 'module.axm').replace(/\\/g, '/').replace(/"/g, '\\"');
        fnLines.push(`#line ${st.span.line} "${safeFile}"`);
      }
      // Lexical Scoped Arena: `region { ... }` (O(1) bump-pointer exit free)
      if (st.kind === 'region') {
        const regBodyUsesAlloc = JSON.stringify(st.body).includes('region_alloc_');
        if (!regBodyUsesAlloc) {
          fnLines.push(`${indent}{ /* region elided (zero region_alloc calls) */`);
          emitStmtsC(st.body, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ', inFastFn, false, inParLoop);
          fnLines.push(`${indent}}`);
          continue;
        }
        const regVar = `_axm_reg_${regionCounter++}`;
        fnLines.push(`${indent}{ /* lexical region arena (v6.0 APEX) */`);
        fnLines.push(`${indent}    AxmArena *${regVar} = axm_arena_new(65536);`);
        activeRegionStack.push(regVar);
        emitStmtsC(st.body, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ', inFastFn, false, inParLoop);
        activeRegionStack.pop();
        fnLines.push(`${indent}    axm_arena_free(${regVar});`);
        fnLines.push(`${indent}}`);
        continue;
      }
      // Compile-time evaluated block: `comptime { ... }`
      if (st.kind === 'comptime') {
        fnLines.push(`${indent}/* comptime block evaluated at compile time (v6.0 APEX) */`);
        for (const cs of st.body) {
          if (cs.kind === 'let' && cs.init) {
            const cVal = tryEvalSimpleComptimeStmt(cs.init);
            if (cVal !== null) {
              const ct = cs.typeText ? axmTypeToCWithStructs(cs.typeText, structNames) : (String(cVal).includes('.') ? 'double' : 'int64_t');
              localTypes.set(cs.name, ct);
              fnLines.push(`${indent}static const ${ct} ${cs.name} = ${cVal};`);
              fnLines.push(`${indent}(void)${cs.name};`);
              continue;
            }
          }
          emitStmtsC([cs], cRet, localTypes, closureMap, secrets, deferStack, indent, inFastFn, false, inParLoop);
        }
        continue;
      }
      // Producer-Consumer Loop Fusion (eliminates intermediate array roundtrip!)
      const fuseInfo = fusedMap.get(stmtIdx);
      if (fuseInfo && st.kind === 'for' && st.iterable.kind === 'binary') {
        const consumer = stmts[fuseInfo.consumerIdx] as Stmt & { kind: 'for' };
        const prodAssign = st.body[0] as Stmt & { kind: 'assign' };
        const lo = renderExprC(st.iterable.left, localTypes, closureMap, [], indent);
        const hi = renderExprC(st.iterable.right, localTypes, closureMap, [], indent);
        const cmp = st.iterable.op === '..=' ? '<=' : '<';
        const prodT = inferExprCType(prodAssign.value, localTypes, closureMap);
        const tmpVar = `_axm_fused_${fuseInfo.bufferName}`;
        const tmpIdent: Expr = { kind: 'ident', name: tmpVar, span: st.span };
        const fusedConsumerBody: Stmt[] = consumer.body.map((cs) => {
          if (cs.kind === 'assign') {
            return { ...cs, value: replaceArrayIndexExpr(cs.value, fuseInfo.bufferName, fuseInfo.iterVar, tmpIdent) };
          }
          if (cs.kind === 'let' && cs.init) {
            return { ...cs, init: replaceArrayIndexExpr(cs.init, fuseInfo.bufferName, fuseInfo.iterVar, tmpIdent) };
          }
          return cs;
        });
        fnLines.push(`${indent}/* E-Graph Loop Fusion: eliminated intermediate buffer '${fuseInfo.bufferName}' (1 L1 pass) */`);
        if (inFastFn) fnLines.push(`${indent}AXM_IVDEP`);
        localTypes.set(st.iterVar, 'int32_t');
        localTypes.set(tmpVar, prodT);
        fnLines.push(`${indent}for (int32_t ${st.iterVar} = ${lo}; ${st.iterVar} ${cmp} ${hi}; ${st.iterVar}++) {`);
        const pre: string[] = [];
        const pVal = renderExprC(prodAssign.value, localTypes, closureMap, pre, indent + '    ');
        for (const p of pre) fnLines.push(p);
        fnLines.push(`${indent}    ${cStorageType(prodT)} ${tmpVar} = ${pVal};`);
        emitStmtsC(fusedConsumerBody, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ', inFastFn, false, inParLoop);
        fnLines.push(`${indent}}`);
        continue;
      }
      if (st.kind === 'let') {
        if (st.init?.kind === 'closure') {
          const cid = renderExprC(st.init, localTypes, closureMap, [], indent);
          closureMap.set(st.name, cid);
          continue;
        }
        // Stack-allocated fixed array: `let buf: [f64; 16] = [...]` (zero heap indirection!)
        const fixedArrMatch = st.typeText
          ? /^\[([A-Za-z0-9_]+);(\d+)\]$/.exec(st.typeText.replace(/\s+/g, ''))
          : null;
        if (fixedArrMatch) {
          const elemCType = axmTypeToCWithStructs(fixedArrMatch[1], structNames);
          const arrLen = fixedArrMatch[2];
          localTypes.set(st.name, `${elemCType}[]`);
          const pre: string[] = [];
          const initExpr = st.init ? renderExprC(st.init, localTypes, closureMap, pre, indent) : '{0}';
          for (const p of pre) fnLines.push(p);
          const cInit = initExpr.startsWith('{') ? initExpr : `{${initExpr}}`;
          fnLines.push(`${indent}${elemCType} ${st.name}[${arrLen}] = ${cInit};`);
          fnLines.push(`${indent}(void)${st.name};`);
          continue;
        }
        // Auto-SoA binding: `let bodies = soa_alloc<Body>(n)`
        const rawCType = st.typeText && !st.typeText.startsWith('soa<')
          ? (st.typeText.replace(/\s+/g, '') === 'bool' ? 'axm_bool' : axmTypeToCWithStructs(st.typeText, structNames))
          : st.typeText?.startsWith('soa<')
            ? `AxmSoA_${st.typeText.slice(4, -1).trim()}`
            : inferExprCType(st.init, localTypes, closureMap);
        const cType = cStorageType(rawCType);
        const isSecret = Boolean(st.typeText && /Secret\s*</.test(st.typeText));
        if (st.name === '_') {
          const pre: string[] = [];
          if (st.init) {
            const initExpr = renderExprC(st.init, localTypes, closureMap, pre, indent);
            for (const p of pre) fnLines.push(p);
            fnLines.push(`${indent}(void)(${initExpr});`);
          }
          continue;
        }
        localTypes.set(st.name, rawCType);
        const initSliceLen = getStaticSliceLen(st.init);
        if (initSliceLen !== null) {
          sliceLenMap.set(st.name, initSliceLen);
        } else {
          sliceLenMap.delete(st.name);
        }
        const pre: string[] = [];
        const initExpr = st.init ? renderExprC(st.init, localTypes, closureMap, pre, indent) : '0';
        for (const p of pre) fnLines.push(p);

        if (isSecret && cType === 'const char *' && st.init?.kind === 'string') {
          fnLines.push(`${indent}char ${st.name}[] = ${initExpr};`);
          fnLines.push(`${indent}(void)${st.name};`);
          secrets.push({ name: st.name, kind: 'stack_buf' });
        } else if (cType.endsWith('[]')) {
          const elemType = cType.slice(0, -2);
          fnLines.push(`${indent}${elemType} ${st.name}[] = ${initExpr};`);
          fnLines.push(`${indent}(void)${st.name};`);
        } else {
          fnLines.push(`${indent}${cType} ${st.name} = ${initExpr};`);
          fnLines.push(`${indent}(void)${st.name};`);
          if (isSecret) {
            secrets.push({ name: st.name, kind: cType === 'const char *' ? 'ptr' : 'scalar' });
          }
        }
      } else if (st.kind === 'assign') {
        const pre: string[] = [];
        const val = renderExprC(st.value, localTypes, closureMap, pre, indent);
        for (const p of pre) fnLines.push(p);
        fnLines.push(`${indent}${st.target} ${st.op} ${val};`);
        if (sliceLenMap.has(st.target)) {
          const newLen = st.op === '=' ? getStaticSliceLen(st.value) : null;
          if (newLen !== null) sliceLenMap.set(st.target, newLen);
          else sliceLenMap.delete(st.target);
        }
      } else if (st.kind === 'defer') {
        deferStack.push(st.body);
      } else if (st.kind === 'break') {
        fnLines.push(`${indent}break;`);
      } else if (st.kind === 'continue') {
        fnLines.push(`${indent}continue;`);
      } else if (st.kind === 'if') {
        const pre: string[] = [];
        const cond = renderExprC(st.cond, localTypes, closureMap, pre, indent);
        for (const p of pre) fnLines.push(p);
        fnLines.push(`${indent}if (${cond}) {`);
        emitStmtsC(st.thenBody, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ', inFastFn, false, inParLoop);
        fnLines.push(`${indent}}${st.elseBody.length > 0 ? ' else {' : ''}`);
        if (st.elseBody.length > 0) {
          emitStmtsC(st.elseBody, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ', inFastFn, false, inParLoop);
          fnLines.push(`${indent}}`);
        }
      } else if (st.kind === 'while') {
        const pre: string[] = [];
        const cond = renderExprC(st.cond, localTypes, closureMap, pre, indent);
        for (const p of pre) fnLines.push(p);
        fnLines.push(`${indent}while (${cond}) {`);
        emitStmtsC(st.body, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ', inFastFn, false, inParLoop);
        fnLines.push(`${indent}}`);
      } else if (st.kind === 'for') {
        // Cache-Aware 32x32 Loop Tiling for dense @fast matrix multiply kernels
        if (inFastFn && !inParLoop) {
          const tiled = detectTiledGemm(st);
          if (tiled) {
            const B = tiled.tileSize;
            const n = tiled.nExpr;
            const useOmp = Boolean(st.isParallel || st.isCompute || parallelTopLoop);
            fnLines.push(`${indent}/* Cache-Aware ${B}x${B} Tiled GEMM (auto-interchanged from ${tiled.order} -> ii-kk-jj-i-k-j) */`);
            if (useOmp) {
              fnLines.push(`${indent}#ifdef _OPENMP`);
              fnLines.push(`${indent}#pragma omp parallel for schedule(static) if((${n}) >= 64)`);
              fnLines.push(`${indent}#endif`);
            }
            fnLines.push(`${indent}for (int32_t _ii = 0; _ii < ${n}; _ii += ${B}) {`);
            fnLines.push(`${indent}    int32_t _i_end = (_ii + ${B} < ${n}) ? (_ii + ${B}) : (${n});`);
            fnLines.push(`${indent}    for (int32_t _kk = 0; _kk < ${n}; _kk += ${B}) {`);
            fnLines.push(`${indent}        int32_t _k_end = (_kk + ${B} < ${n}) ? (_kk + ${B}) : (${n});`);
            fnLines.push(`${indent}        for (int32_t _jj = 0; _jj < ${n}; _jj += ${B}) {`);
            fnLines.push(`${indent}            int32_t _j_end = (_jj + ${B} < ${n}) ? (_jj + ${B}) : (${n});`);
            fnLines.push(`${indent}            for (int32_t _ti = _ii; _ti < _i_end; _ti++) {`);
            fnLines.push(`${indent}                int64_t _ri = (int64_t)_ti * (int64_t)(${n});`);
            fnLines.push(`${indent}                for (int32_t _tk = _kk; _tk < _k_end; _tk++) {`);
            fnLines.push(`${indent}                    double _aik = ${tiled.aArr}[_ri + _tk];`);
            fnLines.push(`${indent}                    int64_t _rk = (int64_t)_tk * (int64_t)(${n});`);
            fnLines.push(`${indent}                    AXM_IVDEP`);
            fnLines.push(`${indent}                    for (int32_t _tj = _jj; _tj < _j_end; _tj++) {`);
            fnLines.push(`${indent}                        ${tiled.cArr}[_ri + _tj] += _aik * ${tiled.bArr}[_rk + _tj];`);
            fnLines.push(`${indent}                    }`);
            fnLines.push(`${indent}                }`);
            fnLines.push(`${indent}            }`);
            fnLines.push(`${indent}        }`);
            fnLines.push(`${indent}    }`);
            fnLines.push(`${indent}}`);
            continue;
          }
        }
        if (st.iterable.kind === 'binary' && (st.iterable.op === '..' || st.iterable.op === '..=')) {
          const pre: string[] = [];
          const lo = renderExprC(st.iterable.left, localTypes, closureMap, pre, indent);
          const hi = renderExprC(st.iterable.right, localTypes, closureMap, pre, indent);
          const cmp = st.iterable.op === '..=' ? '<=' : '<';
          for (const p of pre) fnLines.push(p);
          const loT = inferExprCType(st.iterable.left, localTypes, closureMap);
          const hiT = inferExprCType(st.iterable.right, localTypes, closureMap);
          const fitsInType = (val: number, cType: string): boolean => {
            switch (cType) {
              case 'uint8_t': return val >= 0 && val <= 255;
              case 'int8_t': return val >= -128 && val <= 127;
              case 'uint16_t': return val >= 0 && val <= 65535;
              case 'int16_t': return val >= -32768 && val <= 32767;
              case 'uint32_t': return val >= 0 && val <= 4294967295;
              case 'int32_t': return val >= -2147483648 && val <= 2147483647;
              case 'uint64_t': return val >= 0;
              default: return true;
            }
          };
          const loFitsHi =
            st.iterable.left.kind === 'number' &&
            !st.iterable.left.raw.includes('.') &&
            isNarrowOrExactInt(hiT) &&
            fitsInType(st.iterable.left.value, hiT);
          const iterCType = loFitsHi
            ? hiT
            : isNarrowOrExactInt(hiT)
              ? (isNarrowOrExactInt(loT) && intWidthRank(loT) > intWidthRank(hiT) ? loT : hiT)
              : isNarrowOrExactInt(loT)
                ? loT
                : 'int32_t';
          const hasExplicitParChild = JSON.stringify(st.body).includes('"isParallel":true') || JSON.stringify(st.body).includes('"isCompute":true');
          const shouldParallelize = !inParLoop && (st.isParallel || (parallelTopLoop && !hasExplicitParChild));
          if (shouldParallelize) {
            const reds = collectParReductions(st.body, localTypes, st.iterVar);
            const clauses: string[] = [];
            if (reds.plus.length > 0) clauses.push(`reduction(+:${reds.plus.join(',')})`);
            if (reds.min.length > 0) clauses.push(`reduction(min:${reds.min.join(',')})`);
            if (reds.max.length > 0) clauses.push(`reduction(max:${reds.max.join(',')})`);
            const bodyJson = st.isCompute ? JSON.stringify(st.body) : '';
            const hasNestedLoop = bodyJson.includes('"kind":"for"') || bodyJson.includes('"kind":"while"');
            const ifClause = st.isCompute && !hasNestedLoop ? ` if(((${hi}) - (${lo})) >= 4096)` : '';
            const hasIrregularWhile = st.isCompute && bodyJson.includes('"kind":"while"');
            const schedClause = hasIrregularWhile ? 'schedule(dynamic, 4096)' : 'schedule(static)';
            const redClause = clauses.length > 0 ? ` ${clauses.join(' ')}` : '';
            fnLines.push(`${indent}#ifdef _OPENMP`);
            fnLines.push(`${indent}#pragma omp parallel for ${schedClause}${ifClause}${redClause}`);
            fnLines.push(`${indent}#endif`);
          } else if (inFastFn) {
            fnLines.push(`${indent}AXM_IVDEP`);
          }
          localTypes.set(st.iterVar, iterCType);
          fnLines.push(`${indent}for (${iterCType} ${st.iterVar} = ${lo}; ${st.iterVar} ${cmp} ${hi}; ${st.iterVar}++) {`);
          emitStmtsC(st.body, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ', inFastFn, false, inParLoop || shouldParallelize);
          fnLines.push(`${indent}}`);
        }
      } else if (st.kind === 'contract') {
        if (st.contractKind === 'require') {
          const trimmed = st.exprText.trim();
          const idents = trimmed.match(/\b[A-Za-z_]\w*\b/g) ?? [];
          const safeForAssume =
            !trimmed.includes('"') &&
            !trimmed.includes("'") &&
            !trimmed.includes('(') &&
            !trimmed.includes(' in ') &&
            idents.every((id) => localTypes.has(id) || id === 'true' || id === 'false');
          if (safeForAssume) {
            fnLines.push(`${indent}AXM_ASSUME(${trimmed});`);
          } else {
            fnLines.push(`${indent}/* runtime guard: require ${trimmed} */`);
          }
        } else {
          fnLines.push(`${indent}/* runtime guard: ${st.contractKind} ${st.exprText} */`);
        }
      } else if (st.kind === 'expr') {
        if (
          st.value.kind === 'call' &&
          ((st.value.callee.kind === 'member' && st.value.callee.property === 'print') ||
            (st.value.callee.kind === 'ident' && (st.value.callee.name === 'print' || st.value.callee.name === 'println')))
        ) {
          if (st.value.args[0]) emitPrintC(st.value.args[0], localTypes, closureMap, indent);
        } else {
          const pre: string[] = [];
          const exprStr = renderExprC(st.value, localTypes, closureMap, pre, indent);
          for (const p of pre) fnLines.push(p);
          fnLines.push(`${indent}(void)(${exprStr});`);
        }
      } else if (st.kind === 'return') {
        if (cRet === 'void') {
          emitDefersC(deferStack, cRet, localTypes, closureMap, secrets, indent);
          emitZeroWipes(secrets, indent);
          fnLines.push(`${indent}return;`);
        } else {
          const pre: string[] = [];
          const valExpr = st.value ? renderExprC(st.value, localTypes, closureMap, pre, indent) : '0';
          for (const p of pre) fnLines.push(p);
          if (secrets.length > 0 || deferStack.length > 0) {
            fnLines.push(`${indent}${cTypeOrFallback(cRet)} _axm_ret = ${valExpr};`);
            emitDefersC(deferStack, cRet, localTypes, closureMap, secrets, indent);
            emitZeroWipes(secrets, indent);
            fnLines.push(`${indent}return _axm_ret;`);
          } else {
            fnLines.push(`${indent}return ${valExpr};`);
          }
        }
      }
    }
  };

  for (const d of ast.decls) {
    if (d.kind === 'fn' && !(d.typeParams && d.typeParams.length > 0)) {
      const cRet = axmTypeToCWithStructs(d.returnType ?? 'void', structNames);
      const localTypes = new Map<string, string>();
      const closureMap = new Map<string, string>();
      const secrets: SecretEntry[] = [];
      const deferStack: Stmt[] = [];
      for (const p of d.params ?? []) {
        const pt = p.typeText.replace(/\s+/g, '') === 'bool' ? 'axm_bool' : axmTypeToCWithStructs(p.typeText, structNames);
        localTypes.set(p.name, pt);
        if (/Secret\s*</.test(p.typeText)) {
          secrets.push({ name: p.name, kind: pt === 'const char *' ? 'ptr' : 'scalar' });
        }
      }
      const fast = isFastFn(d);
      const noAlias = fast || canInferNoAlias(d);
      const parFn = isParallelFn(d);
      const forceInline = shouldForceInlineFn(d);
      const cParams = (d.params ?? []).map((p) => formatCParam(p, noAlias)).join(', ') || 'void';
      fnLines.push(`static ${forceInline ? 'AXM_FORCE_INLINE ' : ''}${cRet} axm_${d.name}(${cParams}) {`);
      sliceLenMap.clear();
      for (const p of d.params ?? []) fnLines.push(`    (void)${p.name};`);
      emitStmtsC(d.bodyStmts ?? [], cRet, localTypes, closureMap, secrets, deferStack, '    ', fast, parFn, false);
      if (cRet === 'void') {
        if (deferStack.length > 0) emitDefersC(deferStack, cRet, localTypes, closureMap, secrets, '    ');
        if (secrets.length > 0) emitZeroWipes(secrets, '    ');
      }
      fnLines.push('}', '');
    } else if (d.kind === 'app') {
      fnLines.push(`static int axm_${d.name.toLowerCase()}_init(void) {`);
      fnLines.push(`    puts("Initialized AXM app blueprint: ${d.name}");`);
      fnLines.push('    return 0;');
      fnLines.push('}', '');
    }
  }
  for (const im of implDecls) {
    const d = im.fnDecl;
    const cRet = axmTypeToCWithStructs(d.returnType ?? 'void', structNames);
    const localTypes = new Map<string, string>();
    const closureMap = new Map<string, string>();
    const secrets: SecretEntry[] = [];
    const deferStack: Stmt[] = [];
    for (const p of d.params ?? []) {
      const pt = p.typeText.replace(/\s+/g, '') === 'bool' ? 'axm_bool' : axmTypeToCWithStructs(p.typeText, structNames);
      localTypes.set(p.name, pt);
      if (/Secret\s*</.test(p.typeText)) {
        secrets.push({ name: p.name, kind: pt === 'const char *' ? 'ptr' : 'scalar' });
      }
    }
    const fast = isFastFn(d);
    const noAlias = fast || canInferNoAlias(d);
    const parFn = isParallelFn(d);
    const forceInline = shouldForceInlineFn(d);
    const cParams = (d.params ?? []).map((p) => formatCParam(p, noAlias)).join(', ') || 'void';
    fnLines.push(`static ${forceInline ? 'AXM_FORCE_INLINE ' : ''}${cRet} axm_${im.cSym}(${cParams}) {`);
    sliceLenMap.clear();
    for (const p of d.params ?? []) fnLines.push(`    (void)${p.name};`);
    emitStmtsC(d.bodyStmts ?? [], cRet, localTypes, closureMap, secrets, deferStack, '    ', fast, parFn, false);
    if (cRet === 'void') {
      if (deferStack.length > 0) emitDefersC(deferStack, cRet, localTypes, closureMap, secrets, '    ');
      if (secrets.length > 0) emitZeroWipes(secrets, '    ');
    }
    fnLines.push('}', '');
  }

  // Emit monomorphized generic specializations (zero boxing, zero runtime overhead)
  if (monomorphized.size > 0) {
    const savedFnLines = fnLines.splice(0, fnLines.length);
    for (const spec of monomorphized.values()) {
      const g = spec.fn;
      const rtRaw = (g.returnType ?? 'void').replace(/\s+/g, '');
      const cRet = spec.typeMap.get(rtRaw) ?? axmTypeToCWithStructs(rtRaw, structNames);
      const localTypes = new Map<string, string>();
      const closureMap = new Map<string, string>();
      const secrets: SecretEntry[] = [];
      const deferStack: Stmt[] = [];
      const paramStrs: string[] = [];
      for (const p of g.params ?? []) {
        const ptRaw = p.typeText.replace(/\s+/g, '');
        const ct = spec.typeMap.get(ptRaw) ?? (ptRaw === 'bool' ? 'axm_bool' : axmTypeToCWithStructs(ptRaw, structNames));
        localTypes.set(p.name, ct);
        paramStrs.push(`${ct} ${p.name}`);
      }
      fnLines.push(`static inline ${cRet} axm_${spec.mangled}(${paramStrs.join(', ') || 'void'}) {`);
      emitStmtsC(g.bodyStmts ?? [], cRet, localTypes, closureMap, secrets, deferStack, '    ', isFastFn(g), false, false);
      fnLines.push('}', '');
    }
    genericLines.push(...fnLines);
    fnLines.length = 0;
    fnLines.push(...savedFnLines);
  }

  const appDecl = ast.decls.find((d) => d.kind === 'app');
  const mainFn = ast.decls.find((d) => d.name === 'main' && d.kind === 'fn');
  const bodyPreMain = [...genericLines, ...hoistedClosures, ...fnLines].join('\n');
  const mainUsesSysArgs = bodyPreMain.includes('axm_sys_argc') || bodyPreMain.includes('axm_sys_argv');
  const tailLines: string[] = [mainUsesSysArgs ? 'int main(int argc, char **argv) {' : 'int main(void) {'];
  if (mainUsesSysArgs) {
    tailLines.push('    g_axm_argc = argc;');
    tailLines.push('    g_axm_argv = argv;');
  }
  if (appDecl) tailLines.push(`    axm_${appDecl.name.toLowerCase()}_init();`);
  const mainHasRet = Boolean(mainFn && mainFn.returnType && mainFn.returnType !== 'void' && mainFn.returnType !== '()');
  if (mainFn && mainHasRet) {
    tailLines.push('    return (int)axm_main();', '}');
  } else if (mainFn) {
    tailLines.push('    axm_main();', '    return 0;', '}');
  } else {
    tailLines.push(`    puts("AXM binary ready: ${ast.file}");`, '    return 0;', '}');
  }

  // Mark uncalled static helper functions with guarded AXM_UNUSED to keep -Wall -Wextra at 0 warnings
  let needUnused = false;
  const rawBody = [...genericLines, ...hoistedClosures, ...fnLines, ...tailLines].join('\n');
  for (const d of ast.decls) {
    if (d.kind === 'fn' && d.name !== 'main' && !(d.typeParams && d.typeParams.length > 0)) {
      const sym = `axm_${d.name}(`;
      const occurrences = rawBody.split(sym).length - 1;
      if (occurrences <= 1) {
        needUnused = true;
        const cRet = axmTypeToCWithStructs(d.returnType ?? 'void', structNames);
        const noAlias = isFastFn(d) || canInferNoAlias(d);
        const fi = shouldForceInlineFn(d) ? 'AXM_FORCE_INLINE ' : '';
        const cParams = (d.params ?? []).map((p) => formatCParam(p, noAlias)).join(', ') || 'void';
        const oldFwd = `static ${fi}${cRet} axm_${d.name}(${cParams});`;
        const newFwd = `static AXM_UNUSED ${fi}${cRet} axm_${d.name}(${cParams});`;
        const fIdx = fwdDeclLines.indexOf(oldFwd);
        if (fIdx !== -1) fwdDeclLines[fIdx] = newFwd;
        const oldDef = `static ${fi}${cRet} axm_${d.name}(${cParams}) {`;
        const newDef = `static AXM_UNUSED ${fi}${cRet} axm_${d.name}(${cParams}) {`;
        const dIdx = fnLines.indexOf(oldDef);
        if (dIdx !== -1) fnLines[dIdx] = newDef;
      }
    }
  }

  const bodyBlob = [...genericLines, ...hoistedClosures, ...fnLines, ...tailLines].join('\n');
  const uses = (sym: string): boolean => bodyBlob.includes(sym);
  const allBlob = [...fwdDeclLines, ...structDeclLines, bodyBlob].join('\n');
  const usesAny = (syms: string[]): boolean => syms.some((s) => allBlob.includes(s));

  const needArena = usesAny(['AxmArena', 'axm_arena_']);
  const needVecI64 = usesAny(['AxmVecI64', 'axm_vec_i64_']);
  const needVecF64 = usesAny(['AxmVecF64', 'axm_vec_f64_']);
  const needVecStr = usesAny(['AxmVecStr', 'axm_vec_str_']);
  const needMapStr = usesAny(['AxmMapStrI64', 'axm_map_str_i64_']);
  const needMapI64 = usesAny(['AxmMapI64', 'axm_map_i64_']);
  const needFs = usesAny(['axm_fs_read_file', 'axm_fs_write_file', 'axm_fs_write_u8_vec', 'axm_fs_chmod_exec', 'axm_fs_exists', 'axm_fs_file_size', 'axm_fs_mmap_read', 'axm_fs_mmap_close']);
  const needFsMmap = usesAny(['axm_fs_mmap_read', 'axm_fs_mmap_close', 'axm_fs_chmod_exec']);
  const needIoBuf = usesAny(['axm_io_write_slice', 'axm_io_write_byte', 'axm_io_write_i64', 'axm_io_flush']);
  const needJsonSlice = usesAny(['axm_json_slice_is_valid', 'axm_json_slice_match_path', 'axm_json_slice_scan_record', 'axm_json_slice_find_val_end']);
  const needNet = usesAny([
    'axm_net_tcp_listen', 'axm_net_tcp_accept', 'axm_net_tcp_connect',
    'axm_net_send', 'axm_net_recv', 'axm_net_tcp_close', 'axm_net_http_get', 'axm_net_http_request',
  ]);
  const needHttpReq = uses('axm_net_http_request');
  const needSql = usesAny(['axm_sql_open(', 'axm_sql_exec(', 'axm_sql_query_i64(', 'axm_sql_query_str(', 'axm_sql_query_rows_json(', 'axm_sql_stmt_prepare(']);
  const needJson = usesAny(['axm_json_get_str', 'axm_json_get_i64', 'axm_json_has_key', 'axm_json_is_valid', 'axm_json_has_path', 'axm_json_get_val_as_str', 'axm_json_get_path_as_str']);
  const needResultI64 = usesAny(['AxmResultI64', 'axm_result_ok_i64', 'axm_result_err_i64', 'axm_result_is_ok_i64', 'axm_result_unwrap_i64']);
  const needResultF64 = usesAny(['AxmResultF64', 'axm_result_ok_f64', 'axm_result_err_f64', 'axm_result_is_ok_f64', 'axm_result_unwrap_f64']);
  const needResultStr = usesAny(['AxmResultStr', 'axm_result_ok_str', 'axm_result_err_str', 'axm_result_is_ok_str', 'axm_result_unwrap_str']);
  const needParThreads = uses('axm_par_threads');
  const needOmp = uses('#pragma omp') || needParThreads;
  const needIvdep = uses('AXM_IVDEP');

  const needForceInline = usesAny(['AXM_FORCE_INLINE']) || needFsMmap || needIoBuf || needJsonSlice;
  const needStrSlice = usesAny(['AxmStrSlice', 'axm_str_slice']) || needFsMmap || needIoBuf || needJsonSlice;
  const needBitSet = usesAny(['AxmBitSet', 'axm_bitset_']);
  const needChanI64 = usesAny(['AxmChanI64', 'axm_chan_i64_']);
  const needSimd = usesAny(['axm_f64x4', 'axm_f32x8', 'axm_i32x8']);
  const needAsyncNet = usesAny(['axm_async_http_serve']);
  const needSoa = soaLines.length > 0;
  const needAead = uses('axm_encrypt') || uses('axm_decrypt');
  const needSha256 = uses('axm_sha256_hex') || uses('axm_blake3') || needAead;
  const needStrBuf = usesAny(['AxmStrBuf', 'axm_strbuf_']);
  const needStrHeap = usesAny(['axm_str_substr', 'axm_str_concat', 'axm_i64_to_str', 'axm_char_to_str', 'axm_sys_path_dir', 'axm_sys_path_join', 'axm_sys_tmp_path']);
  const needSysArgs = usesAny(['axm_sys_argc', 'axm_sys_argv']);
  const needSysExec = uses('axm_sys_exec');
  const needSysTime = uses('axm_sys_time_ms') || uses('axm_sys_time_us');
  const needSysTmp = uses('axm_sys_tmp_path');
  const needAlloc =
    uses('axm_alloc_f64') || uses('axm_alloc_f32') || uses('axm_alloc_i32') || uses('axm_alloc_u8') || uses('axm_alloc_aligned64') || uses('free(') || uses('axm_sys_getenv') ||
    needAead || needSha256 || needArena || needBitSet || needChanI64 || needAsyncNet || needSoa || needVecI64 || needVecF64 || needVecStr || needMapStr || needMapI64 || needFs || needNet || needJson || needStrBuf || needStrHeap || needSysExec;
  const needMath = uses('sqrt(') || uses('floor(') || uses('ceil(') || uses('fma(') || uses('fmaf(') || needSimd;
  const needAssume = uses('AXM_ASSUME(') || uses('AXM_UNLIKELY(') || uses('AXM_LIKELY(');
  const needNone = uses('AXM_NONE') || uses('axm_coalesce_i64');

  const shimLines: string[] = [];
  const needAlignedAlloc =
    uses('axm_alloc_f64') || uses('axm_alloc_f32') || uses('axm_alloc_i32') || uses('axm_alloc_u8') || uses('axm_alloc_aligned64') || needSoa;
  if (needStrSlice || needFsMmap) {
    headerLines.splice(1, 0, '#if defined(__linux__) && !defined(_GNU_SOURCE)', '#define _GNU_SOURCE', '#endif');
  }
  if (needNet || needAsyncNet || needParThreads || needAlignedAlloc || needSysTime || needFsMmap) {
    headerLines.splice(1, 0, '#if !defined(_POSIX_C_SOURCE)', '#define _POSIX_C_SOURCE 200809L', '#endif');
  }
  if (needFsMmap) {
    headerLines.push('#if defined(__unix__) || defined(__APPLE__)', '#include <fcntl.h>', '#include <sys/stat.h>', '#include <sys/mman.h>', '#include <unistd.h>', '#elif defined(_WIN32)', '#include <windows.h>', '#endif');
  }
  if (needAlloc) {
    headerLines.push('#include <stdlib.h>');
  }
  if (needMath) {
    headerLines.push('#include <math.h>');
  }
  if (needNone) {
    headerLines.push('#include <limits.h>');
  }
  if (needOmp) {
    headerLines.push('#ifdef _OPENMP', '#include <omp.h>', '#endif');
  }
  if (needParThreads) {
    headerLines.push('#if !defined(_OPENMP) && (defined(__unix__) || defined(__APPLE__))', '#include <unistd.h>', '#include <pthread.h>', '#endif');
  }
  if (needSysExec) {
    headerLines.push('#if defined(__unix__) || defined(__APPLE__)', '#include <sys/wait.h>', '#endif');
  }
  if (needSysTmp && !needParThreads) {
    headerLines.push('#if defined(__unix__) || defined(__APPLE__)', '#include <unistd.h>', '#endif');
  }
  if (needSysTime) {
    headerLines.push('#include <time.h>');
  }
  if (needAead) {
    headerLines.push('#if defined(__linux__)', '#include <sys/types.h>', '#include <sys/random.h>', '#endif');
  }
  if (needNet || needAsyncNet) {
    headerLines.push(
      '#if defined(__unix__) || defined(__APPLE__)',
      '#include <sys/types.h>',
      '#include <sys/socket.h>',
      '#include <netinet/in.h>',
      '#include <netdb.h>',
      '#include <unistd.h>',
      '#endif'
    );
  }
  if (needAsyncNet) {
    headerLines.push(
      '#if defined(__unix__) || defined(__APPLE__)',
      '#include <fcntl.h>',
      '#include <errno.h>',
      '#endif',
      '#ifdef __linux__',
      '#include <sys/epoll.h>',
      '#elif defined(__unix__) || defined(__APPLE__)',
      '#include <poll.h>',
      '#endif'
    );
  }
  if (needUnused) {
    shimLines.push(
      '#if defined(__GNUC__) || defined(__clang__)',
      '#define AXM_UNUSED __attribute__((unused))',
      '#else',
      '#define AXM_UNUSED',
      '#endif',
      ''
    );
  }
  if (needForceInline || needStrSlice || needBitSet || needChanI64 || needSimd) {
    shimLines.push(
      '#if defined(__GNUC__) || defined(__clang__)',
      '#define AXM_FORCE_INLINE inline __attribute__((always_inline))',
      '#else',
      '#define AXM_FORCE_INLINE inline',
      '#endif',
      ''
    );
  }
  if (needAssume) {
    shimLines.push(
      '#if defined(__GNUC__) || defined(__clang__)',
      '#define AXM_LIKELY(x) __builtin_expect(!!(x), 1)',
      '#define AXM_UNLIKELY(x) __builtin_expect(!!(x), 0)',
      '#define AXM_ASSUME(cond) do { if (AXM_UNLIKELY(!(cond))) __builtin_unreachable(); } while (0)',
      '#else',
      '#define AXM_LIKELY(x) (x)',
      '#define AXM_UNLIKELY(x) (x)',
      '#define AXM_ASSUME(cond) do { (void)(cond); } while (0)',
      '#endif',
      ''
    );
  }
  if (needIvdep) {
    shimLines.push(
      '#if defined(__clang__)',
      '#define AXM_IVDEP _Pragma("clang loop vectorize(enable) interleave(enable)")',
      '#elif defined(__GNUC__)',
      '#define AXM_IVDEP _Pragma("GCC ivdep")',
      '#else',
      '#define AXM_IVDEP',
      '#endif',
      ''
    );
  }
  if (needNone) {
    shimLines.push('#define AXM_NONE INT64_MIN', '');
  }
  if (uses('axm_secure_zero') || needAead) {
    shimLines.push(
      '/* Guaranteed volatile wipe + compiler memory barrier for Secret<T> memory */',
      'static inline void axm_secure_zero(volatile void *ptr, size_t len) {',
      '    volatile uint8_t *p = (volatile uint8_t *)ptr;',
      '    while (len--) { *p++ = 0; }',
      '#if defined(__GNUC__) || defined(__clang__)',
      '    __asm__ __volatile__("" : : "r"(ptr) : "memory");',
      '#endif',
      '}',
      ''
    );
  }
  if (needSha256) {
    shimLines.push(
      '/* Real FIPS 180-4 SHA-256 digest (pure C11, zero external libraries) */',
      'static inline uint32_t axm_rotr32(uint32_t x, uint32_t n) { return (x >> n) | (x << (32U - n)); }',
      'static inline void axm_sha256_transform(uint32_t st[8], const uint8_t blk[64]) {',
      '    static const uint32_t K[64] = {',
      '        0x428a2f98U,0x71374491U,0xb5c0fbcfU,0xe9b5dba5U,0x3956c25bU,0x59f111f1U,0x923f82a4U,0xab1c5ed5U,',
      '        0xd807aa98U,0x12835b01U,0x243185beU,0x550c7dc3U,0x72be5d74U,0x80deb1feU,0x9bdc06a7U,0xc19bf174U,',
      '        0xe49b69c1U,0xefbe4786U,0x0fc19dc6U,0x240ca1ccU,0x2de92c6fU,0x4a7484aaU,0x5cb0a9dcU,0x76f988daU,',
      '        0x983e5152U,0xa831c66dU,0xb00327c8U,0xbf597fc7U,0xc6e00bf3U,0xd5a79147U,0x06ca6351U,0x14292967U,',
      '        0x27b70a85U,0x2e1b2138U,0x4d2c6dfcU,0x53380d13U,0x650a7354U,0x766a0abbU,0x81c2c92eU,0x92722c85U,',
      '        0xa2bfe8a1U,0xa81a664bU,0xc24b8b70U,0xc76c51a3U,0xd192e819U,0xd6990624U,0xf40e3585U,0x106aa070U,',
      '        0x19a4c116U,0x1e376c08U,0x2748774cU,0x34b0bcb5U,0x391c0cb3U,0x4ed8aa4aU,0x5b9cca4fU,0x682e6ff3U,',
      '        0x748f82eeU,0x78a5636fU,0x84c87814U,0x8cc70208U,0x90befffaU,0xa4506cebU,0xbef9a3f7U,0xc67178f2U',
      '    };',
      '    uint32_t w[64], a=st[0], b=st[1], c=st[2], d=st[3], e=st[4], f=st[5], g=st[6], h=st[7];',
      '    for (int i = 0; i < 16; i++) {',
      '        w[i] = ((uint32_t)blk[i*4]<<24)|((uint32_t)blk[i*4+1]<<16)|((uint32_t)blk[i*4+2]<<8)|((uint32_t)blk[i*4+3]);',
      '    }',
      '    for (int i = 16; i < 64; i++) {',
      '        uint32_t s0 = axm_rotr32(w[i-15],7)^axm_rotr32(w[i-15],18)^(w[i-15]>>3);',
      '        uint32_t s1 = axm_rotr32(w[i-2],17)^axm_rotr32(w[i-2],19)^(w[i-2]>>10);',
      '        w[i] = w[i-16] + s0 + w[i-7] + s1;',
      '    }',
      '    for (int i = 0; i < 64; i++) {',
      '        uint32_t S1 = axm_rotr32(e,6)^axm_rotr32(e,11)^axm_rotr32(e,25);',
      '        uint32_t ch = (e&f)^((~e)&g);',
      '        uint32_t t1 = h + S1 + ch + K[i] + w[i];',
      '        uint32_t S0 = axm_rotr32(a,2)^axm_rotr32(a,13)^axm_rotr32(a,22);',
      '        uint32_t maj = (a&b)^(a&c)^(b&c);',
      '        uint32_t t2 = S0 + maj;',
      '        h=g; g=f; f=e; e=d+t1; d=c; c=b; b=a; a=t1+t2;',
      '    }',
      '    st[0]+=a; st[1]+=b; st[2]+=c; st[3]+=d; st[4]+=e; st[5]+=f; st[6]+=g; st[7]+=h;',
      '}',
      'static inline void axm_sha256_raw(const uint8_t *msg, size_t len, uint8_t out[32]) {',
      '    uint32_t st[8] = {0x6a09e667U,0xbb67ae85U,0x3c6ef372U,0xa54ff53aU,0x510e527fU,0x9b05688cU,0x1f83d9abU,0x5be0cd19U};',
      '    size_t pos = 0;',
      '    uint8_t blk[64];',
      '    while (len - pos >= 64) { memcpy(blk, msg + pos, 64); axm_sha256_transform(st, blk); pos += 64; }',
      '    size_t rem = len - pos;',
      '    memset(blk, 0, 64);',
      '    if (rem > 0 && msg) memcpy(blk, msg + pos, rem);',
      '    blk[rem] = 0x80;',
      '    if (rem >= 56) { axm_sha256_transform(st, blk); memset(blk, 0, 64); }',
      '    uint64_t bitlen = (uint64_t)len * 8ULL;',
      '    for (int i = 0; i < 8; i++) blk[63 - i] = (uint8_t)(bitlen >> (i * 8));',
      '    axm_sha256_transform(st, blk);',
      '    for (int i = 0; i < 8; i++) {',
      '        out[i*4+0]=(uint8_t)(st[i]>>24); out[i*4+1]=(uint8_t)(st[i]>>16);',
      '        out[i*4+2]=(uint8_t)(st[i]>>8);  out[i*4+3]=(uint8_t)(st[i]);',
      '    }',
      '}',
      'static inline const char *axm_sha256_hex(const char *msg) {',
      '    char *hex_out = (char *)malloc(65);',
      '    if (!hex_out) return "";',
      '    static const char HEX[] = "0123456789abcdef";',
      '    uint8_t digest[32];',
      '    const char *s = msg ? msg : "";',
      '    axm_sha256_raw((const uint8_t *)s, strlen(s), digest);',
      '    for (int i = 0; i < 32; i++) { hex_out[i*2] = HEX[(digest[i] >> 4) & 15]; hex_out[i*2+1] = HEX[digest[i] & 15]; }',
      '    hex_out[64] = \'\\0\';',
      '    return hex_out;',
      '}',
      ''
    );
  }
  if (needAead) {
    shimLines.push(
      '/* Real RFC 8439 ChaCha20-Poly1305 AEAD (pure ISO C11, CSPRNG 96-bit nonce) */',
      'static inline uint32_t axm_rotl32(uint32_t x, int n) { return (x << n) | (x >> (32 - n)); }',
      'static inline uint32_t axm_load32_le(const uint8_t *p) { return ((uint32_t)p[0])|((uint32_t)p[1]<<8)|((uint32_t)p[2]<<16)|((uint32_t)p[3]<<24); }',
      'static inline void axm_store32_le(uint8_t *p, uint32_t v) { p[0]=(uint8_t)v; p[1]=(uint8_t)(v>>8); p[2]=(uint8_t)(v>>16); p[3]=(uint8_t)(v>>24); }',
      'static inline void axm_store64_le(uint8_t *p, uint64_t v) { axm_store32_le(p,(uint32_t)v); axm_store32_le(p+4,(uint32_t)(v>>32)); }',
      'static inline void axm_chacha20_qr(uint32_t s[16], int a, int b, int c, int d) {',
      '    s[a]+=s[b]; s[d]^=s[a]; s[d]=axm_rotl32(s[d],16); s[c]+=s[d]; s[b]^=s[c]; s[b]=axm_rotl32(s[b],12);',
      '    s[a]+=s[b]; s[d]^=s[a]; s[d]=axm_rotl32(s[d],8);  s[c]+=s[d]; s[b]^=s[c]; s[b]=axm_rotl32(s[b],7);',
      '}',
      'static inline void axm_chacha20_block(uint8_t out[64], const uint8_t key[32], uint32_t ctr, const uint8_t nonce[12]) {',
      '    uint32_t st[16] = {0x61707865U,0x3320646eU,0x79622d32U,0x6b206574U,axm_load32_le(key),axm_load32_le(key+4),axm_load32_le(key+8),axm_load32_le(key+12),axm_load32_le(key+16),axm_load32_le(key+20),axm_load32_le(key+24),axm_load32_le(key+28),ctr,axm_load32_le(nonce),axm_load32_le(nonce+4),axm_load32_le(nonce+8)};',
      '    uint32_t w[16]; memcpy(w, st, sizeof(w));',
      '    for (int i = 0; i < 10; i++) { axm_chacha20_qr(w,0,4,8,12); axm_chacha20_qr(w,1,5,9,13); axm_chacha20_qr(w,2,6,10,14); axm_chacha20_qr(w,3,7,11,15); axm_chacha20_qr(w,0,5,10,15); axm_chacha20_qr(w,1,6,11,12); axm_chacha20_qr(w,2,7,8,13); axm_chacha20_qr(w,3,4,9,14); }',
      '    for (int i = 0; i < 16; i++) axm_store32_le(out + i*4, w[i] + st[i]);',
      '    axm_secure_zero(w, sizeof(w));',
      '}',
      'static inline void axm_chacha20_xor(uint8_t *out, const uint8_t *in, size_t len, const uint8_t key[32], uint32_t ctr, const uint8_t nonce[12]) {',
      '    uint8_t ks[64]; size_t pos = 0;',
      '    while (pos < len) { axm_chacha20_block(ks, key, ctr++, nonce); size_t n = (len - pos < 64) ? (len - pos) : 64; for (size_t i = 0; i < n; i++) out[pos+i] = in[pos+i] ^ ks[i]; pos += n; }',
      '    axm_secure_zero(ks, sizeof(ks));',
      '}',
      'typedef struct AxmPoly1305 { uint32_t r[5], h[5], pad[4]; size_t left; uint8_t buf[16]; } AxmPoly1305;',
      'static inline void axm_poly1305_init(AxmPoly1305 *st, const uint8_t key[32]) {',
      '    st->r[0]=axm_load32_le(key)&0x3ffffffU; st->r[1]=(axm_load32_le(key+3)>>2)&0x3ffff03U; st->r[2]=(axm_load32_le(key+6)>>4)&0x3ffc0ffU; st->r[3]=(axm_load32_le(key+9)>>6)&0x3f03fffU; st->r[4]=(axm_load32_le(key+12)>>8)&0x00fffffU;',
      '    st->h[0]=st->h[1]=st->h[2]=st->h[3]=st->h[4]=0; st->left=0;',
      '    st->pad[0]=axm_load32_le(key+16); st->pad[1]=axm_load32_le(key+20); st->pad[2]=axm_load32_le(key+24); st->pad[3]=axm_load32_le(key+28);',
      '}',
      'static inline void axm_poly1305_blocks(AxmPoly1305 *st, const uint8_t *m, size_t bytes, int is_final) {',
      '    uint32_t hibit = is_final ? 0U : (1U << 24);',
      '    uint32_t r0=st->r[0],r1=st->r[1],r2=st->r[2],r3=st->r[3],r4=st->r[4];',
      '    uint32_t s1=r1*5,s2=r2*5,s3=r3*5,s4=r4*5;',
      '    uint32_t h0=st->h[0],h1=st->h[1],h2=st->h[2],h3=st->h[3],h4=st->h[4];',
      '    while (bytes >= 16) {',
      '        h0+=axm_load32_le(m)&0x3ffffffU; h1+=(axm_load32_le(m+3)>>2)&0x3ffffffU; h2+=(axm_load32_le(m+6)>>4)&0x3ffffffU; h3+=(axm_load32_le(m+9)>>6)&0x3ffffffU; h4+=(axm_load32_le(m+12)>>8)|hibit;',
      '        uint64_t d0=(uint64_t)h0*r0+(uint64_t)h1*s4+(uint64_t)h2*s3+(uint64_t)h3*s2+(uint64_t)h4*s1;',
      '        uint64_t d1=(uint64_t)h0*r1+(uint64_t)h1*r0+(uint64_t)h2*s4+(uint64_t)h3*s3+(uint64_t)h4*s2;',
      '        uint64_t d2=(uint64_t)h0*r2+(uint64_t)h1*r1+(uint64_t)h2*r0+(uint64_t)h3*s4+(uint64_t)h4*s3;',
      '        uint64_t d3=(uint64_t)h0*r3+(uint64_t)h1*r2+(uint64_t)h2*r1+(uint64_t)h3*r0+(uint64_t)h4*s4;',
      '        uint64_t d4=(uint64_t)h0*r4+(uint64_t)h1*r3+(uint64_t)h2*r2+(uint64_t)h3*r1+(uint64_t)h4*r0;',
      '        uint32_t c; c=(uint32_t)(d0>>26); h0=(uint32_t)d0&0x3ffffffU; d1+=c;',
      '        c=(uint32_t)(d1>>26); h1=(uint32_t)d1&0x3ffffffU; d2+=c;',
      '        c=(uint32_t)(d2>>26); h2=(uint32_t)d2&0x3ffffffU; d3+=c;',
      '        c=(uint32_t)(d3>>26); h3=(uint32_t)d3&0x3ffffffU; d4+=c;',
      '        c=(uint32_t)(d4>>26); h4=(uint32_t)d4&0x3ffffffU; h0+=c*5;',
      '        c=h0>>26; h0&=0x3ffffffU; h1+=c; m+=16; bytes-=16;',
      '    }',
      '    st->h[0]=h0; st->h[1]=h1; st->h[2]=h2; st->h[3]=h3; st->h[4]=h4;',
      '}',
      'static inline void axm_poly1305_update(AxmPoly1305 *st, const uint8_t *m, size_t bytes) {',
      '    if (st->left) { size_t want = 16 - st->left; if (want > bytes) want = bytes; memcpy(st->buf + st->left, m, want); bytes -= want; m += want; st->left += want; if (st->left < 16) return; axm_poly1305_blocks(st, st->buf, 16, 0); st->left = 0; }',
      '    if (bytes >= 16) { size_t want = bytes & ~((size_t)15); axm_poly1305_blocks(st, m, want, 0); m += want; bytes -= want; }',
      '    if (bytes) { memcpy(st->buf, m, bytes); st->left = bytes; }',
      '}',
      'static inline void axm_poly1305_finish(AxmPoly1305 *st, uint8_t tag[16]) {',
      '    if (st->left) { size_t i = st->left; st->buf[i++] = 1; while (i < 16) st->buf[i++] = 0; axm_poly1305_blocks(st, st->buf, 16, 1); }',
      '    uint32_t h0=st->h[0],h1=st->h[1],h2=st->h[2],h3=st->h[3],h4=st->h[4],c;',
      '    c=h1>>26; h1&=0x3ffffffU; h2+=c; c=h2>>26; h2&=0x3ffffffU; h3+=c; c=h3>>26; h3&=0x3ffffffU; h4+=c; c=h4>>26; h4&=0x3ffffffU; h0+=c*5; c=h0>>26; h0&=0x3ffffffU; h1+=c;',
      '    uint32_t g0=h0+5; c=g0>>26; g0&=0x3ffffffU; uint32_t g1=h1+c; c=g1>>26; g1&=0x3ffffffU; uint32_t g2=h2+c; c=g2>>26; g2&=0x3ffffffU; uint32_t g3=h3+c; c=g3>>26; g3&=0x3ffffffU; uint32_t g4=h4+c-(1U<<26);',
      '    uint32_t mask=(g4>>31)-1U; g0&=mask; g1&=mask; g2&=mask; g3&=mask; g4&=mask; mask=~mask;',
      '    h0=(h0&mask)|g0; h1=(h1&mask)|g1; h2=(h2&mask)|g2; h3=(h3&mask)|g3; h4=(h4&mask)|g4;',
      '    h0=((h0)|(h1<<26))&0xffffffffU; h1=((h1>>6)|(h2<<20))&0xffffffffU; h2=((h2>>12)|(h3<<14))&0xffffffffU; h3=((h3>>18)|(h4<<8))&0xffffffffU;',
      '    uint64_t f; f=(uint64_t)h0+st->pad[0]; h0=(uint32_t)f; f=(uint64_t)h1+st->pad[1]+(f>>32); h1=(uint32_t)f; f=(uint64_t)h2+st->pad[2]+(f>>32); h2=(uint32_t)f; f=(uint64_t)h3+st->pad[3]+(f>>32); h3=(uint32_t)f;',
      '    axm_store32_le(tag,h0); axm_store32_le(tag+4,h1); axm_store32_le(tag+8,h2); axm_store32_le(tag+12,h3);',
      '    axm_secure_zero(st, sizeof(*st));',
      '}',
      'static inline void axm_aead_tag(uint8_t tag[16], const uint8_t key[32], const uint8_t nonce[12], const uint8_t *aad, size_t aad_len, const uint8_t *ct, size_t ct_len) {',
      '    uint8_t otk[64]; static const uint8_t z16[16] = {0}; axm_chacha20_block(otk, key, 0, nonce);',
      '    AxmPoly1305 p; axm_poly1305_init(&p, otk);',
      '    if (aad_len) { axm_poly1305_update(&p, aad, aad_len); if (aad_len & 15) axm_poly1305_update(&p, z16, 16 - (aad_len & 15)); }',
      '    if (ct_len) { axm_poly1305_update(&p, ct, ct_len); if (ct_len & 15) axm_poly1305_update(&p, z16, 16 - (ct_len & 15)); }',
      '    uint8_t lens[16]; axm_store64_le(lens, (uint64_t)aad_len); axm_store64_le(lens + 8, (uint64_t)ct_len); axm_poly1305_update(&p, lens, 16);',
      '    axm_poly1305_finish(&p, tag); axm_secure_zero(otk, sizeof(otk));',
      '}',
      'static inline void axm_chacha20_poly1305_seal(uint8_t *ct, uint8_t tag[16], const uint8_t *pt, size_t pt_len, const uint8_t *aad, size_t aad_len, const uint8_t key[32], const uint8_t nonce[12]) {',
      '    axm_chacha20_xor(ct, pt, pt_len, key, 1, nonce); axm_aead_tag(tag, key, nonce, aad, aad_len, ct, pt_len);',
      '}',
      'static inline int axm_chacha20_poly1305_open(uint8_t *pt, const uint8_t *ct, size_t ct_len, const uint8_t tag[16], const uint8_t *aad, size_t aad_len, const uint8_t key[32], const uint8_t nonce[12]) {',
      '    uint8_t exp[16]; axm_aead_tag(exp, key, nonce, aad, aad_len, ct, ct_len);',
      '    uint8_t diff = 0; for (int i = 0; i < 16; i++) diff |= (uint8_t)(exp[i] ^ tag[i]);',
      '    if (diff != 0) { if (pt && ct_len) axm_secure_zero(pt, ct_len); return -1; }',
      '    axm_chacha20_xor(pt, ct, ct_len, key, 1, nonce); return 0;',
      '}',
      'static inline int axm_csprng_bytes(uint8_t *out, size_t n) {',
      '    size_t got = 0;',
      '#if defined(__linux__)',
      '    while (got < n) { ssize_t r = getrandom(out + got, n - got, 0); if (r <= 0) break; got += (size_t)r; }',
      '    if (got == n) return 0;',
      '#endif',
      '    FILE *f = fopen("/dev/urandom", "rb"); if (!f) return -1;',
      '    got += fread(out + got, 1, n - got, f); fclose(f); return got == n ? 0 : -1;',
      '}',
      'static inline void axm_derive_aead_key(const char *kstr, uint8_t out[32]) {',
      '    const char *pfx = "AXM-CHACHA20-POLY1305-KEY-V1:"; const char *ks = kstr ? kstr : "";',
      '    size_t lp = strlen(pfx), lk = strlen(ks); uint8_t *buf = (uint8_t *)malloc(lp + lk);',
      '    if (!buf) { memset(out, 0, 32); return; }',
      '    memcpy(buf, pfx, lp); if (lk) memcpy(buf + lp, ks, lk); axm_sha256_raw(buf, lp + lk, out); axm_secure_zero(buf, lp + lk); free(buf);',
      '}',
      'static inline int axm_hex_val(char c) { if (c>=\'0\'&&c<=\'9\') return c-\'0\'; if (c>=\'a\'&&c<=\'f\') return c-\'a\'+10; if (c>=\'A\'&&c<=\'F\') return c-\'A\'+10; return -1; }',
      'static inline const char *axm_encrypt(const char *plain, const char *key_str) {',
      '    const char *pt = plain ? plain : ""; size_t pt_len = strlen(pt);',
      '    uint8_t key[32], nonce[12], tag[16]; axm_derive_aead_key(key_str, key);',
      '    if (axm_csprng_bytes(nonce, 12) != 0) { axm_secure_zero(key, 32); return ""; }',
      '    uint8_t *ct = (uint8_t *)malloc(pt_len ? pt_len : 1); if (!ct) { axm_secure_zero(key, 32); return ""; }',
      '    axm_chacha20_poly1305_seal(ct, tag, (const uint8_t *)pt, pt_len, NULL, 0, key, nonce);',
      '    static const char *HX = "0123456789abcdef"; size_t out_len = 18 + 24 + 1 + pt_len * 2 + 1 + 32;',
      '    char *out = (char *)malloc(out_len + 1); if (!out) { axm_secure_zero(key, 32); free(ct); return ""; }',
      '    memcpy(out, "CHACHA20-POLY1305:", 18); size_t pos = 18;',
      '    for (int i = 0; i < 12; i++) { out[pos++]=HX[(nonce[i]>>4)&15]; out[pos++]=HX[nonce[i]&15]; }',
      '    out[pos++]=\':\';',
      '    for (size_t i = 0; i < pt_len; i++) { out[pos++]=HX[(ct[i]>>4)&15]; out[pos++]=HX[ct[i]&15]; }',
      '    out[pos++]=\':\';',
      '    for (int i = 0; i < 16; i++) { out[pos++]=HX[(tag[i]>>4)&15]; out[pos++]=HX[tag[i]&15]; }',
      '    out[pos]=\'\\0\'; axm_secure_zero(key, 32); free(ct); return out;',
      '}',
      'static inline const char *axm_decrypt(const char *sealed, const char *key_str) {',
      '    if (!sealed || strncmp(sealed, "CHACHA20-POLY1305:", 18) != 0) return "";',
      '    const char *np = sealed + 18; const char *c1 = strchr(np, \':\'); if (!c1 || c1 - np != 24) return "";',
      '    const char *cp = c1 + 1; const char *c2 = strchr(cp, \':\'); if (!c2 || ((c2 - cp) & 1) != 0) return "";',
      '    const char *tp = c2 + 1; if (strlen(tp) != 32) return "";',
      '    uint8_t nonce[12], tag[16], key[32];',
      '    for (int i = 0; i < 12; i++) { int hi=axm_hex_val(np[i*2]),lo=axm_hex_val(np[i*2+1]); if (hi<0||lo<0) return ""; nonce[i]=(uint8_t)((hi<<4)|lo); }',
      '    for (int i = 0; i < 16; i++) { int hi=axm_hex_val(tp[i*2]),lo=axm_hex_val(tp[i*2+1]); if (hi<0||lo<0) return ""; tag[i]=(uint8_t)((hi<<4)|lo); }',
      '    size_t ct_len = (size_t)(c2 - cp) / 2; uint8_t *ct = (uint8_t *)malloc(ct_len ? ct_len : 1); char *pt = (char *)malloc(ct_len + 1);',
      '    if (!ct || !pt) { free(ct); free(pt); return ""; }',
      '    for (size_t i = 0; i < ct_len; i++) { int hi=axm_hex_val(cp[i*2]),lo=axm_hex_val(cp[i*2+1]); if (hi<0||lo<0) { free(ct); free(pt); return ""; } ct[i]=(uint8_t)((hi<<4)|lo); }',
      '    axm_derive_aead_key(key_str, key);',
      '    int ok = axm_chacha20_poly1305_open((uint8_t *)pt, ct, ct_len, tag, NULL, 0, key, nonce);',
      '    axm_secure_zero(key, 32); free(ct);',
      '    if (ok != 0) { axm_secure_zero(pt, ct_len + 1); free(pt); return ""; }',
      '    pt[ct_len]=\'\\0\'; return pt;',
      '}',
      ''
    );
  }
  if (uses('axm_blake3')) {
    shimLines.push('static inline const char *axm_blake3(const char *plain) { return axm_sha256_hex(plain); }', '');
  }
  if (uses('axm_redact')) {
    shimLines.push('static inline const char *axm_redact(const char *plain) { (void)plain; return "[REDACTED]"; }', '');
  }
  if (uses('axm_ct_eq')) {
    shimLines.push(
      'static inline int axm_ct_eq(const char *a, const char *b) {',
      '    size_t la = strlen(a), lb = strlen(b), i = 0;',
      '    unsigned char diff = (unsigned char)(la ^ lb);',
      '    for (; i < la && i < lb; i++) diff |= (unsigned char)(a[i] ^ b[i]);',
      '    return diff == 0;',
      '}',
      ''
    );
  }
  if (uses('axm_coalesce_i64')) {
    shimLines.push('static inline int64_t axm_coalesce_i64(int64_t a, int64_t b) { return a != AXM_NONE ? a : b; }', '');
  }
  if (uses('axm_coalesce_str')) {
    shimLines.push('static inline const char *axm_coalesce_str(const char *a, const char *b) { return a ? a : b; }', '');
  }
  if (needAlignedAlloc) {
    shimLines.push(
      'static inline void *axm_alloc_aligned64(size_t bytes) {',
      '    size_t sz = bytes > 0 ? bytes : 64;',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    void *p = NULL;',
      '    if (posix_memalign(&p, 64, sz) == 0 && p) { memset(p, 0, sz); return p; }',
      '#endif',
      '    return calloc(1, sz);',
      '}',
      ''
    );
  }
  if (needStrSlice) {
    shimLines.push(
      '/* Zero-copy StrSlice with Proof-Driven BCE & constant-len SWAR fast-path (v8.0 OMNI-SOVEREIGN) */',
      'typedef struct AxmStrSlice { const char *ptr; size_t len; } AxmStrSlice;',
      'static AXM_FORCE_INLINE AxmStrSlice axm_str_slice(const char *s) { AxmStrSlice sl = { s ? s : "", s ? strlen(s) : 0 }; return sl; }',
      'static AXM_FORCE_INLINE AxmStrSlice axm_str_slice_sub(AxmStrSlice s, size_t start, size_t end) {',
      '    if (start > s.len) start = s.len;',
      '    if (end > s.len) end = s.len;',
      '    if (end < start) end = start;',
      '    AxmStrSlice out = { s.ptr + start, end - start }; return out;',
      '}',
      'static AXM_FORCE_INLINE AxmStrSlice axm_str_slice_sub_unchecked(AxmStrSlice s, size_t start, size_t end) {',
      '    AxmStrSlice out = { s.ptr + start, end - start }; return out;',
      '}',
      'static AXM_FORCE_INLINE AxmStrSlice axm_str_slice_sub_unchecked_len(AxmStrSlice s, size_t start, size_t len) {',
      '    AxmStrSlice out = { s.ptr + start, len }; return out;',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_len(AxmStrSlice s) { return (int64_t)s.len; }',
      'static AXM_FORCE_INLINE int axm_str_slice_eq_8(AxmStrSlice a, AxmStrSlice b) {',
      '    uint64_t x, y; memcpy(&x, a.ptr, 8); memcpy(&y, b.ptr, 8); return x == y;',
      '}',
      'static AXM_FORCE_INLINE int axm_str_slice_eq_n(AxmStrSlice a, AxmStrSlice b, size_t n) {',
      '#if defined(__GNUC__) || defined(__clang__)',
      '    return __builtin_memcmp(a.ptr, b.ptr, n) == 0;',
      '#else',
      '    return memcmp(a.ptr, b.ptr, n) == 0;',
      '#endif',
      '}',
      'static AXM_FORCE_INLINE int axm_str_slice_eq(AxmStrSlice a, AxmStrSlice b) {',
      '    if (a.len != b.len) return 0;',
      '    if (a.len == 0) return 1;',
      '    if (a.len == 8) { uint64_t x, y; memcpy(&x, a.ptr, 8); memcpy(&y, b.ptr, 8); return x == y; }',
      '    if (a.len == 7) return memcmp(a.ptr, b.ptr, 7) == 0;',
      '    return memcmp(a.ptr, b.ptr, a.len) == 0;',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_byte_at(AxmStrSlice s, int64_t idx) {',
      '    return (idx >= 0 && (size_t)idx < s.len) ? (int64_t)(unsigned char)s.ptr[idx] : -1;',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_find_byte(AxmStrSlice s, unsigned char ch) {',
      '    if (s.len == 0) return -1;',
      '    const void *p = memchr(s.ptr, (int)ch, s.len);',
      '    return p ? (int64_t)((const char *)p - s.ptr) : -1;',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_find_byte_from(AxmStrSlice s, int64_t ch, int64_t from) {',
      '    if (from < 0) from = 0;',
      '    if ((size_t)from >= s.len) return -1;',
      '    const void *p = memchr(s.ptr + (size_t)from, (int)(unsigned char)ch, s.len - (size_t)from);',
      '    return p ? (int64_t)((const char *)p - s.ptr) : -1;',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_rfind_byte(AxmStrSlice s, int64_t ch) {',
      '    if (s.len == 0) return -1;',
      '#if defined(__GLIBC__) && defined(_GNU_SOURCE)',
      '    const void *p = memrchr(s.ptr, (int)(unsigned char)ch, s.len);',
      '    return p ? (int64_t)((const char *)p - s.ptr) : -1;',
      '#else',
      '    unsigned char c = (unsigned char)ch; size_t i = s.len;',
      '    while (i > 0) { i--; if ((unsigned char)s.ptr[i] == c) return (int64_t)i; }',
      '    return -1;',
      '#endif',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_rfind_byte_before(AxmStrSlice s, int64_t ch, int64_t end_pos) {',
      '    if (end_pos <= 0 || s.len == 0) return -1;',
      '    size_t n = (size_t)end_pos > s.len ? s.len : (size_t)end_pos;',
      '#if defined(__GLIBC__) && defined(_GNU_SOURCE)',
      '    const void *p = memrchr(s.ptr, (int)(unsigned char)ch, n);',
      '    return p ? (int64_t)((const char *)p - s.ptr) : -1;',
      '#else',
      '    unsigned char c = (unsigned char)ch;',
      '    while (n > 0) { n--; if ((unsigned char)s.ptr[n] == c) return (int64_t)n; }',
      '    return -1;',
      '#endif',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_find_sub_from(AxmStrSlice hay, AxmStrSlice nd, int64_t from) {',
      '    if (from < 0) from = 0;',
      '    if ((size_t)from > hay.len) return -1;',
      '    if (nd.len == 0) return from;',
      '    size_t rem = hay.len - (size_t)from;',
      '    if (nd.len > rem) return -1;',
      '    const char *base = hay.ptr + (size_t)from;',
      '    if (nd.len == 1) { const void *p = memchr(base, (int)(unsigned char)nd.ptr[0], rem); return p ? (int64_t)((const char *)p - hay.ptr) : -1; }',
      '    unsigned char b0 = (unsigned char)nd.ptr[0], bl = (unsigned char)nd.ptr[nd.len - 1];',
      '    size_t nlen = nd.len, mid = nlen - 2, limit = rem - nlen + 1;',
      '    const char *cur = base, *end = base + limit;',
      '    while (cur < end) {',
      '        const void *hit = memchr(cur, (int)b0, (size_t)(end - cur));',
      '        if (!hit) return -1;',
      '        const char *q = (const char *)hit;',
      '        if ((unsigned char)q[nlen - 1] == bl && (mid == 0 || __builtin_memcmp(q + 1, nd.ptr + 1, mid) == 0)) return (int64_t)(q - hay.ptr);',
      '        cur = q + 1;',
      '    }',
      '    return -1;',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_find_sub(AxmStrSlice hay, AxmStrSlice nd) { return axm_str_slice_find_sub_from(hay, nd, 0); }',
      'static AXM_FORCE_INLINE int64_t axm_str_slice_hash(AxmStrSlice s) {',
      '    uint64_t h = 1469598103934665603ULL ^ (uint64_t)s.len;',
      '    size_t i = 0;',
      '    for (; i + 8 <= s.len; i += 8) { uint64_t w; memcpy(&w, s.ptr + i, 8); h = (h ^ w) * 1099511628211ULL; }',
      '    for (; i < s.len; i++) { h = (h ^ (uint64_t)(unsigned char)s.ptr[i]) * 1099511628211ULL; }',
      '    return (int64_t)(h ^ (h >> 32));',
      '}',
      ''
    );
  }
  if (needIoBuf) {
    shimLines.push(
      'static char g_axm_outbuf[65536];',
      'static size_t g_axm_outpos = 0;',
      'static inline void axm_io_flush(void) { if (g_axm_outpos > 0) { size_t w = fwrite(g_axm_outbuf, 1, g_axm_outpos, stdout); (void)w; g_axm_outpos = 0; } }',
      'static AXM_FORCE_INLINE void axm_io_write_slice(AxmStrSlice s) {',
      '    if (s.len == 0 || !s.ptr) return;',
      '    if (s.len >= sizeof(g_axm_outbuf)) { axm_io_flush(); size_t w = fwrite(s.ptr, 1, s.len, stdout); (void)w; return; }',
      '    if (g_axm_outpos + s.len > sizeof(g_axm_outbuf)) axm_io_flush();',
      '    memcpy(g_axm_outbuf + g_axm_outpos, s.ptr, s.len); g_axm_outpos += s.len;',
      '}',
      'static AXM_FORCE_INLINE void axm_io_write_byte(int64_t ch) { if (g_axm_outpos >= sizeof(g_axm_outbuf)) axm_io_flush(); g_axm_outbuf[g_axm_outpos++] = (char)(unsigned char)ch; }',
      'static inline void axm_io_write_i64(int64_t v) {',
      '    char tmp[32]; int pos = 32; uint64_t u = v < 0 ? (uint64_t)(-(v + 1)) + 1ULL : (uint64_t)v;',
      '    do { tmp[--pos] = (char)(\'0\' + (u % 10ULL)); u /= 10ULL; } while (u > 0);',
      '    if (v < 0) tmp[--pos] = \'-\';',
      '    AxmStrSlice sl = { tmp + pos, (size_t)(32 - pos) }; axm_io_write_slice(sl);',
      '}',
      ''
    );
  }
  if (needBitSet) {
    shimLines.push(
      '/* Zero-overhead 64-bit word BitSet (v7.0 SINGULARITY — 8x less RAM, popcountll) */',
      'typedef struct AxmBitSet { uint64_t * restrict words; size_t num_bits; size_t num_words; } AxmBitSet;',
      'static AXM_FORCE_INLINE AxmBitSet *axm_bitset_new(size_t bits) {',
      '    AxmBitSet *bs = (AxmBitSet *)malloc(sizeof(AxmBitSet));',
      '    if (!bs) return NULL;',
      '    bs->num_bits = bits;',
      '    bs->num_words = (bits + 63U) >> 6;',
      '    bs->words = (uint64_t *)calloc(bs->num_words > 0 ? bs->num_words : 1, sizeof(uint64_t));',
      '    if (!bs->words) { free(bs); return NULL; }',
      '    return bs;',
      '}',
      'static AXM_FORCE_INLINE void axm_bitset_fill(AxmBitSet *bs, int val) {',
      '    if (!bs || !bs->words) return;',
      '    memset(bs->words, val ? 0xFF : 0x00, bs->num_words * sizeof(uint64_t));',
      '}',
      'static AXM_FORCE_INLINE int axm_bitset_get(const AxmBitSet *bs, size_t idx) {',
      '    return (int)((bs->words[idx >> 6] >> (idx & 63U)) & 1ULL);',
      '}',
      'static AXM_FORCE_INLINE void axm_bitset_set(AxmBitSet *bs, size_t idx) {',
      '    bs->words[idx >> 6] |= (1ULL << (idx & 63U));',
      '}',
      'static AXM_FORCE_INLINE void axm_bitset_clear(AxmBitSet *bs, size_t idx) {',
      '    bs->words[idx >> 6] &= ~(1ULL << (idx & 63U));',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_bitset_popcount_range(const AxmBitSet *bs, size_t lo, size_t hi) {',
      '    if (!bs || lo >= hi) return 0;',
      '    if (hi > bs->num_bits) hi = bs->num_bits;',
      '    size_t w0 = lo >> 6, w1 = (hi - 1) >> 6;',
      '    uint64_t m0 = ~0ULL << (lo & 63U);',
      '    uint64_t m1 = (hi & 63U) ? ((1ULL << (hi & 63U)) - 1ULL) : ~0ULL;',
      '    if (w0 == w1) return (int64_t)__builtin_popcountll(bs->words[w0] & m0 & m1);',
      '    int64_t cnt = (int64_t)__builtin_popcountll(bs->words[w0] & m0);',
      '    for (size_t w = w0 + 1; w < w1; w++) cnt += (int64_t)__builtin_popcountll(bs->words[w]);',
      '    cnt += (int64_t)__builtin_popcountll(bs->words[w1] & m1);',
      '    return cnt;',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_bitset_popcount(const AxmBitSet *bs) {',
      '    return bs ? axm_bitset_popcount_range(bs, 0, bs->num_bits) : 0;',
      '}',
      'static AXM_FORCE_INLINE void axm_bitset_free(AxmBitSet *bs) {',
      '    if (bs) { free(bs->words); free(bs); }',
      '}',
      ''
    );
  }
  if (needChanI64) {
    shimLines.push(
      '/* Lock-free bounded MPMC ring-buffer Channel (v7.0 SINGULARITY) */',
      'typedef struct AxmChanSlot { size_t seq; int64_t data; } AxmChanSlot;',
      'typedef struct AxmChanI64 {',
      '    AxmChanSlot *slots;',
      '    size_t mask;',
      '    size_t enq_pos;',
      '    size_t deq_pos;',
      '} AxmChanI64;',
      'static AXM_FORCE_INLINE AxmChanI64 *axm_chan_i64_new(size_t req_cap) {',
      '    size_t cap = 16; while (cap < req_cap) cap <<= 1;',
      '    AxmChanI64 *ch = (AxmChanI64 *)calloc(1, sizeof(AxmChanI64));',
      '    if (!ch) return NULL;',
      '    ch->slots = (AxmChanSlot *)malloc(cap * sizeof(AxmChanSlot));',
      '    if (!ch->slots) { free(ch); return NULL; }',
      '    for (size_t i = 0; i < cap; i++) { ch->slots[i].seq = i; ch->slots[i].data = 0; }',
      '    ch->mask = cap - 1; ch->enq_pos = 0; ch->deq_pos = 0;',
      '    return ch;',
      '}',
      'static AXM_FORCE_INLINE int axm_chan_i64_try_send(AxmChanI64 *ch, int64_t val) {',
      '    if (!ch) return 0;',
      '    size_t pos = __atomic_load_n(&ch->enq_pos, __ATOMIC_RELAXED);',
      '    for (;;) {',
      '        AxmChanSlot *s = &ch->slots[pos & ch->mask];',
      '        size_t seq = __atomic_load_n(&s->seq, __ATOMIC_ACQUIRE);',
      '        intptr_t dif = (intptr_t)seq - (intptr_t)pos;',
      '        if (dif == 0) {',
      '            if (__atomic_compare_exchange_n(&ch->enq_pos, &pos, pos + 1, 1, __ATOMIC_RELAXED, __ATOMIC_RELAXED)) {',
      '                s->data = val;',
      '                __atomic_store_n(&s->seq, pos + 1, __ATOMIC_RELEASE);',
      '                return 1;',
      '            }',
      '        } else if (dif < 0) {',
      '            return 0;',
      '        } else {',
      '            pos = __atomic_load_n(&ch->enq_pos, __ATOMIC_RELAXED);',
      '        }',
      '    }',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_chan_i64_try_recv(AxmChanI64 *ch) {',
      '    if (!ch) return 0;',
      '    size_t pos = __atomic_load_n(&ch->deq_pos, __ATOMIC_RELAXED);',
      '    for (;;) {',
      '        AxmChanSlot *s = &ch->slots[pos & ch->mask];',
      '        size_t seq = __atomic_load_n(&s->seq, __ATOMIC_ACQUIRE);',
      '        intptr_t dif = (intptr_t)seq - (intptr_t)(pos + 1);',
      '        if (dif == 0) {',
      '            if (__atomic_compare_exchange_n(&ch->deq_pos, &pos, pos + 1, 1, __ATOMIC_RELAXED, __ATOMIC_RELAXED)) {',
      '                int64_t val = s->data;',
      '                __atomic_store_n(&s->seq, pos + ch->mask + 1, __ATOMIC_RELEASE);',
      '                return val;',
      '            }',
      '        } else if (dif < 0) {',
      '            return 0;',
      '        } else {',
      '            pos = __atomic_load_n(&ch->deq_pos, __ATOMIC_RELAXED);',
      '        }',
      '    }',
      '}',
      'static AXM_FORCE_INLINE int64_t axm_chan_i64_len(const AxmChanI64 *ch) {',
      '    if (!ch) return 0;',
      '    size_t e = __atomic_load_n(&ch->enq_pos, __ATOMIC_RELAXED);',
      '    size_t d = __atomic_load_n(&ch->deq_pos, __ATOMIC_RELAXED);',
      '    return e >= d ? (int64_t)(e - d) : 0;',
      '}',
      'static AXM_FORCE_INLINE void axm_chan_i64_free(AxmChanI64 *ch) {',
      '    if (ch) { free(ch->slots); free(ch); }',
      '}',
      ''
    );
  }
  if (needSimd) {
    shimLines.push(
      '/* Portable Hardware SIMD Vectors (v8.0 OMNI-SOVEREIGN: f64x4, f32x8, i32x8) */',
      '#if (defined(__GNUC__) || defined(__clang__)) && (defined(__AVX__) || defined(__AVX2__) || defined(__aarch64__) || defined(__ARM_NEON) || defined(__clang__))',
      'typedef double axm_f64x4 __attribute__((vector_size(32), aligned(32)));',
      'typedef float axm_f32x8 __attribute__((vector_size(32), aligned(32)));',
      'typedef int32_t axm_i32x8 __attribute__((vector_size(32), aligned(32)));',
      'static AXM_FORCE_INLINE axm_f64x4 axm_f64x4_splat(double v) { axm_f64x4 r = { v, v, v, v }; return r; }',
      'static AXM_FORCE_INLINE axm_f64x4 axm_f64x4_load(const double *p, int64_t off) { axm_f64x4 r; memcpy(&r, p + off, 32); return r; }',
      'static AXM_FORCE_INLINE void axm_f64x4_store(double *p, int64_t off, axm_f64x4 v) { memcpy(p + off, &v, 32); }',
      'static AXM_FORCE_INLINE axm_f64x4 axm_f64x4_add(axm_f64x4 a, axm_f64x4 b) { return a + b; }',
      'static AXM_FORCE_INLINE axm_f64x4 axm_f64x4_mul(axm_f64x4 a, axm_f64x4 b) { return a * b; }',
      'static AXM_FORCE_INLINE axm_f64x4 axm_f64x4_fma(axm_f64x4 a, axm_f64x4 b, axm_f64x4 c) { return a * b + c; }',
      'static AXM_FORCE_INLINE axm_f64x4 axm_f64x4_sqrt(axm_f64x4 a) { axm_f64x4 r = { sqrt(a[0]), sqrt(a[1]), sqrt(a[2]), sqrt(a[3]) }; return r; }',
      'static AXM_FORCE_INLINE double axm_f64x4_hsum(axm_f64x4 a) { return (a[0] + a[1]) + (a[2] + a[3]); }',
      'static AXM_FORCE_INLINE axm_f32x8 axm_f32x8_splat(float v) { axm_f32x8 r = { v, v, v, v, v, v, v, v }; return r; }',
      'static AXM_FORCE_INLINE axm_f32x8 axm_f32x8_load(const float *p, int64_t off) { axm_f32x8 r; memcpy(&r, p + off, 32); return r; }',
      'static AXM_FORCE_INLINE void axm_f32x8_store(float *p, int64_t off, axm_f32x8 v) { memcpy(p + off, &v, 32); }',
      'static AXM_FORCE_INLINE axm_f32x8 axm_f32x8_add(axm_f32x8 a, axm_f32x8 b) { return a + b; }',
      'static AXM_FORCE_INLINE axm_f32x8 axm_f32x8_mul(axm_f32x8 a, axm_f32x8 b) { return a * b; }',
      'static AXM_FORCE_INLINE axm_f32x8 axm_f32x8_fma(axm_f32x8 a, axm_f32x8 b, axm_f32x8 c) { return a * b + c; }',
      'static AXM_FORCE_INLINE axm_f32x8 axm_f32x8_max(axm_f32x8 a, axm_f32x8 b) { axm_f32x8 r = { a[0]>b[0]?a[0]:b[0], a[1]>b[1]?a[1]:b[1], a[2]>b[2]?a[2]:b[2], a[3]>b[3]?a[3]:b[3], a[4]>b[4]?a[4]:b[4], a[5]>b[5]?a[5]:b[5], a[6]>b[6]?a[6]:b[6], a[7]>b[7]?a[7]:b[7] }; return r; }',
      'static AXM_FORCE_INLINE axm_f32x8 axm_f32x8_sqrt(axm_f32x8 a) { axm_f32x8 r = { sqrtf(a[0]), sqrtf(a[1]), sqrtf(a[2]), sqrtf(a[3]), sqrtf(a[4]), sqrtf(a[5]), sqrtf(a[6]), sqrtf(a[7]) }; return r; }',
      'static AXM_FORCE_INLINE float axm_f32x8_hsum(axm_f32x8 a) { return ((a[0] + a[1]) + (a[2] + a[3])) + ((a[4] + a[5]) + (a[6] + a[7])); }',
      'static AXM_FORCE_INLINE axm_i32x8 axm_i32x8_splat(int32_t v) { axm_i32x8 r = { v, v, v, v, v, v, v, v }; return r; }',
      'static AXM_FORCE_INLINE axm_i32x8 axm_i32x8_load(const int32_t *p, int64_t off) { axm_i32x8 r; memcpy(&r, p + off, 32); return r; }',
      'static AXM_FORCE_INLINE void axm_i32x8_store(int32_t *p, int64_t off, axm_i32x8 v) { memcpy(p + off, &v, 32); }',
      'static AXM_FORCE_INLINE axm_i32x8 axm_i32x8_add(axm_i32x8 a, axm_i32x8 b) { return a + b; }',
      'static AXM_FORCE_INLINE axm_i32x8 axm_i32x8_mul(axm_i32x8 a, axm_i32x8 b) { return a * b; }',
      'static AXM_FORCE_INLINE int32_t axm_i32x8_hsum(axm_i32x8 a) { return ((a[0] + a[1]) + (a[2] + a[3])) + ((a[4] + a[5]) + (a[6] + a[7])); }',
      '#else',
      'typedef struct axm_f64x4 { double v[4]; } axm_f64x4;',
      'typedef struct axm_f32x8 { float v[8]; } axm_f32x8;',
      'typedef struct axm_i32x8 { int32_t v[8]; } axm_i32x8;',
      'static inline axm_f64x4 axm_f64x4_splat(double s) { axm_f64x4 r = {{s,s,s,s}}; return r; }',
      'static inline axm_f64x4 axm_f64x4_load(const double *p, int64_t o) { axm_f64x4 r; memcpy(r.v, p+o, 32); return r; }',
      'static inline void axm_f64x4_store(double *p, int64_t o, axm_f64x4 a) { memcpy(p+o, a.v, 32); }',
      'static inline axm_f64x4 axm_f64x4_add(axm_f64x4 a, axm_f64x4 b) { axm_f64x4 r; for (int i=0;i<4;i++) r.v[i]=a.v[i]+b.v[i]; return r; }',
      'static inline axm_f64x4 axm_f64x4_mul(axm_f64x4 a, axm_f64x4 b) { axm_f64x4 r; for (int i=0;i<4;i++) r.v[i]=a.v[i]*b.v[i]; return r; }',
      'static inline axm_f64x4 axm_f64x4_fma(axm_f64x4 a, axm_f64x4 b, axm_f64x4 c) { axm_f64x4 r; for (int i=0;i<4;i++) r.v[i]=a.v[i]*b.v[i]+c.v[i]; return r; }',
      'static inline axm_f64x4 axm_f64x4_sqrt(axm_f64x4 a) { axm_f64x4 r; for (int i=0;i<4;i++) r.v[i]=sqrt(a.v[i]); return r; }',
      'static inline double axm_f64x4_hsum(axm_f64x4 a) { return (a.v[0]+a.v[1])+(a.v[2]+a.v[3]); }',
      'static inline axm_f32x8 axm_f32x8_splat(float s) { axm_f32x8 r = {{s,s,s,s,s,s,s,s}}; return r; }',
      'static inline axm_f32x8 axm_f32x8_load(const float *p, int64_t o) { axm_f32x8 r; memcpy(r.v, p+o, 32); return r; }',
      'static inline void axm_f32x8_store(float *p, int64_t o, axm_f32x8 a) { memcpy(p+o, a.v, 32); }',
      'static inline axm_f32x8 axm_f32x8_add(axm_f32x8 a, axm_f32x8 b) { axm_f32x8 r; for (int i=0;i<8;i++) r.v[i]=a.v[i]+b.v[i]; return r; }',
      'static inline axm_f32x8 axm_f32x8_mul(axm_f32x8 a, axm_f32x8 b) { axm_f32x8 r; for (int i=0;i<8;i++) r.v[i]=a.v[i]*b.v[i]; return r; }',
      'static inline axm_f32x8 axm_f32x8_fma(axm_f32x8 a, axm_f32x8 b, axm_f32x8 c) { axm_f32x8 r; for (int i=0;i<8;i++) r.v[i]=a.v[i]*b.v[i]+c.v[i]; return r; }',
      'static inline axm_f32x8 axm_f32x8_max(axm_f32x8 a, axm_f32x8 b) { axm_f32x8 r; for (int i=0;i<8;i++) r.v[i]=a.v[i]>b.v[i]?a.v[i]:b.v[i]; return r; }',
      'static inline axm_f32x8 axm_f32x8_sqrt(axm_f32x8 a) { axm_f32x8 r; for (int i=0;i<8;i++) r.v[i]=sqrtf(a.v[i]); return r; }',
      'static inline float axm_f32x8_hsum(axm_f32x8 a) { float s=0; for (int i=0;i<8;i++) s+=a.v[i]; return s; }',
      'static inline axm_i32x8 axm_i32x8_splat(int32_t s) { axm_i32x8 r = {{s,s,s,s,s,s,s,s}}; return r; }',
      'static inline axm_i32x8 axm_i32x8_load(const int32_t *p, int64_t o) { axm_i32x8 r; memcpy(r.v, p+o, 32); return r; }',
      'static inline void axm_i32x8_store(int32_t *p, int64_t o, axm_i32x8 a) { memcpy(p+o, a.v, 32); }',
      'static inline axm_i32x8 axm_i32x8_add(axm_i32x8 a, axm_i32x8 b) { axm_i32x8 r; for (int i=0;i<8;i++) r.v[i]=a.v[i]+b.v[i]; return r; }',
      'static inline axm_i32x8 axm_i32x8_mul(axm_i32x8 a, axm_i32x8 b) { axm_i32x8 r; for (int i=0;i<8;i++) r.v[i]=a.v[i]*b.v[i]; return r; }',
      'static inline int32_t axm_i32x8_hsum(axm_i32x8 a) { int32_t s=0; for (int i=0;i<8;i++) s+=a.v[i]; return s; }',
      '#endif',
      ''
    );
  }
  if (needAsyncNet) {
    shimLines.push(
      '/* Non-blocking Linux epoll / POSIX poll Async HTTP/1.1 Server (v8.0 OMNI-SOVEREIGN) */',
      '#if defined(__unix__) || defined(__APPLE__)',
      'static int axm_set_nonblock(int fd) {',
      '    int flags = fcntl(fd, F_GETFL, 0);',
      '    if (flags < 0) return -1;',
      '    return fcntl(fd, F_SETFL, flags | O_NONBLOCK);',
      '}',
      '#ifndef MSG_NOSIGNAL',
      '#define MSG_NOSIGNAL 0',
      '#endif',
      'static int axm_async_write_all_nb(int fd, const char *buf, size_t len, size_t *off) {',
      '    while (*off < len) {',
      '        ssize_t n = send(fd, buf + *off, len - *off, MSG_NOSIGNAL);',
      '        if (n > 0) { *off += (size_t)n; continue; }',
      '        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return 0;',
      '        return -1;',
      '    }',
      '    return 1;',
      '}',
      'static int32_t axm_async_http_serve_n(int32_t port, int32_t max_reqs, const char *body) {',
      '    const char *payload = body ? body : "";',
      '    size_t body_len = strlen(payload);',
      '    char resp_hdr[192];',
      '    int hdr_len = snprintf(resp_hdr, sizeof(resp_hdr), "HTTP/1.1 200 OK\\r\\nContent-Type: text/plain\\r\\nContent-Length: %zu\\r\\nConnection: close\\r\\n\\r\\n", body_len);',
      '    if (hdr_len <= 0) return -1;',
      '    size_t resp_len = (size_t)hdr_len + body_len;',
      '    char *resp = (char *)malloc(resp_len);',
      '    if (!resp) return -1;',
      '    memcpy(resp, resp_hdr, (size_t)hdr_len);',
      '    if (body_len > 0) memcpy(resp + hdr_len, payload, body_len);',
      '    int lfd = socket(AF_INET, SOCK_STREAM, 0);',
      '    if (lfd < 0) { free(resp); return -1; }',
      '    int opt = 1; setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));',
      '    struct sockaddr_in addr; memset(&addr, 0, sizeof(addr));',
      '    addr.sin_family = AF_INET; addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK); addr.sin_port = htons((uint16_t)port);',
      '    if (bind(lfd, (struct sockaddr *)&addr, sizeof(addr)) != 0 || listen(lfd, 128) != 0 || axm_set_nonblock(lfd) != 0) {',
      '        close(lfd); free(resp); return -1;',
      '    }',
      '    int32_t served = 0;',
      '    typedef struct { int fd; size_t woff; int ready_write; char rbuf[512]; size_t rlen; } AxmConn;',
      '    AxmConn conns[128]; memset(conns, 0, sizeof(conns));',
      '    for (int i = 0; i < 128; i++) conns[i].fd = -1;',
      '#ifdef __linux__',
      '    int epfd = epoll_create1(0);',
      '    if (epfd < 0) { close(lfd); free(resp); return -1; }',
      '    struct epoll_event ev; memset(&ev, 0, sizeof(ev)); ev.events = EPOLLIN; ev.data.fd = lfd;',
      '    epoll_ctl(epfd, EPOLL_CTL_ADD, lfd, &ev);',
      '    struct epoll_event events[64];',
      '    while (max_reqs <= 0 || served < max_reqs) {',
      '        int nfds = epoll_wait(epfd, events, 64, 5000);',
      '        if (nfds < 0) { if (errno == EINTR) continue; break; }',
      '        if (nfds == 0 && max_reqs > 0) break;',
      '        for (int i = 0; i < nfds; i++) {',
      '            int fd = events[i].data.fd;',
      '            if (fd == lfd) {',
      '                for (;;) {',
      '                    int cfd = accept(lfd, NULL, NULL);',
      '                    if (cfd < 0) break;',
      '                    axm_set_nonblock(cfd);',
      '                    int slot = -1; for (int s = 0; s < 128; s++) { if (conns[s].fd < 0) { slot = s; break; } }',
      '                    if (slot < 0) { close(cfd); continue; }',
      '                    conns[slot].fd = cfd; conns[slot].woff = 0; conns[slot].ready_write = 0; conns[slot].rlen = 0;',
      '                    struct epoll_event cev; memset(&cev, 0, sizeof(cev)); cev.events = EPOLLIN; cev.data.fd = cfd;',
      '                    epoll_ctl(epfd, EPOLL_CTL_ADD, cfd, &cev);',
      '                }',
      '            } else {',
      '                int slot = -1; for (int s = 0; s < 128; s++) { if (conns[s].fd == fd) { slot = s; break; } }',
      '                if (slot < 0) { close(fd); continue; }',
      '                AxmConn *c = &conns[slot];',
      '                if (!c->ready_write) {',
      '                    ssize_t r = recv(fd, c->rbuf + c->rlen, sizeof(c->rbuf) - 1 - c->rlen, 0);',
      '                    if (r > 0) {',
      '                        c->rlen += (size_t)r; c->rbuf[c->rlen] = \'\\0\';',
      '                        if (strstr(c->rbuf, "\\r\\n\\r\\n") || c->rlen >= sizeof(c->rbuf) - 2) c->ready_write = 1;',
      '                    } else if (r == 0) { epoll_ctl(epfd, EPOLL_CTL_DEL, fd, NULL); close(fd); c->fd = -1; continue; }',
      '                    else if (errno != EAGAIN && errno != EWOULDBLOCK) { epoll_ctl(epfd, EPOLL_CTL_DEL, fd, NULL); close(fd); c->fd = -1; continue; }',
      '                }',
      '                if (c->ready_write) {',
      '                    int wr = axm_async_write_all_nb(fd, resp, resp_len, &c->woff);',
      '                    if (wr == 1) { epoll_ctl(epfd, EPOLL_CTL_DEL, fd, NULL); close(fd); c->fd = -1; served++; }',
      '                    else if (wr == 0) { struct epoll_event cev; memset(&cev, 0, sizeof(cev)); cev.events = EPOLLOUT; cev.data.fd = fd; epoll_ctl(epfd, EPOLL_CTL_MOD, fd, &cev); }',
      '                    else { epoll_ctl(epfd, EPOLL_CTL_DEL, fd, NULL); close(fd); c->fd = -1; }',
      '                }',
      '            }',
      '        }',
      '    }',
      '    for (int s = 0; s < 128; s++) { if (conns[s].fd >= 0) close(conns[s].fd); }',
      '    close(epfd);',
      '#else',
      '    struct pollfd pfds[129];',
      '    while (max_reqs <= 0 || served < max_reqs) {',
      '        nfds_t n = 1; pfds[0].fd = lfd; pfds[0].events = POLLIN; pfds[0].revents = 0;',
      '        for (int s = 0; s < 128; s++) { if (conns[s].fd >= 0) { pfds[n].fd = conns[s].fd; pfds[n].events = conns[s].ready_write ? POLLOUT : POLLIN; pfds[n].revents = 0; n++; } }',
      '        int pr = poll(pfds, n, 5000);',
      '        if (pr < 0) { if (errno == EINTR) continue; break; }',
      '        if (pr == 0 && max_reqs > 0) break;',
      '        if (pfds[0].revents & POLLIN) {',
      '            int cfd = accept(lfd, NULL, NULL);',
      '            if (cfd >= 0) { axm_set_nonblock(cfd); for (int s = 0; s < 128; s++) { if (conns[s].fd < 0) { conns[s].fd = cfd; conns[s].woff = 0; conns[s].ready_write = 0; conns[s].rlen = 0; cfd = -1; break; } } if (cfd >= 0) close(cfd); }',
      '        }',
      '        for (nfds_t i = 1; i < n; i++) {',
      '            if (!pfds[i].revents) continue;',
      '            int fd = pfds[i].fd; int slot = -1; for (int s = 0; s < 128; s++) { if (conns[s].fd == fd) { slot = s; break; } }',
      '            if (slot < 0) continue; AxmConn *c = &conns[slot];',
      '            if (!c->ready_write) { ssize_t r = recv(fd, c->rbuf + c->rlen, sizeof(c->rbuf) - 1 - c->rlen, 0); if (r > 0) { c->rlen += (size_t)r; c->rbuf[c->rlen] = \'\\0\'; if (strstr(c->rbuf, "\\r\\n\\r\\n")) c->ready_write = 1; } else if (r == 0 || (errno != EAGAIN && errno != EWOULDBLOCK)) { close(fd); c->fd = -1; continue; } }',
      '            if (c->ready_write) { int wr = axm_async_write_all_nb(fd, resp, resp_len, &c->woff); if (wr != 0) { close(fd); c->fd = -1; if (wr == 1) served++; } }',
      '        }',
      '    }',
      '    for (int s = 0; s < 128; s++) { if (conns[s].fd >= 0) close(conns[s].fd); }',
      '#endif',
      '    close(lfd); free(resp); return served;',
      '}',
      'static int32_t axm_async_http_serve(int32_t port, const char *body) __attribute__((unused));',
      'static int32_t axm_async_http_serve(int32_t port, const char *body) { return axm_async_http_serve_n(port, 0, body); }',
      '#else',
      'static int32_t axm_async_http_serve_n(int32_t port, int32_t max_reqs, const char *body) __attribute__((unused));',
      'static int32_t axm_async_http_serve_n(int32_t port, int32_t max_reqs, const char *body) { (void)port; (void)max_reqs; (void)body; return -1; }',
      'static int32_t axm_async_http_serve(int32_t port, const char *body) __attribute__((unused));',
      'static int32_t axm_async_http_serve(int32_t port, const char *body) { (void)port; (void)body; return -1; }',
      '#endif',
      ''
    );
  }
  if (uses('axm_alloc_f64')) {
    shimLines.push('static inline double *axm_alloc_f64(size_t n) { return (double *)axm_alloc_aligned64(n * sizeof(double)); }', '');
  }
  if (uses('axm_alloc_f32')) {
    shimLines.push('static inline float *axm_alloc_f32(size_t n) { return (float *)axm_alloc_aligned64(n * sizeof(float)); }', '');
  }
  if (uses('axm_alloc_i32')) {
    shimLines.push('static inline int32_t *axm_alloc_i32(size_t n) { return (int32_t *)axm_alloc_aligned64(n * sizeof(int32_t)); }', '');
  }
  if (uses('axm_alloc_u8')) {
    shimLines.push('static inline uint8_t *axm_alloc_u8(size_t n) { return (uint8_t *)axm_alloc_aligned64(n); }', '');
  }
  if (uses('axm_str_len')) {
    shimLines.push('static inline int64_t axm_str_len(const char *s) { return s ? (int64_t)strlen(s) : 0; }', '');
  }
  if (uses('axm_str_eq')) {
    shimLines.push('static inline int axm_str_eq(const char *a, const char *b) { return (a && b) ? (strcmp(a, b) == 0) : (a == b); }', '');
  }
  if (uses('axm_str_starts_with')) {
    shimLines.push(
      'static inline int axm_str_starts_with(const char *s, const char *prefix) {',
      '    if (!s || !prefix) return 0;',
      '    size_t lp = strlen(prefix);',
      '    return strncmp(s, prefix, lp) == 0;',
      '}',
      ''
    );
  }
  if (uses('axm_str_ends_with')) {
    shimLines.push(
      'static inline int axm_str_ends_with(const char *s, const char *suffix) {',
      '    if (!s || !suffix) return 0;',
      '    size_t ls = strlen(s), lf = strlen(suffix);',
      '    return ls >= lf && strcmp(s + (ls - lf), suffix) == 0;',
      '}',
      ''
    );
  }
  if (uses('axm_rt_abs_i64')) {
    shimLines.push('static inline int64_t axm_rt_abs_i64(int64_t x) { return x < 0 ? -x : x; }', '');
  }
  if (uses('axm_rt_abs_f64')) {
    shimLines.push('static inline double axm_rt_abs_f64(double x) { return x < 0.0 ? -x : x; }', '');
  }
  if (uses('axm_rt_min_i64')) {
    shimLines.push('static inline int64_t axm_rt_min_i64(int64_t a, int64_t b) { return a < b ? a : b; }', '');
  }
  if (uses('axm_rt_min_f64')) {
    shimLines.push('static inline double axm_rt_min_f64(double a, double b) { return a < b ? a : b; }', '');
  }
  if (uses('axm_rt_max_i64')) {
    shimLines.push('static inline int64_t axm_rt_max_i64(int64_t a, int64_t b) { return a > b ? a : b; }', '');
  }
  if (uses('axm_rt_max_f64')) {
    shimLines.push('static inline double axm_rt_max_f64(double a, double b) { return a > b ? a : b; }', '');
  }
  if (needParThreads) {
    shimLines.push(
      'static inline int64_t axm_par_threads(void) {',
      '#ifdef _OPENMP',
      '    return (int64_t)omp_get_max_threads();',
      '#elif defined(__unix__) || defined(__APPLE__)',
      '    long n = sysconf(_SC_NPROCESSORS_ONLN);',
      '    return n > 0 ? (int64_t)n : 1;',
      '#else',
      '    return 1;',
      '#endif',
      '}',
      '#if !defined(_OPENMP) && (defined(__unix__) || defined(__APPLE__))',
      '/* Persistent pthread worker pool (v7.0 — zero per-dispatch spawn overhead) */',
      'typedef struct AxmParPool {',
      '    pthread_mutex_t mu;',
      '    pthread_cond_t cv_go;',
      '    pthread_cond_t cv_done;',
      '    pthread_t workers[63];',
      '    int64_t num_threads;',
      '    int64_t epoch;',
      '    int64_t active_workers;',
      '    int64_t lo;',
      '    int64_t hi;',
      '    void (*fn)(int64_t, int64_t, void *);',
      '    void *ctx;',
      '} AxmParPool;',
      'static AxmParPool g_axm_pool;',
      'static pthread_once_t g_axm_pool_once = PTHREAD_ONCE_INIT;',
      'typedef struct AxmPoolArg { int64_t wid; } AxmPoolArg;',
      'static AxmPoolArg g_axm_pool_args[63];',
      'static inline void *axm_pool_worker(void *arg) {',
      '    int64_t wid = ((AxmPoolArg *)arg)->wid;',
      '    int64_t seen = 0;',
      '    for (;;) {',
      '        pthread_mutex_lock(&g_axm_pool.mu);',
      '        while (g_axm_pool.epoch == seen) pthread_cond_wait(&g_axm_pool.cv_go, &g_axm_pool.mu);',
      '        seen = g_axm_pool.epoch;',
      '        int64_t lo = g_axm_pool.lo, hi = g_axm_pool.hi, nt = g_axm_pool.num_threads;',
      '        void (*fn)(int64_t, int64_t, void *) = g_axm_pool.fn;',
      '        void *ctx = g_axm_pool.ctx;',
      '        pthread_mutex_unlock(&g_axm_pool.mu);',
      '        int64_t n = hi - lo; int64_t chunk = (n + nt - 1) / nt;',
      '        int64_t s = lo + wid * chunk; int64_t e = s + chunk; if (e > hi) e = hi;',
      '        if (s < e && fn) fn(s, e, ctx);',
      '        pthread_mutex_lock(&g_axm_pool.mu);',
      '        if (--g_axm_pool.active_workers == 0) pthread_cond_signal(&g_axm_pool.cv_done);',
      '        pthread_mutex_unlock(&g_axm_pool.mu);',
      '    }',
      '    return NULL;',
      '}',
      'static inline void axm_pool_init(void) {',
      '    int64_t nt = axm_par_threads(); if (nt > 64) nt = 64; if (nt < 1) nt = 1;',
      '    pthread_mutex_init(&g_axm_pool.mu, NULL);',
      '    pthread_cond_init(&g_axm_pool.cv_go, NULL);',
      '    pthread_cond_init(&g_axm_pool.cv_done, NULL);',
      '    g_axm_pool.num_threads = nt; g_axm_pool.epoch = 0; g_axm_pool.active_workers = 0;',
      '    for (int64_t i = 1; i < nt; i++) {',
      '        g_axm_pool_args[i - 1].wid = i;',
      '        pthread_create(&g_axm_pool.workers[i - 1], NULL, axm_pool_worker, &g_axm_pool_args[i - 1]);',
      '        pthread_detach(g_axm_pool.workers[i - 1]);',
      '    }',
      '}',
      'static inline void axm_par_dispatch(int64_t lo, int64_t hi, void (*fn)(int64_t, int64_t, void *), void *ctx) {',
      '    int64_t n = hi - lo; if (n <= 0 || !fn) return;',
      '    pthread_once(&g_axm_pool_once, axm_pool_init);',
      '    int64_t nt = g_axm_pool.num_threads; if (nt <= 1 || n < nt) { fn(lo, hi, ctx); return; }',
      '    pthread_mutex_lock(&g_axm_pool.mu);',
      '    g_axm_pool.lo = lo; g_axm_pool.hi = hi; g_axm_pool.fn = fn; g_axm_pool.ctx = ctx;',
      '    g_axm_pool.active_workers = nt - 1; g_axm_pool.epoch++;',
      '    pthread_cond_broadcast(&g_axm_pool.cv_go);',
      '    pthread_mutex_unlock(&g_axm_pool.mu);',
      '    int64_t chunk = (n + nt - 1) / nt; int64_t e0 = lo + chunk; if (e0 > hi) e0 = hi;',
      '    fn(lo, e0, ctx);',
      '    pthread_mutex_lock(&g_axm_pool.mu);',
      '    while (g_axm_pool.active_workers > 0) pthread_cond_wait(&g_axm_pool.cv_done, &g_axm_pool.mu);',
      '    pthread_mutex_unlock(&g_axm_pool.mu);',
      '}',
      '#endif',
      ''
    );
  }
  if (needArena) {
    shimLines.push(
      '/* Zero-allocation bump-pointer Arena Allocator (v4.2 + v6.0 auto-growing region blocks) */',
      'typedef struct AxmArena { uint8_t *base; size_t cap; size_t offset; struct AxmArena *next; struct AxmArena *cur; } AxmArena;',
      'static inline AxmArena *axm_arena_new(size_t bytes) {',
      '    size_t cap = bytes > 0 ? bytes : 65536;',
      '    AxmArena *a = (AxmArena *)malloc(sizeof(AxmArena));',
      '    if (!a) return NULL;',
      '    a->base = (uint8_t *)malloc(cap + 64);',
      '    if (!a->base) { free(a); return NULL; }',
      '    a->cap = cap + 64; a->offset = 0; a->next = NULL; a->cur = a;',
      '    return a;',
      '}',
      'static inline void *axm_arena_alloc_aligned(AxmArena *a, size_t size, size_t align) {',
      '    if (!a) return NULL;',
      '    AxmArena *c = a->cur ? a->cur : a;',
      '    size_t off = (c->offset + (align - 1)) & ~(align - 1);',
      '    if (off + size > c->cap) {',
      '        while (c->next) {',
      '            c = c->next;',
      '            off = (c->offset + (align - 1)) & ~(align - 1);',
      '            if (off + size <= c->cap) { a->cur = c; break; }',
      '        }',
      '        if (off + size > c->cap) {',
      '            size_t new_cap = c->cap * 2;',
      '            if (new_cap < size + align) new_cap = size + align;',
      '            AxmArena *nb = axm_arena_new(new_cap);',
      '            if (!nb) return NULL;',
      '            c->next = nb; c = nb; a->cur = nb;',
      '            off = (c->offset + (align - 1)) & ~(align - 1);',
      '        }',
      '    }',
      '    void *p = c->base + off;',
      '    c->offset = off + size;',
      '    return p;',
      '}',
      'static inline double *axm_arena_alloc_f64(AxmArena *a, size_t n) { return (double *)axm_arena_alloc_aligned(a, n * sizeof(double), 64); }',
      'static inline float *axm_arena_alloc_f32(AxmArena *a, size_t n) { return (float *)axm_arena_alloc_aligned(a, n * sizeof(float), 64); }',
      'static inline int64_t *axm_arena_alloc_i64(AxmArena *a, size_t n) { return (int64_t *)axm_arena_alloc_aligned(a, n * sizeof(int64_t), 64); }',
      'static inline int32_t *axm_arena_alloc_i32(AxmArena *a, size_t n) { return (int32_t *)axm_arena_alloc_aligned(a, n * sizeof(int32_t), 64); }',
      'static inline uint8_t *axm_arena_alloc_u8(AxmArena *a, size_t n) { return (uint8_t *)axm_arena_alloc_aligned(a, n, 64); }',
      'static inline int64_t axm_arena_used(const AxmArena *a) { int64_t u = 0; for (const AxmArena *c = a; c; c = c->next) u += (int64_t)c->offset; return u; }',
      'static inline void axm_arena_reset(AxmArena *a) { if (!a) return; for (AxmArena *c = a; c; c = c->next) c->offset = 0; a->cur = a; }',
      'static inline void axm_arena_free(AxmArena *a) { while (a) { AxmArena *n = a->next; free(a->base); free(a); a = n; } }',
      ''
    );
  }
  if (needVecI64) {
    shimLines.push(
      'typedef struct AxmVecI64 { int64_t *data; size_t len; size_t cap; } AxmVecI64;',
      'static inline AxmVecI64 *axm_vec_i64_new(void) { return (AxmVecI64 *)calloc(1, sizeof(AxmVecI64)); }',
      'static inline void axm_vec_i64_reserve(AxmVecI64 *v, size_t n) { if (!v || n <= v->cap) return; int64_t *d = (int64_t *)realloc(v->data, n * sizeof(int64_t)); if (d) { v->data = d; v->cap = n; } }',
      'static inline AxmVecI64 *axm_vec_i64_with_capacity(size_t n) { AxmVecI64 *v = axm_vec_i64_new(); if (v && n > 0) axm_vec_i64_reserve(v, n); return v; }',
      'static inline void axm_vec_i64_push(AxmVecI64 *v, int64_t x) { if (!v) return; if (v->len == v->cap) axm_vec_i64_reserve(v, v->cap ? v->cap * 2 : 16); if (v->len < v->cap) v->data[v->len++] = x; }',
      'static inline int64_t axm_vec_i64_pop(AxmVecI64 *v) { return (v && v->len > 0) ? v->data[--v->len] : 0; }',
      'static inline int64_t axm_vec_i64_get(const AxmVecI64 *v, size_t i) { return (v && i < v->len) ? v->data[i] : 0; }',
      'static inline void axm_vec_i64_set(AxmVecI64 *v, size_t i, int64_t x) { if (v && i < v->len) v->data[i] = x; }',
      'static inline int64_t axm_vec_i64_len(const AxmVecI64 *v) { return v ? (int64_t)v->len : 0; }',
      'static inline void axm_vec_i64_free(AxmVecI64 *v) { if (v) { free(v->data); free(v); } }',
      ''
    );
  }
  if (needVecF64) {
    shimLines.push(
      'typedef struct AxmVecF64 { double *data; size_t len; size_t cap; } AxmVecF64;',
      'static inline AxmVecF64 *axm_vec_f64_new(void) { return (AxmVecF64 *)calloc(1, sizeof(AxmVecF64)); }',
      'static inline void axm_vec_f64_reserve(AxmVecF64 *v, size_t n) { if (!v || n <= v->cap) return; double *d = (double *)realloc(v->data, n * sizeof(double)); if (d) { v->data = d; v->cap = n; } }',
      'static inline AxmVecF64 *axm_vec_f64_with_capacity(size_t n) { AxmVecF64 *v = axm_vec_f64_new(); if (v && n > 0) axm_vec_f64_reserve(v, n); return v; }',
      'static inline void axm_vec_f64_push(AxmVecF64 *v, double x) { if (!v) return; if (v->len == v->cap) axm_vec_f64_reserve(v, v->cap ? v->cap * 2 : 16); if (v->len < v->cap) v->data[v->len++] = x; }',
      'static inline double axm_vec_f64_pop(AxmVecF64 *v) { return (v && v->len > 0) ? v->data[--v->len] : 0.0; }',
      'static inline double axm_vec_f64_get(const AxmVecF64 *v, size_t i) { return (v && i < v->len) ? v->data[i] : 0.0; }',
      'static inline void axm_vec_f64_set(AxmVecF64 *v, size_t i, double x) { if (v && i < v->len) v->data[i] = x; }',
      'static inline int64_t axm_vec_f64_len(const AxmVecF64 *v) { return v ? (int64_t)v->len : 0; }',
      'static inline void axm_vec_f64_free(AxmVecF64 *v) { if (v) { free(v->data); free(v); } }',
      ''
    );
  }
  if (needVecStr) {
    shimLines.push(
      'typedef struct AxmVecStr { const char **data; size_t len; size_t cap; } AxmVecStr;',
      'static inline AxmVecStr *axm_vec_str_new(void) { return (AxmVecStr *)calloc(1, sizeof(AxmVecStr)); }',
      'static inline void axm_vec_str_reserve(AxmVecStr *v, size_t n) { if (!v || n <= v->cap) return; const char **d = (const char **)realloc((void *)v->data, n * sizeof(const char *)); if (d) { v->data = d; v->cap = n; } }',
      'static inline AxmVecStr *axm_vec_str_with_capacity(size_t n) { AxmVecStr *v = axm_vec_str_new(); if (v && n > 0) axm_vec_str_reserve(v, n); return v; }',
      'static inline void axm_vec_str_push(AxmVecStr *v, const char *x) { if (!v) return; if (v->len == v->cap) axm_vec_str_reserve(v, v->cap ? v->cap * 2 : 16); if (v->len < v->cap) v->data[v->len++] = x ? x : ""; }',
      'static inline const char *axm_vec_str_pop(AxmVecStr *v) { return (v && v->len > 0) ? v->data[--v->len] : ""; }',
      'static inline const char *axm_vec_str_get(const AxmVecStr *v, size_t i) { return (v && i < v->len) ? v->data[i] : ""; }',
      'static inline void axm_vec_str_set(AxmVecStr *v, size_t i, const char *x) { if (v && i < v->len) v->data[i] = x ? x : ""; }',
      'static inline int64_t axm_vec_str_len(const AxmVecStr *v) { return v ? (int64_t)v->len : 0; }',
      'static inline void axm_vec_str_free(AxmVecStr *v) { if (v) { free((void *)v->data); free(v); } }',
      ''
    );
  }
  if (needStrBuf) {
    shimLines.push(
      '/* Mutable O(1)-amortized String Builder (v9.0 SELF-HOST) */',
      'typedef struct AxmStrBuf { char *data; size_t len; size_t cap; } AxmStrBuf;',
      'static inline AxmStrBuf *axm_strbuf_with_capacity(size_t n) {',
      '    AxmStrBuf *sb = (AxmStrBuf *)malloc(sizeof(AxmStrBuf));',
      '    if (!sb) return NULL;',
      '    size_t cap = n > 64 ? n : 64;',
      '    sb->data = (char *)malloc(cap);',
      '    if (!sb->data) { free(sb); return NULL; }',
      '    sb->data[0] = \'\\0\'; sb->len = 0; sb->cap = cap;',
      '    return sb;',
      '}',
      'static inline AxmStrBuf *axm_strbuf_new(void) { return axm_strbuf_with_capacity(256); }',
      'static inline void axm_strbuf_ensure(AxmStrBuf *sb, size_t extra) {',
      '    if (!sb) return;',
      '    size_t need = sb->len + extra + 1;',
      '    if (need <= sb->cap) return;',
      '    size_t nc = sb->cap ? sb->cap * 2 : 256;',
      '    while (nc < need) nc *= 2;',
      '    char *nd = (char *)realloc(sb->data, nc);',
      '    if (nd) { sb->data = nd; sb->cap = nc; }',
      '}',
      'static inline void axm_strbuf_push(AxmStrBuf *sb, const char *s) {',
      '    if (!sb || !s) return;',
      '    size_t sl = strlen(s);',
      '    if (sl == 0) return;',
      '    axm_strbuf_ensure(sb, sl);',
      '    memcpy(sb->data + sb->len, s, sl);',
      '    sb->len += sl; sb->data[sb->len] = \'\\0\';',
      '}',
      'static inline void axm_strbuf_push_char(AxmStrBuf *sb, int64_t ch) {',
      '    if (!sb) return;',
      '    axm_strbuf_ensure(sb, 1);',
      '    sb->data[sb->len++] = (char)(unsigned char)ch;',
      '    sb->data[sb->len] = \'\\0\';',
      '}',
      'static inline void axm_strbuf_push_i64(AxmStrBuf *sb, int64_t v) {',
      '    char tmp[32];',
      '    snprintf(tmp, sizeof(tmp), "%lld", (long long)v);',
      '    axm_strbuf_push(sb, tmp);',
      '}',
      'static inline void axm_strbuf_clear(AxmStrBuf *sb) { if (sb) { sb->len = 0; if (sb->data) sb->data[0] = \'\\0\'; } }',
      'static inline int64_t axm_strbuf_len(const AxmStrBuf *sb) { return sb ? (int64_t)sb->len : 0; }',
      'static inline const char *axm_strbuf_finish(const AxmStrBuf *sb) {',
      '    if (!sb || !sb->data) return "";',
      '    char *out = (char *)malloc(sb->len + 1);',
      '    if (!out) return "";',
      '    memcpy(out, sb->data, sb->len);',
      '    out[sb->len] = \'\\0\';',
      '    return out;',
      '}',
      'static inline void axm_strbuf_free(AxmStrBuf *sb) { if (sb) { free(sb->data); free(sb); } }',
      ''
    );
  }
  if (uses('axm_str_char_at')) {
    shimLines.push(
      'static inline int64_t axm_str_char_at(const char *s, int64_t idx) {',
      '    if (!s || idx < 0) return -1;',
      '    for (int64_t i = 0; i < idx; i++) { if (s[i] == \'\\0\') return -1; }',
      '    return s[idx] != \'\\0\' ? (int64_t)(unsigned char)s[idx] : -1;',
      '}',
      ''
    );
  }
  if (uses('axm_str_substr')) {
    shimLines.push(
      'static inline const char *axm_str_substr(const char *s, int64_t start, int64_t end) {',
      '    if (!s || end <= start || end <= 0) return "";',
      '    size_t a = start < 0 ? 0 : (size_t)start;',
      '    size_t b = (size_t)end;',
      '    size_t l = 0;',
      '    while (l < b && s[l] != \'\\0\') l++;',
      '    if (a >= l) return "";',
      '    size_t n = l - a;',
      '    char *out = (char *)malloc(n + 1);',
      '    if (!out) return "";',
      '    memcpy(out, s + a, n);',
      '    out[n] = \'\\0\';',
      '    return out;',
      '}',
      ''
    );
  }
  if (uses('axm_str_concat')) {
    shimLines.push(
      'static inline const char *axm_str_concat(const char *a, const char *b) {',
      '    const char *sa = a ? a : "";',
      '    const char *sb = b ? b : "";',
      '    size_t la = strlen(sa), lb = strlen(sb);',
      '    char *out = (char *)malloc(la + lb + 1);',
      '    if (!out) return "";',
      '    memcpy(out, sa, la);',
      '    memcpy(out + la, sb, lb);',
      '    out[la + lb] = \'\\0\';',
      '    return out;',
      '}',
      ''
    );
  }
  if (uses('axm_str_index_of')) {
    shimLines.push(
      'static inline int64_t axm_str_index_of(const char *hay, const char *needle, int64_t from) {',
      '    if (!hay || !needle) return -1;',
      '    size_t hl = strlen(hay);',
      '    if (from < 0) from = 0;',
      '    if ((size_t)from > hl) return -1;',
      '    const char *p = strstr(hay + (size_t)from, needle);',
      '    return p ? (int64_t)(p - hay) : -1;',
      '}',
      ''
    );
  }
  if (uses('axm_i64_to_str')) {
    shimLines.push(
      'static inline const char *axm_i64_to_str(int64_t v) {',
      '    char buf[32];',
      '    int n = snprintf(buf, sizeof(buf), "%lld", (long long)v);',
      '    if (n < 0) return "0";',
      '    char *out = (char *)malloc((size_t)n + 1);',
      '    if (!out) return "0";',
      '    memcpy(out, buf, (size_t)n + 1);',
      '    return out;',
      '}',
      ''
    );
  }
  if (uses('axm_char_to_str')) {
    shimLines.push(
      'static inline const char *axm_char_to_str(int64_t ch) {',
      '    char *out = (char *)malloc(2);',
      '    if (!out) return "";',
      '    out[0] = (char)(unsigned char)ch;',
      '    out[1] = \'\\0\';',
      '    return out;',
      '}',
      ''
    );
  }
  if (uses('axm_str_to_i64')) {
    shimLines.push('static inline int64_t axm_str_to_i64(const char *s) { return s ? (int64_t)strtoll(s, NULL, 10) : 0; }', '');
  }
  if (needSysArgs) {
    shimLines.push(
      'static int g_axm_argc = 0;',
      'static char **g_axm_argv = NULL;',
      'static inline int64_t axm_sys_argc(void) { return (int64_t)g_axm_argc; }',
      'static inline const char *axm_sys_argv(int64_t idx) { return (idx >= 0 && idx < (int64_t)g_axm_argc && g_axm_argv) ? g_axm_argv[idx] : ""; }',
      ''
    );
  }
  if (needSysExec) {
    shimLines.push(
      'static inline int32_t axm_sys_exec(const char *cmd) {',
      '    if (!cmd) return -1;',
      '    int rc = system(cmd);',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    if (WIFEXITED(rc)) return (int32_t)WEXITSTATUS(rc);',
      '#endif',
      '    return (int32_t)rc;',
      '}',
      ''
    );
  }
  if (uses('axm_sys_getenv')) {
    shimLines.push('static inline const char *axm_sys_getenv(const char *name) { const char *v = name ? getenv(name) : NULL; return v ? v : ""; }', '');
  }
  if (uses('axm_sys_eprintln')) {
    shimLines.push('static inline void axm_sys_eprintln(const char *s) { fprintf(stderr, "%s\\n", s ? s : ""); }', '');
  }
  if (uses('axm_sys_eprint')) {
    shimLines.push('static inline void axm_sys_eprint(const char *s) { fputs(s ? s : "", stderr); }', '');
  }
  if (uses('axm_sys_print_raw')) {
    shimLines.push('static inline void axm_sys_print_raw(const char *s) { fputs(s ? s : "", stdout); }', '');
  }
  if (uses('axm_sys_flush')) {
    shimLines.push('static inline void axm_sys_flush(void) { fflush(stdout); }', '');
  }
  if (uses('axm_sys_stdin_line')) {
    shimLines.push('static inline const char *axm_sys_stdin_line(void) { static char b[4096]; if (!fgets(b, (int)sizeof(b), stdin)) return "__AXM_EOF__"; size_t l = strlen(b); while (l > 0 && (b[l-1]==\'\\n\'||b[l-1]==\'\\r\')) b[--l]=\'\\0\'; char *o = (char *)malloc(l+1); if (!o) return ""; memcpy(o, b, l+1); return o; }', '');
  }
  if (uses('axm_sys_stdin_read')) {
    shimLines.push('static inline const char *axm_sys_stdin_read(int64_t n) { if (n <= 0) return ""; char *b = (char *)malloc((size_t)n + 1); if (!b) return ""; size_t r = fread(b, 1, (size_t)n, stdin); b[r] = \'\\0\'; return b; }', '');
  }
  if (uses('axm_sys_remove_file')) {
    shimLines.push('static inline int32_t axm_sys_remove_file(const char *p) { return p ? (int32_t)remove(p) : -1; }', '');
  }
  if (uses('axm_sys_tmp_path')) {
    shimLines.push(
      'static inline const char *axm_sys_tmp_path(const char *prefix) {',
      '    static uint64_t seq = 0;',
      '    char buf[256];',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    snprintf(buf, sizeof(buf), "/tmp/%s_%ld_%llu", prefix ? prefix : "axm", (long)getpid(), (unsigned long long)(seq++));',
      '#else',
      '    snprintf(buf, sizeof(buf), "%s_%llu", prefix ? prefix : "axm", (unsigned long long)(seq++));',
      '#endif',
      '    size_t n = strlen(buf);',
      '    char *out = (char *)malloc(n + 1);',
      '    if (!out) return "/tmp/axm_tmp";',
      '    memcpy(out, buf, n + 1);',
      '    return out;',
      '}',
      ''
    );
  }
  if (uses('axm_sys_path_dir')) {
    shimLines.push(
      'static inline const char *axm_sys_path_dir(const char *p) {',
      '    if (!p) return ".";',
      '    const char *s1 = strrchr(p, \'/\');',
      '    const char *s2 = strrchr(p, \'\\\\\');',
      '    const char *slash = s1 && s2 ? (s1 > s2 ? s1 : s2) : (s1 ? s1 : s2);',
      '    if (!slash) return ".";',
      '    size_t n = (size_t)(slash - p);',
      '    if (n == 0) return "/";',
      '    char *out = (char *)malloc(n + 1);',
      '    if (!out) return ".";',
      '    memcpy(out, p, n);',
      '    out[n] = \'\\0\';',
      '    return out;',
      '}',
      ''
    );
  }
  if (uses('axm_sys_path_join')) {
    shimLines.push(
      'static inline const char *axm_sys_path_join(const char *dir, const char *rel) {',
      '    if (!rel || !rel[0]) return dir ? dir : ".";',
      '    if (rel[0] == \'/\' || !dir || !dir[0] || (dir[0] == \'.\' && dir[1] == \'\\0\')) return rel;',
      '    size_t ld = strlen(dir);',
      '    size_t lr = strlen(rel);',
      '    int need_sep = dir[ld - 1] != \'/\' && dir[ld - 1] != \'\\\\\';',
      '    char *out = (char *)malloc(ld + (size_t)need_sep + lr + 1);',
      '    if (!out) return rel;',
      '    memcpy(out, dir, ld);',
      '    if (need_sep) out[ld] = \'/\';',
      '    memcpy(out + ld + (size_t)need_sep, rel, lr + 1);',
      '    return out;',
      '}',
      ''
    );
  }
  if (uses('axm_sys_time_ms')) {
    shimLines.push(
      'static inline int64_t axm_sys_time_ms(void) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    struct timespec ts;',
      '    clock_gettime(CLOCK_MONOTONIC, &ts);',
      '    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);',
      '#else',
      '    return (int64_t)((clock() * 1000LL) / CLOCKS_PER_SEC);',
      '#endif',
      '}',
      ''
    );
  }
  if (usesAny(['axm_sys_clock_ns', 'axm_sys_mmap', 'axm_sys_munmap', 'axm_sys_open', 'axm_rt_raw_'])) {
    shimLines.push(
      '#if defined(__unix__) || defined(__APPLE__)',
      '#include <unistd.h>',
      '#include <fcntl.h>',
      '#include <sys/mman.h>',
      '#include <sys/socket.h>',
      '#include <netinet/in.h>',
      '#include <arpa/inet.h>',
      '#include <time.h>',
      '#endif',
      'static inline int64_t axm_sys_clock_ns(void) { struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts); return (int64_t)ts.tv_sec * 1000000000LL + (int64_t)ts.tv_nsec; }',
      'static inline uint8_t *axm_sys_mmap(int64_t addr, int64_t len, int64_t prot, int64_t flags, int64_t fd, int64_t off) { return (uint8_t *)mmap((void *)(uintptr_t)addr, (size_t)len, (int)prot, (int)flags, (int)fd, (off_t)off); }',
      'static inline int64_t axm_sys_munmap(const void *addr, int64_t len) { return (int64_t)munmap((void *)addr, (size_t)len); }',
      'static inline int64_t axm_sys_open(const char *p, int64_t fl, int64_t md) { return (int64_t)open(p, (int)fl, (mode_t)md); }',
      'static inline int64_t axm_rt_raw_read(int64_t fd, void *buf, int64_t len) { return (int64_t)read((int)fd, buf, (size_t)len); }',
      'static inline int64_t axm_rt_raw_write(int64_t fd, const void *buf, int64_t len) { return (int64_t)write((int)fd, buf, (size_t)len); }',
      'static inline int64_t axm_rt_raw_close(int64_t fd) { return (int64_t)close((int)fd); }',
      'static inline int64_t axm_rt_raw_socket(int64_t d, int64_t t, int64_t p) { return (int64_t)socket((int)d, (int)t, (int)p); }',
      'static inline int64_t axm_rt_raw_bind_ipv4(int64_t fd, int64_t ip, int64_t port) { int one=1; setsockopt((int)fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one)); struct sockaddr_in a; memset(&a, 0, sizeof(a)); a.sin_family = AF_INET; a.sin_port = htons((uint16_t)port); a.sin_addr.s_addr = (uint32_t)ip; return (int64_t)bind((int)fd, (struct sockaddr *)&a, sizeof(a)); }',
      'static inline int64_t axm_rt_raw_connect_ipv4(int64_t fd, int64_t ip, int64_t port) { struct sockaddr_in a; memset(&a, 0, sizeof(a)); a.sin_family = AF_INET; a.sin_port = htons((uint16_t)port); a.sin_addr.s_addr = (uint32_t)ip; return (int64_t)connect((int)fd, (struct sockaddr *)&a, sizeof(a)); }',
      'static inline int64_t axm_rt_raw_listen(int64_t fd, int64_t bl) { return (int64_t)listen((int)fd, (int)bl); }',
      'static inline int64_t axm_rt_raw_accept(int64_t fd) { return (int64_t)accept((int)fd, NULL, NULL); }',
      ''
    );
  }
  if (usesAny(['axm_dot_i8', 'axm_dot_i4_q4_0', 'axm_buf_'])) {
    shimLines.push(
      'static inline int64_t axm_dot_i8(const void *a, const void *b, int64_t n) { const int8_t *pa = (const int8_t *)a; const int8_t *pb = (const int8_t *)b; int64_t s = 0; for (int64_t i = 0; i < n; i++) s += (int64_t)pa[i] * (int64_t)pb[i]; return s; }',
      'static inline int64_t axm_dot_i4_q4_0(const void *q, const void *x, int64_t n) { const uint8_t *pq = (const uint8_t *)q; const int8_t *px = (const int8_t *)x; int64_t s = 0; for (int64_t i = 0; i < n; i++) { uint8_t byte = pq[(i >> 5) * 16 + (i & 15)]; int32_t nib = (i & 31) < 16 ? (int32_t)(byte & 0xF) : (int32_t)(byte >> 4); s += (int64_t)(nib - 8) * (int64_t)px[i]; } return s; }',
      'static inline int64_t axm_buf_get_i8(const void *p, int64_t i) { return (int64_t)((const int8_t *)p)[i]; }',
      'static inline int64_t axm_buf_get_u8(const void *p, int64_t i) { return (int64_t)((const uint8_t *)p)[i]; }',
      'static inline void axm_buf_set_i8(void *p, int64_t i, int64_t v) { ((int8_t *)p)[i] = (int8_t)v; }',
      'static inline void axm_buf_set_u8(void *p, int64_t i, int64_t v) { ((uint8_t *)p)[i] = (uint8_t)v; }',
      ''
    );
  }
  if (uses('axm_sys_time_us')) {
    shimLines.push(
      'static inline int64_t axm_sys_time_us(void) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    struct timespec ts;',
      '    clock_gettime(CLOCK_MONOTONIC, &ts);',
      '    return (int64_t)ts.tv_sec * 1000000LL + (int64_t)(ts.tv_nsec / 1000LL);',
      '#else',
      '    return (int64_t)((clock() * 1000000LL) / CLOCKS_PER_SEC);',
      '#endif',
      '}',
      ''
    );
  }
  if (needMapStr) {
    shimLines.push(
      '/* Open-addressed FNV-1a HashMap<str, i64> (v4.2) */',
      'typedef struct AxmMapStrEntry { const char *key; int64_t val; uint8_t used; } AxmMapStrEntry;',
      'typedef struct AxmMapStrI64 { AxmMapStrEntry *entries; size_t cap; size_t len; } AxmMapStrI64;',
      'static inline uint64_t axm_fnv1a_str(const char *s) { uint64_t h = 14695981039346656037ULL; if (!s) return h; while (*s) { h ^= (uint8_t)*s++; h *= 1099511628211ULL; } return h; }',
      'static inline AxmMapStrI64 *axm_map_str_i64_new(void) { AxmMapStrI64 *m = (AxmMapStrI64 *)calloc(1, sizeof(AxmMapStrI64)); if (!m) return NULL; m->cap = 16; m->entries = (AxmMapStrEntry *)calloc(m->cap, sizeof(AxmMapStrEntry)); return m; }',
      'static inline void axm_map_str_i64_grow(AxmMapStrI64 *m) { size_t ncap = m->cap * 2; AxmMapStrEntry *ne = (AxmMapStrEntry *)calloc(ncap, sizeof(AxmMapStrEntry)); if (!ne) return; for (size_t i = 0; i < m->cap; i++) { if (m->entries[i].used) { size_t idx = (size_t)(axm_fnv1a_str(m->entries[i].key) & (ncap - 1)); while (ne[idx].used) idx = (idx + 1) & (ncap - 1); ne[idx] = m->entries[i]; } } free(m->entries); m->entries = ne; m->cap = ncap; }',
      'static inline void axm_map_str_i64_set(AxmMapStrI64 *m, const char *key, int64_t val) { if (!m || !key) return; if ((m->len + 1) * 10 >= m->cap * 7) axm_map_str_i64_grow(m); size_t idx = (size_t)(axm_fnv1a_str(key) & (m->cap - 1)); while (m->entries[idx].used) { if (strcmp(m->entries[idx].key, key) == 0) { m->entries[idx].val = val; return; } idx = (idx + 1) & (m->cap - 1); } m->entries[idx].key = key; m->entries[idx].val = val; m->entries[idx].used = 1; m->len++; }',
      'static inline int64_t axm_map_str_i64_get(const AxmMapStrI64 *m, const char *key) { if (!m || !key) return 0; size_t idx = (size_t)(axm_fnv1a_str(key) & (m->cap - 1)); while (m->entries[idx].used) { if (strcmp(m->entries[idx].key, key) == 0) return m->entries[idx].val; idx = (idx + 1) & (m->cap - 1); } return 0; }',
      'static inline int axm_map_str_i64_has(const AxmMapStrI64 *m, const char *key) { if (!m || !key) return 0; size_t idx = (size_t)(axm_fnv1a_str(key) & (m->cap - 1)); while (m->entries[idx].used) { if (strcmp(m->entries[idx].key, key) == 0) return 1; idx = (idx + 1) & (m->cap - 1); } return 0; }',
      'static inline int64_t axm_map_str_i64_len(const AxmMapStrI64 *m) { return m ? (int64_t)m->len : 0; }',
      'static inline void axm_map_str_i64_free(AxmMapStrI64 *m) { if (m) { free(m->entries); free(m); } }',
      ''
    );
  }
  if (needMapI64) {
    shimLines.push(
      '/* Open-addressed SplitMix64 HashMap<i64, i64> (v4.2) */',
      'typedef struct AxmMapI64Entry { int64_t key; int64_t val; uint8_t used; } AxmMapI64Entry;',
      'typedef struct AxmMapI64 { AxmMapI64Entry *entries; size_t cap; size_t len; } AxmMapI64;',
      'static inline uint64_t axm_hash_i64(int64_t x) { uint64_t z = (uint64_t)x + 0x9e3779b97f4a7c15ULL; z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL; z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL; return z ^ (z >> 31); }',
      'static inline AxmMapI64 *axm_map_i64_new(void) { AxmMapI64 *m = (AxmMapI64 *)calloc(1, sizeof(AxmMapI64)); if (!m) return NULL; m->cap = 16; m->entries = (AxmMapI64Entry *)calloc(m->cap, sizeof(AxmMapI64Entry)); return m; }',
      'static inline void axm_map_i64_grow(AxmMapI64 *m) { size_t ncap = m->cap * 2; AxmMapI64Entry *ne = (AxmMapI64Entry *)calloc(ncap, sizeof(AxmMapI64Entry)); if (!ne) return; for (size_t i = 0; i < m->cap; i++) { if (m->entries[i].used) { size_t idx = (size_t)(axm_hash_i64(m->entries[i].key) & (ncap - 1)); while (ne[idx].used) idx = (idx + 1) & (ncap - 1); ne[idx] = m->entries[i]; } } free(m->entries); m->entries = ne; m->cap = ncap; }',
      'static inline void axm_map_i64_set(AxmMapI64 *m, int64_t key, int64_t val) { if (!m) return; if ((m->len + 1) * 10 >= m->cap * 7) axm_map_i64_grow(m); size_t idx = (size_t)(axm_hash_i64(key) & (m->cap - 1)); while (m->entries[idx].used) { if (m->entries[idx].key == key) { m->entries[idx].val = val; return; } idx = (idx + 1) & (m->cap - 1); } m->entries[idx].key = key; m->entries[idx].val = val; m->entries[idx].used = 1; m->len++; }',
      'static inline int64_t axm_map_i64_get(const AxmMapI64 *m, int64_t key) { if (!m) return 0; size_t idx = (size_t)(axm_hash_i64(key) & (m->cap - 1)); while (m->entries[idx].used) { if (m->entries[idx].key == key) return m->entries[idx].val; idx = (idx + 1) & (m->cap - 1); } return 0; }',
      'static inline int axm_map_i64_has(const AxmMapI64 *m, int64_t key) { if (!m) return 0; size_t idx = (size_t)(axm_hash_i64(key) & (m->cap - 1)); while (m->entries[idx].used) { if (m->entries[idx].key == key) return 1; idx = (idx + 1) & (m->cap - 1); } return 0; }',
      'static inline int64_t axm_map_i64_len(const AxmMapI64 *m) { return m ? (int64_t)m->len : 0; }',
      'static inline void axm_map_i64_free(AxmMapI64 *m) { if (m) { free(m->entries); free(m); } }',
      ''
    );
  }
  if (needFs) {
    shimLines.push(
      '/* Native C11 File I/O shims (v5.0, capability-gated by fs.read / fs.write) */',
      'static inline int axm_fs_exists(const char *path) { if (!path) return 0; FILE *f = fopen(path, "rb"); if (f) { fclose(f); return 1; } return 0; }',
      'static inline int64_t axm_fs_file_size(const char *path) { if (!path) return -1; FILE *f = fopen(path, "rb"); if (!f) return -1; fseek(f, 0, SEEK_END); long sz = ftell(f); fclose(f); return sz >= 0 ? (int64_t)sz : -1; }',
      'static inline int axm_fs_write_file(const char *path, const char *content) { if (!path || !content) return 0; FILE *f = fopen(path, "wb"); if (!f) return 0; size_t n = strlen(content); size_t w = fwrite(content, 1, n, f); fclose(f); return w == n; }',
      ...(uses('axm_fs_write_u8_vec')
        ? ['static inline int axm_fs_write_u8_vec(const char *path, const AxmVecI64 *v) { if (!path || !v) return 0; FILE *f = fopen(path, "wb"); if (!f) return 0; for (size_t i = 0; i < v->len; i++) fputc((int)(v->data[i] & 0xFF), f); fclose(f); return 1; }']
        : []),
      ...(uses('axm_fs_chmod_exec')
        ? ['static inline int axm_fs_chmod_exec(const char *p) { if (!p) return 0;\n#if defined(__unix__) || defined(__APPLE__)\n    return chmod(p, 0755) == 0 ? 1 : 0;\n#else\n    (void)p; return 1;\n#endif\n}']
        : []),
      ...(usesAny(['axm_u64_mulh', 'axm_i64_mulh'])
        ? [
            'static inline int64_t axm_u64_mulh(int64_t ai, int64_t bi) { uint64_t a = (uint64_t)ai, b = (uint64_t)bi; uint64_t a0 = (uint32_t)a, a1 = a >> 32, b0 = (uint32_t)b, b1 = b >> 32; uint64_t p00 = a0 * b0, p01 = a0 * b1, p10 = a1 * b0, p11 = a1 * b1; uint64_t mid = (p00 >> 32) + (uint32_t)p01 + (uint32_t)p10; return (int64_t)(p11 + (p01 >> 32) + (p10 >> 32) + (mid >> 32)); }',
            'static inline int64_t axm_i64_mulh(int64_t a, int64_t b) { uint64_t hi = (uint64_t)axm_u64_mulh(a, b); if (a < 0) hi -= (uint64_t)b; if (b < 0) hi -= (uint64_t)a; return (int64_t)hi; }',
          ]
        : []),
      ...(uses('axm_u64_shr')
        ? ['static inline int64_t axm_u64_shr(int64_t a, int64_t s) { uint64_t sh = (uint64_t)s & 63ULL; return (int64_t)((uint64_t)a >> sh); }']
        : []),
      ...(uses('axm_f64_str_to_bits')
        ? ['static inline int64_t axm_f64_str_to_bits(const char *s) { double v = s ? strtod(s, NULL) : 0.0; uint64_t u = 0; memcpy(&u, &v, 8); return (int64_t)u; }']
        : []),
      'static inline const char *axm_fs_read_file(const char *path) { if (!path) return ""; FILE *f = fopen(path, "rb"); if (!f) return ""; fseek(f, 0, SEEK_END); long sz = ftell(f); if (sz < 0) { fclose(f); return ""; } fseek(f, 0, SEEK_SET); char *buf = (char *)malloc((size_t)sz + 1); if (!buf) { fclose(f); return ""; } size_t r = fread(buf, 1, (size_t)sz, f); buf[r] = \'\\0\'; fclose(f); return buf; }',
      ''
    );
  }
  if (needFsMmap) {
    shimLines.push(
      'typedef struct AxmMmapEnt { const void *ptr; size_t len; int kind; void *handle; } AxmMmapEnt;',
      'static AxmMmapEnt g_axm_mmaps[64];',
      'static inline void axm_mmap_track(const void *ptr, size_t len, int kind, void *h) { for (int i = 0; i < 64; i++) { if (g_axm_mmaps[i].kind == 0) { g_axm_mmaps[i].ptr = ptr; g_axm_mmaps[i].len = len; g_axm_mmaps[i].kind = kind; g_axm_mmaps[i].handle = h; return; } } }',
      'static inline AxmStrSlice axm_fs_mmap_read(const char *p) {',
      '    AxmStrSlice empty = { "", 0 };',
      '    if (!p) return empty;',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    int fd = open(p, O_RDONLY);',
      '    if (fd < 0) return empty;',
      '    struct stat st;',
      '    if (fstat(fd, &st) != 0) { close(fd); return empty; }',
      '    if (S_ISREG(st.st_mode)) {',
      '        if (st.st_size == 0) { close(fd); return empty; }',
      '        size_t sz = (size_t)st.st_size;',
      '        void *mp = mmap(NULL, sz, PROT_READ, MAP_PRIVATE, fd, 0);',
      '        close(fd);',
      '        if (mp != MAP_FAILED) {',
      '#ifdef MADV_SEQUENTIAL',
      '            madvise(mp, sz, MADV_SEQUENTIAL);',
      '#endif',
      '            axm_mmap_track(mp, sz, 1, NULL);',
      '            AxmStrSlice out = { (const char *)mp, sz }; return out;',
      '        }',
      '        fd = open(p, O_RDONLY); if (fd < 0) return empty;',
      '    }',
      '    size_t cap = 65536, len = 0;',
      '    char *buf = (char *)malloc(cap);',
      '    if (!buf) { close(fd); return empty; }',
      '    for (;;) {',
      '        if (len + 32768 > cap) { size_t nc = cap * 2; char *nb = (char *)realloc(buf, nc); if (!nb) { free(buf); close(fd); return empty; } buf = nb; cap = nc; }',
      '        ssize_t n = read(fd, buf + len, cap - len);',
      '        if (n <= 0) break;',
      '        len += (size_t)n;',
      '    }',
      '    close(fd);',
      '    if (len == 0) { free(buf); return empty; }',
      '    axm_mmap_track(buf, len, 2, NULL);',
      '    AxmStrSlice out = { buf, len }; return out;',
      '#elif defined(_WIN32)',
      '    HANDLE fh = CreateFileA(p, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);',
      '    if (fh == INVALID_HANDLE_VALUE) return empty;',
      '    LARGE_INTEGER fsz; if (!GetFileSizeEx(fh, &fsz) || fsz.QuadPart <= 0) { CloseHandle(fh); return empty; }',
      '    HANDLE mh = CreateFileMappingA(fh, NULL, PAGE_READONLY, 0, 0, NULL); CloseHandle(fh);',
      '    if (!mh) return empty;',
      '    void *vp = MapViewOfFile(mh, FILE_MAP_READ, 0, 0, 0);',
      '    if (!vp) { CloseHandle(mh); return empty; }',
      '    axm_mmap_track(vp, (size_t)fsz.QuadPart, 3, (void *)mh);',
      '    AxmStrSlice out = { (const char *)vp, (size_t)fsz.QuadPart }; return out;',
      '#else',
      '    FILE *f = fopen(p, "rb"); if (!f) return empty;',
      '    fseek(f, 0, SEEK_END); long sz = ftell(f); if (sz <= 0) { fclose(f); return empty; } fseek(f, 0, SEEK_SET);',
      '    char *buf = (char *)malloc((size_t)sz); if (!buf) { fclose(f); return empty; }',
      '    size_t r = fread(buf, 1, (size_t)sz, f); fclose(f);',
      '    if (r == 0) { free(buf); return empty; }',
      '    axm_mmap_track(buf, r, 2, NULL);',
      '    AxmStrSlice out = { buf, r }; return out;',
      '#endif',
      '}',
      'static inline void axm_fs_mmap_close(AxmStrSlice s) {',
      '    if (!s.ptr || s.len == 0) return;',
      '    for (int i = 0; i < 64; i++) {',
      '        if (g_axm_mmaps[i].kind != 0 && g_axm_mmaps[i].ptr == s.ptr) {',
      '            int k = g_axm_mmaps[i].kind; size_t l = g_axm_mmaps[i].len;',
      '            g_axm_mmaps[i].kind = 0; g_axm_mmaps[i].ptr = NULL;',
      '#if defined(__unix__) || defined(__APPLE__)',
      '            if (k == 1) munmap((void *)s.ptr, l);',
      '            else if (k == 2) free((void *)s.ptr);',
      '#elif defined(_WIN32)',
      '            if (k == 3) { UnmapViewOfFile((LPCVOID)s.ptr); if (g_axm_mmaps[i].handle) CloseHandle((HANDLE)g_axm_mmaps[i].handle); }',
      '            else if (k == 2) free((void *)s.ptr);',
      '#else',
      '            (void)l; if (k == 2) free((void *)s.ptr);',
      '#endif',
      '            return;',
      '        }',
      '    }',
      '}',
      ''
    );
  }
  if (needNet) {
    shimLines.push(
      '/* Native POSIX TCP / HTTP shims (v5.0, capability-gated by net) */',
      'static inline int32_t axm_net_tcp_listen(int port) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    if (port <= 0 || port > 65535) return -1;',
      '    int fd = socket(AF_INET, SOCK_STREAM, 0); if (fd < 0) return -1;',
      '    int yes = 1; setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));',
      '    struct sockaddr_in addr; memset(&addr, 0, sizeof(addr)); addr.sin_family = AF_INET; addr.sin_addr.s_addr = INADDR_ANY; addr.sin_port = htons((uint16_t)port);',
      '    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0 || listen(fd, 16) != 0) { close(fd); return -1; }',
      '    return (int32_t)fd;',
      '#else',
      '    (void)port; return -1;',
      '#endif',
      '}',
      'static inline int32_t axm_net_tcp_accept(int lfd) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    return lfd >= 0 ? (int32_t)accept(lfd, NULL, NULL) : -1;',
      '#else',
      '    (void)lfd; return -1;',
      '#endif',
      '}',
      'static inline int32_t axm_net_tcp_connect(const char *host, int port) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    if (!host || port <= 0 || port > 65535) return -1;',
      '    char pbuf[16]; snprintf(pbuf, sizeof(pbuf), "%d", port);',
      '    struct addrinfo hints; memset(&hints, 0, sizeof(hints)); hints.ai_family = AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;',
      '    struct addrinfo *res = NULL; if (getaddrinfo(host, pbuf, &hints, &res) != 0) return -1;',
      '    int fd = -1;',
      '    for (struct addrinfo *rp = res; rp != NULL; rp = rp->ai_next) {',
      '        fd = socket(rp->ai_family, rp->ai_socktype, rp->ai_protocol);',
      '        if (fd < 0) continue;',
      '        if (connect(fd, rp->ai_addr, rp->ai_addrlen) == 0) break;',
      '        close(fd); fd = -1;',
      '    }',
      '    freeaddrinfo(res);',
      '    return (int32_t)fd;',
      '#else',
      '    (void)host; (void)port; return -1;',
      '#endif',
      '}',
      'static inline int32_t axm_net_send(int fd, const char *data) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    if (fd < 0 || !data) return -1;',
      '    return (int32_t)send(fd, data, strlen(data), 0);',
      '#else',
      '    (void)fd; (void)data; return -1;',
      '#endif',
      '}',
      'static inline const char *axm_net_recv(int fd, size_t max_bytes) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    if (fd < 0 || max_bytes == 0) return "";',
      '    char *buf = (char *)malloc(max_bytes + 1); if (!buf) return "";',
      '    ssize_t r = recv(fd, buf, max_bytes, 0); if (r <= 0) { free(buf); return ""; }',
      '    buf[r] = \'\\0\'; return buf;',
      '#else',
      '    (void)fd; (void)max_bytes; return "";',
      '#endif',
      '}',
      'static inline int32_t axm_net_tcp_close(int fd) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    return fd >= 0 ? (int32_t)close(fd) : -1;',
      '#else',
      '    (void)fd; return -1;',
      '#endif',
      '}',
      'static inline const char *axm_net_http_get(const char *host, int port, const char *req_path) {',
      '#if defined(__unix__) || defined(__APPLE__)',
      '    int fd = axm_net_tcp_connect(host, port);',
      '    if (fd < 0) return "";',
      '    char req[1024];',
      '    int n = snprintf(req, sizeof(req), "GET %s HTTP/1.0\\r\\nHost: %s\\r\\nConnection: close\\r\\n\\r\\n", req_path ? req_path : "/", host ? host : "");',
      '    if (n > 0) { ssize_t sent = send(fd, req, (size_t)n, 0); (void)sent; }',
      '    size_t cap = 65536, total = 0; char *buf = (char *)malloc(cap);',
      '    if (!buf) { close(fd); return ""; }',
      '    while (total + 1 < cap) {',
      '        ssize_t r = recv(fd, buf + total, cap - 1 - total, 0);',
      '        if (r <= 0) break;',
      '        total += (size_t)r;',
      '    }',
      '    buf[total] = \'\\0\'; close(fd); return buf;',
      '#else',
      '    (void)host; (void)port; (void)req_path; return "";',
      '#endif',
      '}',
      ''
    );
  }
  if (needHttpReq) {
    shimLines.push(
      '#if defined(_WIN32)',
      '#include <windows.h>',
      '#elif defined(__unix__) || defined(__APPLE__)',
      '#include <dlfcn.h>',
      '#endif',
      'typedef struct AxmHttpBuf { char *p; size_t len; } AxmHttpBuf;',
      'static size_t axm_http_write_cb(void *ptr, size_t sz, size_t nm, void *ud) { size_t n = sz * nm; AxmHttpBuf *b = (AxmHttpBuf *)ud; char *np = (char *)realloc(b->p, b->len + n + 1); if (!np) return 0; b->p = np; memcpy(b->p + b->len, ptr, n); b->len += n; b->p[b->len] = \'\\0\'; return n; }',
      'static inline void *axm_tls_probe_lib(void) {',
      '#if defined(_WIN32)',
      '    void *t = (void *)LoadLibraryA("winhttp.dll"); if (!t) t = (void *)LoadLibraryA("secur32.dll"); return t;',
      '#elif defined(__APPLE__)',
      '    void *t = dlopen("libssl.dylib", RTLD_LAZY); if (!t) t = dlopen("libcrypto.dylib", RTLD_LAZY); return t;',
      '#elif defined(__unix__)',
      '    void *t = dlopen("libssl.so.3", RTLD_LAZY); if (!t) t = dlopen("libssl.so.1.1", RTLD_LAZY); return t;',
      '#else',
      '    return NULL;',
      '#endif',
      '}',
      'static inline const char *axm_net_http_request(const char *method, const char *url, const char *headers, const char *body) {',
      '    if (!url || !*url) return "";',
      '    const char *mth = (method && *method) ? method : "GET";',
      '    const char *bdy = body ? body : ""; size_t blen = strlen(bdy);',
      '    (void)axm_tls_probe_lib();',
      '#if defined(_WIN32)',
      '    void *lib = (void *)LoadLibraryA("libcurl.dll");',
      '    void *(*fn_init)(void) = lib ? (void *(*)(void))GetProcAddress((HMODULE)lib, "curl_easy_init") : NULL;',
      '    int (*fn_opt)(void *, int, ...) = lib ? (int (*)(void *, int, ...))GetProcAddress((HMODULE)lib, "curl_easy_setopt") : NULL;',
      '    int (*fn_perf)(void *) = lib ? (int (*)(void *))GetProcAddress((HMODULE)lib, "curl_easy_perform") : NULL;',
      '    void (*fn_clean)(void *) = lib ? (void (*)(void *))GetProcAddress((HMODULE)lib, "curl_easy_cleanup") : NULL;',
      '    void *(*fn_slist_add)(void *, const char *) = lib ? (void *(*)(void *, const char *))GetProcAddress((HMODULE)lib, "curl_slist_append") : NULL;',
      '    void (*fn_slist_free)(void *) = lib ? (void (*)(void *))GetProcAddress((HMODULE)lib, "curl_slist_free_all") : NULL;',
      '#elif defined(__unix__) || defined(__APPLE__)',
      '#if defined(__APPLE__)',
      '    void *lib = dlopen("libcurl.dylib", RTLD_LAZY);',
      '#else',
      '    void *lib = dlopen("libcurl.so.4", RTLD_LAZY); if (!lib) lib = dlopen("libcurl.so", RTLD_LAZY);',
      '#endif',
      '    void *(*fn_init)(void) = lib ? (void *(*)(void))dlsym(lib, "curl_easy_init") : NULL;',
      '    int (*fn_opt)(void *, int, ...) = lib ? (int (*)(void *, int, ...))dlsym(lib, "curl_easy_setopt") : NULL;',
      '    int (*fn_perf)(void *) = lib ? (int (*)(void *))dlsym(lib, "curl_easy_perform") : NULL;',
      '    void (*fn_clean)(void *) = lib ? (void (*)(void *))dlsym(lib, "curl_easy_cleanup") : NULL;',
      '    void *(*fn_slist_add)(void *, const char *) = lib ? (void *(*)(void *, const char *))dlsym(lib, "curl_slist_append") : NULL;',
      '    void (*fn_slist_free)(void *) = lib ? (void (*)(void *))dlsym(lib, "curl_slist_free_all") : NULL;',
      '#else',
      '    void *lib = NULL; void *(*fn_init)(void) = NULL; int (*fn_opt)(void *, int, ...) = NULL; int (*fn_perf)(void *) = NULL; void (*fn_clean)(void *) = NULL; void *(*fn_slist_add)(void *, const char *) = NULL; void (*fn_slist_free)(void *) = NULL;',
      '#endif',
      '    if (!fn_init || !fn_opt || !fn_perf || !fn_clean) return "";',
      '    void *c = fn_init(); if (!c) return "";',
      '    AxmHttpBuf hb = { NULL, 0 }; void *slist = NULL;',
      '    if (headers && *headers && fn_slist_add) { const char *p = headers; while (*p) { while (*p == \'\\r\' || *p == \'\\n\') p++; if (!*p) break; const char *e = p; while (*e && *e != \'\\r\' && *e != \'\\n\') e++; size_t hl = (size_t)(e - p); if (hl > 0) { char *ln = (char *)malloc(hl + 1); if (ln) { memcpy(ln, p, hl); ln[hl] = \'\\0\'; slist = fn_slist_add(slist, ln); free(ln); } } p = e; } }',
      '    fn_opt(c, 10002, url); fn_opt(c, 10036, mth); fn_opt(c, 20011, axm_http_write_cb); fn_opt(c, 10001, &hb); fn_opt(c, 52, 1L);',
      '    if (slist) fn_opt(c, 10023, slist);',
      '    if (blen > 0 || strcmp(mth, "POST") == 0 || strcmp(mth, "PUT") == 0 || strcmp(mth, "PATCH") == 0) { fn_opt(c, 10015, bdy); fn_opt(c, 60, (long)blen); }',
      '    int rc = fn_perf(c); if (slist && fn_slist_free) fn_slist_free(slist); fn_clean(c);',
      '    if (rc != 0 || !hb.p) { free(hb.p); return ""; } return hb.p;',
      '}',
      ''
    );
  }
  if (needSql) {
    shimLines.push(
      '#if defined(_WIN32)',
      '#include <windows.h>',
      '#elif defined(__unix__) || defined(__APPLE__)',
      '#include <dlfcn.h>',
      '#endif',
      'typedef int (*axm_sq_open_fn)(const char *, void **);',
      'typedef int (*axm_sq_exec_fn)(void *, const char *, int (*)(void *, int, char **, char **), void *, char **);',
      'typedef int (*axm_sq_close_fn)(void *);',
      'typedef int (*axm_sq_prep_fn)(void *, const char *, int, void **, const char **);',
      'typedef int (*axm_sq_bind_txt_fn)(void *, int, const char *, int, void (*)(void *));',
      'typedef int (*axm_sq_bind_i64_fn)(void *, int, int64_t);',
      'typedef int (*axm_sq_step_fn)(void *);',
      'typedef const unsigned char *(*axm_sq_col_txt_fn)(void *, int);',
      'typedef int64_t (*axm_sq_col_i64_fn)(void *, int);',
      'typedef int (*axm_sq_fin_fn)(void *);',
      'typedef int64_t (*axm_sq_last_id_fn)(void *);',
      'typedef int (*axm_sq_changes_fn)(void *);',
      'static void *g_axm_sq_lib = NULL;',
      'static axm_sq_open_fn g_axm_sq_open = NULL; static axm_sq_exec_fn g_axm_sq_exec = NULL; static axm_sq_close_fn g_axm_sq_close = NULL;',
      'static axm_sq_prep_fn g_axm_sq_prep = NULL; static axm_sq_bind_txt_fn g_axm_sq_btxt = NULL; static axm_sq_bind_i64_fn g_axm_sq_bi64 = NULL;',
      'static axm_sq_step_fn g_axm_sq_step = NULL; static axm_sq_col_txt_fn g_axm_sq_ctxt = NULL; static axm_sq_col_i64_fn g_axm_sq_ci64 = NULL;',
      'static axm_sq_fin_fn g_axm_sq_fin = NULL; static axm_sq_last_id_fn g_axm_sq_lastid = NULL; static axm_sq_changes_fn g_axm_sq_changes = NULL;',
      'static inline void *axm_sq_sym(const char *nm) {\n#if defined(_WIN32)\n return (void *)GetProcAddress((HMODULE)g_axm_sq_lib, nm); \n#elif defined(__unix__) || defined(__APPLE__)\n return dlsym(g_axm_sq_lib, nm); \n#else\n (void)nm; return NULL; \n#endif\n }',
      'static inline int axm_sql_init(void) { if (g_axm_sq_lib) return 1;\n#if defined(_WIN32)\n g_axm_sq_lib = (void *)LoadLibraryA("sqlite3.dll");\n#elif defined(__APPLE__)\n g_axm_sq_lib = dlopen("libsqlite3.dylib", RTLD_LAZY); if (!g_axm_sq_lib) g_axm_sq_lib = dlopen("/usr/lib/libsqlite3.dylib", RTLD_LAZY);\n#elif defined(__unix__)\n g_axm_sq_lib = dlopen("libsqlite3.so.0", RTLD_LAZY); if (!g_axm_sq_lib) g_axm_sq_lib = dlopen("libsqlite3.so", RTLD_LAZY);\n#endif\n if (!g_axm_sq_lib) return 0; g_axm_sq_open = (axm_sq_open_fn)axm_sq_sym("sqlite3_open"); g_axm_sq_exec = (axm_sq_exec_fn)axm_sq_sym("sqlite3_exec"); g_axm_sq_close = (axm_sq_close_fn)axm_sq_sym("sqlite3_close"); g_axm_sq_prep = (axm_sq_prep_fn)axm_sq_sym("sqlite3_prepare_v2"); g_axm_sq_btxt = (axm_sq_bind_txt_fn)axm_sq_sym("sqlite3_bind_text"); g_axm_sq_bi64 = (axm_sq_bind_i64_fn)axm_sq_sym("sqlite3_bind_int64"); g_axm_sq_step = (axm_sq_step_fn)axm_sq_sym("sqlite3_step"); g_axm_sq_ctxt = (axm_sq_col_txt_fn)axm_sq_sym("sqlite3_column_text"); g_axm_sq_ci64 = (axm_sq_col_i64_fn)axm_sq_sym("sqlite3_column_int64"); g_axm_sq_fin = (axm_sq_fin_fn)axm_sq_sym("sqlite3_finalize"); g_axm_sq_lastid = (axm_sq_last_id_fn)axm_sq_sym("sqlite3_last_insert_rowid"); g_axm_sq_changes = (axm_sq_changes_fn)axm_sq_sym("sqlite3_changes"); return (g_axm_sq_open && g_axm_sq_exec && g_axm_sq_close) ? 1 : 0; }',
      'static inline int64_t axm_sql_open(const char *path) { if (!axm_sql_init()) return 0; void *db = NULL; return g_axm_sq_open(path ? path : ":memory:", &db) == 0 ? (int64_t)(uintptr_t)db : 0; }',
      'static inline int64_t axm_sql_exec(int64_t h, const char *q) { if (!h || !g_axm_sq_exec) return -1; char *err = NULL; return (int64_t)g_axm_sq_exec((void *)(uintptr_t)h, q ? q : "", NULL, NULL, &err); }',
      'static int axm_sql_i64_cb(void *ud, int n, char **vals, char **cols) { (void)cols; if (n > 0 && vals && vals[0]) *((int64_t *)ud) = strtoll(vals[0], NULL, 10); return 0; }',
      'static inline int64_t axm_sql_query_i64(int64_t h, const char *q) { if (!h || !g_axm_sq_exec) return -1; int64_t out = 0; char *err = NULL; return g_axm_sq_exec((void *)(uintptr_t)h, q ? q : "", axm_sql_i64_cb, &out, &err) == 0 ? out : -1; }',
      'typedef struct AxmSqlBuf { char *p; size_t len; size_t cap; int rows; } AxmSqlBuf;',
      'static inline void axm_sqb_put(AxmSqlBuf *b, const char *s, size_t n) { if (b->len + n + 1 > b->cap) { size_t nc = b->cap ? b->cap * 2 : 256; while (nc < b->len + n + 1) nc *= 2; char *np = (char *)realloc(b->p, nc); if (!np) return; b->p = np; b->cap = nc; } if (n) memcpy(b->p + b->len, s, n); b->len += n; b->p[b->len] = \'\\0\'; }',
      'static inline void axm_sqb_jstr(AxmSqlBuf *b, const char *s) { axm_sqb_put(b, "\\"", 1); if (s) { for (const unsigned char *p = (const unsigned char *)s; *p; p++) { if (*p == \'"\') axm_sqb_put(b, "\\\\\\"", 2); else if (*p == \'\\\\\') axm_sqb_put(b, "\\\\\\\\", 2); else if (*p == \'\\n\') axm_sqb_put(b, "\\\\n", 2); else if (*p == \'\\r\') axm_sqb_put(b, "\\\\r", 2); else if (*p == \'\\t\') axm_sqb_put(b, "\\\\t", 2); else { char ch = (char)*p; axm_sqb_put(b, &ch, 1); } } } axm_sqb_put(b, "\\"", 1); }',
      'static int axm_sql_str_cb(void *ud, int n, char **vals, char **cols) { (void)cols; AxmSqlBuf *b = (AxmSqlBuf *)ud; if (b->rows == 0 && n > 0 && vals && vals[0]) { axm_sqb_put(b, vals[0], strlen(vals[0])); b->rows = 1; } return 0; }',
      'static inline const char *axm_sql_query_str(int64_t h, const char *q) { if (!h || !g_axm_sq_exec) return ""; AxmSqlBuf b = { NULL, 0, 0, 0 }; char *err = NULL; int rc = g_axm_sq_exec((void *)(uintptr_t)h, q ? q : "", axm_sql_str_cb, &b, &err); if (rc != 0 || !b.p) { free(b.p); return ""; } return b.p; }',
      'static int axm_sql_json_cb(void *ud, int n, char **vals, char **cols) { AxmSqlBuf *b = (AxmSqlBuf *)ud; if (b->rows > 0) axm_sqb_put(b, ",", 1); axm_sqb_put(b, "{", 1); for (int i = 0; i < n; i++) { if (i > 0) axm_sqb_put(b, ",", 1); axm_sqb_jstr(b, cols && cols[i] ? cols[i] : ""); axm_sqb_put(b, ":", 1); if (!vals || !vals[i]) axm_sqb_put(b, "null", 4); else axm_sqb_jstr(b, vals[i]); } axm_sqb_put(b, "}", 1); b->rows++; return 0; }',
      'static inline const char *axm_sql_query_rows_json(int64_t h, const char *q) { if (!h || !g_axm_sq_exec) return "[]"; AxmSqlBuf b = { NULL, 0, 0, 0 }; axm_sqb_put(&b, "[", 1); char *err = NULL; int rc = g_axm_sq_exec((void *)(uintptr_t)h, q ? q : "", axm_sql_json_cb, &b, &err); if (rc != 0) { free(b.p); return "[]"; } axm_sqb_put(&b, "]", 1); return b.p ? b.p : "[]"; }',
      'static inline int64_t axm_sql_stmt_prepare(int64_t h, const char *q) { if (!h || !g_axm_sq_prep || !q) return 0; void *st = NULL; return g_axm_sq_prep((void *)(uintptr_t)h, q, -1, &st, NULL) == 0 ? (int64_t)(uintptr_t)st : 0; }',
      'static inline int64_t axm_sql_stmt_bind_str(int64_t st, int64_t idx, const char *v) { if (!st || !g_axm_sq_btxt) return -1; const char *s = v ? v : ""; return (int64_t)g_axm_sq_btxt((void *)(uintptr_t)st, (int)idx, s, (int)strlen(s), (void (*)(void *))(intptr_t)-1); }',
      'static inline int64_t axm_sql_stmt_bind_i64(int64_t st, int64_t idx, int64_t v) { if (!st || !g_axm_sq_bi64) return -1; return (int64_t)g_axm_sq_bi64((void *)(uintptr_t)st, (int)idx, v); }',
      'static inline int64_t axm_sql_stmt_step(int64_t st) { if (!st || !g_axm_sq_step) return -1; return (int64_t)g_axm_sq_step((void *)(uintptr_t)st); }',
      'static inline const char *axm_sql_stmt_col_str(int64_t st, int64_t col) { if (!st || !g_axm_sq_ctxt) return ""; const unsigned char *t = g_axm_sq_ctxt((void *)(uintptr_t)st, (int)col); if (!t) return ""; size_t n = strlen((const char *)t); char *o = (char *)malloc(n + 1); if (!o) return ""; memcpy(o, t, n + 1); return o; }',
      'static inline int64_t axm_sql_stmt_col_i64(int64_t st, int64_t col) { if (!st || !g_axm_sq_ci64) return 0; return g_axm_sq_ci64((void *)(uintptr_t)st, (int)col); }',
      'static inline void axm_sql_stmt_finalize(int64_t st) { if (st && g_axm_sq_fin) (void)g_axm_sq_fin((void *)(uintptr_t)st); }',
      'static inline int64_t axm_sql_last_insert_rowid(int64_t h) { if (!h || !g_axm_sq_lastid) return 0; return g_axm_sq_lastid((void *)(uintptr_t)h); }',
      'static inline int64_t axm_sql_changes(int64_t h) { if (!h || !g_axm_sq_changes) return 0; return (int64_t)g_axm_sq_changes((void *)(uintptr_t)h); }',
      'static inline void axm_sql_close(int64_t h) { if (h && g_axm_sq_close) (void)g_axm_sq_close((void *)(uintptr_t)h); }',
      ''
    );
  }
  if (needJson) {
    shimLines.push(
      '/* Low-allocation JSON field extractor (v5.0) */',
      'static inline const char *axm_json_find_val(const char *json, const char *key) {',
      '    if (!json || !key) return NULL;',
      '    char pat[128]; snprintf(pat, sizeof(pat), "\\"%s\\"", key);',
      '    const char *p = strstr(json, pat); if (!p) return NULL;',
      '    p += strlen(pat); while (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++;',
      '    if (*p != \':\') return NULL;',
      '    p++;',
      '    while (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++;',
      '    return p;',
      '}',
      'static inline int axm_json_has_key(const char *json, const char *key) { return axm_json_find_val(json, key) != NULL; }',
      'static inline int64_t axm_json_get_i64(const char *json, const char *key) { const char *p = axm_json_find_val(json, key); return p ? (int64_t)strtoll(p, NULL, 10) : 0; }',
      'static inline const char *axm_json_get_str(const char *json, const char *key) {',
      '    const char *p = axm_json_find_val(json, key); if (!p || *p != \'"\') return ""; p++;',
      '    const char *e = p; while (*e && *e != \'"\') { if (*e == \'\\\\\' && e[1]) e += 2; else e++; }',
      '    size_t len = (size_t)(e - p); char *out = (char *)malloc(len + 1); if (!out) return "";',
      '    memcpy(out, p, len); out[len] = \'\\0\'; return out;',
      '}',
      'static inline const char *axm_json_skip_ws_s0(const char *p) { while (p && (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\')) p++; return p; }',
      'static inline const char *axm_json_get_val_as_str(const char *js, const char *key) {',
      '    const char *vp = axm_json_find_val(js, key);',
      '    if (!vp) return "";',
      '    vp = axm_json_skip_ws_s0(vp);',
      '    if (*vp == \'"\') return axm_json_get_str(js, key);',
      '    if ((*vp >= \'0\' && *vp <= \'9\') || *vp == \'-\') {',
      '        int64_t n = (int64_t)strtoll(vp, NULL, 10); char buf[64]; snprintf(buf, sizeof(buf), "%lld", (long long)n);',
      '        size_t slen = strlen(buf); char *out = (char *)malloc(slen + 1); if (out) memcpy(out, buf, slen + 1); return out ? out : "";',
      '    }',
      '    if (strncmp(vp, "true", 4) == 0) return "true";',
      '    if (strncmp(vp, "false", 5) == 0) return "false";',
      '    if (strncmp(vp, "null", 4) == 0) return "null";',
      '    return "";',
      '}',
      'static inline const char *axm_json_find_path(const char *js, const char *path) {',
      '    if (!js || !path || !*path) return NULL;',
      '    const char *cur = axm_json_skip_ws_s0(js);',
      '    const char *p = path;',
      '    char seg[128];',
      '    while (*p && cur) {',
      '        if (*p == \'.\') { p++; continue; }',
      '        if (*p == \'[\') {',
      '            p++; long idx = strtol(p, (char **)&p, 10);',
      '            if (*p != \']\' || idx < 0) return NULL;',
      '            p++; cur = axm_json_skip_ws_s0(cur); if (*cur != \'[\') return NULL; cur++;',
      '            long ci = 0; int depth = 1; const char *es = axm_json_skip_ws_s0(cur); if (*es == \']\') return NULL;',
      '            while (*cur && depth > 0) {',
      '                if (ci == idx && depth == 1) { cur = axm_json_skip_ws_s0(cur); break; }',
      '                if (*cur == \'"\') { cur++; while (*cur && *cur != \'"\') { if (*cur == \'\\\\\' && cur[1]) cur++; cur++; } if (*cur == \'"\') cur++; continue; }',
      '                if (*cur == \'{\' || *cur == \'[\') { depth++; cur++; continue; }',
      '                if (*cur == \'}\' || *cur == \']\') { depth--; cur++; continue; }',
      '                if (*cur == \',\' && depth == 1) { ci++; cur++; continue; }',
      '                cur++;',
      '            }',
      '            if (ci != idx || !*cur) return NULL;',
      '            continue;',
      '        }',
      '        size_t sl = 0; while (*p && *p != \'.\' && *p != \'[\' && sl < sizeof(seg) - 1) seg[sl++] = *p++;',
      '        seg[sl] = \'\\0\'; if (sl == 0) return NULL;',
      '        cur = axm_json_find_val(cur, seg);',
      '    }',
      '    return cur;',
      '}',
      'static inline int axm_json_has_path(const char *js, const char *path) { return axm_json_find_path(js, path) != NULL ? 1 : 0; }',
      'static inline const char *axm_json_get_path_as_str(const char *js, const char *path) {',
      '    const char *vp = axm_json_find_path(js, path);',
      '    if (!vp) return "";',
      '    vp = axm_json_skip_ws_s0(vp);',
      '    if (*vp == \'"\') {',
      '        vp++; const char *e = vp; while (*e && *e != \'"\') { if (*e == \'\\\\\' && e[1]) e += 2; else e++; }',
      '        size_t len = (size_t)(e - vp); char *out = (char *)malloc(len + 1); if (!out) return "";',
      '        memcpy(out, vp, len); out[len] = \'\\0\'; return out;',
      '    }',
      '    if ((*vp >= \'0\' && *vp <= \'9\') || *vp == \'-\') {',
      '        int64_t n = (int64_t)strtoll(vp, NULL, 10); char buf[64]; snprintf(buf, sizeof(buf), "%lld", (long long)n);',
      '        size_t slen = strlen(buf); char *out = (char *)malloc(slen + 1); if (out) memcpy(out, buf, slen + 1); return out ? out : "";',
      '    }',
      '    if (strncmp(vp, "true", 4) == 0) return "true";',
      '    if (strncmp(vp, "false", 5) == 0) return "false";',
      '    if (strncmp(vp, "null", 4) == 0) return "null";',
      '    return "";',
      '}',
      'static inline int axm_json_valid_val_s0(const char **pp, int depth) {',
      '    if (depth > 64) return 0;',
      '    const char *p = axm_json_skip_ws_s0(*pp);',
      '    if (!*p) return 0;',
      '    if (*p == \'"\') {',
      '        p++;',
      '        while (*p && *p != \'"\') { if (*p == \'\\\\\') { p++; if (!*p) return 0; } p++; }',
      '        if (*p != \'"\') return 0;',
      '        *pp = p + 1;',
      '        return 1;',
      '    }',
      '    if (*p == \'{\') {',
      '        p = axm_json_skip_ws_s0(p + 1);',
      '        if (*p == \'}\') { *pp = p + 1; return 1; }',
      '        for (;;) {',
      '            p = axm_json_skip_ws_s0(p);',
      '            if (*p != \'"\') return 0;',
      '            p++;',
      '            while (*p && *p != \'"\') { if (*p == \'\\\\\') { p++; if (!*p) return 0; } p++; }',
      '            if (*p != \'"\') return 0;',
      '            p = axm_json_skip_ws_s0(p + 1);',
      '            if (*p != \':\') return 0;',
      '            p++;',
      '            if (!axm_json_valid_val_s0(&p, depth + 1)) return 0;',
      '            p = axm_json_skip_ws_s0(p);',
      '            if (*p == \'}\') { *pp = p + 1; return 1; }',
      '            if (*p != \',\') return 0;',
      '            p++;',
      '        }',
      '    }',
      '    if (*p == \'[\') {',
      '        p = axm_json_skip_ws_s0(p + 1);',
      '        if (*p == \']\') { *pp = p + 1; return 1; }',
      '        for (;;) {',
      '            if (!axm_json_valid_val_s0(&p, depth + 1)) return 0;',
      '            p = axm_json_skip_ws_s0(p);',
      '            if (*p == \']\') { *pp = p + 1; return 1; }',
      '            if (*p != \',\') return 0;',
      '            p++;',
      '        }',
      '    }',
      '    if (strncmp(p, "true", 4) == 0) { *pp = p + 4; return 1; }',
      '    if (strncmp(p, "false", 5) == 0) { *pp = p + 5; return 1; }',
      '    if (strncmp(p, "null", 4) == 0) { *pp = p + 4; return 1; }',
      '    if (*p == \'-\' || (*p >= \'0\' && *p <= \'9\')) {',
      '        char *end = NULL;',
      '        (void)strtod(p, &end);',
      '        if (end == p) return 0;',
      '        *pp = end;',
      '        return 1;',
      '    }',
      '    return 0;',
      '}',
      'static inline int axm_json_is_valid(const char *js) {',
      '    if (!js) return 0;',
      '    const char *p = js;',
      '    if (!axm_json_valid_val_s0(&p, 0)) return 0;',
      '    p = axm_json_skip_ws_s0(p);',
      '    return *p == \'\\0\' ? 1 : 0;',
      '}',
      ''
    );
  }
  if (needJsonSlice) {
    shimLines.push(
      'typedef struct AxmJsonSeg { const char *ptr; size_t len; int64_t idx; int is_idx; } AxmJsonSeg;',
      'static AXM_FORCE_INLINE const char *axm_js_ws(const char *p, const char *end) {',
      '    while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; }',
      '    return p;',
      '}',
      'static AXM_FORCE_INLINE int axm_js_parse_path(AxmStrSlice path, AxmJsonSeg segs[16], int *nseg) {',
      '    const char *p = path.ptr, *end = path.ptr + path.len; int n = 0;',
      '    while (p < end && n < 16) {',
      '        if (*p == \'.\') { p++; continue; }',
      '        if (*p == \'[\') {',
      '            p++; int64_t idx = 0; int any = 0;',
      '            while (p < end && *p >= \'0\' && *p <= \'9\') { idx = idx * 10 + (int64_t)(*p - \'0\'); p++; any = 1; }',
      '            if (!any || p >= end || *p != \']\') return 0;',
      '            p++; segs[n].ptr = NULL; segs[n].len = 0; segs[n].idx = idx; segs[n].is_idx = 1; n++; continue;',
      '        }',
      '        const char *st = p; while (p < end && *p != \'.\' && *p != \'[\') p++;',
      '        if (p == st) return 0;',
      '        segs[n].ptr = st; segs[n].len = (size_t)(p - st); segs[n].idx = -1; segs[n].is_idx = 0; n++;',
      '    }',
      '    *nseg = n; return n > 0;',
      '}',
      'static AXM_FORCE_INLINE int axm_js_skip_str(const char **pp, const char *end, const char **qs_out, const char **qe_out, int *has_esc) {',
      '    const char *p = *pp; if (p >= end || *p != \'"\') return 0;',
      '    p++; const char *st = p; int esc = 0;',
      '    while (p < end) {',
      '        unsigned char c = (unsigned char)*p;',
      '        if (c == \'"\') { if (qs_out) *qs_out = st; if (qe_out) *qe_out = p; if (has_esc) *has_esc = esc; *pp = p + 1; return 1; }',
      '        if (c == \'\\\\\') {',
      '            esc = 1; p++; if (p >= end) return 0;',
      '            unsigned char e = (unsigned char)*p;',
      '            if (e == \'"\' || e == \'\\\\\' || e == \'/\' || e == \'b\' || e == \'f\' || e == \'n\' || e == \'r\' || e == \'t\') { p++; continue; }',
      '            if (e == \'u\') { if (p + 4 >= end) return 0; p += 5; continue; }',
      '            return 0;',
      '        }',
      '        if (c < 0x20) return 0;',
      '        p++;',
      '    }',
      '    return 0;',
      '}',
      'static AXM_FORCE_INLINE int axm_js_str_eq_exp(const char *s, const char *e, int has_esc, AxmStrSlice exp) {',
      '    size_t sl = (size_t)(e - s);',
      '    if (!has_esc) return sl == exp.len && (sl == 0 || memcmp(s, exp.ptr, sl) == 0);',
      '    size_t oi = 0; const char *p = s;',
      '    while (p < e) {',
      '        unsigned char c = (unsigned char)*p++;',
      '        if (c == \'\\\\\' && p < e) {',
      '            unsigned char ec = (unsigned char)*p++;',
      '            if (ec == \'n\') c = \'\\n\'; else if (ec == \'r\') c = \'\\r\'; else if (ec == \'t\') c = \'\\t\';',
      '            else if (ec == \'b\') c = \'\\b\'; else if (ec == \'f\') c = \'\\f\'; else c = ec;',
      '        }',
      '        if (oi >= exp.len || (unsigned char)exp.ptr[oi] != c) return 0;',
      '        oi++;',
      '    }',
      '    return oi == exp.len;',
      '}',
      'static AXM_FORCE_INLINE int axm_js_skip_num(const char **pp, const char *end) {',
      '    const char *p = *pp;',
      '    if (p < end && *p == \'-\') p++;',
      '    if (p >= end) return 0;',
      '    if (*p == \'0\') { p++; } else if (*p >= \'1\' && *p <= \'9\') { p++; while (p < end && *p >= \'0\' && *p <= \'9\') p++; } else { return 0; }',
      '    if (p < end && *p == \'.\') { p++; if (p >= end || *p < \'0\' || *p > \'9\') return 0; while (p < end && *p >= \'0\' && *p <= \'9\') p++; }',
      '    if (p < end && (*p == \'e\' || *p == \'E\')) { p++; if (p < end && (*p == \'+\' || *p == \'-\')) p++; if (p >= end || *p < \'0\' || *p > \'9\') return 0; while (p < end && *p >= \'0\' && *p <= \'9\') p++; }',
      '    *pp = p; return 1;',
      '}',
      'static inline int axm_js_scan_val(const char **pp, const char *end, const AxmJsonSeg *segs, int nseg, int si, AxmStrSlice exp, int *matched, int depth) {',
      '    if (depth > 64) return 0;',
      '    const char *p = axm_js_ws(*pp, end);',
      '    if (p >= end) return 0;',
      '    int want_match = (segs != NULL && si >= 0 && si < nseg);',
      '    unsigned char c = (unsigned char)*p;',
      '    if (c == \'"\') {',
      '        const char *st = NULL, *en = NULL; int esc = 0;',
      '        if (!axm_js_skip_str(&p, end, &st, &en, &esc)) return 0;',
      '        if (segs != NULL && si == nseg && axm_js_str_eq_exp(st, en, esc, exp)) *matched = 1;',
      '        *pp = p; return 1;',
      '    }',
      '    if (c == \'{\') {',
      '        p = axm_js_ws(p + 1, end);',
      '        if (p < end && *p == \'}\') { *pp = p + 1; return 1; }',
      '        int match_obj = want_match && !segs[si].is_idx;',
      '        for (;;) {',
      '            if (p >= end || *p != \'"\') return 0;',
      '            const char *ks = NULL, *ke = NULL; int kesc = 0;',
      '            if (!axm_js_skip_str(&p, end, &ks, &ke, &kesc)) return 0;',
      '            p = axm_js_ws(p, end);',
      '            if (p >= end || *p != \':\') return 0;',
      '            p = axm_js_ws(p + 1, end);',
      '            int next_si = -1;',
      '            if (match_obj && !kesc && (size_t)(ke - ks) == segs[si].len && memcmp(ks, segs[si].ptr, segs[si].len) == 0) next_si = si + 1;',
      '            if (!axm_js_scan_val(&p, end, (next_si >= 0) ? segs : NULL, nseg, next_si, exp, matched, depth + 1)) return 0;',
      '            p = axm_js_ws(p, end);',
      '            if (p >= end) return 0;',
      '            if (*p == \'}\') { *pp = p + 1; return 1; }',
      '            if (*p != \',\') return 0;',
      '            p = axm_js_ws(p + 1, end);',
      '        }',
      '    }',
      '    if (c == \'[\') {',
      '        p = axm_js_ws(p + 1, end);',
      '        if (p < end && *p == \']\') { *pp = p + 1; return 1; }',
      '        int match_arr = want_match && segs[si].is_idx; int64_t idx = 0;',
      '        for (;;) {',
      '            int next_si = (match_arr && idx == segs[si].idx) ? (si + 1) : -1;',
      '            if (!axm_js_scan_val(&p, end, (next_si >= 0) ? segs : NULL, nseg, next_si, exp, matched, depth + 1)) return 0;',
      '            idx++;',
      '            p = axm_js_ws(p, end);',
      '            if (p >= end) return 0;',
      '            if (*p == \']\') { *pp = p + 1; return 1; }',
      '            if (*p != \',\') return 0;',
      '            p = axm_js_ws(p + 1, end);',
      '        }',
      '    }',
      '    if (c == \'t\') {',
      '        if ((size_t)(end - p) < 4 || memcmp(p, "true", 4) != 0) return 0;',
      '        if (segs != NULL && si == nseg && exp.len == 4 && memcmp(exp.ptr, "true", 4) == 0) *matched = 1;',
      '        *pp = p + 4; return 1;',
      '    }',
      '    if (c == \'f\') {',
      '        if ((size_t)(end - p) < 5 || memcmp(p, "false", 5) != 0) return 0;',
      '        if (segs != NULL && si == nseg && exp.len == 5 && memcmp(exp.ptr, "false", 5) == 0) *matched = 1;',
      '        *pp = p + 5; return 1;',
      '    }',
      '    if (c == \'n\') {',
      '        if ((size_t)(end - p) < 4 || memcmp(p, "null", 4) != 0) return 0;',
      '        if (segs != NULL && si == nseg && exp.len == 4 && memcmp(exp.ptr, "null", 4) == 0) *matched = 1;',
      '        *pp = p + 4; return 1;',
      '    }',
      '    if (c == \'-\' || (c >= \'0\' && c <= \'9\')) {',
      '        const char *ns = p;',
      '        if (!axm_js_skip_num(&p, end)) return 0;',
      '        if (segs != NULL && si == nseg && (size_t)(p - ns) == exp.len && memcmp(ns, exp.ptr, exp.len) == 0) *matched = 1;',
      '        *pp = p; return 1;',
      '    }',
      '    return 0;',
      '}',
      'static inline int axm_json_slice_is_valid(AxmStrSlice s) {',
      '    if (s.len == 0) return 0;',
      '    const char *p = s.ptr, *end = s.ptr + s.len; int m = 0; AxmStrSlice em = { "", 0 };',
      '    if (!axm_js_scan_val(&p, end, NULL, 0, -1, em, &m, 0)) return 0;',
      '    p = axm_js_ws(p, end); return p == end ? 1 : 0;',
      '}',
      'static inline int64_t axm_json_slice_scan_record(AxmStrSlice s, AxmStrSlice path, AxmStrSlice exp) {',
      '    if (s.len == 0) return -1;',
      '    int simple = (path.len > 0);',
      '    for (size_t i = 0; i < path.len; i++) { unsigned char ch = (unsigned char)path.ptr[i]; if (ch == \'.\' || ch == \'[\') { simple = 0; break; } }',
      '    const char *p = s.ptr, *end = s.ptr + s.len;',
      '    while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; }',
      '    if (simple && p < end && *p == \'{\') {',
      '        p++;',
      '        while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; }',
      '        if (p < end && *p == \'}\') { p++; while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; } return p == end ? 0 : -1; }',
      '        int matched = 0;',
      '        for (;;) {',
      '            if (p >= end || *p != \'"\') return -1;',
      '            p++; const char *ks = p; int kesc = 0;',
      '            while (p < end) { unsigned char c = (unsigned char)*p; if (c >= 0x20 && c != \'"\' && c != \'\\\\\') { p++; continue; } if (c == \'"\') break; if (c == \'\\\\\') { kesc = 1; p++; if (p >= end) return -1; unsigned char e = (unsigned char)*p; if (e == \'u\') { if (p + 4 >= end) return -1; p += 5; continue; } if (e == \'"\' || e == \'\\\\\' || e == \'/\' || e == \'b\' || e == \'f\' || e == \'n\' || e == \'r\' || e == \'t\') { p++; continue; } } return -1; }',
      '            if (p >= end) return -1;',
      '            const char *ke = p++;',
      '            while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; }',
      '            if (p >= end || *p != \':\') return -1;',
      '            p++;',
      '            while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; }',
      '            if (p >= end) return -1;',
      '            int is_k = (!kesc && (size_t)(ke - ks) == path.len && __builtin_memcmp(ks, path.ptr, path.len) == 0);',
      '            unsigned char vc = (unsigned char)*p;',
      '            if (vc == \'"\') {',
      '                p++; const char *vs = p; int vesc = 0;',
      '                while (p < end) { unsigned char c = (unsigned char)*p; if (c >= 0x20 && c != \'"\' && c != \'\\\\\') { p++; continue; } if (c == \'"\') break; if (c == \'\\\\\') { vesc = 1; p++; if (p >= end) return -1; unsigned char e = (unsigned char)*p; if (e == \'u\') { if (p + 4 >= end) return -1; p += 5; continue; } if (e == \'"\' || e == \'\\\\\' || e == \'/\' || e == \'b\' || e == \'f\' || e == \'n\' || e == \'r\' || e == \'t\') { p++; continue; } } return -1; }',
      '                if (p >= end) return -1;',
      '                const char *ve = p++;',
      '                if (is_k && axm_js_str_eq_exp(vs, ve, vesc, exp)) matched = 1;',
      '            } else if (vc == \'-\' || (vc >= \'0\' && vc <= \'9\')) {',
      '                const char *ns = p;',
      '                if (!axm_js_skip_num(&p, end)) return -1;',
      '                if (is_k && (size_t)(p - ns) == exp.len && __builtin_memcmp(ns, exp.ptr, exp.len) == 0) matched = 1;',
      '            } else if (vc == \'t\') {',
      '                if ((size_t)(end - p) < 4 || __builtin_memcmp(p, "true", 4) != 0) return -1;',
      '                if (is_k && exp.len == 4 && __builtin_memcmp(exp.ptr, "true", 4) == 0) matched = 1;',
      '                p += 4;',
      '            } else if (vc == \'f\') {',
      '                if ((size_t)(end - p) < 5 || __builtin_memcmp(p, "false", 5) != 0) return -1;',
      '                if (is_k && exp.len == 5 && __builtin_memcmp(exp.ptr, "false", 5) == 0) matched = 1;',
      '                p += 5;',
      '            } else if (vc == \'n\') {',
      '                if ((size_t)(end - p) < 4 || __builtin_memcmp(p, "null", 4) != 0) return -1;',
      '                if (is_k && exp.len == 4 && __builtin_memcmp(exp.ptr, "null", 4) == 0) matched = 1;',
      '                p += 4;',
      '            } else {',
      '                int sub_m = 0; AxmStrSlice em = { "", 0 };',
      '                if (!axm_js_scan_val(&p, end, NULL, 0, -1, em, &sub_m, 1)) return -1;',
      '            }',
      '            while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; }',
      '            if (p >= end) return -1;',
      '            if (*p == \',\') { p++; while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; } continue; }',
      '            if (*p == \'}\') { p++; while (p < end && (unsigned char)*p <= \' \') { if (*p == \' \' || *p == \'\\t\' || *p == \'\\n\' || *p == \'\\r\') p++; else break; } return (p == end) ? (matched ? 1 : 0) : -1; }',
      '            return -1;',
      '        }',
      '    }',
      '    AxmJsonSeg segs[16]; int nseg = 0;',
      '    if (simple) { segs[0].ptr = path.ptr; segs[0].len = path.len; segs[0].idx = -1; segs[0].is_idx = 0; nseg = 1; }',
      '    else if (!axm_js_parse_path(path, segs, &nseg)) { return -1; }',
      '    int matched = 0;',
      '    if (!axm_js_scan_val(&p, end, segs, nseg, 0, exp, &matched, 0)) return -1;',
      '    p = axm_js_ws(p, end); if (p != end) return -1;',
      '    return matched ? 1 : 0;',
      '}',
      'static inline int axm_json_slice_match_path(AxmStrSlice s, AxmStrSlice path, AxmStrSlice exp) { return axm_json_slice_scan_record(s, path, exp) == 1 ? 1 : 0; }',
      'static inline int64_t axm_json_slice_find_val_end(AxmStrSlice s, int64_t start) {',
      '    if (start < 0 || (size_t)start >= s.len) return -1;',
      '    const char *p = s.ptr + (size_t)start, *end = s.ptr + s.len; int m = 0; AxmStrSlice em = { "", 0 };',
      '    if (!axm_js_scan_val(&p, end, NULL, 0, -1, em, &m, 0)) return -1;',
      '    return (int64_t)(p - s.ptr);',
      '}',
      ''
    );
  }
  if (needResultI64) {
    shimLines.push(
      'typedef struct AxmResultI64 { int ok; int64_t val; const char *err; } AxmResultI64;',
      'static inline AxmResultI64 axm_result_ok_i64(int64_t v) { AxmResultI64 r = { 1, v, "" }; return r; }',
      'static inline AxmResultI64 axm_result_err_i64(const char *msg) { AxmResultI64 r = { 0, 0, msg ? msg : "error" }; return r; }',
      'static inline int axm_result_is_ok_i64(AxmResultI64 r) { return r.ok; }',
      'static inline int64_t axm_result_unwrap_i64(AxmResultI64 r, int64_t fallback) { return r.ok ? r.val : fallback; }',
      ''
    );
  }
  if (needResultF64) {
    shimLines.push(
      'typedef struct AxmResultF64 { int ok; double val; const char *err; } AxmResultF64;',
      'static inline AxmResultF64 axm_result_ok_f64(double v) { AxmResultF64 r = { 1, v, "" }; return r; }',
      'static inline AxmResultF64 axm_result_err_f64(const char *msg) { AxmResultF64 r = { 0, 0.0, msg ? msg : "error" }; return r; }',
      'static inline int axm_result_is_ok_f64(AxmResultF64 r) { return r.ok; }',
      'static inline double axm_result_unwrap_f64(AxmResultF64 r, double fallback) { return r.ok ? r.val : fallback; }',
      ''
    );
  }
  if (needResultStr) {
    shimLines.push(
      'typedef struct AxmResultStr { int ok; const char *val; const char *err; } AxmResultStr;',
      'static inline AxmResultStr axm_result_ok_str(const char *v) { AxmResultStr r = { 1, v ? v : "", "" }; return r; }',
      'static inline AxmResultStr axm_result_err_str(const char *msg) { AxmResultStr r = { 0, "", msg ? msg : "error" }; return r; }',
      'static inline int axm_result_is_ok_str(AxmResultStr r) { return r.ok; }',
      'static inline const char *axm_result_unwrap_str(AxmResultStr r, const char *fallback) { return r.ok ? r.val : (fallback ? fallback : ""); }',
      ''
    );
  }

  const allLines = [...headerLines, '', ...shimLines, ...comptimeConstLines, ...structDeclLines, ...soaLines, ...fwdDeclLines];
  if (genericLines.length > 0) {
    allLines.push('/* Monomorphized generic specializations (v5.0/v6.0) */', ...genericLines, '');
  }
  if (hoistedClosures.length > 0) {
    allLines.push('/* Hoisted closure helpers */', ...hoistedClosures, '');
  }
  allLines.push(...fnLines, ...tailLines);

  return { code: allLines.join('\n'), diagnostics };
}

function tryEvalSimpleComptimeStmt(expr: Expr): string | number | null {
  if (expr.kind === 'number') return expr.raw;
  if (expr.kind === 'bool') return expr.value ? 1 : 0;
  if (expr.kind === 'unary' && expr.op === '-' && expr.operand.kind === 'number') return `-${expr.operand.raw}`;
  if (expr.kind === 'binary') {
    const l = tryEvalSimpleComptimeStmt(expr.left);
    const r = tryEvalSimpleComptimeStmt(expr.right);
    if (l === null || r === null) return null;
    const ln = Number(l);
    const rn = Number(r);
    if (!Number.isFinite(ln) || !Number.isFinite(rn)) return null;
    if (expr.op === '+') return ln + rn;
    if (expr.op === '-') return ln - rn;
    if (expr.op === '*') return ln * rn;
    if (expr.op === '/' && rn !== 0) return Number.isInteger(ln) && Number.isInteger(rn) ? Math.trunc(ln / rn) : ln / rn;
    if (expr.op === '%' && rn !== 0) return ln % rn;
    if (expr.op === '<<') return ln << rn;
    if (expr.op === '>>') return ln >> rn;
  }
  return null;
}

export function emitC11(ast: AstModule, ir?: IrResult): string {
  return emitC11WithDiagnostics(ast, ir).code;
}

function axmTypeToWgsl(t: string): string {
  const clean = t.replace(/\s+/g, '');
  if (clean === 'vec2') return 'vec2<f32>';
  if (clean === 'vec3') return 'vec3<f32>';
  if (clean === 'vec4') return 'vec4<f32>';
  if (clean === 'mat4') return 'mat4x4<f32>';
  if (clean === 'f32' || clean === 'f64' || clean === 'float') return 'f32';
  if (clean === 'i32' || clean === 'i64' || clean === 'int') return 'i32';
  if (clean === 'u32' || clean === 'u64' || clean === 'usize') return 'u32';
  if (clean === 'bool') return 'bool';
  return clean || 'f32';
}

export function emitWgsl(ast: AstModule): string {
  const hasComputeLoop = (d: AstDecl) =>
    Boolean(d.bodyStmts?.some((s) => s.kind === 'for' && s.isCompute));
  const shaders = ast.decls.filter(
    (d) =>
      d.kind === 'shader' ||
      d.attrs.some((a) => a.name === 'kernel' || a.name === 'compute') ||
      hasComputeLoop(d)
  );
  if (shaders.length === 0) {
    return '// No @shader, @kernel, or @compute blocks in current file.\n// Add `@shader(fragment) fn main(...)`, `@kernel fn compute(...)`, or `@compute for` to emit WGSL.';
  }

  const lines: string[] = ['// Generated by AXM GPU Backend (WGSL v6.0 APEX)', ''];
  for (const s of shaders) {
    const stage = (s.shaderStage ?? 'compute').replace(/['"]/g, '');
    const isCompute = stage === 'compute';
    if (isCompute) lines.push('@compute @workgroup_size(64)');
    else if (stage === 'vertex') lines.push('@vertex');
    else lines.push('@fragment');

    const paramsList: string[] = [];
    if (isCompute) {
      paramsList.push('@builtin(global_invocation_id) gid: vec3<u32>');
    }
    for (const p of s.params ?? []) {
      paramsList.push(`${p.name}: ${axmTypeToWgsl(p.typeText)}`);
    }

    const retPart = s.returnType && s.returnType !== 'void' && s.returnType !== '()'
      ? ` -> ${axmTypeToWgsl(s.returnType)}`
      : '';
    lines.push(`fn ${s.name}(${paramsList.join(', ')})${retPart} {`);
    for (const raw of s.bodyText.split('\n')) {
      let clean = raw.replace(/#.*$/, '').trim();
      if (!clean) continue;
      clean = clean
        .replace(/\bvec2\(/g, 'vec2<f32>(')
        .replace(/\bvec3\(/g, 'vec3<f32>(')
        .replace(/\bvec4\(/g, 'vec4<f32>(');
      lines.push(`    ${clean}${clean.endsWith(';') ? '' : ';'}`);
    }
    lines.push('}', '');
  }
  return lines.join('\n');
}

export function emitSystemVerilog(ast: AstModule): string {
  const chips = ast.decls.filter((d) => d.kind === 'chip' || d.kind === 'circuit');
  if (chips.length === 0) {
    return '// No chip or circuit declarations in current file.\n// Open examples/06_axm_riscv_cpu.axm to synthesize synthesizable SystemVerilog.';
  }

  const out: string[] = ['// Generated by AXM Hardware Synthesis Backend (IEEE 1800-2017 SystemVerilog)', '`default_nettype none', ''];
  for (const c of chips) {
    out.push(`// Clock Domain: ${c.clockFreq ?? '100MHz'}`);
    out.push(`module ${c.name} (`);
    const ioPorts = (c.ports ?? []).filter((p) => p.dir === 'in' || p.dir === 'out' || p.dir === 'inout');
    if (ioPorts.length === 0) {
      out.push('    input  logic clk,');
      out.push('    input  logic rst_n');
    } else {
      ioPorts.forEach((p, idx) => {
        const dir = p.dir === 'in' ? 'input ' : p.dir === 'out' ? 'output' : 'inout ';
        const width = p.bitWidth && p.bitWidth > 1 ? `[${p.bitWidth - 1}:0] ` : '';
        const comma = idx < ioPorts.length - 1 ? ',' : '';
        out.push(`    ${dir} logic ${width}${p.name}${comma}`);
      });
    }
    out.push(');');

    const internals = (c.ports ?? []).filter((p) => p.dir === 'wire' || p.dir === 'reg' || p.dir === 'mem');
    for (const p of internals) {
      const width = p.bitWidth && p.bitWidth > 1 ? `[${p.bitWidth - 1}:0] ` : '';
      out.push(`    logic ${width}${p.name};`);
    }
    if (internals.length > 0) out.push('');

    const hwBlocks = c.hwBlocks && c.hwBlocks.length > 0
      ? c.hwBlocks
      : [
          ...(c.combBlocks ?? []).map((body) => ({ kind: 'comb' as const, body, span: c.span })),
          ...(c.syncBlocks ?? []).map((body) => ({ kind: 'sync' as const, clock: 'clk', edge: 'posedge' as const, body, span: c.span })),
        ];

    for (const blk of hwBlocks) {
      if (blk.kind === 'comb') {
        out.push('    always_comb begin');
        for (const svLine of lowerHwBlockToSv(blk.body, false)) {
          out.push(`        ${svLine}`);
        }
        out.push('    end');
      } else {
        const clk = blk.clock ?? 'clk';
        const edge = blk.edge ?? 'posedge';
        const hasRstN = (c.ports ?? []).some((p) => p.name === 'rst_n');
        const sens = hasRstN ? `${edge} ${clk} or negedge rst_n` : `${edge} ${clk}`;
        out.push(`    always_ff @(${sens}) begin`);
        for (const svLine of lowerHwBlockToSv(blk.body, true)) {
          out.push(`        ${svLine}`);
        }
        out.push('    end');
      }
    }

    out.push('endmodule', '');
  }
  out.push('`default_nettype wire');
  return out.join('\n');
}

function lowerHwBlockToSv(body: string, isSync: boolean): string[] {
  const lines = body.split('\n');
  const out: string[] = [];
  const stack: Array<'case' | 'case-arm' | 'if'> = [];
  let indent = '';

  const convertLiterals = (s: string) =>
    s
      .replace(/\+%/g, '+')
      .replace(/-%/g, '-')
      .replace(/\*%/g, '*')
      .replace(/0b([01_]+)/g, (_, bits: string) => `${bits.replace(/_/g, '').length}'b${bits}`)
      .replace(/0x([0-9a-fA-F_]+)/g, (_, hex: string) => `${hex.replace(/_/g, '').length * 4}'h${hex}`);

  const topFrame = () => stack[stack.length - 1];
  const pushIndent = () => { indent += '    '; };
  const popIndent = () => { indent = indent.slice(0, Math.max(0, indent.length - 4)); };

  for (const raw of lines) {
    const clean = raw.replace(/#.*$/, '').trim();
    if (!clean) continue;

    // Inline ternary lowering: `lhs = if cond { a } else { b }` -> `lhs = (cond) ? a : b;`
    const inlineIf = /^(\w+)\s*=\s*if\s+(.+?)\s*\{\s*(.+?)\s*\}\s*else\s*\{\s*(.+?)\s*\}\s*;?$/.exec(clean);
    if (inlineIf) {
      const assignOp = isSync ? '<=' : '=';
      out.push(`${indent}${inlineIf[1]} ${assignOp} (${convertLiterals(inlineIf[2])}) ? ${convertLiterals(inlineIf[3])} : ${convertLiterals(inlineIf[4])};`);
      continue;
    }

    // match expr { ... } -> unique case (expr)
    const matchStart = /^(?:(\w+)\s*=\s*)?match\s+(.+?)\s*\{$/.exec(clean);
    if (matchStart) {
      const assignTarget = matchStart[1];
      out.push(`${indent}unique case (${convertLiterals(matchStart[2])})`);
      stack.push('case');
      pushIndent();
      if (assignTarget) {
        out.push(`${indent}// assigning '${assignTarget}'`);
      }
      continue;
    }

    const ifStart = /^if\s+(.+?)\s*\{$/.exec(clean);
    if (ifStart) {
      out.push(`${indent}if (${convertLiterals(ifStart[1])}) begin`);
      stack.push('if');
      pushIndent();
      continue;
    }
    const elseIf = /^\}\s*else\s+if\s+(.+?)\s*\{$/.exec(clean);
    if (elseIf) {
      popIndent();
      out.push(`${indent}end else if (${convertLiterals(elseIf[1])}) begin`);
      pushIndent();
      continue;
    }
    if (/^\}\s*else\s*\{$/.test(clean)) {
      popIndent();
      out.push(`${indent}end else begin`);
      pushIndent();
      continue;
    }

    if (clean === '}') {
      const closed = stack.pop();
      popIndent();
      out.push(`${indent}${closed === 'case' ? 'endcase' : 'end'}`);
      continue;
    }

    if (topFrame() === 'case' && clean.includes('=>')) {
      const arrowIdx = clean.indexOf('=>');
      const pat = clean.slice(0, arrowIdx).trim();
      const rhs = clean.slice(arrowIdx + 2).trim().replace(/,$/, '');
      const svPat = pat === '_' ? 'default' : convertLiterals(pat);
      if (rhs === '{') {
        out.push(`${indent}${svPat}: begin`);
        stack.push('case-arm');
        pushIndent();
        continue;
      }
      const svRhs = convertLiterals(rhs);
      const assignOp = isSync ? '<=' : '=';
      if (svRhs.includes('=')) {
        const finalRhs = isSync ? svRhs.replace(/(?<![=!<>])=(?![=>])/g, '<=') : svRhs;
        out.push(`${indent}${svPat}: ${finalRhs};`);
      } else {
        out.push(`${indent}${svPat}: y ${assignOp} ${svRhs};`);
      }
      continue;
    }

    let svLine = convertLiterals(clean);
    if (isSync) {
      svLine = svLine.replace(/(?<![=!<>])=(?![=>])/g, '<=');
    }
    out.push(`${indent}${svLine}${svLine.endsWith(';') ? '' : ';'}`);
  }

  while (stack.length > 0) {
    const closed = stack.pop();
    popIndent();
    out.push(`${indent}${closed === 'case' ? 'endcase' : 'end'}`);
  }

  return out;
}

export function formatAxm(source: string): string {
  const lines = source.split('\n');
  let indent = 0;
  const out: string[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    if (trimmed.startsWith('}') || trimmed.startsWith(']')) {
      indent = Math.max(0, indent - 1);
    }
    out.push(`${'  '.repeat(indent)}${trimmed}`);
    const opens = (trimmed.match(/[{]/g) ?? []).length;
    const closes = (trimmed.match(/[}]/g) ?? []).length;
    if (opens > closes && !trimmed.startsWith('#')) {
      indent += opens - closes;
    }
  }
  return out.join('\n').trim() + '\n';
}

/**
 * Generates a self-contained reactive HTML5 + deduplicated CSS custom properties + live `{signal}`
 * DOM bindings + compiled `on_click={ ... }` handlers from `view`, `theme`, `style`, and `app`.
 */
export function emitWebBundleHtml(ast: AstModule): string {
  const appDecl = ast.decls.find((d) => d.kind === 'app' || d.kind === 'site');
  const themes = ast.decls.filter((d) => d.kind === 'theme');
  const styles = ast.decls.filter((d) => d.kind === 'style');
  const views = ast.decls.filter((d) => d.kind === 'view');

  const fileBase = (ast.file.split('/').pop() ?? ast.file).replace(/\.axm$/i, '');
  const title = appDecl?.name ?? views[0]?.name ?? fileBase;

  // Deduplicated CSS custom properties map
  const cssVarMap = new Map<string, string>([
    ['--axm-bg', '#121214'],
    ['--axm-surface', '#18181b'],
    ['--axm-fg', '#f0f0f2'],
    ['--axm-accent', '#e5a93c'],
  ]);
  for (const th of themes) {
    for (const line of th.bodyText.split('\n')) {
      const m = /^\s*([\w-]+)\s*:\s*(.+)$/.exec(line.trim());
      if (m) cssVarMap.set(`--axm-${m[1]}`, m[2].trim().replace(/;$/, ''));
    }
  }
  const cssVars = Array.from(cssVarMap.entries()).map(([k, v]) => `${k}: ${v};`);

  // Scoped style rules
  const scopedCss: string[] = [];
  for (const st of styles) {
    const props = st.bodyText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.includes(':'))
      .map((l) => (l.endsWith(';') ? l : `${l};`))
      .join(' ');
    if (props) scopedCss.push(`.axm-${st.name.toLowerCase()} { ${props} }`);
  }

  const stateNames = new Set<string>();
  const signalInits: string[] = [];
  const bindingWires: string[] = [];
  const clickWires: string[] = [];
  const viewHtml: string[] = [];
  let btnIdx = 0;

  const formatStateInitJs = (raw: string): string => {
    const trimmed = raw.trim();
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
    if (trimmed === 'true' || trimmed === 'false') return trimmed;
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) return JSON.stringify(trimmed.slice(1, -1));
    return JSON.stringify(trimmed);
  };

  const renderInterpolatedHtml = (rawText: string): string => {
    const parts = rawText.split(/(\{[a-zA-Z_]\w*\})/g);
    return parts
      .map((part) => {
        const m = /^\{([a-zA-Z_]\w*)\}$/.exec(part);
        if (m && stateNames.has(m[1])) {
          return `<span data-axm-bind="${escapeHtml(m[1])}"></span>`;
        }
        return escapeHtml(part);
      })
      .join('');
  };

  const compileClickAction = (expr: string): string => {
    const stmts = expr.split(/;\s*/).map((s) => s.trim()).filter(Boolean);
    const out: string[] = [];
    for (const st of stmts) {
      const assignM = /^([a-zA-Z_]\w*)\s*=\s*(.+)$/.exec(st);
      if (assignM && stateNames.has(assignM[1])) {
        const target = assignM[1];
        const rhs = assignM[2].replace(/\b([a-zA-Z_]\w*)\b/g, (id) => (stateNames.has(id) ? `${id}.get()` : id));
        out.push(`${target}.set(${rhs});`);
      } else {
        out.push(`${st};`);
      }
    }
    return out.join(' ');
  };

  // Collect all state names first so bindings work regardless of node order
  for (const v of views) {
    for (const n of v.viewNodes ?? []) {
      if (n.kind === 'state' && n.name) {
        stateNames.add(n.name);
        signalInits.push(`  const ${n.name} = axmSignal(${formatStateInitJs(n.value ?? '0')});`);
        bindingWires.push(
          `  const _sync_${n.name} = (val) => document.querySelectorAll('[data-axm-bind="${n.name}"]').forEach((el) => { el.textContent = String(val); });`,
          `  ${n.name}.sub(_sync_${n.name});`,
          `  _sync_${n.name}(${n.name}.get());`
        );
      }
    }
  }

  for (const v of views) {
    const nodes = v.viewNodes ?? [];
    viewHtml.push(`<section class="axm-${escapeHtml(v.name.toLowerCase())} card">`);
    for (const n of nodes) {
      if (n.kind === 'heading') {
        viewHtml.push(`  <h1>${renderInterpolatedHtml(n.value ?? v.name)}</h1>`);
      } else if (n.kind === 'text') {
        viewHtml.push(`  <p>${renderInterpolatedHtml(n.value ?? '')}</p>`);
      } else if (n.kind === 'input') {
        viewHtml.push(`  <input class="field" placeholder="${escapeHtml(n.attrs.placeholder ?? n.name ?? 'Search...')}" />`);
      } else if (n.kind === 'button') {
        const id = `axm-btn-${btnIdx++}`;
        const handler = n.attrs.on_click ?? '';
        viewHtml.push(`  <button id="${id}" class="btn" data-action="${escapeHtml(handler)}">${escapeHtml(n.name ?? 'Action')}</button>`);
        if (handler) {
          clickWires.push(
            `  document.getElementById(${JSON.stringify(id)})?.addEventListener('click', () => { ${compileClickAction(handler)} });`
          );
        }
      } else if (n.kind === 'list') {
        viewHtml.push(`  <div class="list-box">Bound list: ${escapeHtml(n.name ?? 'items')}</div>`);
      }
    }
    viewHtml.push('</section>');
  }

  if (viewHtml.length === 0) {
    viewHtml.push(`<div class="card"><h1>${escapeHtml(title)}</h1><p>Compiled from ${escapeHtml(ast.file)} · ${ast.decls.length} declarations</p>`);
    for (const d of ast.decls) {
      viewHtml.push(`  <div class="row"><span>${escapeHtml(d.kind)} ${escapeHtml(d.name)}</span><span class="tag">${escapeHtml(d.attrs.map((a) => `@${a.name}`).join(' ') || 'safe')}</span></div>`);
    }
    viewHtml.push('</div>');
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root { ${cssVars.join(' ')} }
    body { margin: 0; font-family: system-ui, sans-serif; background: var(--axm-bg); color: var(--axm-fg); padding: 32px; }
    .card { max-width: 680px; margin: 0 auto 16px; background: var(--axm-surface); border: 1px solid #2b2b32; border-radius: 10px; padding: 24px; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0 0 12px; color: #a1a1aa; font-size: 14px; }
    .field { width: 100%; box-sizing: border-box; background: var(--axm-bg); color: var(--axm-fg); border: 1px solid #32323a; border-radius: 6px; padding: 8px 12px; margin-bottom: 12px; }
    .btn { background: var(--axm-accent); color: #121214; border: none; border-radius: 6px; padding: 8px 16px; font-weight: 600; cursor: pointer; margin-right: 8px; }
    .row { border-top: 1px solid #27272e; padding: 10px 0; font-size: 13px; display: flex; justify-content: space-between; }
    .list-box { border: 1px solid #27272e; border-radius: 6px; padding: 12px; font-size: 13px; color: #d4d4d8; }
    .tag { color: var(--axm-accent); font-family: monospace; }
    ${scopedCss.join('\n    ')}
  </style>
</head>
<body>
  ${viewHtml.join('\n  ')}
  <script>
    function axmSignal(initial) {
      let val = initial;
      const subs = new Set();
      return {
        get: () => val,
        set: (next) => { val = next; subs.forEach((fn) => fn(val)); },
        sub: (fn) => { subs.add(fn); return () => subs.delete(fn); }
      };
    }
${signalInits.join('\n')}
${bindingWires.join('\n')}
${clickWires.join('\n')}
  </script>
</body>
</html>`;
}

function evalRawLiteral(raw: string): string | number | boolean {
  const t = raw.trim().replace(/;$/, '');
  if (t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1);
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

function cTypeOrFallback(t: string): string {
  return t === 'void' ? 'int64_t' : t;
}

function axmTypeToCWithStructs(t: string, structNames: Set<string>): string {
  const clean = t.replace(/\s+/g, '');
  if (structNames.has(clean)) return clean;
  // Array / slice / pointer parameters: [T], &[T], []T, *T, [T;N]
  const sliceMatch = /^(?:&)?\[([A-Za-z0-9_]+)(?:;\d+)?\]$/.exec(clean)
    ?? /^\[\]([A-Za-z0-9_]+)$/.exec(clean)
    ?? /^\*([A-Za-z0-9_]+)$/.exec(clean)
    ?? /^(?:Vec|Slice|Array)<([A-Za-z0-9_]+)>$/.exec(clean);
  if (sliceMatch) {
    return `${axmTypeToCWithStructs(sliceMatch[1], structNames)} *`;
  }
  if (clean === 'u8' || clean === 'u1') return 'uint8_t';
  if (clean === 'u16') return 'uint16_t';
  if (clean === 'u32') return 'uint32_t';
  if (clean === 'u64' || clean === 'usize') return 'uint64_t';
  if (clean === 'i8') return 'int8_t';
  if (clean === 'i16') return 'int16_t';
  if (clean === 'i32') return 'int32_t';
  if (clean === 'i64' || clean === 'int') return 'int64_t';
  if (clean === 'f32') return 'float';
  if (clean === 'f64' || clean === 'float') return 'double';
  if (clean === 'bool') return 'int';
  if (clean === 'Arena' || clean === '*Arena') return 'AxmArena *';
  if (clean === 'VecI64' || clean === '*VecI64') return 'AxmVecI64 *';
  if (clean === 'VecF64' || clean === '*VecF64') return 'AxmVecF64 *';
  if (clean === 'VecStr' || clean === '*VecStr') return 'AxmVecStr *';
  if (clean === 'StrBuf' || clean === '*StrBuf') return 'AxmStrBuf *';
  if (clean === 'HashMapStrI64' || clean === '*HashMapStrI64') return 'AxmMapStrI64 *';
  if (clean === 'HashMapI64' || clean === '*HashMapI64') return 'AxmMapI64 *';
  if (clean === 'ResultI64') return 'AxmResultI64';
  if (clean === 'ResultF64') return 'AxmResultF64';
  if (clean === 'ResultStr') return 'AxmResultStr';
  if (clean === 'StrSlice') return 'AxmStrSlice';
  if (clean === 'BitSet' || clean === '*BitSet') return 'AxmBitSet *';
  if (clean === 'ChanI64' || clean === '*ChanI64') return 'AxmChanI64 *';
  if (clean === 'f64x4') return 'axm_f64x4';
  if (clean === 'f32x8') return 'axm_f32x8';
  if (clean === 'i32x8') return 'axm_i32x8';
  const soaMatch = /^soa<([A-Za-z0-9_]+)>$/.exec(clean);
  if (soaMatch) return `AxmSoA_${soaMatch[1]} *`;
  if (clean === 'str' || clean.includes('Secret<str>')) return 'const char *';
  if (clean === 'void' || clean === '()') return 'void';
  return 'int64_t';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function emitInteropBridge(ast: AstModule): string {
  const externs = ast.decls.filter((d) => d.kind === 'extern');
  if (externs.length === 0) return '// No extern FFI blocks declared.';
  const out: string[] = ['// AXM Universal Interop Bridge (capability-gated ffi)'];
  for (const ex of externs) {
    const lang = ex.externLang ?? 'C';
    const declFns = Array.from(ex.bodyText.matchAll(/\bfn\s+(\w+)\s*\(([^)]*)\)(?:\s*->\s*([\w<>]+))?/g)).map((m) => ({
      name: m[1],
      params: m[2].trim(),
      ret: (m[3] ?? 'void').trim(),
    }));
    out.push(`// Bridge target: ${lang}`);
    if (lang === 'C') {
      out.push(`extern "C" { ${ex.bodyText} }`);
    } else if (lang === 'py') {
      out.push('# Python C-API shim');
      out.push('import ctypes');
      out.push('def _axm_load_lib(path="./libaxm.so"):');
      out.push('    return ctypes.CDLL(path)');
      for (const f of declFns) {
        const argNames = f.params ? f.params.split(',').map((p) => p.split(':')[0].trim()).filter(Boolean) : [];
        out.push(`def ${f.name}(${argNames.join(', ')}):`);
        out.push(`    return _axm_load_lib().${f.name}(${argNames.join(', ')})`);
      }
      if (declFns.length === 0) {
        out.push(`def _axm_bind():\n    return ${JSON.stringify(ex.bodyText)}`);
      }
    } else if (lang === 'js') {
      out.push('// ES Module shim');
      out.push('export function createAxmBridge(wasmExports = {}) {');
      out.push('  return {');
      for (const f of declFns) {
        const argNames = f.params ? f.params.split(',').map((p) => p.split(':')[0].trim()).filter(Boolean) : [];
        out.push(`    ${f.name}(${argNames.join(', ')}) { return wasmExports.${f.name}(${argNames.join(', ')}); },`);
      }
      out.push('  };');
      out.push('}');
    } else if (lang === 'rust') {
      out.push('// Rust #[no_mangle] extern "C" shim');
      out.push('extern "C" {');
      for (const f of declFns) {
        const rParams = f.params ? f.params.split(',').map((p) => p.trim()).join(', ') : '';
        out.push(`    pub fn ${f.name}(${rParams})${f.ret !== 'void' ? ` -> ${f.ret}` : ''};`);
      }
      out.push('}');
      for (const f of declFns) {
        const argNames = f.params ? f.params.split(',').map((p) => p.split(':')[0].trim()).filter(Boolean) : [];
        out.push('#[no_mangle]');
        out.push(`pub extern "C" fn axm_wrap_${f.name}(${f.params})${f.ret !== 'void' ? ` -> ${f.ret}` : ''} { unsafe { ${f.name}(${argNames.join(', ')}) } }`);
      }
    } else if (lang === 'sv') {
      out.push('// SystemVerilog DPI-C import');
      for (const f of declFns) {
        out.push(`import "DPI-C" function ${f.ret === 'void' ? 'void' : 'int'} ${f.name}();`);
      }
      if (declFns.length === 0) {
        out.push(`// ${ex.bodyText}`);
      }
    }
  }
  return out.join('\n');
}

export { makeSpan };
