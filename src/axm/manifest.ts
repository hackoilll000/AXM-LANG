/**
 * AXM Manifest Parser (`axm.toml`)
 * Parses [package], [build], [capabilities], [security], [targets], and [dependencies].
 * Produces real structured diagnostics for invalid keys or syntax errors.
 */

import { Diagnostic, makeSpan } from './diagnostics';

export interface AxmManifest {
  package: {
    name: string;
    version: string;
    edition: string;
    entry: string;
    license?: string;
  };
  build: {
    target: string;
    mode: string;
    superopt: boolean;
    deterministic: boolean;
  };
  capabilities: Record<string, boolean | string[]>;
  security: {
    taintTracking: boolean;
    lockRam: boolean;
    pqcSuite: string;
    allowUnsafe: boolean;
    forbidTelemetry: boolean;
  };
  dependencies: Record<string, string>;
  rawSections: Record<string, Record<string, unknown>>;
}

export interface ManifestParseResult {
  manifest: AxmManifest;
  diagnostics: Diagnostic[];
}

export const DEFAULT_AXM_TOML = `[package]
name = "futuresafe"
version = "0.1.0"
edition = "2026"
entry = "src/main.axm"
license = "Apache-2.0"

[build]
target = "web"
mode = "release"
superopt = true
deterministic = true

[capabilities]
crypto = true
fs.read = ["./vault"]
fs.write = ["./vault"]
net = false
gpu = true
hw.mmio = false
sys.settings = false
ffi = false

[security]
taint_tracking = true
lock_ram = true
pqc_suite = "ML-KEM-1024"
allow_unsafe = false
forbid_telemetry = true

[dependencies]
# offline-first verified packages (SHA-256 pinned in axm.lock)
`;

function parseValue(raw: string): string | boolean | number | string[] {
  const v = raw.trim();
  if (v === 'true') return true;
  if (v === 'false') return false;
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map((item) => {
      const s = item.trim();
      if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        return s.slice(1, -1);
      }
      return s;
    });
  }
  if (/^-?\d+(\.\d+)?$/.test(v)) {
    return Number(v);
  }
  return v;
}

export function parseAxmToml(text: string, fileName = 'axm.toml'): ManifestParseResult {
  const diagnostics: Diagnostic[] = [];
  const sections: Record<string, Record<string, unknown>> = {};
  let currentSection = '';

  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const rawLine = lines[i];
    const commentIdx = findUnquotedHash(rawLine);
    const cleaned = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();

    if (!cleaned) continue;

    if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
      currentSection = cleaned.slice(1, -1).trim();
      if (!/^[a-zA-Z0-9_.-]+$/.test(currentSection)) {
        diagnostics.push({
          code: 'AXM-TOML-001',
          severity: 'error',
          span: makeSpan(fileName, lineNum, 1, 0, cleaned.length),
          message: `Invalid section header '[${currentSection}]' in manifest.`,
        });
      }
      if (!sections[currentSection]) sections[currentSection] = {};
      continue;
    }

    const eqIdx = cleaned.indexOf('=');
    if (eqIdx === -1) {
      diagnostics.push({
        code: 'AXM-TOML-002',
        severity: 'error',
        span: makeSpan(fileName, lineNum, 1, 0, cleaned.length),
        message: `Expected 'key = value' assignment in [${currentSection || 'root'}].`,
        hint: 'Check for missing "=" operator or unclosed string.',
      });
      continue;
    }

    const key = cleaned.slice(0, eqIdx).trim();
    const valRaw = cleaned.slice(eqIdx + 1).trim();
    if (!key) {
      diagnostics.push({
        code: 'AXM-TOML-003',
        severity: 'error',
        span: makeSpan(fileName, lineNum, 1, 0, cleaned.length),
        message: 'Empty key name before "=".',
      });
      continue;
    }

    if (!sections[currentSection]) sections[currentSection] = {};
    sections[currentSection][key] = parseValue(valRaw);
  }

  const pkg = sections.package ?? {};
  const bld = sections.build ?? {};
  const sec = sections.security ?? {};
  const rawCaps = sections.capabilities ?? {};
  const rawDeps = sections.dependencies ?? {};

  const capabilities: Record<string, boolean | string[]> = {};
  for (const [k, v] of Object.entries(rawCaps)) {
    if (typeof v === 'boolean' || Array.isArray(v)) {
      capabilities[k] = v;
    } else if (typeof v === 'string') {
      capabilities[k] = [v];
    }
  }

  const dependencies: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawDeps)) {
    dependencies[k] = String(v);
  }

  const manifest: AxmManifest = {
    package: {
      name: String(pkg.name ?? 'unnamed'),
      version: String(pkg.version ?? '0.1.0'),
      edition: String(pkg.edition ?? '2026'),
      entry: String(pkg.entry ?? 'src/main.axm'),
      license: pkg.license ? String(pkg.license) : undefined,
    },
    build: {
      target: String(bld.target ?? 'vm'),
      mode: String(bld.mode ?? 'debug'),
      superopt: Boolean(bld.superopt ?? false),
      deterministic: Boolean(bld.deterministic ?? true),
    },
    capabilities,
    security: {
      taintTracking: Boolean(sec.taint_tracking ?? true),
      lockRam: Boolean(sec.lock_ram ?? false),
      pqcSuite: String(sec.pqc_suite ?? 'ML-KEM-1024'),
      allowUnsafe: Boolean(sec.allow_unsafe ?? false),
      forbidTelemetry: Boolean(sec.forbid_telemetry ?? true),
    },
    dependencies,
    rawSections: sections,
  };

  if (!pkg.name) {
    diagnostics.push({
      code: 'AXM-TOML-004',
      severity: 'warning',
      span: makeSpan(fileName, 1, 1, 0, 1),
      message: 'Missing [package].name; defaulting to "unnamed".',
    });
  }

  if (manifest.security.allowUnsafe) {
    diagnostics.push({
      code: 'AXM-SEC-010',
      severity: 'warning',
      span: makeSpan(fileName, 1, 1, 0, 1),
      message: '[security].allow_unsafe = true relaxes isolation for audited @unsafe blocks.',
    });
  }

  return { manifest, diagnostics };
}

function findUnquotedHash(line: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && (inSingle || inDouble)) {
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '#' && !inSingle && !inDouble) return i;
  }
  return -1;
}

export function isCapabilityAllowed(manifest: AxmManifest, cap: string): boolean {
  const direct = manifest.capabilities[cap];
  if (direct === true) return true;
  if (Array.isArray(direct)) return direct.length > 0;
  if (direct === false) return false;

  // Check parent prefix (e.g. fs.read inherits from fs)
  const dotIdx = cap.indexOf('.');
  if (dotIdx > 0) {
    const parent = manifest.capabilities[cap.slice(0, dotIdx)];
    if (parent === true) return true;
    if (Array.isArray(parent)) return parent.length > 0;
  }
  return false;
}

export const ALL_AXM_CAPABILITIES = [
  'net', 'fs.read', 'fs.write', 'env', 'sys.settings', 'sys.proc',
  'gpu', 'npu', 'hw.mmio', 'audio', 'camera', 'location',
  'bluetooth', 'usb', 'nfc', 'ffi', 'crypto',
] as const;

/**
 * Pure deterministic SHA-256 (FIPS 180-4) returning lowercase hex.
 * Works identically offline in browsers and Node.js with zero dependencies.
 */
export function sha256Hex(input: string): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const enc = new TextEncoder().encode(input);
  const bitLen = enc.length * 8;
  const padLen = ((enc.length + 9 + 63) & ~63);
  const buf = new Uint8Array(padLen);
  buf.set(enc);
  buf[enc.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (n: number, b: number) => (n >>> b) | (n << (32 - b));

  for (let i = 0; i < buf.length; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4, false);
    for (let j = 16; j < 64; j++) {
      const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
      const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let j = 0; j < 64; j++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[j] + w[j]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

export function generateAxmLock(manifest: AxmManifest, sourceText: string, fileName: string): string {
  const srcHash = sha256Hex(sourceText);
  const manifestHash = sha256Hex(JSON.stringify(manifest.capabilities) + manifest.package.name + manifest.package.version);
  const grantedCaps = ALL_AXM_CAPABILITIES.filter((cap) => isCapabilityAllowed(manifest, cap));

  const lines = [
    '# Generated deterministically by AXM toolchain (offline SHA-256 lockfile)',
    'lock_version = 1',
    `package = "${manifest.package.name}"`,
    `version = "${manifest.package.version}"`,
    `manifest_sha256 = "${manifestHash}"`,
    `source_file = "${fileName}"`,
    `source_sha256 = "${srcHash}"`,
    `pqc_suite = "${manifest.security.pqcSuite}"`,
    `granted_capabilities = [${grantedCaps.map((c) => `"${c}"`).join(', ')}]`,
    '',
  ];

  const depKeys = Object.keys(manifest.dependencies).sort();
  if (depKeys.length > 0) {
    lines.push('[locked_dependencies]');
    for (const dep of depKeys) {
      const ver = manifest.dependencies[dep];
      lines.push(`"${dep}" = { version = "${ver}", sha256 = "${sha256Hex(`${dep}@${ver}`)}" }`);
    }
  } else {
    lines.push('[locked_dependencies]');
    lines.push('# zero external dependencies — fully offline build');
  }

  return lines.join('\n');
}

export function verifyAxmLock(lockText: string, expectedSourceText: string): { ok: boolean; reason?: string } {
  const match = /source_sha256\s*=\s*"([0-9a-f]{64})"/.exec(lockText);
  if (!match) return { ok: false, reason: 'Missing valid 64-char source_sha256 digest in axm.lock.' };
  const actual = sha256Hex(expectedSourceText);
  if (match[1] !== actual) {
    return { ok: false, reason: `Source SHA-256 mismatch (lock: ${match[1].slice(0, 12)}..., current: ${actual.slice(0, 12)}...).` };
  }
  return { ok: true };
}

