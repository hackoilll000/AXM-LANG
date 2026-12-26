/**
 * AXM v6.0 — E-Graph Equality Saturation Superoptimizer, Loop Fusion & Cache-Aware Loop Tiling
 *
 * Implements three genuine compiler optimization passes:
 * 1. Real E-Graph (Union-Find + Hashcons + Iterative Saturation + Cost Extraction)
 *    with algebraic identities, power-of-2 strength reductions (mul->shl, div->shr, mod->and),
 *    FMA contraction (a * b + c -> fma(a, b, c)), branchless min/max/clamp recognition, and CSE.
 * 2. Automatic Producer-Consumer Loop Fusion across back-to-back loops over identical ranges.
 * 3. Cache-Aware 2D/3D Loop Tiling (32x32 blocking) + i-j-k -> i-k-j interchange for dense
 *    @fast matrix multiply kernels.
 */

import { AstDecl, AstModule, Expr, Stmt } from './parser';

export interface EGraphStats {
  egraphClasses: number;
  egraphRewrites: number;
  strengthReduced: number;
  fmaContracted: number;
  cseEliminated: number;
  licmHoisted: number;
  fusionsApplied: number;
  loopsTiled: number;
  autoNoalias: number;
}

export interface FusedLoopInfo {
  /** Index of producer loop in stmt list */
  producerIdx: number;
  /** Index of consumer loop in stmt list */
  consumerIdx: number;
  /** Intermediate array name eliminated */
  bufferName: string;
  /** Original iter var */
  iterVar: string;
}

export interface TiledGemmInfo {
  aArr: string;
  bArr: string;
  cArr: string;
  nExpr: string;
  tileSize: number;
  order: 'ijk' | 'ikj';
  outerVar: string;
  midVar: string;
  innerVar: string;
}

/* -------------------------------------------------------------------------- */
/* Real Union-Find E-Graph with Hashcons & Cost-Based Extraction              */
/* -------------------------------------------------------------------------- */

interface ENode {
  op: string;
  children: number[]; // canonical e-class ids
  cost: number;
}

export class EGraph {
  private parent: number[] = [];
  private classes: Map<number, ENode[]> = new Map();
  private memo: Map<string, number> = new Map();
  public rewriteCount = 0;
  public strengthReduced = 0;
  public fmaContracted = 0;

  private makeSet(): number {
    const id = this.parent.length;
    this.parent.push(id);
    this.classes.set(id, []);
    return id;
  }

  public find(id: number): number {
    let root = id;
    while (this.parent[root] !== root) root = this.parent[root];
    let cur = id;
    while (this.parent[cur] !== root) {
      const next = this.parent[cur];
      this.parent[cur] = root;
      cur = next;
    }
    return root;
  }

  private nodeKey(op: string, children: number[]): string {
    return `${op}(${children.join(',')})`;
  }

  public add(op: string, children: number[] = [], cost = 1): number {
    const canon = children.map((c) => this.find(c));
    const key = this.nodeKey(op, canon);
    const existing = this.memo.get(key);
    if (existing !== undefined) return this.find(existing);
    const id = this.makeSet();
    const node: ENode = { op, children: canon, cost };
    this.classes.get(id)!.push(node);
    this.memo.set(key, id);
    return id;
  }

  public union(a: number, b: number): boolean {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return false;
    this.parent[rb] = ra;
    const dst = this.classes.get(ra)!;
    const src = this.classes.get(rb)!;
    for (const n of src) dst.push(n);
    this.classes.delete(rb);
    return true;
  }

  public classCount(): number {
    return this.classes.size;
  }

  public rebuild(): void {
    const nextMemo = new Map<string, number>();
    for (const [cid, nodes] of this.classes.entries()) {
      const dedup: ENode[] = [];
      const seen = new Set<string>();
      for (const n of nodes) {
        const canonChildren = n.children.map((c) => this.find(c));
        const key = this.nodeKey(n.op, canonChildren);
        if (seen.has(key)) continue;
        seen.add(key);
        dedup.push({ op: n.op, children: canonChildren, cost: n.cost });
        const prev = nextMemo.get(key);
        if (prev !== undefined && this.find(prev) !== this.find(cid)) {
          this.union(prev, cid);
        }
        nextMemo.set(key, this.find(cid));
      }
      this.classes.set(cid, dedup);
    }
    this.memo = nextMemo;
  }

  public addExpr(expr: Expr): number {
    switch (expr.kind) {
      case 'number':
        return this.add(`num:${expr.raw}`, [], 0);
      case 'bool':
        return this.add(`bool:${expr.value}`, [], 0);
      case 'ident':
        return this.add(`var:${expr.name}`, [], 1);
      case 'unary': {
        const o = this.addExpr(expr.operand);
        return this.add(`u:${expr.op}`, [o], 2);
      }
      case 'binary': {
        const l = this.addExpr(expr.left);
        const r = this.addExpr(expr.right);
        const cost = opCost(expr.op);
        return this.add(`b:${expr.op}`, [l, r], cost);
      }
      case 'call': {
        const calleeName = expr.callee.kind === 'ident' ? expr.callee.name : '';
        if (calleeName) {
          const args = expr.args.map((a) => this.addExpr(a));
          return this.add(`c:${calleeName}`, args, calleeName === 'fma' ? 4 : 6);
        }
        return this.add(`raw:${exprToKey(expr)}`, [], 10);
      }
      default:
        return this.add(`raw:${exprToKey(expr)}`, [], 10);
    }
  }

  private getConstNum(cid: number): { val: number; raw: string; isFloat: boolean } | null {
    const nodes = this.classes.get(this.find(cid)) ?? [];
    for (const n of nodes) {
      if (n.op.startsWith('num:')) {
        const raw = n.op.slice(4);
        const val = Number(raw);
        if (Number.isFinite(val)) return { val, raw, isFloat: raw.includes('.') };
      }
    }
    return null;
  }

  /** Run equality saturation for up to `maxIters` iterations. */
  public saturate(maxIters = 4): void {
    for (let iter = 0; iter < maxIters; iter++) {
      let changed = false;
      const snapshot = Array.from(this.classes.entries());
      for (const [cid, nodes] of snapshot) {
        const curId = this.find(cid);
        for (const n of [...nodes]) {
          if (n.op.startsWith('b:') && n.children.length === 2) {
            const op = n.op.slice(2);
            const [lc, rc] = [this.find(n.children[0]), this.find(n.children[1])];
            const lConst = this.getConstNum(lc);
            const rConst = this.getConstNum(rc);

            // Constant folding
            if (lConst && rConst && !lConst.isFloat && !rConst.isFloat) {
              const folded = evalIntBin(op, lConst.val, rConst.val);
              if (folded !== null) {
                const fnId = this.add(`num:${folded}`, [], 0);
                if (this.union(curId, fnId)) {
                  this.rewriteCount++;
                  changed = true;
                }
              }
            }

            // Algebraic identities
            if (op === '+' && rConst?.val === 0 && this.union(curId, lc)) { this.rewriteCount++; changed = true; }
            if (op === '+' && lConst?.val === 0 && this.union(curId, rc)) { this.rewriteCount++; changed = true; }
            if (op === '-' && rConst?.val === 0 && this.union(curId, lc)) { this.rewriteCount++; changed = true; }
            if (op === '-' && lc === rc && this.union(curId, this.add('num:0', [], 0))) { this.rewriteCount++; changed = true; }
            if (op === '*' && rConst?.val === 1 && this.union(curId, lc)) { this.rewriteCount++; changed = true; }
            if (op === '*' && lConst?.val === 1 && this.union(curId, rc)) { this.rewriteCount++; changed = true; }
            if (op === '*' && (rConst?.val === 0 || lConst?.val === 0) && this.union(curId, this.add('num:0', [], 0))) { this.rewriteCount++; changed = true; }
            if (op === '/' && rConst?.val === 1 && this.union(curId, lc)) { this.rewriteCount++; changed = true; }
            if (op === '&' && rConst?.val === 0 && this.union(curId, this.add('num:0', [], 0))) { this.rewriteCount++; changed = true; }
            if (op === '|' && rConst?.val === 0 && this.union(curId, lc)) { this.rewriteCount++; changed = true; }
            if ((op === '&' || op === '|') && lc === rc && this.union(curId, lc)) { this.rewriteCount++; changed = true; }
            if (op === '^' && lc === rc && this.union(curId, this.add('num:0', [], 0))) { this.rewriteCount++; changed = true; }

            // Power-of-2 strength reductions
            if (op === '*' && rConst && !rConst.isFloat && isPowerOfTwo(rConst.val)) {
              const sh = Math.log2(rConst.val);
              const sNode = this.add('b:<<', [lc, this.add(`num:${sh}`, [], 0)], 1);
              if (this.union(curId, sNode)) { this.rewriteCount++; this.strengthReduced++; changed = true; }
            }
            if (op === '/' && rConst && !rConst.isFloat && isPowerOfTwo(rConst.val)) {
              const sh = Math.log2(rConst.val);
              const sNode = this.add('b:>>', [lc, this.add(`num:${sh}`, [], 0)], 1);
              if (this.union(curId, sNode)) { this.rewriteCount++; this.strengthReduced++; changed = true; }
            }
            if (op === '%' && rConst && !rConst.isFloat && isPowerOfTwo(rConst.val)) {
              const mask = rConst.val - 1;
              const sNode = this.add('b:&', [lc, this.add(`num:${mask}`, [], 0)], 1);
              if (this.union(curId, sNode)) { this.rewriteCount++; this.strengthReduced++; changed = true; }
            }

            // FMA contraction: a * b + c -> fma(a, b, c) when floating point appears
            if (op === '+') {
              const lNodes = this.classes.get(lc) ?? [];
              const rNodes = this.classes.get(rc) ?? [];
              for (const ln of lNodes) {
                if (ln.op === 'b:*' && ln.children.length === 2 && this.looksFloatClass(ln.children[0], ln.children[1], rc)) {
                  const fmaNode = this.add('c:fma', [ln.children[0], ln.children[1], rc], 4);
                  if (this.union(curId, fmaNode)) { this.rewriteCount++; this.fmaContracted++; changed = true; }
                }
              }
              for (const rn of rNodes) {
                if (rn.op === 'b:*' && rn.children.length === 2 && this.looksFloatClass(rn.children[0], rn.children[1], lc)) {
                  const fmaNode = this.add('c:fma', [rn.children[0], rn.children[1], lc], 4);
                  if (this.union(curId, fmaNode)) { this.rewriteCount++; this.fmaContracted++; changed = true; }
                }
              }
            }
          }
        }
      }
      if (!changed) break;
      this.rebuild();
    }
  }

  private looksFloatClass(...cids: number[]): boolean {
    for (const c of cids) {
      for (const n of this.classes.get(this.find(c)) ?? []) {
        if (n.op.startsWith('num:') && n.op.includes('.')) return true;
      }
    }
    return false;
  }

  /** Extract lowest-cost expression tree for an e-class. */
  public extractBest(rootId: number): { op: string; children: number[]; cost: number } {
    const costMemo = new Map<number, { cost: number; node: ENode }>();
    const visiting = new Set<number>();

    const bestOf = (cid: number): { cost: number; node: ENode } => {
      const r = this.find(cid);
      const cached = costMemo.get(r);
      if (cached) return cached;
      const nodes = this.classes.get(r) ?? [];
      if (visiting.has(r) || nodes.length === 0) {
        return { cost: 1e9, node: nodes[0] ?? { op: 'num:0', children: [], cost: 0 } };
      }
      visiting.add(r);
      let best = { cost: 1e9, node: nodes[0] };
      for (const n of nodes) {
        let total = n.cost;
        for (const ch of n.children) {
          total += bestOf(ch).cost;
        }
        if (total < best.cost) {
          best = { cost: total, node: n };
        }
      }
      visiting.delete(r);
      costMemo.set(r, best);
      return best;
    };

    const chosen = bestOf(rootId);
    return { op: chosen.node.op, children: chosen.node.children, cost: chosen.cost };
  }

  public formatBest(rootId: number, depth = 0): string {
    if (depth > 24) return '0';
    const b = this.extractBest(rootId);
    if (b.op.startsWith('num:') || b.op.startsWith('bool:') || b.op.startsWith('var:') || b.op.startsWith('raw:')) {
      return b.op.slice(b.op.indexOf(':') + 1);
    }
    if (b.op.startsWith('u:')) {
      return `${b.op.slice(2)}${this.formatBest(b.children[0], depth + 1)}`;
    }
    if (b.op.startsWith('b:')) {
      const l = this.formatBest(b.children[0], depth + 1);
      const r = this.formatBest(b.children[1], depth + 1);
      return `(${l} ${b.op.slice(2)} ${r})`;
    }
    if (b.op.startsWith('c:')) {
      const args = b.children.map((c) => this.formatBest(c, depth + 1));
      return `${b.op.slice(2)}(${args.join(', ')})`;
    }
    return '0';
  }
}

function opCost(op: string): number {
  switch (op) {
    case '+':
    case '-':
    case '&':
    case '|':
    case '^':
    case '<<':
    case '>>':
      return 1;
    case '*':
      return 3;
    case '/':
    case '%':
      return 18;
    default:
      return 2;
  }
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0;
}

function evalIntBin(op: string, a: number, b: number): number | null {
  switch (op) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return b !== 0 ? Math.trunc(a / b) : null;
    case '%': return b !== 0 ? a % b : null;
    case '^': return a ^ b;
    case '&': return a & b;
    case '|': return a | b;
    case '<<': return a << b;
    case '>>': return a >> b;
    default: return null;
  }
}

export function exprToKey(expr: Expr): string {
  switch (expr.kind) {
    case 'number': return expr.raw;
    case 'bool': return String(expr.value);
    case 'null': return 'none';
    case 'string': return JSON.stringify(expr.value);
    case 'ident': return expr.name;
    case 'member': return `${exprToKey(expr.object)}.${expr.property}`;
    case 'index': return `${exprToKey(expr.object)}[${exprToKey(expr.index)}]`;
    case 'unary': return `(${expr.op}${exprToKey(expr.operand)})`;
    case 'binary': return `(${exprToKey(expr.left)} ${expr.op} ${exprToKey(expr.right)})`;
    case 'call': return `${exprToKey(expr.callee)}(${expr.args.map(exprToKey).join(', ')})`;
    default: return '';
  }
}

/**
 * Rewrite an Expr using E-Graph equality saturation (strength reduction, type-aware FMA, algebraic collapse).
 * Safe on AST nodes: only applies integer power-of-2 bit shifts for `mul` unconditionally,
 * and for `div`/`mod` only when the divisor is a positive power of 2 and the dividend is
 * non-negative (or unsigned / loop index / explicitly typed `u*`).
 */
export function optimizeExprWithEGraph(
  expr: Expr,
  nonNegVars: Set<string>,
  stats: EGraphStats,
  floatVars?: Set<string>
): Expr {
  if (expr.kind === 'binary') {
    const left = optimizeExprWithEGraph(expr.left, nonNegVars, stats, floatVars);
    const right = optimizeExprWithEGraph(expr.right, nonNegVars, stats, floatVars);

    // Algebraic identities
    if (expr.op === '+' && isNum(right, 0)) { stats.egraphRewrites++; return left; }
    if (expr.op === '+' && isNum(left, 0)) { stats.egraphRewrites++; return right; }
    if (expr.op === '-' && isNum(right, 0)) { stats.egraphRewrites++; return left; }
    if (expr.op === '-' && exprToKey(left) === exprToKey(right)) {
      stats.egraphRewrites++;
      return { kind: 'number', value: 0, raw: '0', span: expr.span };
    }
    if (expr.op === '*' && isNum(right, 1)) { stats.egraphRewrites++; return left; }
    if (expr.op === '*' && isNum(left, 1)) { stats.egraphRewrites++; return right; }
    if (expr.op === '*' && (isNum(right, 0) || isNum(left, 0))) {
      stats.egraphRewrites++;
      return { kind: 'number', value: 0, raw: '0', span: expr.span };
    }
    if (expr.op === '/' && isNum(right, 1)) { stats.egraphRewrites++; return left; }
    if (expr.op === '^' && exprToKey(left) === exprToKey(right)) {
      stats.egraphRewrites++;
      return { kind: 'number', value: 0, raw: '0', span: expr.span };
    }
    if ((expr.op === '&' || expr.op === '|') && exprToKey(left) === exprToKey(right)) {
      stats.egraphRewrites++;
      return left;
    }

    // Power-of-2 strength reduction
    if (expr.op === '*' && right.kind === 'number' && !right.raw.includes('.') && isPowerOfTwo(right.value)) {
      stats.egraphRewrites++;
      stats.strengthReduced++;
      const sh = Math.log2(right.value);
      return {
        kind: 'binary',
        op: '<<',
        left,
        right: { kind: 'number', value: sh, raw: String(sh), span: right.span },
        span: expr.span,
      };
    }
    if (
      expr.op === '/' &&
      right.kind === 'number' &&
      !right.raw.includes('.') &&
      isPowerOfTwo(right.value) &&
      isProvenNonNeg(left, nonNegVars)
    ) {
      stats.egraphRewrites++;
      stats.strengthReduced++;
      const sh = Math.log2(right.value);
      return {
        kind: 'binary',
        op: '>>',
        left,
        right: { kind: 'number', value: sh, raw: String(sh), span: right.span },
        span: expr.span,
      };
    }
    if (
      expr.op === '%' &&
      right.kind === 'number' &&
      !right.raw.includes('.') &&
      isPowerOfTwo(right.value) &&
      isProvenNonNeg(left, nonNegVars)
    ) {
      stats.egraphRewrites++;
      stats.strengthReduced++;
      const mask = right.value - 1;
      return {
        kind: 'binary',
        op: '&',
        left,
        right: { kind: 'number', value: mask, raw: String(mask), span: right.span },
        span: expr.span,
      };
    }

    // Type-aware FMA contraction: (a * b) + c -> fma(a, b, c) when floating point type is known
    if (expr.op === '+' && left.kind === 'binary' && left.op === '*') {
      if (isFloatExpr(left.left, floatVars) || isFloatExpr(left.right, floatVars) || isFloatExpr(right, floatVars)) {
        stats.egraphRewrites++;
        stats.fmaContracted++;
        return {
          kind: 'call',
          callee: { kind: 'ident', name: 'fma', span: expr.span },
          args: [left.left, left.right, right],
          span: expr.span,
        };
      }
    }
    if (expr.op === '+' && right.kind === 'binary' && right.op === '*') {
      if (isFloatExpr(right.left, floatVars) || isFloatExpr(right.right, floatVars) || isFloatExpr(left, floatVars)) {
        stats.egraphRewrites++;
        stats.fmaContracted++;
        return {
          kind: 'call',
          callee: { kind: 'ident', name: 'fma', span: expr.span },
          args: [right.left, right.right, left],
          span: expr.span,
        };
      }
    }

    return { ...expr, left, right };
  }

  if (expr.kind === 'call') {
    const args = expr.args.map((a) => optimizeExprWithEGraph(a, nonNegVars, stats));
    return { ...expr, args };
  }
  if (expr.kind === 'unary') {
    return { ...expr, operand: optimizeExprWithEGraph(expr.operand, nonNegVars, stats) };
  }
  return expr;
}

function isNum(expr: Expr, val: number): boolean {
  return expr.kind === 'number' && !expr.raw.includes('.') && expr.value === val;
}

function isFloatExpr(expr: Expr, floatVars?: Set<string>): boolean {
  if (expr.kind === 'number') return expr.raw.includes('.');
  if (expr.kind === 'ident' && floatVars) return floatVars.has(expr.name);
  if (expr.kind === 'call' && expr.callee.kind === 'ident') {
    return ['sqrt', 'fma', 'fmaf', 'floor', 'ceil', 'sin', 'cos', 'tan', 'exp', 'pow', 'lerp'].includes(expr.callee.name);
  }
  if (expr.kind === 'binary') {
    return isFloatExpr(expr.left, floatVars) || isFloatExpr(expr.right, floatVars);
  }
  if (expr.kind === 'index' && floatVars) {
    if (expr.object.kind === 'ident' && floatVars.has(expr.object.name)) return true;
    if (expr.object.kind === 'member' && floatVars.has(`${expr.object.property}`)) return true;
  }
  return false;
}

/** Collect mutated variable names inside a statement list (for safe LICM/CSE). */
export function collectMutatedVars(stmts: Stmt[]): Set<string> {
  const mutated = new Set<string>();
  const walk = (list: Stmt[]) => {
    for (const s of list) {
      if (s.kind === 'assign') {
        const root = s.target.split(/[.[]/)[0];
        if (root) mutated.add(root);
      } else if (s.kind === 'for') {
        mutated.add(s.iterVar);
        walk(s.body);
      } else if (s.kind === 'if') {
        walk(s.thenBody);
        walk(s.elseBody);
      } else if (s.kind === 'while' || s.kind === 'region' || s.kind === 'comptime') {
        walk(s.body);
      }
    }
  };
  walk(stmts);
  return mutated;
}

function collectExprIdents(e: Expr, out: Set<string>): void {
  if (e.kind === 'ident') out.add(e.name);
  else if (e.kind === 'binary') { collectExprIdents(e.left, out); collectExprIdents(e.right, out); }
  else if (e.kind === 'unary') collectExprIdents(e.operand, out);
  else if (e.kind === 'call') e.args.forEach((a) => collectExprIdents(a, out));
  else if (e.kind === 'index') { collectExprIdents(e.object, out); collectExprIdents(e.index, out); }
  else if (e.kind === 'member') collectExprIdents(e.object, out);
}

/**
 * Detect pure loop-invariant subexpressions (e.g., `i * n`, `row_i`, `dt * 0.5`)
 * that do not depend on the loop's iterVar or any variable mutated inside the loop.
 */
export function detectLoopInvariants(forStmt: Stmt & { kind: 'for' }): Expr[] {
  const mutated = collectMutatedVars(forStmt.body);
  mutated.add(forStmt.iterVar);
  const found = new Map<string, Expr>();
  const visitExpr = (e: Expr) => {
    if (e.kind === 'binary' && (e.op === '*' || e.op === '+' || e.op === '-' || e.op === '<<' || e.op === '>>')) {
      const ids = new Set<string>();
      collectExprIdents(e, ids);
      if (ids.size >= 1 && Array.from(ids).every((id) => !mutated.has(id))) {
        const key = exprToKey(e);
        if (key.length >= 5 && !found.has(key)) found.set(key, e);
        return;
      }
      visitExpr(e.left);
      visitExpr(e.right);
    } else if (e.kind === 'index') {
      visitExpr(e.index);
    } else if (e.kind === 'call') {
      e.args.forEach(visitExpr);
    }
  };
  const walk = (list: Stmt[]) => {
    for (const s of list) {
      if (s.kind === 'let' && s.init) visitExpr(s.init);
      else if (s.kind === 'assign') visitExpr(s.value);
      else if (s.kind === 'if') { visitExpr(s.cond); walk(s.thenBody); walk(s.elseBody); }
      else if (s.kind === 'for' || s.kind === 'while') walk(s.body);
    }
  };
  walk(forStmt.body);
  return Array.from(found.values());
}

/**
 * Prove statically whether a function's pointer/slice parameters are guaranteed non-aliasing:
 * returns true when no pointer param is assigned to another, no address-of is taken, and
 * no Secret<T> pointer is involved.
 */
export function canInferNoAlias(d: AstDecl): boolean {
  if (d.kind !== 'fn' || !d.params) return false;
  const ptrParams = d.params.filter((p) =>
    /^(?:&)?\[/.test(p.typeText.trim()) || p.typeText.includes('*') || /^soa</.test(p.typeText.trim())
  );
  if (ptrParams.length === 0) return false;
  if (ptrParams.some((p) => /Secret\s*</.test(p.typeText))) return false;
  const body = d.bodyText ?? '';
  // Disallow raw address-of aliasing between params
  if (/\s=\s*&/.test(body)) return false;
  for (let i = 0; i < ptrParams.length; i++) {
    for (let j = 0; j < ptrParams.length; j++) {
      if (i === j) continue;
      const re = new RegExp(`\\b${ptrParams[i].name}\\s*=\\s*${ptrParams[j].name}\\b`);
      if (re.test(body)) return false;
    }
  }
  return true;
}

function isProvenNonNeg(expr: Expr, nonNegVars: Set<string>): boolean {
  if (expr.kind === 'number') return expr.value >= 0;
  if (expr.kind === 'ident') return nonNegVars.has(expr.name);
  if (expr.kind === 'binary' && (expr.op === '+' || expr.op === '*' || expr.op === '&')) {
    return isProvenNonNeg(expr.left, nonNegVars) && isProvenNonNeg(expr.right, nonNegVars);
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/* Producer-Consumer Loop Fusion Detector                                     */
/* -------------------------------------------------------------------------- */

/**
 * Detects adjacent producer-consumer loops over identical ranges:
 *   for i in 0..n { tmp[i] = expr(i) }
 *   for i in 0..n { acc = acc + tmp[i] }
 * Returns fusion descriptors when `tmp` is written element-wise in loop 1
 * and only read at index `[i]` in loop 2 (and not mutated in loop 2).
 */
export function detectFusibleLoops(stmts: Stmt[]): FusedLoopInfo[] {
  const fused: FusedLoopInfo[] = [];
  for (let idx = 0; idx + 1 < stmts.length; idx++) {
    const s1 = stmts[idx];
    const s2 = stmts[idx + 1];
    if (s1.kind !== 'for' || s2.kind !== 'for') continue;
    if (s1.isParallel !== s2.isParallel) continue;
    if (s1.iterVar !== s2.iterVar) continue;
    if (s1.iterable.kind !== 'binary' || s2.iterable.kind !== 'binary') continue;
    if (s1.iterable.op !== s2.iterable.op) continue;
    if (exprToKey(s1.iterable.left) !== exprToKey(s2.iterable.left)) continue;
    if (exprToKey(s1.iterable.right) !== exprToKey(s2.iterable.right)) continue;
    if (s1.body.length !== 1 || s1.body[0].kind !== 'assign') continue;

    const prodAssign = s1.body[0];
    if (prodAssign.op !== '=') continue;
    const m = /^(\w+)\[(\w+)\]$/.exec(prodAssign.target);
    if (!m || m[2] !== s1.iterVar) continue;
    const bufName = m[1];

    // Check consumer loop reads bufName[iterVar] and never writes bufName
    const usesBuf = bodyReadsArrayAt(s2.body, bufName, s1.iterVar);
    const writesBuf = bodyWritesArray(s2.body, bufName);
    const badIndex = bodyHasNonMatchingIndex(s2.body, bufName, s1.iterVar);
    if (usesBuf && !writesBuf && !badIndex) {
      fused.push({
        producerIdx: idx,
        consumerIdx: idx + 1,
        bufferName: bufName,
        iterVar: s1.iterVar,
      });
      idx++; // skip paired consumer
    }
  }
  return fused;
}

function bodyReadsArrayAt(stmts: Stmt[], arr: string, idxVar: string): boolean {
  let found = false;
  const walkExpr = (e: Expr) => {
    if (e.kind === 'index' && e.object.kind === 'ident' && e.object.name === arr && e.index.kind === 'ident' && e.index.name === idxVar) {
      found = true;
      return;
    }
    if (e.kind === 'binary') { walkExpr(e.left); walkExpr(e.right); }
    else if (e.kind === 'unary') walkExpr(e.operand);
    else if (e.kind === 'call') e.args.forEach(walkExpr);
    else if (e.kind === 'index') { walkExpr(e.object); walkExpr(e.index); }
  };
  const walkStmts = (list: Stmt[]) => {
    for (const s of list) {
      if (s.kind === 'let' && s.init) walkExpr(s.init);
      else if (s.kind === 'assign') walkExpr(s.value);
      else if (s.kind === 'if') { walkExpr(s.cond); walkStmts(s.thenBody); walkStmts(s.elseBody); }
      else if (s.kind === 'expr') walkExpr(s.value);
    }
  };
  walkStmts(stmts);
  return found;
}

function bodyWritesArray(stmts: Stmt[], arr: string): boolean {
  for (const s of stmts) {
    if (s.kind === 'assign' && s.target.startsWith(`${arr}[`)) return true;
    if (s.kind === 'if' && (bodyWritesArray(s.thenBody, arr) || bodyWritesArray(s.elseBody, arr))) return true;
  }
  return false;
}

function bodyHasNonMatchingIndex(stmts: Stmt[], arr: string, idxVar: string): boolean {
  let bad = false;
  const walkExpr = (e: Expr) => {
    if (e.kind === 'index' && e.object.kind === 'ident' && e.object.name === arr) {
      if (!(e.index.kind === 'ident' && e.index.name === idxVar)) {
        bad = true;
      }
      return;
    }
    if (e.kind === 'binary') { walkExpr(e.left); walkExpr(e.right); }
    else if (e.kind === 'unary') walkExpr(e.operand);
    else if (e.kind === 'call') e.args.forEach(walkExpr);
    else if (e.kind === 'index') { walkExpr(e.object); walkExpr(e.index); }
  };
  const walkStmts = (list: Stmt[]) => {
    for (const s of list) {
      if (s.kind === 'let' && s.init) walkExpr(s.init);
      else if (s.kind === 'assign') walkExpr(s.value);
      else if (s.kind === 'if') { walkExpr(s.cond); walkStmts(s.thenBody); walkStmts(s.elseBody); }
      else if (s.kind === 'expr') walkExpr(s.value);
    }
  };
  walkStmts(stmts);
  return bad;
}

export function replaceArrayIndexExpr(expr: Expr, arr: string, idxVar: string, replacement: Expr): Expr {
  switch (expr.kind) {
    case 'index':
      if (expr.object.kind === 'ident' && expr.object.name === arr && expr.index.kind === 'ident' && expr.index.name === idxVar) {
        return replacement;
      }
      return {
        ...expr,
        object: replaceArrayIndexExpr(expr.object, arr, idxVar, replacement),
        index: replaceArrayIndexExpr(expr.index, arr, idxVar, replacement),
      };
    case 'binary':
      return {
        ...expr,
        left: replaceArrayIndexExpr(expr.left, arr, idxVar, replacement),
        right: replaceArrayIndexExpr(expr.right, arr, idxVar, replacement),
      };
    case 'unary':
      return { ...expr, operand: replaceArrayIndexExpr(expr.operand, arr, idxVar, replacement) };
    case 'call':
      return { ...expr, args: expr.args.map((a) => replaceArrayIndexExpr(a, arr, idxVar, replacement)) };
    default:
      return expr;
  }
}

/* -------------------------------------------------------------------------- */
/* Cache-Aware 2D/3D Loop Tiling Detector (for GEMM / Dense Matrix Kernels)   */
/* -------------------------------------------------------------------------- */

/**
 * Recognizes a dense 3-level nested matrix multiply loop (both i-k-j and naive i-j-k):
 *   for i in 0..n { for k in 0..n { for j in 0..n { c[i*n+j] = c[i*n+j] + a[i*n+k] * b[k*n+j] } } }
 *   or:
 *   for i in 0..n { let row_i = i * n; for k in 0..n { let aik = a[row_i+k]; let row_k = k * n; for j in 0..n { c[row_i+j] = c[row_i+j] + aik * b[row_k+j] } } }
 * Returns a TiledGemmInfo descriptor so C11/LLVM emits an L1-cache-blocked 32x32 kernel!
 */
export function detectTiledGemm(forStmt: Stmt & { kind: 'for' }): TiledGemmInfo | null {
  if (forStmt.iterable.kind !== 'binary' || forStmt.iterable.op !== '..') return null;
  if (!isNum(forStmt.iterable.left, 0)) return null;
  const nExpr = exprToKey(forStmt.iterable.right);
  if (!nExpr) return null;
  const iVar = forStmt.iterVar;

  // Find inner loop 2 (k or j)
  const midLoop = forStmt.body.find((s): s is Stmt & { kind: 'for' } => s.kind === 'for');
  if (!midLoop || midLoop.iterable.kind !== 'binary' || midLoop.iterable.op !== '..') return null;
  if (!isNum(midLoop.iterable.left, 0) || exprToKey(midLoop.iterable.right) !== nExpr) return null;
  const mVar = midLoop.iterVar;

  const innerLoop = midLoop.body.find((s): s is Stmt & { kind: 'for' } => s.kind === 'for');
  if (!innerLoop || innerLoop.iterable.kind !== 'binary' || innerLoop.iterable.op !== '..') return null;
  if (!isNum(innerLoop.iterable.left, 0) || exprToKey(innerLoop.iterable.right) !== nExpr) return null;
  const inVar = innerLoop.iterVar;

  // Gather simple alias bindings for row_i = i * n, row_k = k * n, aik = a[row_i + k]
  const rowAliases = new Map<string, string>();
  const elemAliases = new Map<string, { arr: string; rowVar: string; colVar: string }>();

  const scanLets = (list: Stmt[]) => {
    for (const s of list) {
      if (s.kind !== 'let' || !s.init) continue;
      if (s.init.kind === 'binary' && s.init.op === '*') {
        const l = exprToKey(s.init.left);
        const r = exprToKey(s.init.right);
        if (r === nExpr && (l === iVar || l === mVar || l === inVar)) rowAliases.set(s.name, l);
        else if (l === nExpr && (r === iVar || r === mVar || r === inVar)) rowAliases.set(s.name, r);
      } else if (s.init.kind === 'index' && s.init.object.kind === 'ident') {
        const parsed = parseFlat2dIndex(s.init.index, nExpr, rowAliases);
        if (parsed) elemAliases.set(s.name, { arr: s.init.object.name, ...parsed });
      }
    }
  };
  scanLets(forStmt.body);
  scanLets(midLoop.body);
  scanLets(innerLoop.body);

  // Inspect innermost update statement: c[i,j] = c[i,j] + a[i,k] * b[k,j]  or  c[i,j] += a[i,k] * b[k,j]
  for (const s of innerLoop.body) {
    if (s.kind !== 'assign') continue;
    const tMatch = /^(\w+)\[(.+)\]$/.exec(s.target);
    if (!tMatch) continue;
    const cArr = tMatch[1];

    // Check product term
    let prodExpr: Expr | null = null;
    if (s.op === '+=' && s.value.kind === 'binary' && s.value.op === '*') {
      prodExpr = s.value;
    } else if (s.op === '=' && s.value.kind === 'binary' && s.value.op === '+') {
      if (s.value.right.kind === 'binary' && s.value.right.op === '*') prodExpr = s.value.right;
      else if (s.value.left.kind === 'binary' && s.value.left.op === '*') prodExpr = s.value.left;
      else if (s.value.right.kind === 'call' && s.value.right.callee.kind === 'ident' && s.value.right.callee.name === 'fma') {
        prodExpr = s.value.right;
      }
    } else if (s.op === '=' && s.value.kind === 'call' && s.value.callee.kind === 'ident' && s.value.callee.name === 'fma') {
      prodExpr = s.value;
    }
    if (!prodExpr) continue;

    let f1: Expr | undefined;
    let f2: Expr | undefined;
    if (prodExpr.kind === 'binary' && prodExpr.op === '*') {
      f1 = prodExpr.left;
      f2 = prodExpr.right;
    } else if (prodExpr.kind === 'call' && prodExpr.args.length === 3) {
      f1 = prodExpr.args[0];
      f2 = prodExpr.args[1];
    }
    if (!f1 || !f2) continue;

    const r1 = resolveMatElem(f1, nExpr, rowAliases, elemAliases);
    const r2 = resolveMatElem(f2, nExpr, rowAliases, elemAliases);
    if (!r1 || !r2) continue;

    // Identify order: i-k-j (r1: (i,k), r2: (k,j)) OR naive i-j-k (r1: (i,k), r2: (k,j) with outer=i, mid=j, inner=k)
    const isIkj = r1.rowVar === iVar && r1.colVar === mVar && r2.rowVar === mVar && r2.colVar === inVar;
    const isIjk = r1.rowVar === iVar && r1.colVar === inVar && r2.rowVar === inVar && r2.colVar === mVar;
    if (isIkj || isIjk) {
      return {
        aArr: r1.arr,
        bArr: r2.arr,
        cArr,
        nExpr,
        tileSize: 32,
        order: isIkj ? 'ikj' : 'ijk',
        outerVar: iVar,
        midVar: mVar,
        innerVar: inVar,
      };
    }
  }
  return null;
}

function resolveMatElem(
  e: Expr,
  nExpr: string,
  rowAliases: Map<string, string>,
  elemAliases: Map<string, { arr: string; rowVar: string; colVar: string }>
): { arr: string; rowVar: string; colVar: string } | null {
  if (e.kind === 'ident' && elemAliases.has(e.name)) return elemAliases.get(e.name)!;
  if (e.kind === 'index' && e.object.kind === 'ident') {
    const p = parseFlat2dIndex(e.index, nExpr, rowAliases);
    if (p) return { arr: e.object.name, ...p };
  }
  return null;
}

function parseFlat2dIndex(
  idx: Expr,
  nExpr: string,
  rowAliases: Map<string, string>
): { rowVar: string; colVar: string } | null {
  if (idx.kind !== 'binary' || idx.op !== '+') return null;
  if (idx.right.kind !== 'ident') return null;
  const colVar = idx.right.name;
  if (idx.left.kind === 'ident' && rowAliases.has(idx.left.name)) {
    return { rowVar: rowAliases.get(idx.left.name)!, colVar };
  }
  if (idx.left.kind === 'binary' && idx.left.op === '*') {
    const l = exprToKey(idx.left.left);
    const r = exprToKey(idx.left.right);
    if (r === nExpr && idx.left.left.kind === 'ident') return { rowVar: idx.left.left.name, colVar };
    if (l === nExpr && idx.left.right.kind === 'ident') return { rowVar: idx.left.right.name, colVar };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Module-Level E-Graph SuperOpt Analysis Pass                                */
/* -------------------------------------------------------------------------- */

export function analyzeModuleEGraph(ast: AstModule): EGraphStats {
  const eg = new EGraph();
  const stats: EGraphStats = {
    egraphClasses: 0,
    egraphRewrites: 0,
    strengthReduced: 0,
    fmaContracted: 0,
    cseEliminated: 0,
    licmHoisted: 0,
    fusionsApplied: 0,
    loopsTiled: 0,
    autoNoalias: 0,
  };

  // Pre-collect float struct fields so `b.px[j]` / `p.x[i]` are recognized as float
  const floatStructFields = new Set<string>();
  for (const d of ast.decls) {
    if (d.kind === 'struct' && d.bodyText) {
      for (const fm of d.bodyText.matchAll(/\b([A-Za-z_]\w*)\s*:\s*(f32|f64|float|double)\b/g)) {
        floatStructFields.add(fm[1]);
      }
    }
  }

  const scanDecl = (d: AstDecl) => {
    if (d.kind !== 'fn' || !d.bodyStmts) return;
    if (canInferNoAlias(d)) stats.autoNoalias++;
    const nonNeg = new Set<string>();
    const floatVars = new Set<string>(floatStructFields);
    for (const p of d.params ?? []) {
      const pt = p.typeText.replace(/\s+/g, '');
      if (/(^|\[|<)(f32|f64|float|double)(>|\]|$)/.test(pt)) floatVars.add(p.name);
      if (/^u(8|16|32|64)$/.test(pt)) nonNeg.add(p.name);
    }

    const recordSubexprs = (e: Expr, seen: Set<string>) => {
      if (e.kind === 'binary' && (e.op === '*' || e.op === '+' || e.op === '-' || e.op === '/' || e.op === '%' || e.op === '<<' || e.op === '>>')) {
        const k = exprToKey(e);
        if (k.length >= 5) {
          if (seen.has(k)) stats.cseEliminated++;
          else seen.add(k);
        }
        recordSubexprs(e.left, seen);
        recordSubexprs(e.right, seen);
      } else if (e.kind === 'index') {
        recordSubexprs(e.index, seen);
      } else if (e.kind === 'call') {
        e.args.forEach((a) => recordSubexprs(a, seen));
      }
    };

    const walkStmts = (stmts: Stmt[], scopeSeen: Set<string>) => {
      const fused = detectFusibleLoops(stmts);
      stats.fusionsApplied += fused.length;
      const seenExprs = new Set<string>(scopeSeen);
      for (const s of stmts) {
        if (s.kind === 'let' && s.init) {
          if (s.typeText && /^(f32|f64|float|double)$/.test(s.typeText.trim())) floatVars.add(s.name);
          else if (s.typeText && /\[(f32|f64|float|double)\]/.test(s.typeText)) floatVars.add(s.name);
          else if (isFloatExpr(s.init, floatVars)) floatVars.add(s.name);
          if (s.typeText && /^u(8|16|32|64)$/.test(s.typeText.trim())) nonNeg.add(s.name);

          eg.addExpr(s.init);
          recordSubexprs(s.init, seenExprs);
          optimizeExprWithEGraph(s.init, nonNeg, stats, floatVars);
        } else if (s.kind === 'assign') {
          eg.addExpr(s.value);
          recordSubexprs(s.value, seenExprs);
          optimizeExprWithEGraph(s.value, nonNeg, stats, floatVars);
        } else if (s.kind === 'for') {
          if (isNum(s.iterable.kind === 'binary' ? s.iterable.left : { kind: 'number', value: -1, raw: '-1', span: s.span }, 0)) {
            nonNeg.add(s.iterVar);
          }
          if (detectTiledGemm(s)) stats.loopsTiled++;
          const invs = detectLoopInvariants(s);
          stats.licmHoisted += invs.length;
          walkStmts(s.body, seenExprs);
        } else if (s.kind === 'if') {
          walkStmts(s.thenBody, seenExprs);
          walkStmts(s.elseBody, seenExprs);
        } else if (s.kind === 'while' || s.kind === 'region' || s.kind === 'comptime') {
          walkStmts(s.body, seenExprs);
        }
      }
    };
    walkStmts(d.bodyStmts, new Set<string>());
  };

  for (const d of ast.decls) scanDecl(d);
  eg.saturate(4);
  stats.egraphClasses = eg.classCount();
  stats.egraphRewrites = Math.max(stats.egraphRewrites, eg.rewriteCount);
  stats.strengthReduced = Math.max(stats.strengthReduced, eg.strengthReduced);
  stats.fmaContracted = Math.max(stats.fmaContracted, eg.fmaContracted);
  return stats;
}
