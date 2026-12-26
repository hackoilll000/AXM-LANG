/**
 * AXM Diagnostics Engine — Stage 7
 * Provides exact source spans, human-readable formatted output,
 * security taint/capability traces, auto-fix patches, and JSON machine format.
 */

export type Severity = 'error' | 'warning' | 'info' | 'proof';

export interface Span {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  offset: number;
  length: number;
}

export interface AutoFixPatch {
  description: string;
  replacement: string;
  span: Span;
}

export type ProofStatus = 'proven' | 'unproven' | 'refuted';
export type ProofKind =
  | 'precondition'
  | 'postcondition'
  | 'loop_invariant'
  | 'div_nonzero'
  | 'array_bounds'
  | 'int_overflow';

export interface ProofObligation {
  goal_id: string;
  fn_name: string;
  kind: ProofKind;
  expr: string;
  span: Span;
  status: ProofStatus;
  interval?: [number, number];
  counterexample?: string;
  hint?: string;
}

export interface SuggestedFix {
  replace: string;
  with: string;
}

export interface Diagnostic {
  code: string;
  severity: Severity;
  span: Span;
  message: string;
  hint?: string;
  suggestedFix?: SuggestedFix;
  securityTrace?: string[];
  autoFixPatch?: AutoFixPatch;
}

export function makeSpan(
  file: string,
  line: number,
  column: number,
  offset = 0,
  length = 1,
  endLine = line,
  endColumn = column + Math.max(1, length)
): Span {
  return { file, line, column, endLine, endColumn, offset, length };
}

export function formatDiagnosticsHuman(diagnostics: Diagnostic[], source: string): string {
  if (diagnostics.length === 0) {
    return '0 errors, 0 warnings — verification passed.';
  }

  const lines = source.split('\n');
  const parts: string[] = [];

  for (const d of diagnostics) {
    const label = d.severity.toUpperCase();
    parts.push(`${label}[${d.code}]: ${d.message}`);
    parts.push(`  --> ${d.span.file}:${d.span.line}:${d.span.column}`);

    const srcLine = lines[d.span.line - 1];
    if (srcLine !== undefined) {
      const gutter = String(d.span.line).padStart(4, ' ');
      const blank = '    ';
      const colIdx = Math.max(0, d.span.column - 1);
      const caretLen = Math.max(1, Math.min(d.span.length, Math.max(1, srcLine.length - colIdx)));
      parts.push(`${blank} |`);
      parts.push(`${gutter} | ${srcLine}`);
      parts.push(`${blank} | ${' '.repeat(colIdx)}${'^'.repeat(caretLen)}`);
    }

    if (d.hint) {
      parts.push(`  Hint: ${d.hint}`);
    }

    if (d.suggestedFix) {
      parts.push(`  Suggested fix: replace \`${d.suggestedFix.replace}\` with \`${d.suggestedFix.with}\``);
    } else if (d.autoFixPatch) {
      parts.push(`  Fix: ${d.autoFixPatch.description} -> ${d.autoFixPatch.replacement}`);
    }

    if (d.securityTrace && d.securityTrace.length > 0) {
      parts.push('  Security trace:');
      for (const step of d.securityTrace) {
        parts.push(`    - ${step}`);
      }
    }

    parts.push('');
  }

  const errs = diagnostics.filter((d) => d.severity === 'error').length;
  const warns = diagnostics.filter((d) => d.severity === 'warning').length;
  parts.push(`Summary: ${errs} error(s), ${warns} warning(s), ${diagnostics.length} total diagnostic(s).`);
  return parts.join('\n');
}

export function formatDiagnosticsJson(diagnostics: Diagnostic[]): string {
  return JSON.stringify(
    diagnostics.map((d) => ({
      code: d.code,
      severity: d.severity,
      span: d.span,
      message: d.message,
      ...(d.hint ? { hint: d.hint } : {}),
      ...(d.suggestedFix ? { suggested_fix: d.suggestedFix } : {}),
      security_trace: d.securityTrace ?? [],
      ...(d.autoFixPatch
        ? {
            auto_fix_patch: {
              description: d.autoFixPatch.description,
              replacement: d.autoFixPatch.replacement,
              span: d.autoFixPatch.span,
            },
          }
        : {}),
    })),
    null,
    2
  );
}

export interface CheckJsonOutput {
  ok: boolean;
  file: string;
  diagnostics: Array<{
    file: string;
    code: string;
    severity: 'error' | 'warning';
    line: number;
    column: number;
    col: number;
    message: string;
    why: string;
    hint: string;
    suggested_fix?: SuggestedFix;
    suggested_patch?: string;
  }>;
}

const DEFAULT_HINT_BY_PREFIX: Array<[string, string]> = [
  ['AXM-PAR-301', 'Use an associative reduction (+, min, max), disjoint array index out[i], or keep the variable thread-local inside @parallel/@compute.'],
  ['AXM-PAR-', 'Check matching delimiters (`{ }`, `( )`, `[ ]`), keyword order, and statement syntax.'],
  ['AXM-TYPE-', 'Ensure every identifier is declared with `let` or passed as a typed function parameter.'],
  ['AXM-ARITH-', 'Ensure divisors are non-zero or add a `require divisor != 0` precondition before dividing.'],
  ['AXM-PROOF-', 'Satisfy the contract or bound in the implementation; never weaken `require`/`ensure`/`invariant`.'],
  ['AXM-SEC-204', 'Do not mutate or expose shared `Secret<T>` bindings inside `@parallel`, `@compute`, or GPU kernels.'],
  ['AXM-SEC-201', 'Sanitize `Secret<T>` values with `sha256(...)`, `encrypt(...)`, `redact(...)`, or `ct_eq(...)` before output.'],
  ['AXM-SEC-202', 'Replace `==` or `!=` on `Secret<T>` with constant-time `ct_eq(a, b)`.'],
  ['AXM-SEC-203', 'Use bound SQL parameters (`:param`) inside `query { ... }` instead of `+` or `{expr}`.'],
  ['AXM-CAP-', 'Grant the minimum required capability in `axm.toml` `[capabilities]` or remove the call.'],
  ['AXM-RES-', 'Verify the imported module path exists and does not form a circular import.'],
];

export function defaultHintForCode(code: string): string {
  for (const [prefix, hint] of DEFAULT_HINT_BY_PREFIX) {
    if (code.startsWith(prefix)) return hint;
  }
  return 'Inspect the highlighted source location and fix the reported issue.';
}

export function formatCheckJson(file: string, ok: boolean, diagnostics: Diagnostic[]): string {
  const payload: CheckJsonOutput = {
    ok,
    file,
    diagnostics: diagnostics
      .filter((d): d is Diagnostic & { severity: 'error' | 'warning' } => d.severity === 'error' || d.severity === 'warning')
      .map((d) => {
        const hint = d.hint ?? defaultHintForCode(d.code);
        const suggestedPatch = d.suggestedFix
          ? `replace \`${d.suggestedFix.replace}\` with \`${d.suggestedFix.with}\``
          : d.autoFixPatch?.replacement;
        return {
          file: d.span.file || file,
          code: d.code,
          severity: d.severity,
          line: d.span.line,
          column: d.span.column,
          col: d.span.column,
          message: d.message,
          why: d.message,
          hint,
          ...(d.suggestedFix ? { suggested_fix: d.suggestedFix } : {}),
          ...(suggestedPatch ? { suggested_patch: suggestedPatch } : {}),
        };
      }),
  };
  return JSON.stringify(payload, null, 2);
}
