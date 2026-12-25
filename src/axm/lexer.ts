/**
 * AXM Lexer — Stage 1
 * Tokenizes AXM source including:
 * - Comments: `# line`, `## block ##`, `/// doc`
 * - Arbitrary bit-width types: `u1..u4096`, `i1..i4096`
 * - Domain literals: colors (`#121214`), UI units (`16px`, `1.5rem`, `100%`, `100dvh`, `2fr`),
 *   time/freq (`10ns`, `16ms`, `2s`, `100MHz`, `3.2GHz`), angles/data (`45deg`, `64KB`, `4GB`)
 * - Strings with interpolation flag, raw `r"..."`, multiline `"""..."""`, bytes `b"..."`, regex `re"..."`
 * - All core, systems, async, security, query, game, and RTL hardware keywords & operators
 */

import { Diagnostic, Span, makeSpan } from './diagnostics';

export type TokenKind =
  | 'IDENT'
  | 'BIT_TYPE'
  | 'KEYWORD'
  | 'NUMBER'
  | 'FLOAT'
  | 'UNIT_LIT'
  | 'COLOR_LIT'
  | 'STRING'
  | 'RAW_STRING'
  | 'BYTES'
  | 'REGEX'
  | 'DOC_COMMENT'
  | 'AT'
  | 'OP'
  | 'PUNCT'
  | 'EOF';

export interface Token {
  kind: TokenKind;
  lexeme: string;
  value?: string | number;
  unit?: string;
  bitWidth?: number;
  hasInterpolation?: boolean;
  span: Span;
}

export const AXM_KEYWORDS = new Set([
  'app', 'site', 'crud', 'vault', 'sync', 'fn', 'let', 'mut', 'const', 'type',
  'struct', 'enum', 'trait', 'impl', 'pub', 'import', 'extern', 'as', 'where',
  'if', 'else', 'match', 'for', 'in', 'out', 'inout', 'while', 'loop', 'break',
  'continue', 'return', 'defer', 'true', 'false', 'None', 'Some', 'Ok', 'Err',
  'async', 'await', 'spawn', 'join', 'race', 'timeout', 'chan', 'select', 'actor',
  'par_for', 'comptime', 'macro', 'require', 'ensure', 'invariant', 'prove',
  'view', 'style', 'theme', 'layout', 'anim', 'route', 'i18n', 'state', 'derived',
  'effect', 'server', 'api', 'query', 'game', 'component', 'system', 'chip',
  'circuit', 'module', 'clock', 'reset', 'wire', 'reg', 'comb', 'fsm', 'mem',
  'pipeline', 'catch', 'Secret', 'Tensor', 'grad',
]);

const DOMAIN_UNITS = [
  'GHz', 'MHz', 'kHz', 'Hz',
  'dvh', 'dvw', 'svh', 'rem', 'vw', 'vh', 'px', 'em', 'fr', 'ch',
  'ms', 'ns', 'us', 'ps',
  'deg', 'rad',
  'TB', 'GB', 'MB', 'KB',
  's', 'm', 'h', '%',
];

const MULTI_OPS = [
  '...', '..=', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>',
  '|>', '=>', '->', '::', '?.', '??', '+%', '-%', '*%', '+=', '-=', '*=', '/=', '..',
];

const SINGLE_OPS = new Set(['+', '-', '*', '/', '%', '=', '<', '>', '!', '&', '|', '^', '~', '?']);
const PUNCTS = new Set(['(', ')', '{', '}', '[', ']', ',', ';', ':', '.']);

export interface LexResult {
  tokens: Token[];
  diagnostics: Diagnostic[];
}

export function lexAxm(source: string, file = 'main.axm'): LexResult {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];

  let i = 0;
  let line = 1;
  let col = 1;
  const len = source.length;

  const peek = (offset = 0) => source[i + offset] ?? '';

  const advance = () => {
    const ch = source[i++] ?? '';
    if (ch === '\n') {
      line++;
      col = 1;
    } else {
      col++;
    }
    return ch;
  };

  while (i < len) {
    const ch = peek();

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }

    const startOffset = i;
    const startLine = line;
    const startCol = col;

    // Doc comment: ///
    if (ch === '/' && peek(1) === '/' && peek(2) === '/') {
      advance(); advance(); advance();
      let text = '';
      while (i < len && peek() !== '\n') text += advance();
      tokens.push({
        kind: 'DOC_COMMENT',
        lexeme: text.trim(),
        span: makeSpan(file, startLine, startCol, startOffset, i - startOffset, line, col),
      });
      continue;
    }

    // Block comment: ## ... ##
    if (ch === '#' && peek(1) === '#') {
      advance(); advance();
      let closed = false;
      while (i < len) {
        if (peek() === '#' && peek(1) === '#') {
          advance(); advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) {
        diagnostics.push({
          code: 'AXM-LEX-001',
          severity: 'error',
          span: makeSpan(file, startLine, startCol, startOffset, 2),
          message: 'Unterminated block comment (expected closing "##").',
        });
      }
      continue;
    }

    // Color literal: #RRGGBB or #RRGGBBAA or #RGB
    if (ch === '#' && isHexColorAt(source, i)) {
      let lexeme = advance(); // #
      while (i < len && isHexDigit(peek())) lexeme += advance();
      tokens.push({
        kind: 'COLOR_LIT',
        lexeme,
        value: lexeme,
        span: makeSpan(file, startLine, startCol, startOffset, lexeme.length, line, col),
      });
      continue;
    }

    // Color literal: oklch(...)
    if (source.startsWith('oklch(', i)) {
      let lexeme = '';
      while (i < len && peek() !== ')') lexeme += advance();
      if (peek() === ')') lexeme += advance();
      tokens.push({
        kind: 'COLOR_LIT',
        lexeme,
        value: lexeme,
        span: makeSpan(file, startLine, startCol, startOffset, lexeme.length, line, col),
      });
      continue;
    }

    // Line comment: # ...
    if (ch === '#') {
      while (i < len && peek() !== '\n') advance();
      continue;
    }

    // Decorator / attribute: @
    if (ch === '@') {
      advance();
      tokens.push({
        kind: 'AT',
        lexeme: '@',
        span: makeSpan(file, startLine, startCol, startOffset, 1, line, col),
      });
      continue;
    }

    // Prefixed strings: r"...", b"...", re"..."
    if (
      (ch === 'r' && peek(1) === '"') ||
      (ch === 'b' && peek(1) === '"') ||
      (ch === 'r' && peek(1) === 'e' && peek(2) === '"')
    ) {
      let prefix = advance();
      if (prefix === 'r' && peek() === 'e') prefix += advance();
      advance(); // opening quote
      let val = '';
      let closed = false;
      while (i < len) {
        const c = advance();
        if (c === '\\' && prefix !== 'r' && i < len) {
          val += c + advance();
          continue;
        }
        if (c === '"') {
          closed = true;
          break;
        }
        val += c;
      }
      if (!closed) {
        diagnostics.push({
          code: 'AXM-LEX-002',
          severity: 'error',
          span: makeSpan(file, startLine, startCol, startOffset, i - startOffset),
          message: `Unterminated ${prefix}"..." literal.`,
        });
      }
      const kind: TokenKind = prefix === 'r' ? 'RAW_STRING' : prefix === 'b' ? 'BYTES' : 'REGEX';
      tokens.push({
        kind,
        lexeme: source.slice(startOffset, i),
        value: val,
        span: makeSpan(file, startLine, startCol, startOffset, i - startOffset, line, col),
      });
      continue;
    }

    // Triple-quoted multiline string: """..."""
    if (ch === '"' && peek(1) === '"' && peek(2) === '"') {
      advance(); advance(); advance();
      let val = '';
      let closed = false;
      while (i < len) {
        if (peek() === '"' && peek(1) === '"' && peek(2) === '"') {
          advance(); advance(); advance();
          closed = true;
          break;
        }
        val += advance();
      }
      if (!closed) {
        diagnostics.push({
          code: 'AXM-LEX-003',
          severity: 'error',
          span: makeSpan(file, startLine, startCol, startOffset, 3),
          message: 'Unterminated multiline string literal (expected """).',
        });
      }
      tokens.push({
        kind: 'STRING',
        lexeme: source.slice(startOffset, i),
        value: val,
        hasInterpolation: val.includes('{') && val.includes('}'),
        span: makeSpan(file, startLine, startCol, startOffset, i - startOffset, line, col),
      });
      continue;
    }

    // Standard string: "..."
    if (ch === '"') {
      advance();
      let val = '';
      let closed = false;
      while (i < len) {
        const c = advance();
        if (c === '\\' && i < len) {
          const esc = advance();
          if (esc === 'n') val += '\n';
          else if (esc === 't') val += '\t';
          else if (esc === 'r') val += '\r';
          else val += esc;
          continue;
        }
        if (c === '"') {
          closed = true;
          break;
        }
        val += c;
      }
      if (!closed) {
        diagnostics.push({
          code: 'AXM-LEX-004',
          severity: 'error',
          span: makeSpan(file, startLine, startCol, startOffset, i - startOffset),
          message: 'Unterminated string literal.',
        });
      }
      tokens.push({
        kind: 'STRING',
        lexeme: source.slice(startOffset, i),
        value: val,
        hasInterpolation: /\{[^{}]+\}/.test(val),
        span: makeSpan(file, startLine, startCol, startOffset, i - startOffset, line, col),
      });
      continue;
    }

    // Numbers & Domain Unit Literals
    if (isDigit(ch)) {
      let raw = '';
      let isFloat = false;
      let numericValue = 0;

      if (ch === '0' && (peek(1) === 'x' || peek(1) === 'X')) {
        raw += advance() + advance();
        while (i < len && (isHexDigit(peek()) || peek() === '_')) raw += advance();
        numericValue = parseInt(raw.replace(/_/g, ''), 16);
      } else if (ch === '0' && (peek(1) === 'b' || peek(1) === 'B')) {
        raw += advance() + advance();
        while (i < len && (peek() === '0' || peek() === '1' || peek() === '_')) raw += advance();
        numericValue = parseInt(raw.slice(2).replace(/_/g, ''), 2);
      } else if (ch === '0' && (peek(1) === 'o' || peek(1) === 'O')) {
        raw += advance() + advance();
        while (i < len && ((peek() >= '0' && peek() <= '7') || peek() === '_')) raw += advance();
        numericValue = parseInt(raw.slice(2).replace(/_/g, ''), 8);
      } else {
        while (i < len && (isDigit(peek()) || peek() === '_')) raw += advance();
        if (peek() === '.' && isDigit(peek(1))) {
          isFloat = true;
          raw += advance();
          while (i < len && (isDigit(peek()) || peek() === '_')) raw += advance();
        }
        if (peek() === 'e' || peek() === 'E') {
          isFloat = true;
          raw += advance();
          if (peek() === '+' || peek() === '-') raw += advance();
          while (i < len && isDigit(peek())) raw += advance();
        }
        numericValue = Number(raw.replace(/_/g, ''));
      }

      // Check for unit suffix immediately following number
      let matchedUnit: string | undefined;
      for (const unit of DOMAIN_UNITS) {
        if (source.startsWith(unit, i)) {
          const nextAfter = source[i + unit.length] ?? '';
          if (unit === '%' || !isIdentChar(nextAfter)) {
            matchedUnit = unit;
            break;
          }
        }
      }

      if (matchedUnit) {
        for (let k = 0; k < matchedUnit.length; k++) advance();
        tokens.push({
          kind: 'UNIT_LIT',
          lexeme: raw + matchedUnit,
          value: numericValue,
          unit: matchedUnit,
          span: makeSpan(file, startLine, startCol, startOffset, i - startOffset, line, col),
        });
      } else {
        tokens.push({
          kind: isFloat ? 'FLOAT' : 'NUMBER',
          lexeme: raw,
          value: numericValue,
          span: makeSpan(file, startLine, startCol, startOffset, i - startOffset, line, col),
        });
      }
      continue;
    }

    // Identifiers, Keywords & arbitrary bit-width integer types (u1..u4096, i1..i4096)
    if (isIdentStart(ch)) {
      let ident = '';
      while (i < len && isIdentChar(peek())) ident += advance();

      const bitMatch = /^(u|i)(\d+)$/.exec(ident);
      if (bitMatch) {
        const width = Number(bitMatch[2]);
        if (width >= 1 && width <= 4096) {
          tokens.push({
            kind: 'BIT_TYPE',
            lexeme: ident,
            bitWidth: width,
            span: makeSpan(file, startLine, startCol, startOffset, ident.length, line, col),
          });
          continue;
        }
        diagnostics.push({
          code: 'AXM-LEX-005',
          severity: 'error',
          span: makeSpan(file, startLine, startCol, startOffset, ident.length),
          message: `Bit-width integer type '${ident}' exceeds supported range (1..=4096).`,
        });
      }

      tokens.push({
        kind: AXM_KEYWORDS.has(ident) ? 'KEYWORD' : 'IDENT',
        lexeme: ident,
        span: makeSpan(file, startLine, startCol, startOffset, ident.length, line, col),
      });
      continue;
    }

    // Multi-char operators
    let matchedOp: string | undefined;
    for (const op of MULTI_OPS) {
      if (source.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      for (let k = 0; k < matchedOp.length; k++) advance();
      tokens.push({
        kind: 'OP',
        lexeme: matchedOp,
        span: makeSpan(file, startLine, startCol, startOffset, matchedOp.length, line, col),
      });
      continue;
    }

    // Single-char operators
    if (SINGLE_OPS.has(ch)) {
      advance();
      tokens.push({
        kind: 'OP',
        lexeme: ch,
        span: makeSpan(file, startLine, startCol, startOffset, 1, line, col),
      });
      continue;
    }

    // Punctuation
    if (PUNCTS.has(ch)) {
      advance();
      tokens.push({
        kind: 'PUNCT',
        lexeme: ch,
        span: makeSpan(file, startLine, startCol, startOffset, 1, line, col),
      });
      continue;
    }

    // Unknown character
    advance();
    diagnostics.push({
      code: 'AXM-LEX-006',
      severity: 'error',
      span: makeSpan(file, startLine, startCol, startOffset, 1),
      message: `Unexpected character '${ch}'.`,
    });
  }

  tokens.push({
    kind: 'EOF',
    lexeme: '',
    span: makeSpan(file, line, col, i, 0),
  });

  return { tokens, diagnostics };
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isHexDigit(ch: string): boolean {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentChar(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isHexColorAt(source: string, index: number): boolean {
  let count = 0;
  while (index + 1 + count < source.length && isHexDigit(source[index + 1 + count])) {
    count++;
  }
  const after = source[index + 1 + count] ?? '';
  if (isIdentChar(after)) return false;
  return count === 3 || count === 4 || count === 6 || count === 8;
}
