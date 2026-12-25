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

export interface Diagnostic {
  code: string;
  severity: Severity;
  span: Span;
  message: string;
  hint?: string;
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

    if (d.securityTrace && d.securityTrace.length > 0) {
      parts.push('  security trace:');
      for (const step of d.securityTrace) {
        parts.push(`    - ${step}`);
      }
    }

    if (d.hint) {
      parts.push(`  hint: ${d.hint}`);
    }

    if (d.autoFixPatch) {
      parts.push(`  fix: ${d.autoFixPatch.description} -> ${d.autoFixPatch.replacement}`);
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
