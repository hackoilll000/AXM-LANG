/**
 * AXM Parser & Deterministic Blueprint Expander — Stage 2
 * Parses core declarations, Intent Blueprints (`app`, `site`, `crud`),
 * Web/UI (`view`, `style`, `theme`, `i18n`, `route`), Backend (`server`, `api`, `query`),
 * Game/GPU (`game`, `component`, `system`, `@shader`), Hardware (`chip`, `circuit`, `comb`, `sync`),
 * and formal contracts (`require`, `ensure`, `invariant`, `prove`).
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

export type DeclKind =
  | 'app'
  | 'site'
  | 'fn'
  | 'struct'
  | 'enum'
  | 'trait'
  | 'type'
  | 'const'
  | 'import'
  | 'extern'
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
  clockFreq?: string;
  refinement?: string;
  shaderStage?: string;
  params?: Array<{ name: string; typeText: string }>;
  returnType?: string;
  capabilities?: string[];
  contracts?: Array<{ kind: 'require' | 'ensure' | 'invariant' | 'prove'; expr: string; span: Span }>;
  externLang?: string;
  i18nLocales?: string[];
  routes?: Array<{ method: string; path: string }>;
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

  const skipBalancedBlock = (): { bodyTokens: Token[]; endSpan: Span; bodyText: string } => {
    const openTok = peek();
    if (openTok.lexeme !== '{') {
      return { bodyTokens: [], endSpan: openTok.span, bodyText: '' };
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
      });
    }
    const bodyTokens = tokens.slice(startIdx, Math.max(startIdx, pos - (depth === 0 ? 1 : 0)));
    const innerStart = open.span.offset + 1;
    const innerEnd = Math.max(innerStart, depth === 0 ? last.span.offset : last.span.offset + last.span.length);
    return {
      bodyTokens,
      endSpan: last.span,
      bodyText: source.slice(innerStart, innerEnd).trim(),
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
        advance();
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
        // Allow multiline fn signatures only inside parens
        break;
      }
    }
    return { sig: sliceSource(startSpan, last.span).trim(), endSpan: last.span };
  };

  while (!isEof()) {
    // Skip doc comments at top level
    if (peek().kind === 'DOC_COMMENT') {
      advance();
      continue;
    }

    // Skip stray semicolons
    if (peek().lexeme === ';') {
      advance();
      continue;
    }

    const attrs = parseAttributes();
    let isPub = false;
    if (peek().lexeme === 'pub') {
      isPub = true;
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
      const blueprintItems = parseBlueprintBody(bodyText, nameTok.span.line, file);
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
      const hwParsed = parseHardwareBody(bodyText, file, nameTok.span.line);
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
        clockFreq,
      });
      continue;
    }

    if (kw === 'fn' || attrs.some((a) => a.name === 'shader' || a.name === 'kernel')) {
      const hasShader = attrs.find((a) => a.name === 'shader');
      const hasKernel = attrs.some((a) => a.name === 'kernel');
      if (kw === 'fn') advance();
      const nameTok = peek().kind === 'IDENT' || peek().kind === 'KEYWORD' ? advance() : tok;
      const params: Array<{ name: string; typeText: string }> = [];
      if (peek().lexeme === '(') {
        advance();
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
      }
      let returnType = 'void';
      if (peek().lexeme === '->') {
        advance();
        const rtTokens: string[] = [];
        while (!isEof() && peek().lexeme !== '{' && peek().lexeme !== 'uses' && peek().lexeme !== 'require' && peek().lexeme !== 'ensure') {
          if (peek().kind === 'IDENT' && peek().lexeme === 'cap') break;
          rtTokens.push(advance().lexeme);
        }
        returnType = rtTokens.join(' ').trim() || 'void';
      }

      const capabilities: string[] = [];
      if (peek().lexeme === 'uses' || peek().lexeme === 'cap') {
        advance();
        while (!isEof() && peek().lexeme !== '{' && peek().lexeme !== 'require' && peek().lexeme !== 'ensure') {
          const c = advance();
          if (c.lexeme !== ',' && c.lexeme !== '(' && c.lexeme !== ')') {
            capabilities.push(c.lexeme);
          }
        }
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

      // Extract inline require/ensure contracts inside body
      for (const lineMatch of bodyText.matchAll(/\b(require|ensure|invariant|prove)\s+([^\n;]+)/g)) {
        contracts.push({
          kind: lineMatch[1] as 'require' | 'ensure' | 'invariant' | 'prove',
          expr: lineMatch[2].trim(),
          span: tok.span,
        });
      }

      decls.push({
        kind: hasShader || hasKernel ? 'shader' : 'fn',
        name: nameTok.lexeme,
        isPub,
        attrs: allAttrs,
        signature: `fn ${nameTok.lexeme}(${params.map((p) => `${p.name}: ${p.typeText}`).join(', ')}) -> ${returnType}`,
        bodyText,
        bodyTokens,
        span: makeSpan(file, tok.span.line, tok.span.column, tok.span.offset, endSpan.offset + endSpan.length - tok.span.offset),
        params,
        returnType,
        capabilities,
        contracts,
        shaderStage: hasShader?.args[0] ?? (hasKernel ? 'compute' : undefined),
      });
      continue;
    }

    if (
      kw === 'struct' || kw === 'enum' || kw === 'trait' || kw === 'view' ||
      kw === 'style' || kw === 'theme' || kw === 'i18n' || kw === 'server' ||
      kw === 'api' || kw === 'game' || kw === 'component' || kw === 'system' ||
      kw === 'query' || kw === 'route'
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

      const routes = kw === 'server' || kw === 'api'
        ? Array.from(bodyText.matchAll(/\b(GET|POST|PUT|DELETE|WS)\s+["']([^"']+)["']/g)).map((m) => ({
            method: m[1],
            path: m[2],
          }))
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

    if (kw === 'const' || kw === 'import') {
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

    // Unknown top-level token — emit diagnostic and recover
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
  'app', 'site', 'fn', 'struct', 'enum', 'trait', 'type', 'const',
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

function parseBlueprintBody(body: string, baseLine: number, file: string): AppBlueprintItem[] {
  const items: AppBlueprintItem[] = [];
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const span = makeSpan(file, baseLine + i + 1, 3, 0, trimmed.length);

    const vaultMatch = /^vault\s+(\w+)\s*\{([^}]*)\}/.exec(trimmed);
    if (vaultMatch) {
      const fields = vaultMatch[2]
        .split(',')
        .map((f) => f.trim())
        .filter(Boolean)
        .map((f) => {
          const [fn, ft = 'str'] = f.split(':').map((s) => s.trim());
          return { name: fn, typeText: ft, isSecret: ft.includes('Secret<') };
        });
      items.push({ kind: 'vault', name: vaultMatch[1], fields, options: {}, raw: trimmed, span });
      continue;
    }

    const uiMatch = /^ui\.auto\s*\(([^)]*)\)/.exec(trimmed);
    if (uiMatch) {
      const parts = uiMatch[1].split(',').map((p) => p.trim()).filter(Boolean);
      const target = parts[0];
      const options: Record<string, string> = {};
      for (const opt of parts.slice(1)) {
        const [k, v = 'true'] = opt.split(':').map((s) => s.trim());
        options[k] = v;
      }
      items.push({ kind: 'ui.auto', name: target, options, raw: trimmed, span });
      continue;
    }

    const p2pMatch = /^sync\.p2p\s*\(([^)]*)\)/.exec(trimmed);
    if (p2pMatch) {
      const options: Record<string, string> = {};
      for (const opt of p2pMatch[1].split(',').map((p) => p.trim()).filter(Boolean)) {
        const [k, v = 'true'] = opt.split(':').map((s) => s.trim());
        options[k] = v;
      }
      items.push({ kind: 'sync.p2p', options, raw: trimmed, span });
      continue;
    }

    const crudMatch = /^crud\s*\(([^)]*)\)/.exec(trimmed);
    if (crudMatch) {
      const parts = crudMatch[1].split(',').map((p) => p.trim()).filter(Boolean);
      const target = parts[0];
      const options: Record<string, string> = {};
      for (const opt of parts.slice(1)) {
        const [k, v = 'true'] = opt.split(':').map((s) => s.trim());
        options[k] = v;
      }
      items.push({ kind: 'crud', name: target, options, raw: trimmed, span });
      continue;
    }

    const authMatch = /^auth\s*\(([^)]*)\)/.exec(trimmed);
    if (authMatch) {
      const options: Record<string, string> = {};
      for (const opt of authMatch[1].split(',').map((p) => p.trim()).filter(Boolean)) {
        const [k, v = 'true'] = opt.split(':').map((s) => s.trim());
        options[k] = v;
      }
      items.push({ kind: 'auth', options, raw: trimmed, span });
      continue;
    }

    items.push({ kind: 'other', options: {}, raw: trimmed, span });
  }
  return items;
}

function parseHardwareBody(
  body: string,
  file: string,
  baseLine: number
): { ports: PortDecl[]; combBlocks: string[]; syncBlocks: string[] } {
  const ports: PortDecl[] = [];
  const combBlocks: string[] = [];
  const syncBlocks: string[] = [];

  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const pm = /^(in|out|inout|wire|reg|mem)\s+(.+)$/.exec(line);
    if (pm) {
      const dir = pm[1] as PortDecl['dir'];
      const rest = pm[2].replace(/#.*$/, '').trim();
      const entries = rest.split(',').map((s) => s.trim()).filter(Boolean);
      let lastType = 'u1';
      // Back-propagate type for shorthand like `in a, b: u8`
      const parsed: Array<{ name: string; typeText?: string }> = entries.map((e) => {
        const ci = e.indexOf(':');
        if (ci >= 0) {
          const t = e.slice(ci + 1).trim();
          lastType = t;
          return { name: e.slice(0, ci).trim(), typeText: t };
        }
        return { name: e };
      });
      for (let j = parsed.length - 1; j >= 0; j--) {
        if (!parsed[j].typeText) parsed[j].typeText = lastType;
        else lastType = parsed[j].typeText!;
      }
      for (const p of parsed) {
        const bwMatch = /^([ui])(\d+)$/.exec(p.typeText ?? '');
        ports.push({
          dir,
          name: p.name,
          typeText: p.typeText ?? 'u1',
          bitWidth: bwMatch ? Number(bwMatch[2]) : undefined,
          span: makeSpan(file, baseLine + i + 1, 3, 0, line.length),
        });
      }
    }
  }

  for (const m of body.matchAll(/\bcomb\s*\{([\s\S]*?)\}/g)) {
    combBlocks.push(m[1].trim());
  }
  for (const m of body.matchAll(/\bsync\s*(?:\([^)]*\))?\s*\{([\s\S]*?)\}/g)) {
    syncBlocks.push(m[1].trim());
  }

  return { ports, combBlocks, syncBlocks };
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
