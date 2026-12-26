/**
 * AXM Parser & Deterministic Blueprint Expander — Stage 2 (v3.1)
 * - Balanced-brace hardware block scanner for nested if/else & match inside comb/sync
 * - Multi-line Intent Blueprint parser (vault, ui.auto, sync.p2p, crud, auth)
 * - Structured Statement & Expression AST for fn/shader, view, and server/api bodies
 * - Real AXM-PAR-* diagnostics on malformed declarations and body syntax
 */

import { Diagnostic, Span, makeSpan } from './diagnostics';
import { Token, lexAxm } from './lexer';

export interface Attribute {
  name: string;
  args: string[];
  span: Span;
}

export interface PortDecl {
  dir: 'in' | 'out' | 'inout' | 'wire' | 'reg' | 'mem';
  name: string;
  typeText: string;
  bitWidth?: number;
  span: Span;
}

export interface HwBlock {
  kind: 'comb' | 'sync';
  clock?: string;
  edge?: 'posedge' | 'negedge';
  body: string;
  span: Span;
}

export interface VaultField {
  name: string;
  typeText: string;
  isSecret: boolean;
}

export interface AppBlueprintItem {
  kind: 'vault' | 'ui.auto' | 'sync.p2p' | 'crud' | 'auth' | 'other';
  name?: string;
  fields?: VaultField[];
  options: Record<string, string>;
  raw: string;
  span: Span;
}

export type Expr =
  | { kind: 'number'; value: number; raw: string; span: Span }
  | { kind: 'bool'; value: boolean; span: Span }
  | { kind: 'null'; span: Span }
  | { kind: 'string'; value: string; raw: string; interpolations: string[]; span: Span }
  | { kind: 'ident'; name: string; span: Span }
  | { kind: 'member'; object: Expr; property: string; span: Span }
  | { kind: 'index'; object: Expr; index: Expr; span: Span }
  | { kind: 'array'; elements: Expr[]; span: Span }
  | { kind: 'struct_lit'; typeName: string; fields: Array<{ name: string; value: Expr }>; span: Span }
  | { kind: 'closure'; params: Array<{ name: string; typeText?: string }>; body: Expr; span: Span }
  | { kind: 'match'; subject: Expr; arms: Array<{ pattern: Expr | null; value: Expr; span: Span }>; span: Span }
  | { kind: 'call'; callee: Expr; args: Expr[]; typeArgs?: string[]; span: Span }
  | { kind: 'try'; operand: Expr; span: Span }
  | { kind: 'unary'; op: string; operand: Expr; span: Span }
  | { kind: 'binary'; op: string; left: Expr; right: Expr; span: Span }
  | { kind: 'raw'; text: string; span: Span };

export type Stmt =
  | { kind: 'let'; name: string; mutable: boolean; typeText?: string; init?: Expr; span: Span }
  | { kind: 'assign'; target: string; op: string; value: Expr; span: Span }
  | { kind: 'if'; cond: Expr; thenBody: Stmt[]; elseBody: Stmt[]; span: Span }
  | { kind: 'while'; cond: Expr; body: Stmt[]; span: Span }
  | { kind: 'for'; iterVar: string; iterable: Expr; body: Stmt[]; isParallel: boolean; isCompute?: boolean; span: Span }
  | { kind: 'region'; body: Stmt[]; span: Span }
  | { kind: 'comptime'; body: Stmt[]; span: Span }
  | { kind: 'defer'; body: Stmt; span: Span }
  | { kind: 'break'; span: Span }
  | { kind: 'continue'; span: Span }
  | { kind: 'return'; value?: Expr; span: Span }
  | { kind: 'contract'; contractKind: 'require' | 'ensure' | 'invariant' | 'prove'; exprText: string; span: Span }
  | { kind: 'expr'; value: Expr; span: Span };

export interface ViewNode {
  kind: 'state' | 'heading' | 'text' | 'input' | 'button' | 'list' | 'layout' | 'gate' | 'raw';
  name?: string;
  value?: string;
  attrs: Record<string, string>;
  span: Span;
}

export interface ApiRouteNode {
  method: string;
  path: string;
  handler?: string;
  querySql?: string;
  span: Span;
}

export type DeclKind =
  | 'app'
  | 'site'
  | 'fn'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'impl'
  | 'type'
  | 'const'
  | 'import'
  | 'extern'
  | 'actor'
  | 'chan'
  | 'view'
  | 'style'
  | 'theme'
  | 'i18n'
  | 'route'
  | 'server'
  | 'api'
  | 'query'
  | 'game'
  | 'component'
  | 'system'
  | 'shader'
  | 'chip'
  | 'circuit'
  | 'contract';

export interface AstDecl {
  kind: DeclKind;
  name: string;
  isPub: boolean;
  isAsync?: boolean;
  isComptime?: boolean;
  attrs: Attribute[];
  signature: string;
  bodyText: string;
  bodyTokens: Token[];
  span: Span;
  // Specialized parsed fields
  blueprintItems?: AppBlueprintItem[];
  ports?: PortDecl[];
  combBlocks?: string[];
  syncBlocks?: string[];
  hwBlocks?: HwBlock[];
  clockFreq?: string;
  refinement?: string;
  shaderStage?: string;
  params?: Array<{ name: string; typeText: string }>;
  typeParams?: string[];
  returnType?: string;
  capabilities?: string[];
  contracts?: Array<{ kind: 'require' | 'ensure' | 'invariant' | 'prove'; expr: string; span: Span }>;
  externLang?: string;
  i18nLocales?: string[];
  routes?: Array<{ method: string; path: string }>;
  // v3.1 Structured Body AST
  bodyStmts?: Stmt[];
  viewNodes?: ViewNode[];
  apiRoutes?: ApiRouteNode[];
}

export interface AstModule {
  file: string;
  decls: AstDecl[];
  expandedCode: string;
  expandedCount: number;
}

export interface ParseResult {
  ast: AstModule;
  tokens: Token[];
  diagnostics: Diagnostic[];
}

export function parseAxm(source: string, file = 'main.axm'): ParseResult {
  const lex = lexAxm(source, file);
  const tokens = lex.tokens;
  const diagnostics: Diagnostic[] = [...lex.diagnostics];
  const decls: AstDecl[] = [];

  let pos = 0;

  const peek = (off = 0): Token => tokens[pos + off] ?? tokens[tokens.length - 1];
  const advance = (): Token => tokens[pos++] ?? tokens[tokens.length - 1];
  const isEof = () => peek().kind === 'EOF';

  const sliceSource = (startSpan: Span, endSpan: Span): string => {
    const endOffset = endSpan.offset + Math.max(0, endSpan.length);
    return source.slice(startSpan.offset, Math.max(startSpan.offset, endOffset));
  };

  const skipBalancedBlock = (): { bodyTokens: Token[]; endSpan: Span; bodyText: string; innerStartOffset: number } => {
    const openTok = peek();
    if (openTok.lexeme !== '{') {
      return { bodyTokens: [], endSpan: openTok.span, bodyText: '', innerStartOffset: openTok.span.offset };
    }
    const open = advance();
    const startIdx = pos;
    let depth = 1;
    let last = open;
    while (!isEof() && depth > 0) {
      const t = advance();
      last = t;
      if (t.lexeme === '{') depth++;
      else if (t.lexeme === '}') depth--;
    }
    if (depth > 0) {
      diagnostics.push({
        code: 'AXM-PAR-001',
        severity: 'error',
        span: open.span,
        message: 'Unclosed "{" block delimiter.',
        hint: 'Add a matching "}" to close this block.',
      });
    }
    const bodyTokens = tokens.slice(startIdx, Math.max(startIdx, pos - (depth === 0 ? 1 : 0)));
    const innerStart = open.span.offset + 1;
    const innerEnd = Math.max(innerStart, depth === 0 ? last.span.offset : last.span.offset + last.span.length);
    return {
      bodyTokens,
      endSpan: last.span,
      bodyText: source.slice(innerStart, innerEnd).trim(),
      innerStartOffset: innerStart,
    };
  };

  const parseAttributes = (): Attribute[] => {
    const attrs: Attribute[] = [];
    while (peek().kind === 'AT') {
      const atTok = advance();
      const nameTok = peek();
      if (nameTok.kind !== 'IDENT' && nameTok.kind !== 'KEYWORD') {
        diagnostics.push({
          code: 'AXM-PAR-002',
          severity: 'error',
          span: nameTok.span,
          message: 'Expected attribute name after "@".',
        });
        break;
      }
      advance();
      const args: string[] = [];
      if (peek().lexeme === '(') {
        const openParen = advance();
        let depth = 1;
        let current = '';
        while (!isEof() && depth > 0) {
          const t = advance();
          if (t.lexeme === '(') {
            depth++;
            current += t.lexeme;
          } else if (t.lexeme === ')') {
            depth--;
            if (depth === 0) {
              if (current.trim()) args.push(current.trim());
            } else {
              current += t.lexeme;
            }
          } else if (t.lexeme === ',' && depth === 1) {
            if (current.trim()) args.push(current.trim());
            current = '';
          } else {
            current += (current && needsSpace(t.lexeme) ? ' ' : '') + t.lexeme;
          }
        }
        if (depth > 0) {
          diagnostics.push({
            code: 'AXM-PAR-004',
            severity: 'error',
            span: openParen.span,
            message: `Unclosed "(" in attribute '@${nameTok.lexeme}'.`,
          });
        }
      }
      attrs.push({ name: nameTok.lexeme, args, span: atTok.span });
    }
    return attrs;
  };

  const parseHeaderUntilBraceOrNewline = (startSpan: Span): { sig: string; endSpan: Span } => {
    const startIdx = pos;
    let last = peek();
    while (!isEof() && peek().lexeme !== '{') {
      if (
        pos > startIdx &&
        peek().kind === 'KEYWORD' &&
        TOP_LEVEL_STARTERS.has(peek().lexeme) &&
        peek().span.line > last.span.line
      ) {
        break;
      }
      if (peek().kind === 'AT' && peek().span.line > last.span.line) break;
      if (peek().kind === 'DOC_COMMENT') break;
      last = advance();
      if (peek().lexeme === ';') {
        last = advance();
        break;
      }
      if (last.span.line > startSpan.line && peek().span.line > last.span.line && peek().lexeme !== '{') {
        break;
      }
    }
    return { sig: sliceSource(startSpan, last.span).trim(), endSpan: last.span };
  };

  while (!isEof()) {
    if (peek().kind === 'DOC_COMMENT' || peek().lexeme === ';') {
      advance();
      continue;
    }

    const attrs = parseAttributes();
    let isPub = false;
    if (peek().lexeme === 'pub') {
      isPub = true;
      advance();
    }
    let isAsync = false;
    if (peek().lexeme === 'async' && peek(1).lexeme === 'fn') {
      isAsync = true;
      advance();
    }
    let isComptime = false;
    if (peek().lexeme === 'comptime' && peek(1).lexeme === 'fn') {
      isComptime = true;
      advance();
    }

    const tok = peek();
    if (isEof()) break;

    const kw = tok.lexeme;
    if (kw === 'app' || kw === 'site') {
      advance();
      const nameTok = peek().kind === 'IDENT' || peek().kind === 'KEYWORD' ? advance() : tok;
      const inlineAttrs = parseAttributes();
      const allAttrs = [...attrs, ...inlineAttrs];
      let bodyText = '';
      let bodyTokens: Token[] = [];
      let endSpan = nameTok.span;
      if (peek().lexeme === '{') {
        const blk = skipBalancedBlock();
        bodyText = blk.bodyText;
        bodyTokens = blk.bodyTokens;
        endSpan = blk.endSpan;
      }
      const blueprintItems = parseBlueprintBody(bodyTokens, source, file, diagnostics);
      decls.push({
        kind: kw,
        name: nameTok.lexeme,
        isPub,
        attrs: allAttrs,
        signature: `${kw} ${nameTok.lexeme} ${allAttrs.map((a) => `@${a.name}`).join(' ')}`.trim(),
        bodyText,
        bodyTokens,
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
        blueprintItems,
      });
      continue;
    }

    if (kw === 'chip' || kw === 'circuit') {
      advance();
      const nameTok = peek().kind === 'IDENT' ? advance() : tok;
      const inlineAttrs = parseAttributes();
      const allAttrs = [...attrs, ...inlineAttrs];
      let bodyText = '';
      let bodyTokens: Token[] = [];
      let endSpan = nameTok.span;
      if (peek().lexeme === '{') {
        const blk = skipBalancedBlock();
        bodyText = blk.bodyText;
        bodyTokens = blk.bodyTokens;
        endSpan = blk.endSpan;
      }
      const hwParsed = parseHardwareBody(bodyTokens, source, file, diagnostics);
      const clockAttr = allAttrs.find((a) => a.name === 'hw');
      const clockMatch = clockAttr?.args.find((a) => /clock\s*:/.test(a));
      const clockFreq = clockMatch ? clockMatch.split(':')[1]?.trim() : '100MHz';

      decls.push({
        kind: kw,
        name: nameTok.lexeme,
        isPub,
        attrs: allAttrs,
        signature: `${kw} ${nameTok.lexeme} ${allAttrs.map((a) => `@${a.name}(${a.args.join(', ')})`).join(' ')}`.trim(),
        bodyText,
        bodyTokens,
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
        ports: hwParsed.ports,
        combBlocks: hwParsed.combBlocks,
        syncBlocks: hwParsed.syncBlocks,
        hwBlocks: hwParsed.hwBlocks,
        clockFreq,
      });
      continue;
    }

    if (kw === 'fn' || attrs.some((a) => a.name === 'shader' || a.name === 'kernel')) {
      const hasShader = attrs.find((a) => a.name === 'shader');
      const hasKernel = attrs.some((a) => a.name === 'kernel');
      if (kw === 'fn') advance();
      const nameTok = peek().kind === 'IDENT' || peek().kind === 'KEYWORD' ? advance() : tok;
      const typeParams: string[] = [];
      if (peek().lexeme === '<') {
        advance();
        while (!isEof() && peek().lexeme !== '>') {
          const tp = advance();
          if (tp.lexeme !== ',' && tp.lexeme !== '>') {
            typeParams.push(tp.lexeme);
          }
        }
        if (peek().lexeme === '>') advance();
      }
      const params: Array<{ name: string; typeText: string }> = [];
      if (peek().lexeme === '(') {
        const openP = advance();
        let depth = 1;
        let paramBuf = '';
        while (!isEof() && depth > 0) {
          const t = advance();
          if (t.lexeme === '(') { depth++; paramBuf += t.lexeme; }
          else if (t.lexeme === ')') {
            depth--;
            if (depth === 0) {
              if (paramBuf.trim()) pushParam(params, paramBuf);
            } else paramBuf += t.lexeme;
          } else if (t.lexeme === ',' && depth === 1) {
            if (paramBuf.trim()) pushParam(params, paramBuf);
            paramBuf = '';
          } else {
            paramBuf += (paramBuf ? ' ' : '') + t.lexeme;
          }
        }
        if (depth > 0) {
          diagnostics.push({
            code: 'AXM-PAR-004',
            severity: 'error',
            span: openP.span,
            message: `Unclosed parameter list "(" in function '${nameTok.lexeme}'.`,
          });
        }
      }
      let returnType = 'void';
      if (peek().lexeme === '->') {
        advance();
        const rtTokens: string[] = [];
        while (!isEof() && peek().lexeme !== '{' && peek().lexeme !== 'uses' && peek().lexeme !== 'require' && peek().lexeme !== 'ensure') {
          if (peek().kind === 'IDENT' && peek().lexeme === 'cap') break;
          rtTokens.push(advance().lexeme);
        }
        returnType = rtTokens.join(' ').trim().replace(/\s*<\s*/g, '<').replace(/\s*>\s*/g, '>') || 'void';
      }

      const capabilities: string[] = [];
      if (peek().lexeme === 'uses' || peek().lexeme === 'cap') {
        advance();
        let curCap = '';
        while (!isEof() && peek().lexeme !== '{' && peek().lexeme !== 'require' && peek().lexeme !== 'ensure') {
          const c = advance();
          if (c.lexeme === ',' || c.lexeme === '(' || c.lexeme === ')') {
            if (curCap) { capabilities.push(curCap); curCap = ''; }
          } else if (c.lexeme === '.') {
            curCap += '.';
          } else if (curCap.endsWith('.')) {
            curCap += c.lexeme;
          } else {
            if (curCap) capabilities.push(curCap);
            curCap = c.lexeme;
          }
        }
        if (curCap) capabilities.push(curCap);
      }

      const contracts: Array<{ kind: 'require' | 'ensure' | 'invariant' | 'prove'; expr: string; span: Span }> = [];
      while (peek().lexeme === 'require' || peek().lexeme === 'ensure' || peek().lexeme === 'invariant' || peek().lexeme === 'prove') {
        const cTok = advance();
        const cKind = cTok.lexeme as 'require' | 'ensure' | 'invariant' | 'prove';
        const parts: string[] = [];
        while (!isEof() && peek().lexeme !== '{' && peek().lexeme !== 'require' && peek().lexeme !== 'ensure' && peek().lexeme !== ';') {
          parts.push(advance().lexeme);
        }
        contracts.push({ kind: cKind, expr: parts.join(' '), span: cTok.span });
      }

      const inlineAttrs = parseAttributes();
      const allAttrs = [...attrs, ...inlineAttrs];

      let bodyText = '';
      let bodyTokens: Token[] = [];
      let endSpan = nameTok.span;
      if (peek().lexeme === '{') {
        const blk = skipBalancedBlock();
        bodyText = blk.bodyText;
        bodyTokens = blk.bodyTokens;
        endSpan = blk.endSpan;
      }

      // Structured Statement & Expression AST parsing
      const bodyStmts = parseStmtList(bodyTokens, source, file, diagnostics);
      collectContractsFromStmts(bodyStmts, contracts);

      decls.push({
        kind: hasShader || hasKernel ? 'shader' : 'fn',
        name: nameTok.lexeme,
        isPub,
        isAsync,
        isComptime: isComptime || undefined,
        attrs: allAttrs,
        signature: `${isComptime ? 'comptime ' : ''}${isAsync ? 'async ' : ''}fn ${nameTok.lexeme}(${params.map((p) => `${p.name}: ${p.typeText}`).join(', ')}) -> ${returnType}`,
        bodyText,
        bodyTokens,
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
        params,
        typeParams: typeParams.length > 0 ? typeParams : undefined,
        returnType,
        capabilities,
        contracts,
        shaderStage: hasShader?.args[0] ?? (hasKernel ? 'compute' : undefined),
        bodyStmts,
      });
      continue;
    }

    if (
      kw === 'struct' || kw === 'enum' || kw === 'trait' || kw === 'impl' || kw === 'view' ||
      kw === 'style' || kw === 'theme' || kw === 'i18n' || kw === 'server' ||
      kw === 'api' || kw === 'game' || kw === 'component' || kw === 'system' ||
      kw === 'query' || kw === 'route' || kw === 'actor'
    ) {
      advance();
      const nameTok = peek().kind === 'IDENT' || peek().kind === 'STRING' ? advance() : tok;
      const inlineAttrs = parseAttributes();
      const allAttrs = [...attrs, ...inlineAttrs];
      let headerExtra = '';
      while (!isEof() && peek().lexeme !== '{' && peek().lexeme !== ';' && peek().span.line === tok.span.line) {
        headerExtra += (headerExtra ? ' ' : '') + advance().lexeme;
      }
      let bodyText = '';
      let bodyTokens: Token[] = [];
      let endSpan = nameTok.span;
      if (peek().lexeme === '{') {
        const blk = skipBalancedBlock();
        bodyText = blk.bodyText;
        bodyTokens = blk.bodyTokens;
        endSpan = blk.endSpan;
      }

      const i18nLocales = kw === 'i18n'
        ? Array.from(bodyText.matchAll(/^\s*([a-z]{2}(?:-[A-Z]{2})?)\s*[:{]/gm)).map((m) => m[1])
        : undefined;

      const viewNodes = kw === 'view'
        ? parseViewBody(bodyTokens, source, file)
        : undefined;

      const apiRoutes = kw === 'server' || kw === 'api'
        ? parseServerBody(bodyTokens, source, file, diagnostics)
        : undefined;

      const routes = apiRoutes
        ? apiRoutes.map((r) => ({ method: r.method, path: r.path }))
        : undefined;

      decls.push({
        kind: kw as DeclKind,
        name: nameTok.lexeme.replace(/^"|"$/g, ''),
        isPub,
        attrs: allAttrs,
        signature: `${kw} ${nameTok.lexeme} ${headerExtra}`.trim(),
        bodyText,
        bodyTokens,
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
        i18nLocales,
        routes,
        viewNodes,
        apiRoutes,
      });
      continue;
    }

    if (kw === 'type') {
      advance();
      const nameTok = peek().kind === 'IDENT' ? advance() : tok;
      const { sig, endSpan } = parseHeaderUntilBraceOrNewline(tok.span);
      const whereMatch = /\bwhere\s+(.+)$/.exec(sig);
      decls.push({
        kind: 'type',
        name: nameTok.lexeme,
        isPub,
        attrs,
        signature: sig,
        bodyText: '',
        bodyTokens: [],
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
        refinement: whereMatch?.[1]?.trim(),
      });
      continue;
    }

    if (kw === 'const' || kw === 'import' || kw === 'chan') {
      advance();
      const nameTok = peek();
      const { sig, endSpan } = parseHeaderUntilBraceOrNewline(tok.span);
      decls.push({
        kind: kw,
        name: nameTok.lexeme,
        isPub,
        attrs,
        signature: sig,
        bodyText: '',
        bodyTokens: [],
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
      });
      continue;
    }

    if (kw === 'extern') {
      advance();
      const langTok = peek().kind === 'STRING' ? advance() : tok;
      let bodyText = '';
      let bodyTokens: Token[] = [];
      let endSpan = langTok.span;
      if (peek().lexeme === '{') {
        const blk = skipBalancedBlock();
        bodyText = blk.bodyText;
        bodyTokens = blk.bodyTokens;
        endSpan = blk.endSpan;
      }
      decls.push({
        kind: 'extern',
        name: langTok.lexeme.replace(/^"|"$/g, ''),
        externLang: langTok.lexeme.replace(/^"|"$/g, ''),
        isPub,
        attrs,
        signature: `extern ${langTok.lexeme}`,
        bodyText,
        bodyTokens,
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
      });
      continue;
    }

    if (kw === 'require' || kw === 'ensure' || kw === 'invariant' || kw === 'prove') {
      advance();
      const { sig, endSpan } = parseHeaderUntilBraceOrNewline(tok.span);
      decls.push({
        kind: 'contract',
        name: kw,
        isPub,
        attrs,
        signature: sig,
        bodyText: sig.replace(new RegExp(`^${kw}\\s+`), ''),
        bodyTokens: [],
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
      });
      continue;
    }

    diagnostics.push({
      code: 'AXM-PAR-003',
      severity: 'error',
      span: tok.span,
      message: `Unexpected top-level token '${tok.lexeme}'.`,
      hint: 'Expected declaration such as app, fn, struct, view, style, server, game, chip, type, const, or extern.',
    });
    advance();
  }

  const expanded = expandBlueprints(decls);

  return {
    ast: {
      file,
      decls,
      expandedCode: expanded.code,
      expandedCount: expanded.count,
    },
    tokens,
    diagnostics,
  };
}

const TOP_LEVEL_STARTERS = new Set([
  'app', 'site', 'fn', 'async', 'comptime', 'actor', 'chan', 'struct', 'enum', 'trait', 'type', 'const',
  'import', 'extern', 'view', 'style', 'theme', 'i18n', 'route',
  'server', 'api', 'query', 'game', 'component', 'system', 'chip', 'circuit', 'pub',
]);

function needsSpace(next: string): boolean {
  return next !== ')' && next !== ']' && next !== ',' && next !== ':' && next !== ';';
}

function pushParam(params: Array<{ name: string; typeText: string }>, raw: string) {
  const idx = raw.indexOf(':');
  if (idx >= 0) {
    params.push({
      name: raw.slice(0, idx).replace(/\s+/g, ''),
      typeText: raw.slice(idx + 1).trim().replace(/\s*<\s*/g, '<').replace(/\s*>\s*/g, '>'),
    });
  } else {
    params.push({ name: raw.trim(), typeText: 'auto' });
  }
}

function collectContractsFromStmts(
  stmts: Stmt[],
  out: Array<{ kind: 'require' | 'ensure' | 'invariant' | 'prove'; expr: string; span: Span }>
) {
  for (const s of stmts) {
    if (s.kind === 'contract') {
      out.push({ kind: s.contractKind, expr: s.exprText, span: s.span });
    } else if (s.kind === 'if') {
      collectContractsFromStmts(s.thenBody, out);
      collectContractsFromStmts(s.elseBody, out);
    } else if (s.kind === 'while' || s.kind === 'for' || s.kind === 'region' || s.kind === 'comptime') {
      collectContractsFromStmts(s.body, out);
    }
  }
}

/**
 * Real Token-Based Balanced-Block Statement & Expression Parser
 */
function parseStmtList(
  tokens: Token[],
  source: string,
  file: string,
  diagnostics: Diagnostic[]
): Stmt[] {
  const filtered = tokens.filter((t) => t.kind !== 'DOC_COMMENT' && t.kind !== 'EOF');
  let pos = 0;

  const peek = (off = 0): Token | undefined => filtered[pos + off];
  const advance = (): Token | undefined => filtered[pos++];

  const parseBraceSubTokens = (): { inner: Token[]; closeSpan?: Span } | null => {
    const open = peek();
    if (!open || open.lexeme !== '{') return null;
    advance();
    const start = pos;
    let depth = 1;
    let last: Token = open;
    while (pos < filtered.length && depth > 0) {
      const t = advance()!;
      last = t;
      if (t.lexeme === '{') depth++;
      else if (t.lexeme === '}') depth--;
    }
    if (depth > 0) {
      diagnostics.push({
        code: 'AXM-PAR-005',
        severity: 'error',
        span: open.span,
        message: 'Unclosed "{" inside statement block.',
      });
      return { inner: filtered.slice(start), closeSpan: last.span };
    }
    return { inner: filtered.slice(start, pos - 1), closeSpan: last.span };
  };

  const collectLineTokens = (stopBeforeBrace = false): Token[] => {
    const out: Token[] = [];
    let startLine = peek()?.span.line;
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    while (pos < filtered.length) {
      const t = peek()!;
      if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        if (t.lexeme === ';') {
          advance();
          break;
        }
        if (stopBeforeBrace && t.lexeme === '{') break;
        if (out.length > 0 && t.span.line > startLine!) {
          // Allow multiline continuation after trailing binary op, comma, arrow, or match/struct opener
          const prev = out[out.length - 1];
          if (prev.lexeme !== ',' && (prev.kind !== 'OP' || prev.lexeme === '?') && prev.lexeme !== '=>') break;
        }
      }
      if (t.lexeme === '(') parenDepth++;
      else if (t.lexeme === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (t.lexeme === '[') bracketDepth++;
      else if (t.lexeme === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      else if (!stopBeforeBrace && t.lexeme === '{') braceDepth++;
      else if (!stopBeforeBrace && t.lexeme === '}') braceDepth = Math.max(0, braceDepth - 1);

      startLine = t.span.line;
      out.push(advance()!);
    }
    return out;
  };

  const stmts: Stmt[] = [];

  while (pos < filtered.length) {
    const tok = peek()!;
    if (tok.lexeme === ';') {
      advance();
      continue;
    }

    // Handle `let` / `let mut`
    if (tok.lexeme === 'let') {
      const startTok = advance()!;
      let mutable = false;
      if (peek()?.lexeme === 'mut') {
        mutable = true;
        advance();
      }
      const nameTok = peek();
      if (!nameTok || (nameTok.kind !== 'IDENT' && nameTok.kind !== 'KEYWORD')) {
        diagnostics.push({
          code: 'AXM-PAR-006',
          severity: 'error',
          span: startTok.span,
          message: 'Expected binding identifier after "let".',
        });
        collectLineTokens();
        continue;
      }
      advance();
      let typeText: string | undefined;
      if (peek()?.lexeme === ':') {
        advance();
        const typeToks: string[] = [];
        let bracketDepth = 0;
        let angleDepth = 0;
        while (pos < filtered.length && peek()!.span.line === nameTok.span.line) {
          const lx = peek()!.lexeme;
          if (bracketDepth === 0 && angleDepth === 0 && (lx === '=' || lx === ';')) break;
          if (lx === '[') bracketDepth++;
          else if (lx === ']') bracketDepth = Math.max(0, bracketDepth - 1);
          else if (lx === '<') angleDepth++;
          else if (lx === '>') angleDepth = Math.max(0, angleDepth - 1);
          typeToks.push(advance()!.lexeme);
        }
        typeText = typeToks.join('').trim() || undefined;
      }
      let init: Expr | undefined;
      if (peek()?.lexeme === '=') {
        advance();
        const exprToks = collectLineTokens();
        if (exprToks.length === 0) {
          diagnostics.push({
            code: 'AXM-PAR-007',
            severity: 'error',
            span: startTok.span,
            message: `Expected initializer expression after '=' in binding '${nameTok.lexeme}'.`,
          });
        } else {
          init = parseExprFromTokens(exprToks, source, file, diagnostics);
        }
      } else {
        diagnostics.push({
          code: 'AXM-PAR-008',
          severity: 'error',
          span: nameTok.span,
          message: `Expected '=' initializer for 'let ${nameTok.lexeme}'.`,
        });
        collectLineTokens();
      }
      stmts.push({ kind: 'let', name: nameTok.lexeme, mutable, typeText, init, span: startTok.span });
      continue;
    }

    // Handle `return`
    if (tok.lexeme === 'return') {
      const startTok = advance()!;
      const next = peek();
      let value: Expr | undefined;
      if (next && next.lexeme !== ';' && next.lexeme !== '}' && next.span.line === startTok.span.line) {
        const exprToks = collectLineTokens();
        if (exprToks.length > 0) value = parseExprFromTokens(exprToks, source, file, diagnostics);
      }
      stmts.push({ kind: 'return', value, span: startTok.span });
      continue;
    }

    // Handle `break` and `continue`
    if (tok.lexeme === 'break') {
      const startTok = advance()!;
      if (peek()?.lexeme === ';') advance();
      stmts.push({ kind: 'break', span: startTok.span });
      continue;
    }
    if (tok.lexeme === 'continue') {
      const startTok = advance()!;
      if (peek()?.lexeme === ';') advance();
      stmts.push({ kind: 'continue', span: startTok.span });
      continue;
    }

    // Handle `defer stmt` / `defer { ... }`
    if (tok.lexeme === 'defer') {
      const startTok = advance()!;
      if (peek()?.lexeme === '{') {
        const blk = parseBraceSubTokens();
        const inner = blk ? parseStmtList(blk.inner, source, file, diagnostics) : [];
        for (const s of inner) {
          stmts.push({ kind: 'defer', body: s, span: startTok.span });
        }
      } else {
        const exprToks = collectLineTokens();
        const value = exprToks.length > 0
          ? parseExprFromTokens(exprToks, source, file, diagnostics)
          : { kind: 'raw' as const, text: '', span: startTok.span };
        stmts.push({ kind: 'defer', body: { kind: 'expr', value, span: startTok.span }, span: startTok.span });
      }
      continue;
    }

    // Handle inline contracts
    if (tok.lexeme === 'require' || tok.lexeme === 'ensure' || tok.lexeme === 'invariant' || tok.lexeme === 'prove') {
      const cTok = advance()!;
      const exprToks = collectLineTokens();
      const exprText = exprToks.length > 0
        ? source.slice(exprToks[0].span.offset, exprToks[exprToks.length - 1].span.offset + exprToks[exprToks.length - 1].span.length).trim()
        : '';
      stmts.push({
        kind: 'contract',
        contractKind: cTok.lexeme as 'require' | 'ensure' | 'invariant' | 'prove',
        exprText,
        span: cTok.span,
      });
      continue;
    }

    // Handle `if cond { ... } else { ... }`
    if (tok.lexeme === 'if') {
      const startTok = advance()!;
      const condToks = collectLineTokens(true);
      const cond: Expr = condToks.length > 0
        ? parseExprFromTokens(condToks, source, file, diagnostics)
        : { kind: 'bool', value: true, span: startTok.span };
      if (condToks.length === 0) {
        diagnostics.push({
          code: 'AXM-PAR-009',
          severity: 'error',
          span: startTok.span,
          message: 'Expected condition expression after "if".',
        });
      }
      const thenBlk = parseBraceSubTokens();
      const thenBody = thenBlk ? parseStmtList(thenBlk.inner, source, file, diagnostics) : [];
      let elseBody: Stmt[] = [];
      if (peek()?.lexeme === 'else') {
        advance();
        if (peek()?.lexeme === 'if') {
          const nestedIfTok = peek()!;
          const nested = parseStmtList(filtered.slice(pos), source, file, []);
          if (nested.length > 0 && nested[0].kind === 'if') {
            elseBody = [nested[0]];
            // Consume matching tokens for the else-if chain
            while (pos < filtered.length && peek()!.span.offset <= nestedIfTok.span.offset) advance();
            while (pos < filtered.length && peek()!.lexeme !== '{') advance();
            if (peek()?.lexeme === '{') parseBraceSubTokens();
            while (peek()?.lexeme === 'else') {
              advance();
              if (peek()?.lexeme === 'if') {
                while (pos < filtered.length && peek()!.lexeme !== '{') advance();
              }
              if (peek()?.lexeme === '{') parseBraceSubTokens();
            }
          }
        } else {
          const elseBlk = parseBraceSubTokens();
          elseBody = elseBlk ? parseStmtList(elseBlk.inner, source, file, diagnostics) : [];
        }
      }
      stmts.push({ kind: 'if', cond, thenBody, elseBody, span: startTok.span });
      continue;
    }

    // Handle `while cond { ... }`
    if (tok.lexeme === 'while') {
      const startTok = advance()!;
      const condToks = collectLineTokens(true);
      const cond: Expr = condToks.length > 0
        ? parseExprFromTokens(condToks, source, file, diagnostics)
        : { kind: 'bool', value: true, span: startTok.span };
      const blk = parseBraceSubTokens();
      const body = blk ? parseStmtList(blk.inner, source, file, diagnostics) : [];
      stmts.push({ kind: 'while', cond, body, span: startTok.span });
      continue;
    }

    // Handle `region { ... }` lexical arena scope
    if (tok.lexeme === 'region' && peek(1)?.lexeme === '{') {
      const startTok = advance()!;
      const blk = parseBraceSubTokens();
      const body = blk ? parseStmtList(blk.inner, source, file, diagnostics) : [];
      stmts.push({ kind: 'region', body, span: startTok.span });
      continue;
    }

    // Handle `comptime { ... }` compile-time execution block
    if (tok.lexeme === 'comptime' && peek(1)?.lexeme === '{') {
      const startTok = advance()!;
      const blk = parseBraceSubTokens();
      const body = blk ? parseStmtList(blk.inner, source, file, diagnostics) : [];
      stmts.push({ kind: 'comptime', body, span: startTok.span });
      continue;
    }

    // Handle `@parallel for` / `@compute for` / `for` / `par_for`
    let attrParallel = false;
    let attrCompute = false;
    if (tok.lexeme === '@' && (peek(1)?.lexeme === 'parallel' || peek(1)?.lexeme === 'compute') && peek(2)?.lexeme === 'for') {
      advance(); // @
      const attrTok = advance()!;
      attrParallel = true;
      attrCompute = attrTok.lexeme === 'compute';
    }
    const loopTok = peek();
    if (loopTok && (loopTok.lexeme === 'for' || loopTok.lexeme === 'par_for')) {
      const startTok = advance()!;
      const isParallel = attrParallel || startTok.lexeme === 'par_for';
      const iterTok = peek();
      const iterVar = iterTok ? advance()!.lexeme : '_';
      if (peek()?.lexeme === 'in') advance();
      const iterExprToks = collectLineTokens(true);
      const iterable: Expr = iterExprToks.length > 0
        ? parseExprFromTokens(iterExprToks, source, file, diagnostics)
        : { kind: 'raw', text: '', span: startTok.span };
      const blk = parseBraceSubTokens();
      const body = blk ? parseStmtList(blk.inner, source, file, diagnostics) : [];
      stmts.push({ kind: 'for', iterVar, iterable, body, isParallel, isCompute: attrCompute || undefined, span: startTok.span });
      continue;
    }

    // Handle assignment (`x = expr`, `x += expr`, `a.b = expr`) or standalone expression
    const lineToks = collectLineTokens();
    if (lineToks.length === 0) {
      advance();
      continue;
    }
    const assignIdx = findTopLevelAssign(lineToks);
    if (assignIdx > 0) {
      const targetToks = lineToks.slice(0, assignIdx);
      const opTok = lineToks[assignIdx];
      const rhsToks = lineToks.slice(assignIdx + 1);
      const target = targetToks.map((t) => t.lexeme).join('');
      const value = rhsToks.length > 0
        ? parseExprFromTokens(rhsToks, source, file, diagnostics)
        : { kind: 'raw' as const, text: '', span: opTok.span };
      stmts.push({ kind: 'assign', target, op: opTok.lexeme, value, span: targetToks[0].span });
    } else {
      const value = parseExprFromTokens(lineToks, source, file, diagnostics);
      stmts.push({ kind: 'expr', value, span: lineToks[0].span });
    }
  }

  return stmts;
}

function findTopLevelAssign(toks: Token[]): number {
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const l = toks[i].lexeme;
    if (l === '(' || l === '[' || l === '{') depth++;
    else if (l === ')' || l === ']' || l === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (l === '=' || l === '+=' || l === '-=' || l === '*=' || l === '/=')) {
      return i;
    }
  }
  return -1;
}

/**
 * Pratt Expression Parser supporting precedence, member access, calls, unary, and interpolated strings.
 */
function parseExprFromTokens(
  tokens: Token[],
  source: string,
  file: string,
  diagnostics: Diagnostic[]
): Expr {
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const advance = (): Token | undefined => tokens[pos++];

  const prec = (op: string): number => {
    switch (op) {
      case '|>': return 1;
      case '..': case '..=': return 1;
      case '||': case '??': return 2;
      case '&&': return 3;
      case '|': return 4;
      case '^': return 5;
      case '&': return 6;
      case '==': case '!=': return 7;
      case '<': case '<=': case '>': case '>=': return 8;
      case '<<': case '>>': return 9;
      case '+': case '-': case '+%': case '-%': return 10;
      case '*': case '/': case '%': case '*%': return 11;
      default: return 0;
    }
  };

  const parsePrimary = (): Expr => {
    const tok = peek();
    if (!tok) {
      return { kind: 'raw', text: '', span: makeSpan(file, 1, 1, 0, 0) };
    }
    if (tok.lexeme === '(') {
      const open = advance()!;
      const inner = parseBinary(0);
      if (peek()?.lexeme === ')') {
        advance();
      } else {
        diagnostics.push({
          code: 'AXM-PAR-004',
          severity: 'error',
          span: open.span,
          message: 'Unclosed "(" in expression.',
        });
      }
      return inner;
    }
    if (tok.lexeme === '-' || tok.lexeme === '!' || tok.lexeme === '~' || tok.lexeme === '&' || tok.lexeme === 'await') {
      advance();
      const operand = parsePostfix();
      return { kind: 'unary', op: tok.lexeme, operand, span: tok.span };
    }
    if (tok.kind === 'NUMBER' || tok.kind === 'FLOAT') {
      advance();
      return { kind: 'number', value: Number(tok.value ?? tok.lexeme), raw: tok.lexeme, span: tok.span };
    }
    if (tok.lexeme === 'true' || tok.lexeme === 'false') {
      advance();
      return { kind: 'bool', value: tok.lexeme === 'true', span: tok.span };
    }
    if (tok.lexeme === 'None' || tok.lexeme === 'none') {
      advance();
      return { kind: 'null', span: tok.span };
    }
    if (tok.kind === 'STRING' || tok.kind === 'RAW_STRING') {
      advance();
      const val = String(tok.value ?? '');
      const interpolations = tok.kind === 'STRING'
        ? Array.from(val.matchAll(/\{([^{}]+)\}/g)).map((m) => m[1].trim())
        : [];
      return { kind: 'string', value: val, raw: tok.lexeme, interpolations, span: tok.span };
    }
    // Array literal: [a, b, c]
    if (tok.lexeme === '[') {
      const open = advance()!;
      const elements: Expr[] = [];
      while (pos < tokens.length && peek()!.lexeme !== ']') {
        const elemStart = pos;
        let depth = 0;
        while (pos < tokens.length) {
          const c = peek()!;
          if (depth === 0 && (c.lexeme === ',' || c.lexeme === ']')) break;
          if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
          else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
          advance();
        }
        const slice = tokens.slice(elemStart, pos);
        if (slice.length > 0) {
          elements.push(parseExprFromTokens(slice, source, file, diagnostics));
        }
        if (peek()?.lexeme === ',') advance();
      }
      if (peek()?.lexeme === ']') advance();
      return { kind: 'array', elements, span: open.span };
    }
    // Closure: || expr or |x, y: i64| expr
    if (tok.lexeme === '||' || tok.lexeme === '|') {
      const startTok = advance()!;
      const params: Array<{ name: string; typeText?: string }> = [];
      if (startTok.lexeme === '|') {
        while (pos < tokens.length && peek()!.lexeme !== '|') {
          const pNameTok = advance()!;
          if (pNameTok.lexeme === ',') continue;
          let typeText: string | undefined;
          if (peek()?.lexeme === ':') {
            advance();
            const typeParts: string[] = [];
            while (pos < tokens.length && peek()!.lexeme !== ',' && peek()!.lexeme !== '|') {
              typeParts.push(advance()!.lexeme);
            }
            typeText = typeParts.join('');
          }
          params.push({ name: pNameTok.lexeme, typeText });
          if (peek()?.lexeme === ',') advance();
        }
        if (peek()?.lexeme === '|') advance();
      }
      const bodyStart = pos;
      let depth = 0;
      while (pos < tokens.length) {
        const c = peek()!;
        if (depth === 0 && (c.lexeme === ',' || c.lexeme === ')' || c.lexeme === ']')) break;
        if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
        else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
        advance();
      }
      const bodySlice = tokens.slice(bodyStart, pos);
      const body = bodySlice.length > 0
        ? parseExprFromTokens(bodySlice, source, file, diagnostics)
        : { kind: 'raw' as const, text: '', span: startTok.span };
      return { kind: 'closure', params, body, span: startTok.span };
    }
    // Match expression: match expr { pat => val, _ => default }
    if (tok.lexeme === 'match') {
      const startTok = advance()!;
      const subjStart = pos;
      while (pos < tokens.length && peek()!.lexeme !== '{') advance();
      const subjSlice = tokens.slice(subjStart, pos);
      const subject = subjSlice.length > 0
        ? parseExprFromTokens(subjSlice, source, file, diagnostics)
        : { kind: 'raw' as const, text: '', span: startTok.span };
      const arms: Array<{ pattern: Expr | null; value: Expr; span: Span }> = [];
      if (peek()?.lexeme === '{') {
        advance();
        while (pos < tokens.length && peek()!.lexeme !== '}') {
          if (peek()!.lexeme === ',') { advance(); continue; }
          const armSpan = peek()!.span;
          const patStart = pos;
          let depth = 0;
          while (pos < tokens.length) {
            const c = peek()!;
            if (depth === 0 && (c.lexeme === '=>' || c.lexeme === '}')) break;
            if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
            else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
            advance();
          }
          const patSlice = tokens.slice(patStart, pos);
          if (peek()?.lexeme === '=>') advance();
          const valStart = pos;
          depth = 0;
          while (pos < tokens.length) {
            const c = peek()!;
            if (depth === 0 && (c.lexeme === ',' || c.lexeme === '}')) break;
            if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
            else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
            advance();
          }
          const valSlice = tokens.slice(valStart, pos);
          if (patSlice.length > 0 && valSlice.length > 0) {
            const isWildcard = patSlice.length === 1 && patSlice[0].lexeme === '_';
            const pattern = isWildcard ? null : parseExprFromTokens(patSlice, source, file, diagnostics);
            const value = parseExprFromTokens(valSlice, source, file, diagnostics);
            arms.push({ pattern, value, span: armSpan });
          }
          if (peek()?.lexeme === ',') advance();
        }
        if (peek()?.lexeme === '}') advance();
      }
      return { kind: 'match', subject, arms, span: startTok.span };
    }
    if (tok.kind === 'IDENT' || tok.kind === 'KEYWORD' || tok.kind === 'COLOR_LIT' || tok.kind === 'UNIT_LIT') {
      advance();
      // Struct literal: UpperCaseName { field: expr, ... }
      if (tok.kind === 'IDENT' && /^[A-Z]/.test(tok.lexeme) && peek()?.lexeme === '{') {
        advance(); // {
        const fields: Array<{ name: string; value: Expr }> = [];
        while (pos < tokens.length && peek()!.lexeme !== '}') {
          if (peek()!.lexeme === ',') { advance(); continue; }
          const fNameTok = advance()!;
          let value: Expr = { kind: 'ident', name: fNameTok.lexeme, span: fNameTok.span };
          if (peek()?.lexeme === ':') {
            advance();
            const vStart = pos;
            let depth = 0;
            while (pos < tokens.length) {
              const c = peek()!;
              if (depth === 0 && (c.lexeme === ',' || c.lexeme === '}')) break;
              if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
              else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
              advance();
            }
            const vSlice = tokens.slice(vStart, pos);
            if (vSlice.length > 0) value = parseExprFromTokens(vSlice, source, file, diagnostics);
          }
          fields.push({ name: fNameTok.lexeme, value });
          if (peek()?.lexeme === ',') advance();
        }
        if (peek()?.lexeme === '}') advance();
        return { kind: 'struct_lit', typeName: tok.lexeme, fields, span: tok.span };
      }
      return { kind: 'ident', name: tok.lexeme, span: tok.span };
    }
    advance();
    return { kind: 'raw', text: tok.lexeme, span: tok.span };
  };

  const parsePostfix = (): Expr => {
    let expr = parsePrimary();
    while (pos < tokens.length) {
      const tok = peek()!;
      if (tok.lexeme === '.' || tok.lexeme === '?.') {
        advance();
        const prop = advance();
        if (prop) {
          expr = { kind: 'member', object: expr, property: prop.lexeme, span: expr.span };
        }
        continue;
      }
      // Postfix error-propagation operator: `expr?` (v7.0 SINGULARITY zero-overhead Result propagation)
      if (tok.lexeme === '?') {
        advance();
        expr = { kind: 'try', operand: expr, span: expr.span };
        continue;
      }
      if (tok.lexeme === '[') {
        advance();
        const idxStart = pos;
        let depth = 0;
        while (pos < tokens.length) {
          const c = peek()!;
          if (depth === 0 && c.lexeme === ']') break;
          if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
          else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
          advance();
        }
        const idxSlice = tokens.slice(idxStart, pos);
        if (peek()?.lexeme === ']') advance();
        const index = idxSlice.length > 0
          ? parseExprFromTokens(idxSlice, source, file, diagnostics)
          : { kind: 'number' as const, value: 0, raw: '0', span: tok.span };
        expr = { kind: 'index', object: expr, index, span: expr.span };
        continue;
      }
      // Generic type-argument call: `soa_alloc<Body>(n)` / `foo<i64>(x)`
      if (tok.lexeme === '<' && expr.kind === 'ident') {
        let look = pos + 1;
        const typeArgs: string[] = [];
        let ok = true;
        let cur = '';
        while (look < tokens.length && tokens[look].lexeme !== '>') {
          const lt = tokens[look];
          if (lt.lexeme === ',') {
            if (cur) typeArgs.push(cur);
            cur = '';
          } else if (lt.kind === 'IDENT' || lt.kind === 'BIT_TYPE' || lt.kind === 'KEYWORD') {
            cur += lt.lexeme;
          } else {
            ok = false;
            break;
          }
          look++;
        }
        if (ok && look < tokens.length && tokens[look].lexeme === '>' && tokens[look + 1]?.lexeme === '(') {
          if (cur) typeArgs.push(cur);
          if (typeArgs.length > 0) {
            pos = look + 1; // position at '('
            const open = advance()!;
            const args: Expr[] = [];
            while (pos < tokens.length && peek()!.lexeme !== ')') {
              const argStart = pos;
              let depth = 0;
              while (pos < tokens.length) {
                const c = peek()!;
                if (depth === 0 && (c.lexeme === ',' || c.lexeme === ')')) break;
                if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
                else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
                advance();
              }
              const argSlice = tokens.slice(argStart, pos);
              if (argSlice.length > 0) {
                args.push(parseExprFromTokens(argSlice, source, file, diagnostics));
              }
              if (peek()?.lexeme === ',') advance();
            }
            if (peek()?.lexeme === ')') {
              advance();
            } else {
              diagnostics.push({
                code: 'AXM-PAR-004',
                severity: 'error',
                span: open.span,
                message: 'Unclosed "(" in generic function call arguments.',
              });
            }
            expr = { kind: 'call', callee: expr, args, typeArgs, span: expr.span };
            continue;
          }
        }
      }
      if (tok.lexeme === '(') {
        const open = advance()!;
        const args: Expr[] = [];
        while (pos < tokens.length && peek()!.lexeme !== ')') {
          const argStart = pos;
          let depth = 0;
          while (pos < tokens.length) {
            const c = peek()!;
            if (depth === 0 && (c.lexeme === ',' || c.lexeme === ')')) break;
            if (c.lexeme === '(' || c.lexeme === '[' || c.lexeme === '{') depth++;
            else if (c.lexeme === ')' || c.lexeme === ']' || c.lexeme === '}') depth = Math.max(0, depth - 1);
            advance();
          }
          const argSlice = tokens.slice(argStart, pos);
          if (argSlice.length > 0) {
            args.push(parseExprFromTokens(argSlice, source, file, diagnostics));
          }
          if (peek()?.lexeme === ',') advance();
        }
        if (peek()?.lexeme === ')') {
          advance();
        } else {
          diagnostics.push({
            code: 'AXM-PAR-004',
            severity: 'error',
            span: open.span,
            message: 'Unclosed "(" in function call arguments.',
          });
        }
        expr = { kind: 'call', callee: expr, args, span: expr.span };
        continue;
      }
      break;
    }
    return expr;
  };

  const parseBinary = (minPrec: number): Expr => {
    let left = parsePostfix();
    while (pos < tokens.length) {
      const opTok = peek()!;
      const p = prec(opTok.lexeme);
      if (p === 0 || p < minPrec) break;
      advance();
      const right = parseBinary(p + 1);
      left = { kind: 'binary', op: opTok.lexeme, left, right, span: left.span };
    }
    return left;
  };

  return parseBinary(0);
}

/**
 * Multi-line Intent Blueprint Parser (vault, ui.auto, sync.p2p, crud, auth)
 */
function parseBlueprintBody(
  bodyTokens: Token[],
  source: string,
  file: string,
  diagnostics: Diagnostic[]
): AppBlueprintItem[] {
  const toks = bodyTokens.filter((t) => t.kind !== 'DOC_COMMENT' && t.kind !== 'EOF');
  const items: AppBlueprintItem[] = [];
  let pos = 0;

  const peek = (off = 0): Token | undefined => toks[pos + off];
  const advance = (): Token | undefined => toks[pos++];

  const readBalanced = (openChar: string, closeChar: string): Token[] => {
    const open = advance();
    if (!open || open.lexeme !== openChar) return [];
    const start = pos;
    let depth = 1;
    while (pos < toks.length && depth > 0) {
      const t = advance()!;
      if (t.lexeme === openChar) depth++;
      else if (t.lexeme === closeChar) depth--;
    }
    if (depth > 0) {
      diagnostics.push({
        code: 'AXM-PAR-011',
        severity: 'error',
        span: open.span,
        message: `Unclosed "${openChar}" inside blueprint declaration.`,
      });
      return toks.slice(start);
    }
    return toks.slice(start, pos - 1);
  };

  const sliceToks = (list: Token[]): string => {
    if (list.length === 0) return '';
    return source.slice(list[0].span.offset, list[list.length - 1].span.offset + list[list.length - 1].span.length).trim();
  };

  const parseOptions = (argToks: Token[]): { target?: string; options: Record<string, string> } => {
    const segments: Token[][] = [];
    let cur: Token[] = [];
    let depth = 0;
    for (const t of argToks) {
      if (t.lexeme === '(' || t.lexeme === '{' || t.lexeme === '[') depth++;
      else if (t.lexeme === ')' || t.lexeme === '}' || t.lexeme === ']') depth = Math.max(0, depth - 1);
      if (t.lexeme === ',' && depth === 0) {
        if (cur.length > 0) segments.push(cur);
        cur = [];
      } else {
        cur.push(t);
      }
    }
    if (cur.length > 0) segments.push(cur);

    let target: string | undefined;
    const options: Record<string, string> = {};
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const colonIdx = seg.findIndex((t) => t.lexeme === ':');
      if (colonIdx > 0) {
        const key = seg.slice(0, colonIdx).map((t) => t.lexeme).join('').trim();
        const val = sliceToks(seg.slice(colonIdx + 1));
        options[key] = val;
      } else if (i === 0 && seg.length === 1) {
        target = seg[0].lexeme;
      } else {
        const rawSeg = sliceToks(seg);
        if (rawSeg) options[rawSeg] = 'true';
      }
    }
    return { target, options };
  };

  while (pos < toks.length) {
    const t = peek()!;
    if (t.lexeme === ';') {
      advance();
      continue;
    }

    // vault Name { field: Type, ... } (single-line or multi-line)
    if (t.lexeme === 'vault') {
      const startTok = advance()!;
      const nameTok = advance();
      const fieldToks = peek()?.lexeme === '{' ? readBalanced('{', '}') : [];
      const fields: VaultField[] = [];
      const rawFields = sliceToks(fieldToks);
      // Split by commas or newlines cleanly
      const fieldEntries = rawFields
        .split(/[,\n]/)
        .map((f) => f.replace(/#.*$/, '').trim())
        .filter(Boolean);
      for (const entry of fieldEntries) {
        const colon = entry.indexOf(':');
        if (colon >= 0) {
          const fname = entry.slice(0, colon).trim();
          const ftype = entry.slice(colon + 1).trim();
          fields.push({ name: fname, typeText: ftype, isSecret: /Secret\s*</.test(ftype) });
        }
      }
      if (!nameTok) {
        diagnostics.push({
          code: 'AXM-PAR-012',
          severity: 'error',
          span: startTok.span,
          message: 'Expected vault name after "vault".',
        });
      }
      items.push({
        kind: 'vault',
        name: nameTok?.lexeme,
        fields,
        options: {},
        raw: `vault ${nameTok?.lexeme ?? ''} { ${rawFields} }`,
        span: startTok.span,
      });
      continue;
    }

    // Dotted blueprint calls: ui.auto(...), sync.p2p(...)
    if ((t.lexeme === 'ui' || t.lexeme === 'sync') && peek(1)?.lexeme === '.' && peek(2)) {
      const startTok = advance()!;
      advance(); // .
      const sub = advance()!;
      const fullName = `${startTok.lexeme}.${sub.lexeme}`;
      const argToks = peek()?.lexeme === '(' ? readBalanced('(', ')') : [];
      const parsed = parseOptions(argToks);
      if (fullName === 'ui.auto') {
        items.push({
          kind: 'ui.auto',
          name: parsed.target,
          options: parsed.options,
          raw: `${fullName}(${sliceToks(argToks)})`,
          span: startTok.span,
        });
        continue;
      }
      if (fullName === 'sync.p2p') {
        items.push({
          kind: 'sync.p2p',
          name: parsed.target,
          options: parsed.options,
          raw: `${fullName}(${sliceToks(argToks)})`,
          span: startTok.span,
        });
        continue;
      }
    }

    // crud(...) and auth(...) (single-line or multi-line)
    if ((t.lexeme === 'crud' || t.lexeme === 'auth') && peek(1)?.lexeme === '(') {
      const startTok = advance()!;
      const argToks = readBalanced('(', ')');
      const parsed = parseOptions(argToks);
      items.push({
        kind: startTok.lexeme as 'crud' | 'auth',
        name: parsed.target,
        options: parsed.options,
        raw: `${startTok.lexeme}(${sliceToks(argToks)})`,
        span: startTok.span,
      });
      continue;
    }

    // Fallback item on current line
    const lineTok = advance()!;
    const rest: Token[] = [lineTok];
    while (pos < toks.length && peek()!.span.line === lineTok.span.line) {
      rest.push(advance()!);
    }
    items.push({
      kind: 'other',
      options: {},
      raw: sliceToks(rest),
      span: makeSpan(file, lineTok.span.line, lineTok.span.column, lineTok.span.offset, lineTok.span.length),
    });
  }

  return items;
}

/**
 * Balanced-Brace Hardware Block & Port Parser (handles nested if/else and match inside comb/sync!)
 */
function parseHardwareBody(
  bodyTokens: Token[],
  source: string,
  file: string,
  diagnostics: Diagnostic[]
): { ports: PortDecl[]; combBlocks: string[]; syncBlocks: string[]; hwBlocks: HwBlock[] } {
  const toks = bodyTokens.filter((t) => t.kind !== 'DOC_COMMENT' && t.kind !== 'EOF');
  const ports: PortDecl[] = [];
  const combBlocks: string[] = [];
  const syncBlocks: string[] = [];
  const hwBlocks: HwBlock[] = [];

  let pos = 0;
  const peek = (off = 0): Token | undefined => toks[pos + off];
  const advance = (): Token | undefined => toks[pos++];

  const extractBalancedBraceText = (openTok: Token): string => {
    const innerStart = openTok.span.offset + 1;
    let depth = 1;
    let last: Token = openTok;
    while (pos < toks.length && depth > 0) {
      const t = advance()!;
      last = t;
      if (t.lexeme === '{') depth++;
      else if (t.lexeme === '}') depth--;
    }
    if (depth > 0) {
      diagnostics.push({
        code: 'AXM-PAR-010',
        severity: 'error',
        span: openTok.span,
        message: 'Unclosed "{" inside hardware comb/sync block.',
      });
      return source.slice(innerStart, last.span.offset + last.span.length).trim();
    }
    return source.slice(innerStart, Math.max(innerStart, last.span.offset)).trim();
  };

  while (pos < toks.length) {
    const tok = peek()!;

    // Port / wire / reg / mem declarations
    if (['in', 'out', 'inout', 'wire', 'reg', 'mem'].includes(tok.lexeme)) {
      const dirTok = advance()!;
      const dir = dirTok.lexeme as PortDecl['dir'];
      const entries: Array<{ name: string; typeText?: string; span: Span }> = [];
      let curName = '';
      let curType: string | undefined;
      let curSpan: Span = dirTok.span;
      let readingType = false;

      while (pos < toks.length) {
        const t = peek()!;
        if (t.lexeme === ';') { advance(); break; }
        if (['in', 'out', 'inout', 'wire', 'reg', 'mem', 'comb', 'sync', 'fsm'].includes(t.lexeme)) {
          if (curName || entries.length > 0) break;
        }
        if (t.span.line > dirTok.span.line && (entries.length > 0 || (readingType && curType)) && t.lexeme !== ',') break;
        advance();
        if (t.lexeme === ':') {
          readingType = true;
          continue;
        }
        if (t.lexeme === ',') {
          if (curName) entries.push({ name: curName, typeText: curType, span: curSpan });
          curName = '';
          curType = undefined;
          readingType = false;
          continue;
        }
        if (!readingType) {
          curName = t.lexeme;
          curSpan = t.span;
        } else {
          curType = (curType ? curType : '') + t.lexeme;
        }
      }
      if (curName) entries.push({ name: curName, typeText: curType, span: curSpan });

      // Back-propagate shorthand type `in a, b: u8`
      let lastType = 'u1';
      for (let j = entries.length - 1; j >= 0; j--) {
        if (!entries[j].typeText) entries[j].typeText = lastType;
        else lastType = entries[j].typeText!;
      }
      for (const p of entries) {
        const bwMatch = /^([ui])(\d+)$/.exec(p.typeText ?? '');
        ports.push({
          dir,
          name: p.name,
          typeText: p.typeText ?? 'u1',
          bitWidth: bwMatch ? Number(bwMatch[2]) : undefined,
          span: p.span,
        });
      }
      continue;
    }

    // comb { ... } with true balanced brace matching
    if (tok.lexeme === 'comb') {
      const startTok = advance()!;
      if (peek()?.lexeme !== '{') {
        diagnostics.push({
          code: 'AXM-PAR-010',
          severity: 'error',
          span: startTok.span,
          message: 'Expected "{" after "comb".',
        });
        continue;
      }
      const openTok = advance()!;
      const body = extractBalancedBraceText(openTok);
      combBlocks.push(body);
      hwBlocks.push({ kind: 'comb', body, span: startTok.span });
      continue;
    }

    // sync(clk.posedge) { ... } with true balanced brace matching
    if (tok.lexeme === 'sync') {
      const startTok = advance()!;
      let clock: string | undefined;
      let edge: 'posedge' | 'negedge' | undefined;
      if (peek()?.lexeme === '(') {
        advance();
        const specToks: string[] = [];
        while (pos < toks.length && peek()!.lexeme !== ')') specToks.push(advance()!.lexeme);
        if (peek()?.lexeme === ')') advance();
        const spec = specToks.join('');
        const cm = /^(\w+)\.(posedge|negedge)$/.exec(spec);
        if (cm) {
          clock = cm[1];
          edge = cm[2] as 'posedge' | 'negedge';
        }
      }
      if (peek()?.lexeme !== '{') {
        diagnostics.push({
          code: 'AXM-PAR-010',
          severity: 'error',
          span: startTok.span,
          message: 'Expected "{" after "sync(...)".',
        });
        continue;
      }
      const openTok = advance()!;
      const body = extractBalancedBraceText(openTok);
      syncBlocks.push(body);
      hwBlocks.push({ kind: 'sync', clock, edge, body, span: startTok.span });
      continue;
    }

    advance();
  }

  return { ports, combBlocks, syncBlocks, hwBlocks };
}

function parseViewBody(bodyTokens: Token[], source: string, file: string): ViewNode[] {
  const toks = bodyTokens.filter((t) => t.kind !== 'DOC_COMMENT' && t.kind !== 'EOF');
  const nodes: ViewNode[] = [];
  let pos = 0;
  while (pos < toks.length) {
    const start = toks[pos];
    const lineToks: Token[] = [];
    let braceDepth = 0;
    while (pos < toks.length && (toks[pos].span.line === start.span.line || braceDepth > 0)) {
      const t = toks[pos++];
      if (t.lexeme === '{') braceDepth++;
      else if (t.lexeme === '}') braceDepth = Math.max(0, braceDepth - 1);
      lineToks.push(t);
    }
    const lineText = source.slice(lineToks[0].span.offset, lineToks[lineToks.length - 1].span.offset + lineToks[lineToks.length - 1].span.length).trim();
    const attrs: Record<string, string> = {};
    // Balanced attribute extractor: supports attr="val", attr={ balanced expr }, and attr=bare
    let ai = 0;
    while (ai < lineText.length) {
      const attrM = /\b(\w+)\s*=\s*/g;
      attrM.lastIndex = ai;
      const m = attrM.exec(lineText);
      if (!m) break;
      const key = m[1];
      const valStart = m.index + m[0].length;
      if (lineText[valStart] === '"') {
        let j = valStart + 1;
        while (j < lineText.length && lineText[j] !== '"') {
          if (lineText[j] === '\\') j++;
          j++;
        }
        attrs[key] = lineText.slice(valStart + 1, j);
        ai = j + 1;
      } else if (lineText[valStart] === '{') {
        let depth = 1;
        let j = valStart + 1;
        let inStr = false;
        while (j < lineText.length && depth > 0) {
          const ch = lineText[j];
          if (inStr) {
            if (ch === '\\') j++;
            else if (ch === '"') inStr = false;
          } else {
            if (ch === '"') inStr = true;
            else if (ch === '{') depth++;
            else if (ch === '}') depth--;
          }
          j++;
        }
        attrs[key] = lineText.slice(valStart + 1, Math.max(valStart + 1, j - 1)).trim();
        ai = j;
      } else {
        let j = valStart;
        while (j < lineText.length && !/\s/.test(lineText[j])) j++;
        attrs[key] = lineText.slice(valStart, j);
        ai = j;
      }
    }
    const head = lineToks[0].lexeme;
    if (head === 'state' && lineToks[1]) {
      const eqIdx = lineText.indexOf('=');
      nodes.push({
        kind: 'state',
        name: lineToks[1].lexeme,
        value: eqIdx >= 0 ? lineText.slice(eqIdx + 1).trim() : '0',
        attrs,
        span: makeSpan(file, start.span.line, start.span.column, start.span.offset, lineText.length),
      });
    } else if (head === 'heading' || head === 'text' || head === 'input' || head === 'button' || head === 'list' || head === 'layout' || head === 'gate') {
      const afterHead = lineText.slice(head.length).trim();
      const quotedLabel = /^"((?:\\.|[^"\\])*)"/.exec(afterHead);
      const rest = quotedLabel ? quotedLabel[1] : afterHead.replace(/^"|"$/g, '');
      const nameVal = lineToks[1]?.kind === 'STRING'
        ? String(lineToks[1].value ?? '')
        : lineToks[1]?.lexeme?.replace(/^"|"$/g, '');
      nodes.push({
        kind: head,
        name: nameVal,
        value: rest,
        attrs,
        span: start.span,
      });
    } else {
      nodes.push({ kind: 'raw', value: lineText, attrs, span: start.span });
    }
  }
  return nodes;
}

function parseServerBody(
  bodyTokens: Token[],
  source: string,
  file: string,
  diagnostics: Diagnostic[]
): ApiRouteNode[] {
  const toks = bodyTokens.filter((t) => t.kind !== 'DOC_COMMENT' && t.kind !== 'EOF');
  const routes: ApiRouteNode[] = [];
  let pos = 0;

  while (pos < toks.length) {
    const t = toks[pos];
    if (['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'WS'].includes(t.lexeme)) {
      const methodTok = toks[pos++];
      const pathTok = toks[pos];
      if (!pathTok || pathTok.kind !== 'STRING') {
        diagnostics.push({
          code: 'AXM-PAR-013',
          severity: 'error',
          span: methodTok.span,
          message: `Expected quoted route path after HTTP method '${methodTok.lexeme}'.`,
        });
        continue;
      }
      pos++;
      if (toks[pos]?.lexeme === '=>') pos++;
      let querySql: string | undefined;
      let handler: string | undefined;
      if (toks[pos]?.lexeme === 'query' && toks[pos + 1]?.lexeme === '{') {
        pos += 2;
        const innerStart = toks[pos]?.span.offset ?? 0;
        let depth = 1;
        let lastOffset = innerStart;
        while (pos < toks.length && depth > 0) {
          const ct = toks[pos++];
          if (ct.lexeme === '{') depth++;
          else if (ct.lexeme === '}') depth--;
          if (depth > 0) lastOffset = ct.span.offset + ct.span.length;
        }
        querySql = source.slice(innerStart, Math.max(innerStart, lastOffset)).trim();
      } else if (toks[pos]) {
        handler = toks[pos++].lexeme;
      }
      routes.push({
        method: methodTok.lexeme,
        path: String(pathTok.value ?? pathTok.lexeme),
        handler,
        querySql,
        span: makeSpan(file, methodTok.span.line, methodTok.span.column, methodTok.span.offset, pathTok.span.length),
      });
      continue;
    }
    pos++;
  }
  return routes;
}

function expandBlueprints(decls: AstDecl[]): { code: string; count: number } {
  const out: string[] = [];
  let count = 0;

  for (const d of decls) {
    if ((d.kind === 'app' || d.kind === 'site') && d.blueprintItems && d.blueprintItems.length > 0) {
      count++;
      const hasPqc = d.attrs.some((a) => a.name === 'pqc');
      const hasDark = d.attrs.some((a) => a.name === 'dark');
      const hasLock = d.attrs.some((a) => a.name === 'lock_ram');
      out.push(`# Deterministic Blueprint Expansion for ${d.kind} ${d.name}`);
      out.push(`# Flags: ${d.attrs.map((a) => `@${a.name}`).join(' ') || 'default'}`);
      out.push('');

      for (const item of d.blueprintItems) {
        if (item.kind === 'vault' && item.name) {
          out.push(`pub struct ${item.name}Record {`);
          out.push(`  id: u64`);
          for (const f of item.fields ?? []) {
            out.push(`  ${f.name}: ${f.typeText}`);
          }
          out.push(`}`);
          out.push('');
          out.push(`@lock_ram(${hasLock ? 'true' : 'false'})`);
          out.push(`pub fn save_${item.name.toLowerCase()}(rec: ${item.name}Record) -> Result<u64, VaultErr> uses crypto, fs.write {`);
          const secretField = (item.fields ?? []).find((f) => f.isSecret);
          if (secretField) {
            out.push(`  let sealed = encrypt(rec.${secretField.name}, ${hasPqc ? 'ML_KEM_1024' : 'AES_256_GCM'})`);
            out.push(`  return std.vault.commit("${item.name}", rec.id, sealed)`);
          } else {
            out.push(`  return std.vault.commit("${item.name}", rec.id, rec)`);
          }
          out.push(`}`);
          out.push('');
        } else if (item.kind === 'ui.auto') {
          const themeColor = item.options.theme ?? (hasDark ? '#121214' : '#FAFAFA');
          out.push(`theme ${d.name}Theme {`);
          out.push(`  surface: ${themeColor}`);
          out.push(`  foreground: ${hasDark ? '#F0F0F2' : '#121214'}`);
          out.push(`  accent: #E5A93C`);
          out.push(`}`);
          out.push('');
          out.push(`view ${d.name}MainView {`);
          out.push(`  heading "${d.name}"`);
          if (item.options.search === 'true') out.push(`  input search_query placeholder="Search ${item.name ?? 'records'}..."`);
          if (item.options.biometric === 'true') out.push(`  gate biometric_unlock fallback="passphrase"`);
          out.push(`  list ${item.name ?? 'Items'} ordered_by=updated desc`);
          out.push(`}`);
          out.push('');
        } else if (item.kind === 'sync.p2p') {
          out.push(`pub fn sync_${d.name.toLowerCase()}_mesh(payload: bytes) -> Result<bool, MeshErr> uses crypto, net {`);
          out.push(`  let enc_alg = "${item.options.encryption ?? 'ML_KEM_1024'}"`);
          out.push(`  let packet = std.p2p.seal(payload, enc_alg)`);
          out.push(`  return std.p2p.broadcast_mesh(packet, mesh: ${item.options.mesh ?? 'true'})`);
          out.push(`}`);
          out.push('');
        } else if (item.kind === 'crud' && item.name) {
          const tLower = item.name.toLowerCase();
          out.push(`server ${item.name}CrudApi {`);
          out.push(`  GET "/api/${tLower}" => query { SELECT * FROM ${tLower} }`);
          out.push(`  POST "/api/${tLower}" => query { INSERT INTO ${tLower} VALUES (:record) }`);
          out.push(`  DELETE "/api/${tLower}/:id" => query { DELETE FROM ${tLower} WHERE id = :id }`);
          out.push(`}`);
          out.push('');
        } else if (item.kind === 'auth') {
          out.push(`pub fn verify_${d.name.toLowerCase()}_auth(token: Secret<str>) -> Result<bool, AuthErr> uses crypto {`);
          out.push(`  let method = "${item.options.mode ?? 'biometric+passkey'}"`);
          out.push(`  return std.crypto.verify_session(token, method)`);
          out.push(`}`);
          out.push('');
        }
      }
    }
  }

  return {
    code: count > 0 ? out.join('\n').trim() : '# No Intent Blueprints expanded in this file — all declarations are explicit low-level AXM.',
    count,
  };
}
