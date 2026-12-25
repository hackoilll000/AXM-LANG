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
