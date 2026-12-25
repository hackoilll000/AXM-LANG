//! AXM Project Manifest (`axm.toml`), Lockfile (`axm.lock`), and FIPS 180-4 SHA-256.

use axm_diag::{Diagnostic, LineIndex, Severity};
use std::collections::BTreeMap;

/// All 17 zero-trust capabilities recognized by AXM v4.0.
pub const ALL_CAPABILITIES: &[&str] = &[
    "net",
    "fs.read",
    "fs.write",
    "env",
    "sys.settings",
    "sys.proc",
    "gpu",
    "npu",
    "hw.mmio",
    "audio",
    "camera",
    "location",
    "bluetooth",
    "usb",
    "nfc",
    "ffi",
    "crypto",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackageSection {
    pub name: String,
    pub version: String,
    pub edition: String,
    pub entry: String,
    pub license: Option<String>,
    pub authors: Vec<String>,
}

impl Default for PackageSection {
    fn default() -> Self {
        Self {
            name: "axm_app".to_string(),
            version: "0.1.0".to_string(),
            edition: "2026".to_string(),
            entry: "src/main.axm".to_string(),
            license: Some("Apache-2.0".to_string()),
            authors: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildSection {
    pub target: String,
    pub mode: String,
    pub superopt: bool,
    pub deterministic: bool,
}

impl Default for BuildSection {
    fn default() -> Self {
        Self {
            target: "native".to_string(),
            mode: "release".to_string(),
            superopt: true,
            deterministic: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CapabilitiesSection {
    pub net: bool,
    pub fs_read: Vec<String>,
    pub fs_write: Vec<String>,
    pub env: bool,
    pub sys_settings: bool,
    pub sys_proc: bool,
    pub gpu: bool,
    pub npu: bool,
    pub hw_mmio: bool,
    pub audio: bool,
    pub camera: bool,
    pub location: bool,
    pub bluetooth: bool,
    pub usb: bool,
    pub nfc: bool,
    pub ffi: bool,
    pub crypto: bool,
}

impl CapabilitiesSection {
    /// Checks whether a capability name is granted by this manifest.
    pub fn allows(&self, cap: &str) -> bool {
        match cap {
            "net" => self.net,
            "fs.read" => !self.fs_read.is_empty(),
            "fs.write" => !self.fs_write.is_empty(),
            "env" => self.env,
            "sys.settings" => self.sys_settings,
            "sys.proc" => self.sys_proc,
            "gpu" => self.gpu,
            "npu" => self.npu,
            "hw.mmio" => self.hw_mmio,
            "audio" => self.audio,
            "camera" => self.camera,
            "location" => self.location,
            "bluetooth" => self.bluetooth,
            "usb" => self.usb,
            "nfc" => self.nfc,
            "ffi" => self.ffi,
            "crypto" => self.crypto,
            _ => false,
        }
    }

    pub fn enabled_list(&self) -> Vec<&'static str> {
        ALL_CAPABILITIES
            .iter()
            .copied()
            .filter(|c| self.allows(c))
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecuritySection {
    pub taint_tracking: bool,
    pub lock_ram: bool,
    pub pqc_suite: String,
    pub allow_unsafe: bool,
    pub forbid_telemetry: bool,
}

impl Default for SecuritySection {
    fn default() -> Self {
        Self {
            taint_tracking: true,
            lock_ram: true,
            pqc_suite: "ML-KEM-1024".to_string(),
            allow_unsafe: false,
            forbid_telemetry: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Manifest {
    pub package: PackageSection,
    pub build: BuildSection,
    pub capabilities: CapabilitiesSection,
    pub security: SecuritySection,
    pub dependencies: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
pub struct ParseManifestResult {
    pub manifest: Manifest,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TomlVal {
    Str(String),
    Bool(bool),
    Int(i64),
    Array(Vec<String>),
}

/// Parses an `axm.toml` manifest with exact source spans and diagnostics.
pub fn parse_axm_toml(source: &str, file_name: &str) -> ParseManifestResult {
    let mut manifest = Manifest::default();
    let mut diagnostics = Vec::new();
    let line_idx = LineIndex::new(source);
    let mut section = String::new();
    let mut byte_offset = 0usize;

    for raw_line in source.split('\n') {
        let line_len = raw_line.len();
        let trimmed = strip_toml_comment(raw_line).trim();
        let span = line_idx.span(file_name, source, byte_offset, byte_offset + line_len);

        if trimmed.is_empty() {
            byte_offset += line_len + 1;
            continue;
        }

        // Section header: [package], [capabilities], etc.
        if trimmed.starts_with('[') && trimmed.ends_with(']') && !trimmed.starts_with("[[") {
            let name = trimmed[1..trimmed.len() - 1].trim();
            if name.is_empty() {
                diagnostics.push(Diagnostic::new(
                    "AXM-TOML-001",
                    Severity::Error,
                    span,
                    "Empty TOML section header `[]`.",
                ));
            } else {
                section = name.to_string();
            }
            byte_offset += line_len + 1;
            continue;
        }

        let Some(eq_pos) = find_top_level_eq(trimmed) else {
            diagnostics.push(Diagnostic::new(
                "AXM-TOML-001",
                Severity::Error,
                span,
                format!("Expected `key = value` in axm.toml, found `{trimmed}`."),
            ));
            byte_offset += line_len + 1;
            continue;
        };

        let key = trimmed[..eq_pos].trim().trim_matches('"');
        let raw_val = trimmed[eq_pos + 1..].trim();
        let val = match parse_toml_value(raw_val) {
            Ok(v) => v,
            Err(msg) => {
                diagnostics.push(Diagnostic::new(
                    "AXM-TOML-002",
                    Severity::Error,
                    span,
                    format!("Invalid value for `{key}`: {msg}"),
                ));
                byte_offset += line_len + 1;
                continue;
            }
        };

        apply_entry(&mut manifest, &section, key, val, span, &mut diagnostics);
        byte_offset += line_len + 1;
    }

    if manifest.security.allow_unsafe {
        diagnostics.push(
            Diagnostic::new(
                "AXM-SEC-010",
                Severity::Warning,
                line_idx.span(file_name, source, 0, 0),
                "`security.allow_unsafe = true` weakens zero-trust memory guarantees.",
            )
            .with_hint("Set `allow_unsafe = false` unless audited FFI/MMIO code requires it."),
        );
    }

    ParseManifestResult {
        manifest,
        diagnostics,
    }
}

fn strip_toml_comment(line: &str) -> &str {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (i, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_double {
            if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
        } else if in_single {
            if ch == '\'' {
                in_single = false;
            }
        } else {
            match ch {
                '"' => in_double = true,
                '\'' => in_single = true,
                '#' => return &line[..i],
                _ => {}
            }
        }
    }
    line
}

fn find_top_level_eq(line: &str) -> Option<usize> {
    let mut in_double = false;
    let mut in_single = false;
    for (i, ch) in line.char_indices() {
        match ch {
            '"' if !in_single => in_double = !in_double,
            '\'' if !in_double => in_single = !in_single,
            '=' if !in_double && !in_single => return Some(i),
            _ => {}
        }
    }
    None
}

fn parse_toml_value(raw: &str) -> Result<TomlVal, String> {
    if raw == "true" {
        return Ok(TomlVal::Bool(true));
    }
    if raw == "false" {
        return Ok(TomlVal::Bool(false));
    }
    if (raw.starts_with('"') && raw.ends_with('"') && raw.len() >= 2)
        || (raw.starts_with('\'') && raw.ends_with('\'') && raw.len() >= 2)
    {
        return Ok(TomlVal::Str(unescape_basic_str(&raw[1..raw.len() - 1])));
    }
    if raw.starts_with('[') && raw.ends_with(']') {
        let inner = raw[1..raw.len() - 1].trim();
        if inner.is_empty() {
            return Ok(TomlVal::Array(Vec::new()));
        }
        let mut items = Vec::new();
        for part in split_array_items(inner) {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            if (p.starts_with('"') && p.ends_with('"') && p.len() >= 2)
                || (p.starts_with('\'') && p.ends_with('\'') && p.len() >= 2)
            {
                items.push(unescape_basic_str(&p[1..p.len() - 1]));
            } else {
                return Err(format!("expected quoted string inside array, found `{p}`"));
            }
        }
        return Ok(TomlVal::Array(items));
    }
    if raw.starts_with('{') && raw.ends_with('}') {
        // Inline dependency table e.g. { version = "1.0.0" }
        return Ok(TomlVal::Str(raw.to_string()));
    }
    if let Ok(n) = raw.replace('_', "").parse::<i64>() {
        return Ok(TomlVal::Int(n));
    }
    Err(format!("unsupported TOML literal `{raw}`"))
}

fn unescape_basic_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn split_array_items(inner: &str) -> Vec<&str> {
    let mut items = Vec::new();
    let mut start = 0usize;
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (i, ch) in inner.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match ch {
            '\\' if in_double => escaped = true,
            '"' if !in_single => in_double = !in_double,
            '\'' if !in_double => in_single = !in_single,
            ',' if !in_double && !in_single => {
                items.push(&inner[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    items.push(&inner[start..]);
    items
}

fn as_bool(v: &TomlVal) -> Option<bool> {
    match v {
        TomlVal::Bool(b) => Some(*b),
        _ => None,
    }
}

fn as_str(v: &TomlVal) -> Option<String> {
    match v {
        TomlVal::Str(s) => Some(s.clone()),
        TomlVal::Int(n) => Some(n.to_string()),
        _ => None,
    }
}

fn as_str_list(v: &TomlVal) -> Option<Vec<String>> {
    match v {
        TomlVal::Array(a) => Some(a.clone()),
        TomlVal::Bool(false) => Some(Vec::new()),
        TomlVal::Bool(true) => Some(vec![".".to_string()]),
        _ => None,
    }
}

fn apply_entry(
    manifest: &mut Manifest,
    section: &str,
    key: &str,
    val: TomlVal,
    span: axm_diag::Span,
    diagnostics: &mut Vec<Diagnostic>,
) {
    match section {
        "package" => match key {
            "name" => {
                if let Some(s) = as_str(&val) {
                    manifest.package.name = s;
                }
            }
            "version" => {
                if let Some(s) = as_str(&val) {
                    manifest.package.version = s;
                }
            }
            "edition" => {
                if let Some(s) = as_str(&val) {
                    manifest.package.edition = s;
                }
            }
            "entry" => {
                if let Some(s) = as_str(&val) {
                    manifest.package.entry = s;
                }
            }
            "license" => manifest.package.license = as_str(&val),
            "authors" => {
                if let Some(a) = as_str_list(&val) {
                    manifest.package.authors = a;
                }
            }
            _ => diagnostics.push(Diagnostic::new(
                "AXM-TOML-003",
                Severity::Warning,
                span,
                format!("Unknown key `{key}` in [package]."),
            )),
        },
        "build" => match key {
            "target" => {
                if let Some(s) = as_str(&val) {
                    manifest.build.target = s;
                }
            }
            "mode" => {
                if let Some(s) = as_str(&val) {
                    manifest.build.mode = s;
                }
            }
            "superopt" => {
                if let Some(b) = as_bool(&val) {
                    manifest.build.superopt = b;
                }
            }
            "deterministic" => {
                if let Some(b) = as_bool(&val) {
                    manifest.build.deterministic = b;
                }
            }
            _ => diagnostics.push(Diagnostic::new(
                "AXM-TOML-003",
                Severity::Warning,
                span,
                format!("Unknown key `{key}` in [build]."),
            )),
        },
        "capabilities" => {
            let err_type = |d: &mut Vec<Diagnostic>, expected: &str| {
                d.push(Diagnostic::new(
                    "AXM-TOML-004",
                    Severity::Error,
                    span.clone(),
                    format!("Capability `{key}` expects {expected}."),
                ));
            };
            match key {
                "fs.read" => match as_str_list(&val) {
                    Some(a) => manifest.capabilities.fs_read = a,
                    None => err_type(diagnostics, "an array of paths or boolean"),
                },
                "fs.write" => match as_str_list(&val) {
                    Some(a) => manifest.capabilities.fs_write = a,
                    None => err_type(diagnostics, "an array of paths or boolean"),
                },
                "net" | "env" | "sys.settings" | "sys.proc" | "gpu" | "npu" | "hw.mmio"
                | "audio" | "camera" | "location" | "bluetooth" | "usb" | "nfc" | "ffi"
                | "crypto" => {
                    let Some(b) = as_bool(&val) else {
                        err_type(diagnostics, "a boolean (true/false)");
                        return;
                    };
                    match key {
                        "net" => manifest.capabilities.net = b,
                        "env" => manifest.capabilities.env = b,
                        "sys.settings" => manifest.capabilities.sys_settings = b,
                        "sys.proc" => manifest.capabilities.sys_proc = b,
                        "gpu" => manifest.capabilities.gpu = b,
                        "npu" => manifest.capabilities.npu = b,
                        "hw.mmio" => manifest.capabilities.hw_mmio = b,
                        "audio" => manifest.capabilities.audio = b,
                        "camera" => manifest.capabilities.camera = b,
                        "location" => manifest.capabilities.location = b,
                        "bluetooth" => manifest.capabilities.bluetooth = b,
                        "usb" => manifest.capabilities.usb = b,
                        "nfc" => manifest.capabilities.nfc = b,
                        "ffi" => manifest.capabilities.ffi = b,
                        "crypto" => manifest.capabilities.crypto = b,
                        _ => {}
                    }
                }
                _ => diagnostics.push(Diagnostic::new(
                    "AXM-TOML-004",
                    Severity::Error,
                    span,
                    format!("Unknown capability `{key}` in [capabilities]."),
                )),
            }
        }
        "security" => match key {
            "taint_tracking" => {
                if let Some(b) = as_bool(&val) {
                    manifest.security.taint_tracking = b;
                }
            }
            "lock_ram" => {
                if let Some(b) = as_bool(&val) {
                    manifest.security.lock_ram = b;
                }
            }
            "pqc_suite" => {
                if let Some(s) = as_str(&val) {
                    manifest.security.pqc_suite = s;
                }
            }
            "allow_unsafe" => {
                if let Some(b) = as_bool(&val) {
                    manifest.security.allow_unsafe = b;
                }
            }
            "forbid_telemetry" => {
                if let Some(b) = as_bool(&val) {
                    manifest.security.forbid_telemetry = b;
                }
            }
            _ => diagnostics.push(Diagnostic::new(
                "AXM-TOML-003",
                Severity::Warning,
                span,
                format!("Unknown key `{key}` in [security]."),
            )),
        },
        "dependencies" => {
            if let Some(v) = as_str(&val) {
                manifest.dependencies.insert(key.to_string(), v);
            }
        }
        _ => diagnostics.push(Diagnostic::new(
            "AXM-TOML-003",
            Severity::Warning,
            span,
            format!("Unknown TOML section `[{section}]`."),
        )),
    }
}

/// Real FIPS 180-4 SHA-256 implementation (zero external dependencies).
pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((data.len() + 9 + 63) & !63);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.as_chunks::<64>().0 {
        for (i, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*word);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub fn sha256_hex(data: &[u8]) -> String {
    let digest = sha256_bytes(data);
    let mut s = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(s, "{b:02x}");
    }
    s
}

/// Generates a deterministic `axm.lock` file bound to the source SHA-256 digest.
pub fn generate_lock(manifest: &Manifest, source: &str, entry_file: &str) -> String {
    let source_hash = sha256_hex(source.as_bytes());
    let caps = manifest.capabilities.enabled_list().join(", ");
    let mut out = format!(
        "# Generated by axm-manifest v4.0 (deterministic SHA-256 lockfile)\n\
[lock]\n\
version = 1\n\
package = \"{name}\"\n\
package_version = \"{ver}\"\n\
entry = \"{entry}\"\n\
source_sha256 = \"{hash}\"\n\
pqc_suite = \"{pqc}\"\n\
capabilities = [{caps_quoted}]\n",
        name = manifest.package.name,
        ver = manifest.package.version,
        entry = entry_file,
        hash = source_hash,
        pqc = manifest.security.pqc_suite,
        caps_quoted = if caps.is_empty() {
            String::new()
        } else {
            manifest
                .capabilities
                .enabled_list()
                .iter()
                .map(|c| format!("\"{c}\""))
                .collect::<Vec<_>>()
                .join(", ")
        }
    );
    if !manifest.dependencies.is_empty() {
        out.push_str("\n[dependencies]\n");
        for (k, v) in &manifest.dependencies {
            out.push_str(&format!("{k} = \"{v}\"\n"));
        }
    }
    out
}

/// Verifies `axm.lock`'s `source_sha256` against the current source text.
pub fn verify_lock(lock_content: &str, source: &str) -> Result<(), Box<Diagnostic>> {
    let actual = sha256_hex(source.as_bytes());
    let expected = lock_content
        .lines()
        .find_map(|line| {
            let t = line.trim();
            t.strip_prefix("source_sha256")
                .and_then(|rest| rest.trim().strip_prefix('='))
                .map(|v| v.trim().trim_matches('"'))
        })
        .ok_or_else(|| {
            Box::new(Diagnostic::new(
                "AXM-TOML-004",
                Severity::Error,
                axm_diag::Span::synthetic("axm.lock"),
                "Lockfile is missing `source_sha256` digest.",
            ))
        })?;

    if expected == actual {
        Ok(())
    } else {
        Err(Box::new(
            Diagnostic::new(
                "AXM-SEC-010",
                Severity::Error,
                axm_diag::Span::synthetic("axm.lock"),
                format!("SHA-256 mismatch: expected `{expected}`, computed `{actual}`."),
            )
            .with_hint("Regenerate axm.lock after reviewing source modifications."),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn parses_full_manifest_and_capabilities() {
        let toml = r#"
[package]
name = "futuresafe"
version = "4.0.0"
authors = ["AYUSH MONDAL (YT: TRB FIREOPS)"]
entry = "examples/01_futuresafe_app.axm"

[build]
target = "native"
mode = "release"
superopt = true

[capabilities]
crypto = true
fs.read = ["./vault"]
fs.write = ["./vault"]
net = false
gpu = true
npu = false
ffi = false

[security]
taint_tracking = true
lock_ram = true
pqc_suite = "ML-KEM-1024"
allow_unsafe = false

[dependencies]
axm_crypto = "4.0.0"
"#;
        let res = parse_axm_toml(toml, "axm.toml");
        assert!(res.diagnostics.is_empty(), "{:?}", res.diagnostics);
        assert_eq!(res.manifest.package.name, "futuresafe");
        assert!(res.manifest.capabilities.allows("crypto"));
        assert!(res.manifest.capabilities.allows("fs.write"));
        assert!(!res.manifest.capabilities.allows("net"));
        assert_eq!(
            res.manifest.dependencies.get("axm_crypto").map(String::as_str),
            Some("4.0.0")
        );
    }

    #[test]
    fn rejects_unknown_capability_and_warns_unsafe() {
        let toml = "[capabilities]\nteleport = true\n[security]\nallow_unsafe = true\n";
        let res = parse_axm_toml(toml, "axm.toml");
        assert!(res.diagnostics.iter().any(|d| d.code == "AXM-TOML-004"));
        assert!(res.diagnostics.iter().any(|d| d.code == "AXM-SEC-010"));
    }

    #[test]
    fn lockfile_roundtrip_and_tamper_detection() {
        let m = Manifest::default();
        let src = "fn main() -> i32 { return 0 }";
        let lock = generate_lock(&m, src, "main.axm");
        assert!(verify_lock(&lock, src).is_ok());
        assert!(verify_lock(&lock, "fn main() -> i32 { return 1 }").is_err());
    }
}
