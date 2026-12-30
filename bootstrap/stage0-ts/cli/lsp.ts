/**
 * AXM v8.0 OMNI-SOVEREIGN — Language Server Protocol (LSP) Server
 * Creator: AYUSH MONDAL (YT: TRB FIREOPS) · License: Apache-2.0
 *
 * Implements JSON-RPC 2.0 over stdio with Content-Length framing:
 *   - initialize / initialized / shutdown / exit
 *   - textDocument/didOpen / textDocument/didChange -> live publishDiagnostics
 *   - textDocument/hover (type, capability & contract hints)
 *   - textDocument/completion (keywords, built-in types, SIMD, AsyncNet, StrSlice, BitSet, ChanI64)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileAxm } from '../axm/compiler';
import { DEFAULT_AXM_TOML } from '../axm/manifest';

interface LspMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

interface CompletionEntry {
  label: string;
  kind: number;
  detail: string;
}

const AXM_COMPLETIONS: CompletionEntry[] = [
  { label: 'fn', kind: 14, detail: 'Declare function' },
  { label: 'pub', kind: 14, detail: 'Export declaration' },
  { label: 'let', kind: 14, detail: 'Immutable binding' },
  { label: 'mut', kind: 14, detail: 'Mutable binding' },
  { label: 'struct', kind: 14, detail: 'Declare struct type' },
  { label: 'enum', kind: 14, detail: 'Declare tagged enum type' },
  { label: 'trait', kind: 14, detail: 'Declare trait interface' },
  { label: 'impl', kind: 14, detail: 'Implement trait for type' },
  { label: 'forall', kind: 14, detail: 'Property test universal quantifier (shrunk on failure)' },
  { label: 'extern', kind: 14, detail: 'Declare C-ABI extern function (requires ffi capability)' },
  { label: 'export', kind: 14, detail: 'Export unprefixed C-ABI symbol' },
  { label: 'Result', kind: 7, detail: 'Fallible result type Result<T, E> with ? propagation' },
  { label: 'Option', kind: 7, detail: 'Optional value type Option<T> (Some/None)' },
  { label: 'mmio_read32', kind: 3, detail: '(addr: i64) -> i64 uses hw.mmio (volatile 32-bit read)' },
  { label: 'mmio_write32', kind: 3, detail: '(addr: i64, val: i64) -> void uses hw.mmio (volatile 32-bit write)' },
  { label: 'require', kind: 14, detail: 'Formal precondition contract' },
  { label: 'ensure', kind: 14, detail: 'Formal postcondition contract' },
  { label: 'invariant', kind: 14, detail: 'Loop invariant contract' },
  { label: 'uses', kind: 14, detail: 'Declare required capability' },
  { label: 'region', kind: 14, detail: 'Lexical bump-pointer arena scope' },
  { label: 'defer', kind: 14, detail: 'LIFO deferred cleanup statement' },
  { label: 'match', kind: 14, detail: 'Exhaustive pattern matching expression/statement (AXM-MATCH-001)' },
  { label: 'Secret<str>', kind: 7, detail: 'Zero-trust tainted secret string (wiped on exit)' },
  { label: 'StrSlice', kind: 7, detail: 'Zero-copy pointer+length slice with proof-driven BCE' },
  { label: 'BitSet', kind: 7, detail: '64-bit word packed bitset with hardware popcountll' },
  { label: 'ChanI64', kind: 7, detail: 'Lock-free bounded MPMC ring-buffer channel' },
  { label: 'f64x4', kind: 7, detail: 'Portable 256-bit SIMD vector (4 x f64)' },
  { label: 'f32x8', kind: 7, detail: 'Portable 256-bit SIMD vector (8 x f32)' },
  { label: 'i32x8', kind: 7, detail: 'Portable 256-bit SIMD vector (8 x i32)' },
  { label: 'str_slice', kind: 3, detail: '(s: str) -> StrSlice' },
  { label: 'str_slice_sub', kind: 3, detail: '(s: StrSlice, start: i32, end: i32) -> StrSlice (BCE-unchecked when proven)' },
  { label: 'str_slice_eq', kind: 3, detail: '(a: StrSlice, b: StrSlice) -> bool (constant-len memcmp fast-path)' },
  { label: 'str_slice_len', kind: 3, detail: '(s: StrSlice) -> i64 (constant-folded when statically known)' },
  { label: 'str_slice_hash', kind: 3, detail: '(s: StrSlice) -> i64' },
  { label: 'bitset_new', kind: 3, detail: '(bits: i64) -> BitSet' },
  { label: 'bitset_get', kind: 3, detail: '(bs: BitSet, idx: i64) -> bool' },
  { label: 'bitset_set', kind: 3, detail: '(bs: BitSet, idx: i64) -> void' },
  { label: 'bitset_clear', kind: 3, detail: '(bs: BitSet, idx: i64) -> void' },
  { label: 'bitset_popcount', kind: 3, detail: '(bs: BitSet) -> i64' },
  { label: 'chan_i64_new', kind: 3, detail: '(cap: i64) -> ChanI64' },
  { label: 'chan_i64_try_send', kind: 3, detail: '(ch: ChanI64, v: i64) -> bool' },
  { label: 'chan_i64_try_recv', kind: 3, detail: '(ch: ChanI64) -> i64' },
  { label: 'f64x4_splat', kind: 3, detail: '(v: f64) -> f64x4' },
  { label: 'f64x4_load', kind: 3, detail: '(ptr: [f64], off: i32) -> f64x4' },
  { label: 'f64x4_store', kind: 3, detail: '(ptr: [f64], off: i32, v: f64x4) -> void' },
  { label: 'f64x4_add', kind: 3, detail: '(a: f64x4, b: f64x4) -> f64x4' },
  { label: 'f64x4_mul', kind: 3, detail: '(a: f64x4, b: f64x4) -> f64x4' },
  { label: 'f64x4_fma', kind: 3, detail: '(a: f64x4, b: f64x4, c: f64x4) -> f64x4' },
  { label: 'f64x4_sqrt', kind: 3, detail: '(a: f64x4) -> f64x4' },
  { label: 'f64x4_hsum', kind: 3, detail: '(a: f64x4) -> f64' },
  { label: 'f32x8_splat', kind: 3, detail: '(v: f32) -> f32x8' },
  { label: 'f32x8_fma', kind: 3, detail: '(a: f32x8, b: f32x8, c: f32x8) -> f32x8' },
  { label: 'f32x8_hsum', kind: 3, detail: '(a: f32x8) -> f32' },
  { label: 'i32x8_splat', kind: 3, detail: '(v: i32) -> i32x8' },
  { label: 'i32x8_add', kind: 3, detail: '(a: i32x8, b: i32x8) -> i32x8' },
  { label: 'i32x8_mul', kind: 3, detail: '(a: i32x8, b: i32x8) -> i32x8' },
  { label: 'i32x8_hsum', kind: 3, detail: '(a: i32x8) -> i32' },
  { label: 'async_http_serve', kind: 3, detail: '(port: i32, body: str) -> i32 uses net (epoll/poll HTTP/1.1)' },
  { label: 'async_http_serve_n', kind: 3, detail: '(port: i32, max_reqs: i32, body: str) -> i32 uses net' },
  { label: '@fast', kind: 15, detail: 'Enable restrict, ivdep & vectorization hints' },
  { label: '@compute', kind: 15, detail: 'Multi-core OpenMP / persistent worker pool dispatch' },
  { label: '@simd', kind: 15, detail: 'Hardware SIMD loop hint' },
];

const HOVER_DOCS: Record<string, string> = {
  Secret: '**`Secret<T>`** — Zero-trust tainted secret wrapper. Automatically wiped on scope exit; leaking to logs/net/fs triggers `AXM-SEC-201`.',
  StrSlice: '**`StrSlice`** — Zero-copy `(ptr, len)` slice. When interval proofs verify `0 <= start <= end <= len`, `str_slice_sub` lowers to unchecked pointer arithmetic.',
  BitSet: '**`BitSet`** — Packed 64-bit word bitset (8x smaller than byte arrays) with hardware `popcountll`.',
  ChanI64: '**`ChanI64`** — Lock-free bounded MPMC ring-buffer channel for `i64` values.',
  f64x4: '**`f64x4`** — Portable 256-bit SIMD vector (`4 x f64`), lowered to `__attribute__((vector_size(32)))` on GCC/Clang.',
  f32x8: '**`f32x8`** — Portable 256-bit SIMD vector (`8 x f32`), lowered to `__attribute__((vector_size(32)))` on GCC/Clang.',
  i32x8: '**`i32x8`** — Portable 256-bit SIMD vector (`8 x i32`), lowered to `__attribute__((vector_size(32)))` on GCC/Clang.',
  str_slice_sub: '`str_slice_sub(s: StrSlice, start: i32, end: i32) -> StrSlice` — Proof-driven BCE eliminates runtime clamp branches when proven safe.',
  str_slice_eq: '`str_slice_eq(a: StrSlice, b: StrSlice) -> bool` — Specializes to `__builtin_memcmp` for statically proven equal lengths.',
  str_slice_len: '`str_slice_len(s: StrSlice) -> i64` — Constant-folded at compile time when slice length is statically proven.',
  async_http_serve: '`async_http_serve(port: i32, body: str) -> i32 uses net` — Non-blocking Linux `epoll` (POSIX `poll` fallback) HTTP/1.1 server.',
  async_http_serve_n: '`async_http_serve_n(port: i32, max_reqs: i32, body: str) -> i32 uses net` — Deterministic loopback mode that exits cleanly after `max_reqs` responses.',
  require: '**`require <cond>`** — Compile-time proof precondition and optimizer `AXM_ASSUME` guard.',
  ensure: '**`ensure <cond>`** — Compile-time formal postcondition contract.',
  invariant: '**`invariant <cond>`** — Formal loop invariant verified by interval analysis.',
  uses: '**`uses <cap>`** — Capability declaration (`net`, `fs`, `crypto`, `gpu`, `hw.mmio`, `ffi`).',
  enum: '**`enum Name { Variant, Payload(T) }`** — Tagged algebraic enum checked for exhaustive `match` (`AXM-MATCH-001`).',
  trait: '**`trait Name { fn m(self) -> T }`** — Compile-time monomorphized trait interface (`AXM-TRAIT-001`).',
  impl: '**`impl Trait for Type { ... }`** — Trait implementation checked at monomorphization time.',
  match: '**`match expr { pat => body }`** — Exhaustive pattern match expression/statement (`AXM-MATCH-001`).',
  forall: '**`forall x: i64 { ... }`** — Property-based fuzz test with deterministic seeded binary-search shrinking (`axmc test --fuzz`).',
  extern: '**`extern "C" fn ...;`** — Zero-overhead C-ABI foreign import gated by `ffi = true` in `axm.toml`.',
  export: '**`export fn ...`** — Exports an unprefixed C-ABI symbol matching `--emit-header`.',
  Result: '**`Result<T, E>`** — Error-carrying tagged sum type supporting `?` early propagation.',
  Option: '**`Option<T>`** — Optional tagged sum type (`Some(v)` / `None`).',
  mmio_read32: '`mmio_read32(addr: i64) -> i64 uses hw.mmio` — Volatile 32-bit memory-mapped I/O read.',
  mmio_write32: '`mmio_write32(addr: i64, val: i64) -> void uses hw.mmio` — Volatile 32-bit memory-mapped I/O write.',
};

function uriToPath(uri: string): string {
  try {
    if (uri.startsWith('file://')) return fileURLToPath(uri);
  } catch {
    // fallback below
  }
  return uri;
}

function loadManifestForUri(uri: string): string {
  const fsPath = uriToPath(uri);
  const dir = path.isAbsolute(fsPath) ? path.dirname(fsPath) : process.cwd();
  const sibling = path.join(dir, 'axm.toml');
  if (fs.existsSync(sibling)) return fs.readFileSync(sibling, 'utf8');
  const cwdToml = path.resolve('axm.toml');
  if (fs.existsSync(cwdToml)) return fs.readFileSync(cwdToml, 'utf8');
  return DEFAULT_AXM_TOML;
}

function wordAt(text: string, line: number, character: number): string {
  const lines = text.split(/\r?\n/);
  const ln = lines[line] ?? '';
  let start = character;
  let end = character;
  while (start > 0 && /[A-Za-z0-9_@]/.test(ln[start - 1])) start--;
  while (end < ln.length && /[A-Za-z0-9_]/.test(ln[end])) end++;
  return ln.slice(start, end);
}

function sendLspMessage(msg: LspMessage): void {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

export function startAxmLsp(): void {
  const docs = new Map<string, string>();
  let buffer = Buffer.alloc(0);
  let shutdownRequested = false;

  const publishDiagnostics = (uri: string, text: string) => {
    const manifest = loadManifestForUri(uri);
    const displayFile = path.basename(uriToPath(uri)) || 'module.axm';
    const out = compileAxm(text, manifest, displayFile);
    const diagnostics = out.diagnostics.map((d) => {
      const ln = Math.max(0, (d.span?.line ?? 1) - 1);
      const col = Math.max(0, (d.span?.column ?? 1) - 1);
      const endCol = col + Math.max(1, d.span?.length ?? 1);
      const severity = d.severity === 'error' ? 1 : d.severity === 'warning' ? 2 : 3;
      return {
        range: {
          start: { line: ln, character: col },
          end: { line: ln, character: endCol },
        },
        severity,
        code: d.code,
        source: 'axm',
        message: d.hint ? `${d.message} (hint: ${d.hint})` : d.message,
      };
    });
    sendLspMessage({
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: { uri, diagnostics },
    });
  };

  const handleMessage = (msg: LspMessage) => {
    const method = msg.method;
    const params = msg.params ?? {};

    if (method === 'initialize') {
      sendLspMessage({
        jsonrpc: '2.0',
        id: msg.id ?? null,
        result: {
          capabilities: {
            textDocumentSync: 1,
            hoverProvider: true,
            completionProvider: { triggerCharacters: ['_', '@', '.'] },
          },
          serverInfo: {
            name: 'axm-lsp',
            version: '0.3.0-beta',
          },
        },
      });
      return;
    }

    if (method === 'initialized') {
      return;
    }

    if (method === 'shutdown') {
      shutdownRequested = true;
      sendLspMessage({ jsonrpc: '2.0', id: msg.id ?? null, result: null });
      return;
    }

    if (method === 'exit') {
      process.exit(shutdownRequested ? 0 : 1);
      return;
    }

    if (method === 'textDocument/didOpen') {
      const td = params.textDocument as { uri?: string; text?: string } | undefined;
      if (td?.uri && typeof td.text === 'string') {
        docs.set(td.uri, td.text);
        publishDiagnostics(td.uri, td.text);
      }
      return;
    }

    if (method === 'textDocument/didChange') {
      const td = params.textDocument as { uri?: string } | undefined;
      const changes = params.contentChanges as Array<{ text?: string }> | undefined;
      if (td?.uri && changes && changes.length > 0 && typeof changes[changes.length - 1].text === 'string') {
        const text = changes[changes.length - 1].text!;
        docs.set(td.uri, text);
        publishDiagnostics(td.uri, text);
      }
      return;
    }

    if (method === 'textDocument/hover') {
      const td = params.textDocument as { uri?: string } | undefined;
      const pos = params.position as { line?: number; character?: number } | undefined;
      const text = td?.uri ? docs.get(td.uri) : undefined;
      const word = text && pos ? wordAt(text, pos.line ?? 0, pos.character ?? 0) : '';
      const doc = HOVER_DOCS[word];
      sendLspMessage({
        jsonrpc: '2.0',
        id: msg.id ?? null,
        result: doc
          ? { contents: { kind: 'markdown', value: doc } }
          : word
            ? { contents: { kind: 'markdown', value: `**\`${word}\`** — AXM symbol` } }
            : null,
      });
      return;
    }

    if (method === 'textDocument/completion') {
      sendLspMessage({
        jsonrpc: '2.0',
        id: msg.id ?? null,
        result: {
          isIncomplete: false,
          items: AXM_COMPLETIONS,
        },
      });
      return;
    }

    if (msg.id !== undefined && msg.id !== null) {
      sendLspMessage({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${method ?? '<none>'}` },
      });
    }
  };

  process.stdin.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) break;
      const headerStr = buffer.subarray(0, headerEnd).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!m) {
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number.parseInt(m[1], 10);
      const totalLen = headerEnd + 4 + len;
      if (buffer.length < totalLen) break;
      const bodyStr = buffer.subarray(headerEnd + 4, totalLen).toString('utf8');
      buffer = buffer.subarray(totalLen);
      try {
        const msg = JSON.parse(bodyStr) as LspMessage;
        handleMessage(msg);
      } catch {
        // Ignore malformed JSON-RPC frame
      }
    }
  });
}
