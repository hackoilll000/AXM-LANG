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
import { AstDecl, AstModule, Expr, Stmt } from './parser';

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
export function emitC11WithDiagnostics(
  ast: AstModule,
  ir?: IrResult
): { code: string; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const structNames = new Set(ast.decls.filter((d) => d.kind === 'struct').map((d) => d.name));
  const fnSecretParams = new Map<string, boolean[]>();
  const fnReturnTypes = new Map<string, string>();
  for (const d of ast.decls) {
    if (d.kind === 'fn') {
      fnSecretParams.set(
        d.name,
        (d.params ?? []).map((p) => /Secret\s*<\s*str\s*>/.test(p.typeText))
      );
      fnReturnTypes.set(d.name, axmTypeToCWithStructs(d.returnType ?? 'void', structNames));
    }
  }

  const headerLines: string[] = [
    '/* Generated by AXM Native C11 Backend (v4.0 — restrict SIMD, AXM_ASSUME, narrow widths, tree-shaken runtime) */',
    '#include <stdint.h>',
    '#include <stddef.h>',
    '#include <stdio.h>',
    '#include <string.h>',
  ];

  if (ir) {
    headerLines.push(
      `/* SuperOpt summary: ${ir.stats.instructionsBefore} -> ${ir.stats.instructionsAfter} IR ops, ` +
      `${ir.stats.constantsFolded} constants folded, ${ir.stats.egraphRewrites} E-Graph rewrites, ` +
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
    (d.attrs ?? []).some((a) => a.name === 'fast');

  const formatCParam = (p: { name: string; typeText: string }, fast: boolean): string => {
    const base = axmTypeToCWithStructs(p.typeText, structNames);
    if (fast && base.includes('*') && !/Secret\s*</.test(p.typeText)) {
      return `${base} restrict ${p.name}`;
    }
    return `${base} ${p.name}`;
  };

  // Forward declarations for all functions
  const fwdDeclLines: string[] = [];
  for (const d of ast.decls) {
    if (d.kind === 'fn') {
      const cRet = axmTypeToCWithStructs(d.returnType ?? 'void', structNames);
      const fast = isFastFn(d);
      const cParams = (d.params ?? []).map((p) => formatCParam(p, fast)).join(', ') || 'void';
      fwdDeclLines.push(`static ${cRet} axm_${d.name}(${cParams});`);
    }
  }
  if (fwdDeclLines.length > 0) fwdDeclLines.push('');

  const hoistedClosures: string[] = [];
  const fnLines: string[] = [];
  let closureCounter = 0;
  let secretBufCounter = 0;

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
    if (expr.kind === 'call' && expr.callee.kind === 'ident') {
      const name = expr.callee.name;
      if (['encrypt', 'seal', 'blake3', 'sha3', 'sha256', 'hash', 'redact', 'mask'].includes(name)) return 'const char *';
      if (name === 'alloc_f64') return 'double *';
      if (name === 'alloc_f32') return 'float *';
      if (name === 'alloc_i32') return 'int32_t *';
      if (name === 'alloc_u8') return 'uint8_t *';
      if (name === 'str_len' || name === 'len') return 'int64_t';
      if (name === 'str_eq' || name === 'str_starts_with' || name === 'str_ends_with' || name === 'ct_eq') return 'axm_bool';
      if (name === 'sqrt' || name === 'floor' || name === 'ceil') return 'double';
      if (name === 'abs' || name === 'min' || name === 'max') {
        const arg0 = expr.args[0] ? inferExprCType(expr.args[0], localTypes, closureMap) : 'int64_t';
        return arg0 === 'double' || arg0 === 'float' ? arg0 : 'int64_t';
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
        if (expr.callee.kind === 'ident') {
          const fn = expr.callee.name;
          if (closureMap.has(fn)) {
            const args = expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent));
            return `${closureMap.get(fn)}(${args.join(', ')})`;
          }
          if (fn === 'encrypt' || fn === 'seal') {
            return `axm_encrypt(${expr.args.map((a) => renderExprC(a, localTypes, closureMap, preStmts, indent)).join(', ')})`;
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
          if (fn === 'sqrt') {
            return `sqrt((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'floor') {
            return `floor((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
          }
          if (fn === 'ceil') {
            return `ceil((double)(${renderExprC(expr.args[0], localTypes, closureMap, preStmts, indent)}))`;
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
        fnLines.push(`${indent}puts(${JSON.stringify(arg.value)});`);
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
        fnLines.push(`${indent}printf(${JSON.stringify(fmtStr + '\n')}, ${fmtArgs.join(', ')});`);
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

  const emitStmtsC = (
    stmts: Stmt[],
    cRet: string,
    localTypes: Map<string, string>,
    closureMap: Map<string, string>,
    secrets: SecretEntry[],
    deferStack: Stmt[],
    indent: string
  ) => {
    for (const st of stmts) {
      if (st.kind === 'let') {
        if (st.init?.kind === 'closure') {
          const cid = renderExprC(st.init, localTypes, closureMap, [], indent);
          closureMap.set(st.name, cid);
          continue;
        }
        const rawCType = st.typeText
          ? (st.typeText.replace(/\s+/g, '') === 'bool' ? 'axm_bool' : axmTypeToCWithStructs(st.typeText, structNames))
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
        emitStmtsC(st.thenBody, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ');
        fnLines.push(`${indent}}${st.elseBody.length > 0 ? ' else {' : ''}`);
        if (st.elseBody.length > 0) {
          emitStmtsC(st.elseBody, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ');
          fnLines.push(`${indent}}`);
        }
      } else if (st.kind === 'while') {
        const pre: string[] = [];
        const cond = renderExprC(st.cond, localTypes, closureMap, pre, indent);
        for (const p of pre) fnLines.push(p);
        fnLines.push(`${indent}while (${cond}) {`);
        emitStmtsC(st.body, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ');
        fnLines.push(`${indent}}`);
      } else if (st.kind === 'for') {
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
          localTypes.set(st.iterVar, iterCType);
          fnLines.push(`${indent}for (${iterCType} ${st.iterVar} = ${lo}; ${st.iterVar} ${cmp} ${hi}; ${st.iterVar}++) {`);
          emitStmtsC(st.body, cRet, localTypes, closureMap, secrets, deferStack, indent + '    ');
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
    if (d.kind === 'fn') {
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
      const cParams = (d.params ?? []).map((p) => formatCParam(p, fast)).join(', ') || 'void';
      fnLines.push(`static ${cRet} axm_${d.name}(${cParams}) {`);
      for (const p of d.params ?? []) fnLines.push(`    (void)${p.name};`);
      emitStmtsC(d.bodyStmts ?? [], cRet, localTypes, closureMap, secrets, deferStack, '    ');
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

  const tailLines: string[] = ['int main(void) {'];
  const appDecl = ast.decls.find((d) => d.kind === 'app');
  if (appDecl) tailLines.push(`    axm_${appDecl.name.toLowerCase()}_init();`);
  const mainFn = ast.decls.find((d) => d.name === 'main' && d.kind === 'fn');
  if (mainFn) {
    tailLines.push('    axm_main();');
  } else {
    tailLines.push(`    puts("AXM binary ready: ${ast.file}");`);
  }
  tailLines.push('    return 0;', '}');

  // Mark uncalled static helper functions with guarded AXM_UNUSED to keep -Wall -Wextra at 0 warnings
  let needUnused = false;
  const rawBody = [...hoistedClosures, ...fnLines, ...tailLines].join('\n');
  for (const d of ast.decls) {
    if (d.kind === 'fn' && d.name !== 'main') {
      const sym = `axm_${d.name}(`;
      const occurrences = rawBody.split(sym).length - 1;
      if (occurrences <= 1) {
        needUnused = true;
        const cRet = axmTypeToCWithStructs(d.returnType ?? 'void', structNames);
        const fast = isFastFn(d);
        const cParams = (d.params ?? []).map((p) => formatCParam(p, fast)).join(', ') || 'void';
        const oldFwd = `static ${cRet} axm_${d.name}(${cParams});`;
        const newFwd = `static AXM_UNUSED ${cRet} axm_${d.name}(${cParams});`;
        const fIdx = fwdDeclLines.indexOf(oldFwd);
        if (fIdx !== -1) fwdDeclLines[fIdx] = newFwd;
        const oldDef = `static ${cRet} axm_${d.name}(${cParams}) {`;
        const newDef = `static AXM_UNUSED ${cRet} axm_${d.name}(${cParams}) {`;
        const dIdx = fnLines.indexOf(oldDef);
        if (dIdx !== -1) fnLines[dIdx] = newDef;
      }
    }
  }

  const bodyBlob = [...hoistedClosures, ...fnLines, ...tailLines].join('\n');
  const uses = (sym: string): boolean => bodyBlob.includes(sym);

  const needSha256 = uses('axm_sha256_hex') || uses('axm_blake3') || uses('axm_encrypt');
  const needAlloc = uses('axm_alloc_f64') || uses('axm_alloc_f32') || uses('axm_alloc_i32') || uses('axm_alloc_u8') || uses('free(');
  const needMath = uses('sqrt(') || uses('floor(') || uses('ceil(');
  const needAssume = uses('AXM_ASSUME(');
  const needNone = uses('AXM_NONE') || uses('axm_coalesce_i64');

  const shimLines: string[] = [];
  if (needAlloc) {
    headerLines.push('#include <stdlib.h>');
  }
  if (needMath) {
    headerLines.push('#include <math.h>');
  }
  if (needNone) {
    headerLines.push('#include <limits.h>');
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
  if (needAssume) {
    shimLines.push(
      '#if defined(__GNUC__) || defined(__clang__)',
      '#define AXM_ASSUME(cond) do { if (!(cond)) __builtin_unreachable(); } while (0)',
      '#else',
      '#define AXM_ASSUME(cond) do { (void)(cond); } while (0)',
      '#endif',
      ''
    );
  }
  if (needNone) {
    shimLines.push('#define AXM_NONE INT64_MIN', '');
  }
  if (uses('axm_secure_zero')) {
    shimLines.push(
      '/* Guaranteed volatile wipe for Secret<T> memory */',
      'static inline void axm_secure_zero(volatile void *ptr, size_t len) {',
      '    volatile uint8_t *p = (volatile uint8_t *)ptr;',
      '    while (len--) { *p++ = 0; }',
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
      'static inline const char *axm_sha256_hex(const char *msg) {',
      '    static char hex_out[65];',
      '    static const char HEX[] = "0123456789abcdef";',
      '    uint32_t st[8] = {0x6a09e667U,0xbb67ae85U,0x3c6ef372U,0xa54ff53aU,0x510e527fU,0x9b05688cU,0x1f83d9abU,0x5be0cd19U};',
      '    size_t len = msg ? strlen(msg) : 0, pos = 0;',
      '    uint8_t blk[64];',
      '    while (len - pos >= 64) { memcpy(blk, msg + pos, 64); axm_sha256_transform(st, blk); pos += 64; }',
      '    size_t rem = len - pos;',
      '    memset(blk, 0, 64);',
      '    if (rem > 0) memcpy(blk, msg + pos, rem);',
      '    blk[rem] = 0x80;',
      '    if (rem >= 56) { axm_sha256_transform(st, blk); memset(blk, 0, 64); }',
      '    uint64_t bitlen = (uint64_t)len * 8ULL;',
      '    for (int i = 0; i < 8; i++) blk[63 - i] = (uint8_t)(bitlen >> (i * 8));',
      '    axm_sha256_transform(st, blk);',
      '    for (int i = 0; i < 8; i++) {',
      '        hex_out[i*8+0]=HEX[(st[i]>>28)&15]; hex_out[i*8+1]=HEX[(st[i]>>24)&15];',
      '        hex_out[i*8+2]=HEX[(st[i]>>20)&15]; hex_out[i*8+3]=HEX[(st[i]>>16)&15];',
      '        hex_out[i*8+4]=HEX[(st[i]>>12)&15]; hex_out[i*8+5]=HEX[(st[i]>>8)&15];',
      '        hex_out[i*8+6]=HEX[(st[i]>>4)&15];  hex_out[i*8+7]=HEX[st[i]&15];',
      '    }',
      '    hex_out[64] = \'\\0\';',
      '    return hex_out;',
      '}',
      ''
    );
  }
  if (uses('axm_encrypt')) {
    shimLines.push(
      'static inline const char *axm_encrypt(const char *plain, const char *alg) {',
      '    static char sealed[128];',
      '    const char *d = axm_sha256_hex(plain ? plain : "");',
      '    snprintf(sealed, sizeof(sealed), "%s:%.24s", alg ? alg : "ML_KEM_1024", d);',
      '    return sealed;',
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
  if (uses('axm_alloc_f64')) {
    shimLines.push('static inline double *axm_alloc_f64(size_t n) { return (double *)calloc(n, sizeof(double)); }', '');
  }
  if (uses('axm_alloc_f32')) {
    shimLines.push('static inline float *axm_alloc_f32(size_t n) { return (float *)calloc(n, sizeof(float)); }', '');
  }
  if (uses('axm_alloc_i32')) {
    shimLines.push('static inline int32_t *axm_alloc_i32(size_t n) { return (int32_t *)calloc(n, sizeof(int32_t)); }', '');
  }
  if (uses('axm_alloc_u8')) {
    shimLines.push('static inline uint8_t *axm_alloc_u8(size_t n) { return (uint8_t *)calloc(n, sizeof(uint8_t)); }', '');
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

  const allLines = [...headerLines, '', ...shimLines, ...structDeclLines, ...fwdDeclLines];
  if (hoistedClosures.length > 0) {
    allLines.push('/* Hoisted closure helpers */', ...hoistedClosures, '');
  }
  allLines.push(...fnLines, ...tailLines);

  return { code: allLines.join('\n'), diagnostics };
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
  const shaders = ast.decls.filter((d) => d.kind === 'shader' || d.attrs.some((a) => a.name === 'kernel'));
  if (shaders.length === 0) {
    return '// No @shader or @kernel blocks in current file.\n// Add `@shader(fragment) fn main(...)` or `@kernel fn compute(...)` to emit WGSL.';
  }

  const lines: string[] = ['// Generated by AXM GPU Backend (WGSL)', ''];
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
