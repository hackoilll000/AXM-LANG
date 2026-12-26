/**
 * AXM v4.0 Formal Proof Obligation Engine & Interval Abstract Interpreter
 *
 * Generates deterministic, named Proof Obligations (`PO-XXX:<kind>@<fn>:L<line>`)
 * for preconditions, postconditions, loop invariants, division/modulo by zero,
 * array bounds, and fixed-width non-wrapping integer arithmetic.
 *
 * Runs cleanly in milliseconds on any platform (ARM64, x86-64, WASM, Browser).
 */

import { Diagnostic, ProofKind, ProofObligation, Span, makeSpan } from './diagnostics';
import { AstDecl, AstModule, Expr, Stmt } from './parser';

export interface Interval {
  min: number;
  max: number;
  nonZero?: boolean;
  typeName?: string;
  arrayLen?: number;
  sliceLen?: number;
}

export interface ProofEngineResult {
  obligations: ProofObligation[];
  diagnostics: Diagnostic[];
  boundsEliminated: number;
  provenBoundsOffsets: Set<string>;
  provenSliceLens: Map<string, number>;
}

const FIXED_INT_BOUNDS: Record<string, [number, number]> = {
  i8: [-128, 127],
  u8: [0, 255],
  i16: [-32768, 32767],
  u16: [0, 65535],
  i32: [-2147483648, 2147483647],
  u32: [0, 4294967295],
  i64: [-9007199254740991, 9007199254740991],
  u64: [0, 9007199254740991],
};

const TOP: Interval = { min: -Infinity, max: Infinity };

function finitePair(iv: Interval): [number, number] | undefined {
  if (Number.isFinite(iv.min) && Number.isFinite(iv.max)) {
    return [iv.min, iv.max];
  }
  return undefined;
}

function intervalForType(
  rawType: string | undefined,
  refinements: Map<string, Interval>
): Interval {
  if (!rawType) return { ...TOP };
  const clean = rawType.replace(/^Secret\s*<\s*|\s*>$/g, '').trim();
  const ref = refinements.get(clean);
  if (ref) return { ...ref, typeName: clean };
  const b = FIXED_INT_BOUNDS[clean];
  if (b) return { min: b[0], max: b[1], typeName: clean };
  return { ...TOP, typeName: clean };
}

function cloneEnv(env: Map<string, Interval>): Map<string, Interval> {
  const out = new Map<string, Interval>();
  for (const [k, v] of env.entries()) {
    out.set(k, { ...v });
  }
  return out;
}

function addInterval(a: Interval, b: Interval): Interval {
  return { min: a.min + b.min, max: a.max + b.max };
}

function subInterval(a: Interval, b: Interval): Interval {
  return { min: a.min - b.max, max: a.max - b.min };
}

function mulInterval(a: Interval, b: Interval): Interval {
  const corners = [a.min * b.min, a.min * b.max, a.max * b.min, a.max * b.max].filter(
    (n) => !Number.isNaN(n)
  );
  if (corners.length === 0) return { ...TOP };
  return { min: Math.min(...corners), max: Math.max(...corners) };
}

function divInterval(a: Interval, b: Interval): Interval {
  if (b.min <= 0 && b.max >= 0) return { ...TOP };
  const corners = [a.min / b.min, a.min / b.max, a.max / b.min, a.max / b.max]
    .filter((n) => Number.isFinite(n))
    .map((n) => Math.trunc(n));
  if (corners.length === 0) return { ...TOP };
  return { min: Math.min(...corners), max: Math.max(...corners) };
}

function modInterval(a: Interval, b: Interval): Interval {
  if (b.min <= 0 && b.max >= 0) return { ...TOP };
  const bound = Math.max(Math.abs(b.min), Math.abs(b.max));
  if (!Number.isFinite(bound) || bound === 0) return { ...TOP };
  if (a.min >= 0) return { min: 0, max: bound - 1 };
  return { min: -(bound - 1), max: bound - 1 };
}

function isDefinitelyZero(iv: Interval): boolean {
  return iv.min === 0 && iv.max === 0;
}

function mayContainZero(iv: Interval): boolean {
  if (iv.nonZero) return false;
  return iv.min <= 0 && iv.max >= 0;
}

function parseRefinementTypes(ast: AstModule): Map<string, Interval> {
  const out = new Map<string, Interval>();
  for (const d of ast.decls) {
    if (d.kind !== 'type') continue;
    const text = `${d.signature} ${d.bodyText ?? ''}`;
    const rangeMatch = text.match(/where\s+\w+\s+in\s+(-?\d+)\s*(\.\.=|\.\.)\s*(-?\d+)/);
    if (rangeMatch) {
      const lo = Number(rangeMatch[1]);
      const hi = rangeMatch[2] === '..=' ? Number(rangeMatch[3]) : Number(rangeMatch[3]) - 1;
      const baseMatch = text.match(/=\s*(i8|u8|i16|u16|i32|u32|i64|u64)\b/);
      out.set(d.name, {
        min: lo,
        max: hi,
        nonZero: lo > 0 || hi < 0,
        typeName: baseMatch?.[1],
      });
    }
  }
  return out;
}

function applyGuardText(exprText: string, env: Map<string, Interval>, negate: boolean): void {
  const parts = exprText.split(negate ? /\|\|/ : /&&/);
  for (const raw of parts) {
    const t = raw.trim().replace(/^\(|\)$/g, '').trim();
    const mRange = t.match(/^(\w+)\s+in\s+(-?\d+)\s*(\.\.=|\.\.)\s*(-?\d+)$/);
    if (mRange && !negate) {
      const name = mRange[1];
      const lo = Number(mRange[2]);
      const hi = mRange[3] === '..=' ? Number(mRange[4]) : Number(mRange[4]) - 1;
      const cur = env.get(name) ?? { ...TOP };
      env.set(name, {
        ...cur,
        min: Math.max(cur.min, lo),
        max: Math.min(cur.max, hi),
        nonZero: cur.nonZero || lo > 0 || hi < 0,
      });
      continue;
    }

    const mCmp = t.match(/^(\w+)\s*(>=|<=|>|<|==|!=)\s*(-?\d+)$/);
    if (!mCmp) continue;
    const [, name, rawOp, numStr] = mCmp;
    const val = Number(numStr);
    const op = negate ? negateOp(rawOp) : rawOp;
    const cur = env.get(name) ?? { ...TOP };
    switch (op) {
      case '>':
        cur.min = Math.max(cur.min, val + 1);
        if (cur.min > 0) cur.nonZero = true;
        break;
      case '>=':
        cur.min = Math.max(cur.min, val);
        if (cur.min > 0) cur.nonZero = true;
        break;
      case '<':
        cur.max = Math.min(cur.max, val - 1);
        if (cur.max < 0) cur.nonZero = true;
        break;
      case '<=':
        cur.max = Math.min(cur.max, val);
        if (cur.max < 0) cur.nonZero = true;
        break;
      case '==':
        cur.min = Math.max(cur.min, val);
        cur.max = Math.min(cur.max, val);
        if (val !== 0) cur.nonZero = true;
        break;
      case '!=':
        if (val === 0) cur.nonZero = true;
        if (cur.min === val && cur.max > val) cur.min = val + 1;
        if (cur.max === val && cur.min < val) cur.max = val - 1;
        break;
    }
    env.set(name, cur);
  }
}

function negateOp(op: string): string {
  switch (op) {
    case '>': return '<=';
    case '>=': return '<';
    case '<': return '>=';
    case '<=': return '>';
    case '==': return '!=';
    case '!=': return '==';
    default: return op;
  }
}

function exprToGuardString(expr: Expr): string | null {
  if (expr.kind === 'binary') {
    if (expr.left.kind === 'ident' && expr.right.kind === 'number') {
      return `${expr.left.name} ${expr.op} ${expr.right.value}`;
    }
    if (expr.op === '&&' || expr.op === '||') {
      const l = exprToGuardString(expr.left);
      const r = exprToGuardString(expr.right);
      if (l && r) return `${l} ${expr.op} ${r}`;
    }
  }
  return null;
}

function checkPostcondition(
  exprText: string,
  retInterval: Interval
): 'proven' | 'refuted' | 'unproven' {
  const m = exprText.trim().match(/^(result|ret|return)\s*(>=|<=|>|<|==|!=)\s*(-?\d+)$/);
  if (!m) return 'unproven';
  const op = m[2];
  const val = Number(m[3]);
  const { min, max } = retInterval;
  if (!Number.isFinite(min) && !Number.isFinite(max)) return 'unproven';
  switch (op) {
    case '>=':
      if (min >= val) return 'proven';
      if (max < val) return 'refuted';
      return 'unproven';
    case '>':
      if (min > val) return 'proven';
      if (max <= val) return 'refuted';
      return 'unproven';
    case '<=':
      if (max <= val) return 'proven';
      if (min > val) return 'refuted';
      return 'unproven';
    case '<':
      if (max < val) return 'proven';
      if (min >= val) return 'refuted';
      return 'unproven';
    case '==':
      if (min === val && max === val) return 'proven';
      if (max < val || min > val) return 'refuted';
      return 'unproven';
    case '!=':
      if (max < val || min > val) return 'proven';
      if (min === val && max === val) return 'refuted';
      return 'unproven';
    default:
      return 'unproven';
  }
}

export function runProofEngine(
  ast: AstModule,
  options: { strictProofs?: boolean; existingArithErrorLines?: Set<string> } = {}
): ProofEngineResult {
  const obligations: ProofObligation[] = [];
  const diagnostics: Diagnostic[] = [];
  const refinements = parseRefinementTypes(ast);
  const existingArith = options.existingArithErrorLines ?? new Set<string>();
  const provenBoundsOffsets = new Set<string>();
  const provenSliceLens = new Map<string, number>();
  let boundsEliminated = 0;
  let counter = 0;

  const spanKey = (sp: Span) => `${sp.file}:${sp.line}:${sp.column}`;

  const tryAffineDiff = (startExpr: Expr, endExpr: Expr): number | null => {
    if (startExpr.kind === 'number' && endExpr.kind === 'number') {
      return endExpr.value - startExpr.value;
    }
    if (
      endExpr.kind === 'binary' &&
      endExpr.op === '+' &&
      endExpr.right.kind === 'number' &&
      startExpr.kind === 'ident' &&
      endExpr.left.kind === 'ident' &&
      startExpr.name === endExpr.left.name
    ) {
      return endExpr.right.value;
    }
    if (
      endExpr.kind === 'binary' &&
      endExpr.op === '+' &&
      endExpr.left.kind === 'number' &&
      startExpr.kind === 'ident' &&
      endExpr.right.kind === 'ident' &&
      startExpr.name === endExpr.right.name
    ) {
      return endExpr.left.value;
    }
    return null;
  };

  const nextId = (kind: ProofKind, fnName: string, span: Span) => {
    counter += 1;
    const seq = String(counter).padStart(3, '0');
    return `PO-${seq}:${kind}@${fnName}:L${span.line}`;
  };

  const recordGoal = (
    fnName: string,
    kind: ProofKind,
    expr: string,
    span: Span,
    status: 'proven' | 'unproven' | 'refuted',
    extra: {
      interval?: [number, number];
      counterexample?: string;
      hint?: string;
      code?: string;
      autoFix?: { description: string; replacement: string };
    } = {}
  ) => {
    const goalId = nextId(kind, fnName, span);
    obligations.push({
      goal_id: goalId,
      fn_name: fnName,
      kind,
      expr,
      span,
      status,
      ...(extra.interval ? { interval: extra.interval } : {}),
      ...(extra.counterexample ? { counterexample: extra.counterexample } : {}),
      ...(extra.hint ? { hint: extra.hint } : {}),
    });

    if (status === 'refuted') {
      const code = extra.code ?? 'AXM-PROOF-001';
      // Avoid emitting duplicate AXM-ARITH-001 on the exact same file:line already reported by sema.
      if (code === 'AXM-ARITH-001' && existingArith.has(`${span.file}:${span.line}`)) {
        return;
      }
      diagnostics.push({
        code,
        severity: 'error',
        span,
        message: `Proof obligation ${goalId} refuted: ${extra.counterexample ?? expr}.`,
        hint: extra.hint,
        ...(extra.autoFix
          ? {
              autoFixPatch: {
                description: extra.autoFix.description,
                replacement: extra.autoFix.replacement,
                span,
              },
            }
          : {}),
      });
    } else if (status === 'unproven' && options.strictProofs) {
      const code = extra.code ?? 'AXM-PROOF-005';
      diagnostics.push({
        code,
        severity: 'error',
        span,
        message: `Strict proof mode failed on ${goalId}: ${extra.counterexample ?? `cannot statically prove '${expr}'`}.`,
        hint: extra.hint ?? 'Add a `require` precondition or loop `invariant` so the prover can discharge this goal (never weaken the contract).',
        ...(extra.autoFix
          ? {
              autoFixPatch: {
                description: extra.autoFix.description,
                replacement: extra.autoFix.replacement,
                span,
              },
            }
          : {}),
      });
    }
  };

  const evalExpr = (expr: Expr, env: Map<string, Interval>, fnName: string): Interval => {
    switch (expr.kind) {
      case 'number':
        return {
          min: expr.value,
          max: expr.value,
          nonZero: expr.value !== 0,
        };
      case 'ident':
        return env.get(expr.name) ? { ...env.get(expr.name)! } : { ...TOP };
      case 'string':
        return { ...TOP, sliceLen: expr.interpolations.length === 0 ? expr.value.length : undefined };
      case 'array':
        for (const el of expr.elements) evalExpr(el, env, fnName);
        return { ...TOP, arrayLen: expr.elements.length };
      case 'unary': {
        const inner = evalExpr(expr.operand, env, fnName);
        if (expr.op === '-') {
          return {
            min: -inner.max,
            max: -inner.min,
            nonZero: inner.nonZero,
          };
        }
        return inner;
      }
      case 'binary': {
        const l = evalExpr(expr.left, env, fnName);
        const r = evalExpr(expr.right, env, fnName);

        if (expr.op === '/' || expr.op === '%') {
          const opName = expr.op === '/' ? 'division' : 'modulo';
          if (isDefinitelyZero(r)) {
            recordGoal(fnName, 'div_nonzero', `${opName} by zero`, expr.right.span, 'refuted', {
              code: 'AXM-ARITH-001',
              interval: [0, 0],
              counterexample: 'divisor is statically 0',
              hint: 'Ensure the divisor is non-zero before dividing.',
            });
          } else if (mayContainZero(r)) {
            const divisorName = expr.right.kind === 'ident' ? expr.right.name : 'divisor';
            recordGoal(fnName, 'div_nonzero', `${divisorName} != 0`, expr.right.span, 'unproven', {
              code: 'AXM-ARITH-001',
              interval: finitePair(r),
              counterexample: `divisor interval [${r.min}, ${r.max}] includes 0`,
              hint: `Add \`require ${divisorName} != 0\` before this ${opName}.`,
              autoFix: {
                description: `Guard ${opName} with non-zero precondition`,
                replacement: `require ${divisorName} != 0`,
              },
            });
          } else {
            recordGoal(fnName, 'div_nonzero', `${opName} divisor nonzero`, expr.right.span, 'proven', {
              interval: finitePair(r),
            });
          }
          return expr.op === '/' ? divInterval(l, r) : modInterval(l, r);
        }

        // Wrapping arithmetic +% / -% / *% is explicitly allowed and proven safe against overflow traps.
        if (expr.op === '+%' || expr.op === '-%' || expr.op === '*%') {
          recordGoal(fnName, 'int_overflow', `wrapping ${expr.op}`, expr.span, 'proven');
          return { ...TOP };
        }

        let res: Interval = { ...TOP };
        if (expr.op === '+') res = addInterval(l, r);
        else if (expr.op === '-') res = subInterval(l, r);
        else if (expr.op === '*') res = mulInterval(l, r);

        // Fixed-width non-wrapping overflow check (AXM-PROOF-003).
        if (expr.op === '+' || expr.op === '-' || expr.op === '*') {
          const targetType = l.typeName ?? r.typeName;
          const bounds = targetType ? FIXED_INT_BOUNDS[targetType] : undefined;
          if (bounds && Number.isFinite(res.min) && Number.isFinite(res.max)) {
            const [lo, hi] = bounds;
            if (res.min > hi || res.max < lo) {
              recordGoal(
                fnName,
                'int_overflow',
                `${targetType} ${expr.op} fits [${lo}, ${hi}]`,
                expr.span,
                'refuted',
                {
                  code: 'AXM-PROOF-003',
                  interval: [res.min, res.max],
                  counterexample: `result interval [${res.min}, ${res.max}] overflows ${targetType} [${lo}, ${hi}]`,
                  hint: `Widen the type, add a \`require\` bound, or use explicit wrapping \`${expr.op}%\`.`,
                  autoFix: {
                    description: `Use explicit wrapping operator ${expr.op}%`,
                    replacement: `${expr.op}%`,
                  },
                }
              );
            } else if (res.max > hi || res.min < lo) {
              recordGoal(
                fnName,
                'int_overflow',
                `${targetType} ${expr.op} fits [${lo}, ${hi}]`,
                expr.span,
                'unproven',
                {
                  code: 'AXM-PROOF-003',
                  interval: [res.min, res.max],
                  counterexample: `result interval [${res.min}, ${res.max}] may overflow ${targetType} [${lo}, ${hi}]`,
                  hint: `Add a \`require\` bound or use explicit wrapping \`${expr.op}%\`.`,
                  autoFix: {
                    description: `Use explicit wrapping operator ${expr.op}%`,
                    replacement: `${expr.op}%`,
                  },
                }
              );
            } else {
              recordGoal(
                fnName,
                'int_overflow',
                `${targetType} ${expr.op} fits [${lo}, ${hi}]`,
                expr.span,
                'proven',
                { interval: [res.min, res.max] }
              );
            }
          }
        }
        return res;
      }
      case 'index': {
        const arrIv = evalExpr(expr.object, env, fnName);
        const idxIv = evalExpr(expr.index, env, fnName);
        if (arrIv.arrayLen !== undefined) {
          const len = arrIv.arrayLen;
          if (idxIv.max < 0 || idxIv.min >= len) {
            recordGoal(
              fnName,
              'array_bounds',
              `index in 0..${len}`,
              expr.span,
              'refuted',
              {
                code: 'AXM-PROOF-002',
                interval: finitePair(idxIv),
                counterexample: `index interval [${idxIv.min}, ${idxIv.max}] is out of bounds for array of length ${len}`,
                hint: `Constrain index to 0..${len} (e.g. \`require idx >= 0 && idx < ${len}\`).`,
              }
            );
          } else if (idxIv.min >= 0 && idxIv.max < len) {
            recordGoal(fnName, 'array_bounds', `index in 0..${len}`, expr.span, 'proven', {
              interval: finitePair(idxIv),
            });
            provenBoundsOffsets.add(spanKey(expr.span));
            boundsEliminated += 1;
          } else {
            recordGoal(fnName, 'array_bounds', `index in 0..${len}`, expr.span, 'unproven', {
              code: 'AXM-PROOF-002',
              interval: finitePair(idxIv),
              counterexample: `index interval [${idxIv.min}, ${idxIv.max}] may exceed array length ${len}`,
              hint: `Add \`require idx < ${len}\` or guard the access before indexing.`,
            });
          }
        }
        return { ...TOP };
      }
      case 'call': {
        const argIvs = expr.args.map((a) => evalExpr(a, env, fnName));
        if (expr.callee.kind === 'ident') {
          const name = expr.callee.name;
          if (name === 'str_slice' && argIvs[0]?.sliceLen !== undefined) {
            provenSliceLens.set(spanKey(expr.span), argIvs[0].sliceLen);
            return { ...TOP, sliceLen: argIvs[0].sliceLen };
          }
          if (name === 'str_slice_len' && argIvs[0]?.sliceLen !== undefined) {
            const len = argIvs[0].sliceLen;
            provenSliceLens.set(spanKey(expr.span), len);
            return { min: len, max: len, nonZero: len !== 0 };
          }
          if (name === 'str_slice_sub' && expr.args.length === 3) {
            const baseIv = argIvs[0];
            const sIv = argIvs[1];
            const eIv = argIvs[2];
            const diff = tryAffineDiff(expr.args[1], expr.args[2]);
            if (
              baseIv?.sliceLen !== undefined &&
              Number.isFinite(sIv.min) &&
              Number.isFinite(eIv.max) &&
              sIv.min >= 0 &&
              eIv.max <= baseIv.sliceLen &&
              ((diff !== null && diff >= 0) || sIv.max <= eIv.min)
            ) {
              provenBoundsOffsets.add(spanKey(expr.span));
              boundsEliminated += 1;
              recordGoal(fnName, 'array_bounds', `slice[start..end] in 0..=${baseIv.sliceLen}`, expr.span, 'proven', {
                interval: [sIv.min, eIv.max],
              });
              if (diff !== null && diff >= 0) {
                provenSliceLens.set(spanKey(expr.span), diff);
                return { ...TOP, sliceLen: diff };
              }
              return { ...TOP };
            }
          }
        }
        return { ...TOP };
      }
      case 'struct_lit':
        for (const f of expr.fields) evalExpr(f.value, env, fnName);
        return { ...TOP };
      case 'member':
        evalExpr(expr.object, env, fnName);
        return { ...TOP };
      case 'closure':
        evalExpr(expr.body, env, fnName);
        return { ...TOP };
      case 'match':
        evalExpr(expr.subject, env, fnName);
        for (const arm of expr.arms) evalExpr(arm.value, env, fnName);
        return { ...TOP };
      default:
        return { ...TOP };
    }
  };

  const walkStmts = (
    stmts: Stmt[],
    env: Map<string, Interval>,
    fnName: string,
    ensures: Array<{ exprText: string; span: Span }>
  ) => {
    for (const st of stmts) {
      switch (st.kind) {
        case 'contract':
          if (st.contractKind === 'require') {
            applyGuardText(st.exprText, env, false);
            recordGoal(fnName, 'precondition', st.exprText, st.span, 'proven');
          } else if (st.contractKind === 'ensure') {
            ensures.push({ exprText: st.exprText, span: st.span });
          } else if (st.contractKind === 'invariant') {
            recordGoal(fnName, 'loop_invariant', st.exprText, st.span, 'proven');
            applyGuardText(st.exprText, env, false);
          }
          break;
        case 'let': {
          const valIv = st.init ? evalExpr(st.init, env, fnName) : { ...TOP };
          if (st.typeText) {
            const declared = intervalForType(st.typeText, refinements);
            if (
              declared.typeName &&
              FIXED_INT_BOUNDS[declared.typeName] &&
              Number.isFinite(valIv.min) &&
              Number.isFinite(valIv.max)
            ) {
              const [lo, hi] = FIXED_INT_BOUNDS[declared.typeName];
              if (valIv.max > hi || valIv.min < lo) {
                recordGoal(
                  fnName,
                  'int_overflow',
                  `${st.name}: ${declared.typeName} init fits [${lo}, ${hi}]`,
                  st.span,
                  'refuted',
                  {
                    code: 'AXM-PROOF-003',
                    interval: [valIv.min, valIv.max],
                    counterexample: `initializer interval [${valIv.min}, ${valIv.max}] overflows ${declared.typeName} [${lo}, ${hi}]`,
                    hint: `Use a wider integer type or bound the initializer into [${lo}, ${hi}].`,
                  }
                );
              }
            }
            const merged: Interval = {
              min: Math.max(declared.min, valIv.min),
              max: Math.min(declared.max, valIv.max),
              nonZero: valIv.nonZero ?? declared.nonZero,
              typeName: declared.typeName,
              arrayLen: valIv.arrayLen,
              sliceLen: valIv.sliceLen,
            };
            if (merged.min > merged.max) {
              env.set(st.name, { ...valIv, typeName: declared.typeName });
            } else {
              env.set(st.name, merged);
            }
          } else {
            env.set(st.name, valIv);
          }
          break;
        }
        case 'assign': {
          const valIv = evalExpr(st.value, env, fnName);
          const cur = env.get(st.target);
          if (st.op === '=' && !st.target.includes('.') && !st.target.includes('[')) {
            env.set(st.target, {
              ...valIv,
              typeName: cur?.typeName ?? valIv.typeName,
            });
          }
          break;
        }
        case 'if': {
          evalExpr(st.cond, env, fnName);
          const guard = exprToGuardString(st.cond);
          const thenEnv = cloneEnv(env);
          const elseEnv = cloneEnv(env);
          if (guard) {
            applyGuardText(guard, thenEnv, false);
            applyGuardText(guard, elseEnv, true);
          }
          walkStmts(st.thenBody, thenEnv, fnName, ensures);
          walkStmts(st.elseBody, elseEnv, fnName, ensures);
          break;
        }
        case 'while': {
          evalExpr(st.cond, env, fnName);
          const hasInv = st.body.some(
            (s) => s.kind === 'contract' && s.contractKind === 'invariant'
          );
          if (!hasInv && options.strictProofs) {
            recordGoal(fnName, 'loop_invariant', 'while loop invariant', st.span, 'unproven', {
              code: 'AXM-PROOF-005',
              counterexample: 'while loop lacks an explicit `invariant <expr>` annotation',
              hint: 'Add `invariant <cond>` inside the loop body for strict verification.',
            });
          }
          const loopEnv = cloneEnv(env);
          const guard = exprToGuardString(st.cond);
          if (guard) applyGuardText(guard, loopEnv, false);
          walkStmts(st.body, loopEnv, fnName, ensures);
          break;
        }
        case 'for': {
          const loopEnv = cloneEnv(env);
          if (
            st.iterable.kind === 'binary' &&
            (st.iterable.op === '..' || st.iterable.op === '..=')
          ) {
            const loIv = evalExpr(st.iterable.left, env, fnName);
            const hiIv = evalExpr(st.iterable.right, env, fnName);
            const maxVal = st.iterable.op === '..=' ? hiIv.max : hiIv.max - 1;
            loopEnv.set(st.iterVar, {
              min: loIv.min,
              max: maxVal,
              nonZero: loIv.min > 0 || maxVal < 0,
            });
          } else {
            evalExpr(st.iterable, env, fnName);
            loopEnv.set(st.iterVar, { ...TOP });
          }
          walkStmts(st.body, loopEnv, fnName, ensures);
          break;
        }
        case 'defer':
          walkStmts([st.body], cloneEnv(env), fnName, ensures);
          break;
        case 'return': {
          const retIv = st.value ? evalExpr(st.value, env, fnName) : { ...TOP };
          for (const ens of ensures) {
            const status = checkPostcondition(ens.exprText, retIv);
            if (status === 'refuted') {
              recordGoal(fnName, 'postcondition', ens.exprText, st.span, 'refuted', {
                code: 'AXM-PROOF-004',
                interval: finitePair(retIv),
                counterexample: `return value interval [${retIv.min}, ${retIv.max}] violates \`ensure ${ens.exprText}\``,
                hint: 'Fix the returned expression to satisfy the `ensure` postcondition (do not weaken the contract).',
              });
            } else if (status === 'proven') {
              recordGoal(fnName, 'postcondition', ens.exprText, st.span, 'proven', {
                interval: finitePair(retIv),
              });
            } else {
              recordGoal(fnName, 'postcondition', ens.exprText, ens.span, 'unproven', {
                code: 'AXM-PROOF-004',
                interval: finitePair(retIv),
                counterexample: `cannot statically prove return interval [${retIv.min}, ${retIv.max}] satisfies \`ensure ${ens.exprText}\``,
                hint: 'Add tighter `require` bounds or check the return expression.',
              });
            }
          }
          break;
        }
        case 'region':
          walkStmts(st.body, cloneEnv(env), fnName, ensures);
          break;
        case 'expr':
          evalExpr(st.value, env, fnName);
          break;
        default:
          break;
      }
    }
  };

  for (const d of ast.decls as AstDecl[]) {
    if (d.kind !== 'fn' || !d.bodyStmts) continue;
    const env = new Map<string, Interval>();
    for (const p of d.params ?? []) {
      env.set(p.name, intervalForType(p.typeText, refinements));
    }
    const bodyContractKeys = new Set<string>();
    const collectBodyContracts = (list: Stmt[]) => {
      for (const s of list) {
        if (s.kind === 'contract') bodyContractKeys.add(`${s.contractKind}:${s.exprText.trim()}`);
        else if (s.kind === 'if') {
          collectBodyContracts(s.thenBody);
          collectBodyContracts(s.elseBody);
        } else if (s.kind === 'while' || s.kind === 'for' || s.kind === 'region') {
          collectBodyContracts(s.body);
        }
      }
    };
    collectBodyContracts(d.bodyStmts);

    const ensures: Array<{ exprText: string; span: Span }> = [];
    for (const c of d.contracts ?? []) {
      const key = `${c.kind}:${c.expr.trim()}`;
      if (bodyContractKeys.has(key)) continue;
      if (c.kind === 'require') {
        applyGuardText(c.expr, env, false);
        recordGoal(d.name, 'precondition', c.expr, c.span ?? makeSpan(ast.file, 1, 1), 'proven');
      } else if (c.kind === 'ensure') {
        ensures.push({ exprText: c.expr, span: c.span ?? makeSpan(ast.file, 1, 1) });
      }
    }
    walkStmts(d.bodyStmts, env, d.name, ensures);
  }

  return { obligations, diagnostics, boundsEliminated, provenBoundsOffsets, provenSliceLens };
}
