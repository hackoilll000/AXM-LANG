//! AXM Diagnostics Engine (`axm-diag`)
//! Exact UTF-8 byte/line/column source spans, colored `ariadne`-style terminal
//! rendering, and strict JSON output (`--format=json`) with `security_trace`
//! and `auto_fix_patch`.

use std::fmt::Write as _;

/// Diagnostic severity level.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
    Info,
    Proof,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Error => "error",
            Severity::Warning => "warning",
            Severity::Info => "info",
            Severity::Proof => "proof",
        }
    }

    pub fn upper(self) -> &'static str {
        match self {
            Severity::Error => "ERROR",
            Severity::Warning => "WARNING",
            Severity::Info => "INFO",
            Severity::Proof => "PROOF",
        }
    }
}

/// Exact UTF-8 source span with both byte offsets and 1-based line/column positions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Span {
    pub file: String,
    pub start: usize,
    pub end: usize,
    pub line: usize,
    pub column: usize,
    pub end_line: usize,
    pub end_column: usize,
}

impl Span {
    pub fn new(
        file: impl Into<String>,
        start: usize,
        end: usize,
        line: usize,
        column: usize,
        end_line: usize,
        end_column: usize,
    ) -> Self {
        Self {
            file: file.into(),
            start,
            end: end.max(start),
            line: line.max(1),
            column: column.max(1),
            end_line: end_line.max(line.max(1)),
            end_column: end_column.max(1),
        }
    }

    pub fn synthetic(file: impl Into<String>) -> Self {
        Self::new(file, 0, 0, 1, 1, 1, 1)
    }

    pub fn merge(&self, other: &Span) -> Span {
        let (start, line, column) = if self.start <= other.start {
            (self.start, self.line, self.column)
        } else {
            (other.start, other.line, other.column)
        };
        let (end, end_line, end_column) = if self.end >= other.end {
            (self.end, self.end_line, self.end_column)
        } else {
            (other.end, other.end_line, other.end_column)
        };
        Span {
            file: self.file.clone(),
            start,
            end,
            line,
            column,
            end_line,
            end_column,
        }
    }

    pub fn length(&self) -> usize {
        self.end.saturating_sub(self.start)
    }
}

/// Machine-applicable auto-fix patch for CLI and AI agents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoFixPatch {
    pub description: String,
    pub replacement: String,
    pub span: Span,
}

/// Compiler diagnostic record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub code: String,
    pub severity: Severity,
    pub span: Span,
    pub message: String,
    pub hint: Option<String>,
    pub security_trace: Vec<String>,
    pub auto_fix_patch: Option<AutoFixPatch>,
}

impl Diagnostic {
    pub fn new(
        code: impl Into<String>,
        severity: Severity,
        span: Span,
        message: impl Into<String>,
    ) -> Self {
        Self {
            code: code.into(),
            severity,
            span,
            message: message.into(),
            hint: None,
            security_trace: Vec::new(),
            auto_fix_patch: None,
        }
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn with_security_trace(mut self, trace: Vec<String>) -> Self {
        self.security_trace = trace;
        self
    }

    pub fn with_patch(mut self, patch: AutoFixPatch) -> Self {
        self.auto_fix_patch = Some(patch);
        self
    }
}

/// Precomputed byte-offset index for O(log N) line/column resolution.
#[derive(Debug, Clone)]
pub struct LineIndex {
    line_starts: Vec<usize>,
}

impl LineIndex {
    pub fn new(source: &str) -> Self {
        let mut line_starts = vec![0];
        for (i, b) in source.bytes().enumerate() {
            if b == b'\n' {
                line_starts.push(i + 1);
            }
        }
        Self { line_starts }
    }

    /// Returns 1-based `(line, column)` where column counts Unicode scalar values.
    pub fn line_col(&self, source: &str, byte_offset: usize) -> (usize, usize) {
        let clamped = byte_offset.min(source.len());
        let idx = match self.line_starts.binary_search(&clamped) {
            Ok(i) => i,
            Err(i) => i.saturating_sub(1),
        };
        let line_start = self.line_starts[idx];
        let col = source[line_start..clamped].chars().count() + 1;
        (idx + 1, col)
    }

    pub fn span(&self, file: &str, source: &str, start: usize, end: usize) -> Span {
        let (line, column) = self.line_col(source, start);
        let (end_line, end_column) = self.line_col(source, end.max(start));
        Span::new(file, start, end, line, column, end_line, end_column)
    }
}

/// Renders diagnostics in an `ariadne`-style box-drawn terminal format.
pub fn render_human(diagnostics: &[Diagnostic], source: &str, use_color: bool) -> String {
    if diagnostics.is_empty() {
        return "0 errors, 0 warnings — verification passed.".to_string();
    }

    let lines: Vec<&str> = source.split('\n').collect();
    let mut out = String::new();
    let reset = if use_color { "\x1b[0m" } else { "" };
    let dim = if use_color { "\x1b[2m" } else { "" };

    for d in diagnostics {
        let color = if !use_color {
            ""
        } else {
            match d.severity {
                Severity::Error => "\x1b[31;1m",
                Severity::Warning => "\x1b[33;1m",
                Severity::Info => "\x1b[36;1m",
                Severity::Proof => "\x1b[32;1m",
            }
        };

        let _ = writeln!(
            out,
            "{color}[{code}] {sev}{reset}: {msg}",
            code = d.code,
            sev = d.severity.upper(),
            msg = d.message
        );
        let gutter_width = d.span.end_line.to_string().len().max(2);
        let pad = " ".repeat(gutter_width);
        let _ = writeln!(
            out,
            "{dim}{pad}╭─[{file}:{line}:{col}]{reset}",
            file = d.span.file,
            line = d.span.line,
            col = d.span.column
        );
        let _ = writeln!(out, "{dim}{pad}│{reset}");

        if let Some(src_line) = lines.get(d.span.line.saturating_sub(1)) {
            let line_clean = src_line.trim_end_matches('\r');
            let _ = writeln!(
                out,
                "{dim}{ln:>w$} │{reset} {text}",
                ln = d.span.line,
                w = gutter_width,
                text = line_clean
            );
            let col_idx = d.span.column.saturating_sub(1);
            let caret_len = if d.span.end_line == d.span.line {
                d.span.end_column.saturating_sub(d.span.column).max(1)
            } else {
                line_clean.chars().count().saturating_sub(col_idx).max(1)
            };
            let _ = writeln!(
                out,
                "{dim}{pad}│{reset} {spaces}{color}{carets}{reset}",
                spaces = " ".repeat(col_idx),
                carets = "^".repeat(caret_len)
            );
        }

        if !d.security_trace.is_empty() {
            let _ = writeln!(out, "{dim}{pad}│ security trace:{reset}");
            for step in &d.security_trace {
                let _ = writeln!(out, "{dim}{pad}│   - {step}{reset}");
            }
        }
        if let Some(hint) = &d.hint {
            let _ = writeln!(out, "{dim}{pad}│ hint:{reset} {hint}");
        }
        if let Some(patch) = &d.auto_fix_patch {
            let _ = writeln!(
                out,
                "{dim}{pad}│ fix:{reset} {} -> `{}`",
                patch.description, patch.replacement
            );
        }
        let _ = writeln!(out, "{dim}{pad}╰───{reset}\n");
    }

    let errs = diagnostics
        .iter()
        .filter(|d| d.severity == Severity::Error)
        .count();
    let warns = diagnostics
        .iter()
        .filter(|d| d.severity == Severity::Warning)
        .count();
    let proofs = diagnostics
        .iter()
        .filter(|d| d.severity == Severity::Proof)
        .count();
    let _ = write!(
        out,
        "Summary: {errs} error(s), {warns} warning(s), {proofs} proof(s), {} total.",
        diagnostics.len()
    );
    out
}

/// Escapes a string according to RFC 8259 JSON rules.
pub fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    out.push('"');
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn render_span_json(s: &Span) -> String {
    format!(
        "{{\"file\":{},\"start\":{},\"end\":{},\"line\":{},\"column\":{},\"end_line\":{},\"end_column\":{}}}",
        json_escape(&s.file),
        s.start,
        s.end,
        s.line,
        s.column,
        s.end_line,
        s.end_column
    )
}

/// Renders diagnostics as strict JSON matching `--format=json`.
pub fn render_json(diagnostics: &[Diagnostic]) -> String {
    let mut out = String::from("[\n");
    for (idx, d) in diagnostics.iter().enumerate() {
        if idx > 0 {
            out.push_str(",\n");
        }
        let trace_items: Vec<String> = d.security_trace.iter().map(|s| json_escape(s)).collect();
        let _ = write!(
            out,
            "  {{\n    \"code\": {},\n    \"severity\": {},\n    \"span\": {},\n    \"message\": {},\n    \"security_trace\": [{}]",
            json_escape(&d.code),
            json_escape(d.severity.as_str()),
            render_span_json(&d.span),
            json_escape(&d.message),
            trace_items.join(", ")
        );
        if let Some(hint) = &d.hint {
            let _ = write!(out, ",\n    \"hint\": {}", json_escape(hint));
        }
        if let Some(patch) = &d.auto_fix_patch {
            let _ = write!(
                out,
                ",\n    \"auto_fix_patch\": {{\"description\":{},\"replacement\":{},\"span\":{}}}",
                json_escape(&patch.description),
                json_escape(&patch.replacement),
                render_span_json(&patch.span)
            );
        }
        out.push_str("\n  }");
    }
    out.push_str("\n]");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_index_handles_utf8_and_multiline() {
        let src = "let a = 1\nlet café = \"hi\"\nreturn a";
        let idx = LineIndex::new(src);
        let cafe_byte = src.find("café").unwrap();
        let end_byte = cafe_byte + "café".len();
        let span = idx.span("main.axm", src, cafe_byte, end_byte);
        assert_eq!(span.line, 2);
        assert_eq!(span.column, 5);
        assert_eq!(span.end_line, 2);
        assert_eq!(span.end_column, 9);
    }

    #[test]
    fn render_human_formats_box_and_trace() {
        let src = "fn leak() {\n  net.send(secret)\n}";
        let span = Span::new("app.axm", 14, 30, 2, 3, 2, 19);
        let diag = Diagnostic::new("AXM-SEC-201", Severity::Error, span.clone(), "taint leak")
            .with_hint("wrap in encrypt()")
            .with_security_trace(vec!["origin: secret".to_string(), "sink: net.send".to_string()])
            .with_patch(AutoFixPatch {
                description: "encrypt secret".to_string(),
                replacement: "net.send(encrypt(secret, ML_KEM_1024))".to_string(),
                span,
            });
        let rendered = render_human(&[diag], src, false);
        assert!(rendered.contains("[AXM-SEC-201] ERROR"));
        assert!(rendered.contains("╭─[app.axm:2:3]"));
        assert!(rendered.contains("security trace:"));
        assert!(rendered.contains("origin: secret"));
        assert!(rendered.contains("Summary: 1 error(s), 0 warning(s), 0 proof(s), 1 total."));
    }

    #[test]
    fn render_json_escapes_and_includes_patch() {
        let span = Span::new("x.axm", 0, 5, 1, 1, 1, 6);
        let diag = Diagnostic::new("AXM-CAP-102", Severity::Error, span.clone(), "bad \"cap\"\nline")
            .with_security_trace(vec!["call: net.send".to_string()])
            .with_patch(AutoFixPatch {
                description: "enable net".to_string(),
                replacement: "net = true".to_string(),
                span,
            });
        let json = render_json(&[diag]);
        assert!(json.contains("\"code\": \"AXM-CAP-102\""));
        assert!(json.contains("\"severity\": \"error\""));
        assert!(json.contains("bad \\\"cap\\\"\\nline"));
        assert!(json.contains("\"security_trace\": [\"call: net.send\"]"));
        assert!(json.contains("\"auto_fix_patch\""));
    }

    #[test]
    fn render_human_empty_reports_pass() {
        assert_eq!(
            render_human(&[], "", true),
            "0 errors, 0 warnings — verification passed."
        );
    }

    #[test]
    fn span_merge_combines_bounds() {
        let a = Span::new("a.axm", 4, 10, 1, 5, 1, 11);
        let b = Span::new("a.axm", 20, 35, 2, 3, 2, 18);
        let m = a.merge(&b);
        assert_eq!(m.start, 4);
        assert_eq!(m.end, 35);
        assert_eq!(m.line, 1);
        assert_eq!(m.end_line, 2);
    }
}
