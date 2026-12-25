//! Zero-copy UTF-8 lexer for AXM v4.0 (`axm-lexer`).
//! Supports comments (`#`, `##...##`, `///`), arbitrary bit-widths (`u1..=u4096`, `i1..=i4096`),
//! colors (`#hex`, `oklch(...)`), domain units (`px`, `rem`, `dvh`, `ns`, `ms`, `MHz`, `GHz`,
//! `deg`, `KB`, `GB`, ...), interpolated/raw/byte/regex/multiline strings, and full error spans.

use axm_diag::{Diagnostic, LineIndex, Severity, Span};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenKind {
    Ident,
    Keyword,
    BitType,
    Number,
    DomainLit,
    ColorLit,
    StringLit,
    InterpString,
    RawString,
    ByteString,
    RegexLit,
    DocComment,
    Op,
    Punct,
    At,
    Newline,
    Eof,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token<'a> {
    pub kind: TokenKind,
    pub lexeme: &'a str,
    pub span: Span,
}

#[derive(Debug, Clone)]
pub struct LexResult<'a> {
    pub tokens: Vec<Token<'a>>,
    pub diagnostics: Vec<Diagnostic>,
}

const KEYWORDS: &[&str] = &[
    "app", "site", "fn", "pub", "let", "mut", "const", "type", "struct", "enum", "trait", "impl",
    "where", "if", "else", "while", "for", "par_for", "in", "loop", "match", "return", "defer",
    "break", "continue", "async", "await", "uses", "require", "ensure", "invariant", "prove",
    "import", "extern", "true", "false", "null", "self", "as", "view", "style", "theme", "i18n",
    "route", "server", "api", "query", "game", "component", "system", "chip", "circuit", "comb",
    "sync", "fsm", "mem", "inout", "wire", "reg", "out", "state", "heading", "text", "input",
    "button", "list", "layout", "gate", "vault", "crud", "auth",
];

const DOMAIN_UNITS: &[&str] = &[
    "dvh", "dvw", "rem", "GHz", "MHz", "kHz", "Hz", "deg", "rad", "px", "em", "vh", "vw", "fr",
    "ps", "ns", "us", "ms", "KB", "MB", "GB", "TB", "B", "s", "%",
];

pub fn is_keyword(word: &str) -> bool {
    KEYWORDS.contains(&word)
}

/// Checks if an identifier is an arbitrary bit-width integer type (`u1..=u4096` / `i1..=i4096`).
fn classify_bit_width(word: &str) -> Option<Result<(), u32>> {
    let bytes = word.as_bytes();
    if bytes.len() < 2 {
        return None;
    }
    if bytes[0] != b'u' && bytes[0] != b'i' {
        return None;
    }
    if !bytes[1..].iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let width = word[1..].parse::<u32>().unwrap_or(0);
    if (1..=4096).contains(&width) {
        Some(Ok(()))
    } else {
        Some(Err(width))
    }
}

/// Lexes UTF-8 AXM source without copying token lexemes.
pub fn lex<'a>(source: &'a str, file_name: &str) -> LexResult<'a> {
    let idx = LineIndex::new(source);
    let bytes = source.as_bytes();
    let len = bytes.len();
    let mut pos = 0usize;
    let mut tokens: Vec<Token<'a>> = Vec::new();
    let mut diagnostics: Vec<Diagnostic> = Vec::new();

    while pos < len {
        let b = bytes[pos];

        // Horizontal whitespace
        if b == b' ' || b == b'\t' || b == b'\r' {
            pos += 1;
            continue;
        }

        // Newline (preserve for statement termination)
        if b == b'\n' {
            let span = idx.span(file_name, source, pos, pos + 1);
            if !matches!(tokens.last().map(|t| t.kind), Some(TokenKind::Newline) | None) {
                tokens.push(Token {
                    kind: TokenKind::Newline,
                    lexeme: &source[pos..pos + 1],
                    span,
                });
            }
            pos += 1;
            continue;
        }

        // Doc comment `/// ...`
        if b == b'/' && pos + 2 < len && bytes[pos + 1] == b'/' && bytes[pos + 2] == b'/' {
            let start = pos;
            while pos < len && bytes[pos] != b'\n' {
                pos += 1;
            }
            let span = idx.span(file_name, source, start, pos);
            tokens.push(Token {
                kind: TokenKind::DocComment,
                lexeme: &source[start..pos],
                span,
            });
            continue;
        }

        // Block comment `## ... ##` or line comment `# ...` or hex color `#RRGGBB`
        if b == b'#' {
            if pos + 1 < len && bytes[pos + 1] == b'#' {
                let start = pos;
                pos += 2;
                let mut closed = false;
                while pos + 1 < len {
                    if bytes[pos] == b'#' && bytes[pos + 1] == b'#' {
                        pos += 2;
                        closed = true;
                        break;
                    }
                    pos += 1;
                }
                if !closed {
                    pos = len;
                    let span = idx.span(file_name, source, start, pos);
                    diagnostics.push(
                        Diagnostic::new(
                            "AXM-LEX-001",
                            Severity::Error,
                            span,
                            "Unterminated block comment `## ... ##`.",
                        )
                        .with_hint("Close the block comment with `##`."),
                    );
                }
                continue;
            }

            // Hex color literal `#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`
            let mut hex_end = pos + 1;
            while hex_end < len && bytes[hex_end].is_ascii_hexdigit() {
                hex_end += 1;
            }
            let hex_len = hex_end - (pos + 1);
            let boundary_ok = hex_end == len
                || !(bytes[hex_end].is_ascii_alphanumeric() || bytes[hex_end] == b'_');
            if matches!(hex_len, 3 | 4 | 6 | 8) && boundary_ok {
                let span = idx.span(file_name, source, pos, hex_end);
                tokens.push(Token {
                    kind: TokenKind::ColorLit,
                    lexeme: &source[pos..hex_end],
                    span,
                });
                pos = hex_end;
                continue;
            }

            // Line comment `# ...`
            while pos < len && bytes[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }

        // Prefixed strings: `r"..."`, `b"..."`, `re"..."`
        if (b == b'r' || b == b'b') && pos + 1 < len && bytes[pos + 1] == b'"' {
            let start = pos;
            let kind = if b == b'r' {
                TokenKind::RawString
            } else {
                TokenKind::ByteString
            };
            pos += 2;
            let ok = scan_quoted_string(bytes, &mut pos, b == b'b');
            let span = idx.span(file_name, source, start, pos);
            if !ok {
                diagnostics.push(Diagnostic::new(
                    "AXM-LEX-002",
                    Severity::Error,
                    span.clone(),
                    "Unterminated prefixed string literal.",
                ));
            }
            tokens.push(Token {
                kind,
                lexeme: &source[start..pos],
                span,
            });
            continue;
        }
        if b == b'r' && pos + 2 < len && bytes[pos + 1] == b'e' && bytes[pos + 2] == b'"' {
            let start = pos;
            pos += 3;
            let ok = scan_quoted_string(bytes, &mut pos, true);
            let span = idx.span(file_name, source, start, pos);
            if !ok {
                diagnostics.push(Diagnostic::new(
                    "AXM-LEX-003",
                    Severity::Error,
                    span.clone(),
                    "Unterminated regex literal `re\"...\"`.",
                ));
            }
            tokens.push(Token {
                kind: TokenKind::RegexLit,
                lexeme: &source[start..pos],
                span,
            });
            continue;
        }

        // Multiline or regular/interpolated string `"..."` / `"""..."""`
        if b == b'"' {
            let start = pos;
            if pos + 2 < len && bytes[pos + 1] == b'"' && bytes[pos + 2] == b'"' {
                pos += 3;
                let mut closed = false;
                while pos + 2 < len {
                    if bytes[pos] == b'"' && bytes[pos + 1] == b'"' && bytes[pos + 2] == b'"' {
                        pos += 3;
                        closed = true;
                        break;
                    }
                    pos += 1;
                }
                if !closed {
                    pos = len;
                    let span = idx.span(file_name, source, start, pos);
                    diagnostics.push(Diagnostic::new(
                        "AXM-LEX-002",
                        Severity::Error,
                        span.clone(),
                        "Unterminated multiline string literal `\"\"\"`.",
                    ));
                }
                let span = idx.span(file_name, source, start, pos);
                let kind = if source[start..pos].contains('{') {
                    TokenKind::InterpString
                } else {
                    TokenKind::StringLit
                };
                tokens.push(Token {
                    kind,
                    lexeme: &source[start..pos],
                    span,
                });
                continue;
            }

            pos += 1;
            let mut has_interp = false;
            let mut closed = false;
            while pos < len {
                match bytes[pos] {
                    b'\\' => {
                        pos = (pos + 2).min(len);
                    }
                    b'{' => {
                        has_interp = true;
                        pos += 1;
                    }
                    b'"' => {
                        pos += 1;
                        closed = true;
                        break;
                    }
                    b'\n' => break,
                    _ => pos += 1,
                }
            }
            let span = idx.span(file_name, source, start, pos);
            if !closed {
                diagnostics.push(Diagnostic::new(
                    "AXM-LEX-002",
                    Severity::Error,
                    span.clone(),
                    "Unterminated string literal.",
                ));
            }
            tokens.push(Token {
                kind: if has_interp {
                    TokenKind::InterpString
                } else {
                    TokenKind::StringLit
                },
                lexeme: &source[start..pos],
                span,
            });
            continue;
        }

        // `oklch(...)` color literal
        if source[pos..].starts_with("oklch(") {
            let start = pos;
            pos += 6;
            let mut depth = 1usize;
            while pos < len && depth > 0 {
                if bytes[pos] == b'(' {
                    depth += 1;
                } else if bytes[pos] == b')' {
                    depth -= 1;
                }
                pos += 1;
            }
            let span = idx.span(file_name, source, start, pos);
            if depth != 0 {
                diagnostics.push(Diagnostic::new(
                    "AXM-LEX-004",
                    Severity::Error,
                    span.clone(),
                    "Unterminated `oklch(...)` color literal.",
                ));
            }
            tokens.push(Token {
                kind: TokenKind::ColorLit,
                lexeme: &source[start..pos],
                span,
            });
            continue;
        }

        // Numeric & domain unit literals
        if b.is_ascii_digit() {
            let start = pos;
            if b == b'0' && pos + 1 < len && matches!(bytes[pos + 1], b'x' | b'X' | b'b' | b'B' | b'o' | b'O') {
                pos += 2;
                while pos < len && (bytes[pos].is_ascii_hexdigit() || bytes[pos] == b'_') {
                    pos += 1;
                }
                let span = idx.span(file_name, source, start, pos);
                tokens.push(Token {
                    kind: TokenKind::Number,
                    lexeme: &source[start..pos],
                    span,
                });
                continue;
            }

            while pos < len && (bytes[pos].is_ascii_digit() || bytes[pos] == b'_') {
                pos += 1;
            }
            // Float fraction (do not consume `..` range operator)
            if pos + 1 < len && bytes[pos] == b'.' && bytes[pos + 1].is_ascii_digit() {
                pos += 1;
                while pos < len && (bytes[pos].is_ascii_digit() || bytes[pos] == b'_') {
                    pos += 1;
                }
            }
            // Scientific notation
            if pos < len && (bytes[pos] == b'e' || bytes[pos] == b'E') {
                let save = pos;
                pos += 1;
                if pos < len && (bytes[pos] == b'+' || bytes[pos] == b'-') {
                    pos += 1;
                }
                if pos < len && bytes[pos].is_ascii_digit() {
                    while pos < len && bytes[pos].is_ascii_digit() {
                        pos += 1;
                    }
                } else {
                    pos = save;
                }
            }

            // Optional domain unit suffix (`px`, `rem`, `dvh`, `ns`, `MHz`, `deg`, `KB`, `%`, ...)
            let mut matched_unit = None;
            for unit in DOMAIN_UNITS {
                if source[pos..].starts_with(unit) {
                    let after = pos + unit.len();
                    let ok_boundary = *unit == "%"
                        || after == len
                        || !(bytes[after].is_ascii_alphanumeric() || bytes[after] == b'_');
                    if ok_boundary {
                        matched_unit = Some(unit.len());
                        break;
                    }
                }
            }
            if let Some(ulen) = matched_unit {
                pos += ulen;
                let span = idx.span(file_name, source, start, pos);
                tokens.push(Token {
                    kind: TokenKind::DomainLit,
                    lexeme: &source[start..pos],
                    span,
                });
            } else {
                let span = idx.span(file_name, source, start, pos);
                tokens.push(Token {
                    kind: TokenKind::Number,
                    lexeme: &source[start..pos],
                    span,
                });
            }
            continue;
        }

        // Identifiers, keywords, and arbitrary bit-widths `u1..=u4096` / `i1..=i4096`
        let ch = source[pos..].chars().next().unwrap();
        if ch.is_alphabetic() || ch == '_' {
            let start = pos;
            pos += ch.len_utf8();
            while pos < len {
                let c = source[pos..].chars().next().unwrap();
                if c.is_alphanumeric() || c == '_' {
                    pos += c.len_utf8();
                } else {
                    break;
                }
            }
            let word = &source[start..pos];
            let span = idx.span(file_name, source, start, pos);

            if let Some(bit_res) = classify_bit_width(word) {
                if let Err(bad_width) = bit_res {
                    diagnostics.push(
                        Diagnostic::new(
                            "AXM-LEX-005",
                            Severity::Error,
                            span.clone(),
                            format!("Bit-width `{word}` ({bad_width}) is outside valid range 1..=4096."),
                        )
                        .with_hint("Use a width between u1..u4096 or i1..i4096."),
                    );
                }
                tokens.push(Token {
                    kind: TokenKind::BitType,
                    lexeme: word,
                    span,
                });
                continue;
            }

            let kind = if is_keyword(word) {
                TokenKind::Keyword
            } else {
                TokenKind::Ident
            };
            tokens.push(Token {
                kind,
                lexeme: word,
                span,
            });
            continue;
        }

        // Attribute prefix `@`
        if b == b'@' {
            let span = idx.span(file_name, source, pos, pos + 1);
            tokens.push(Token {
                kind: TokenKind::At,
                lexeme: &source[pos..pos + 1],
                span,
            });
            pos += 1;
            continue;
        }

        // 3-char operators
        if pos + 3 <= len && matches!(&source[pos..pos + 3], "..=" | "<<=" | ">>=") {
            let span = idx.span(file_name, source, pos, pos + 3);
            tokens.push(Token {
                kind: TokenKind::Op,
                lexeme: &source[pos..pos + 3],
                span,
            });
            pos += 3;
            continue;
        }

        // 2-char operators
        if pos + 2 <= len {
            let two = &source[pos..pos + 2];
            if matches!(
                two,
                "|>" | ".."
                    | "=>"
                    | "->"
                    | "::"
                    | "?."
                    | "??"
                    | "+%"
                    | "-%"
                    | "*%"
                    | "=="
                    | "!="
                    | "<="
                    | ">="
                    | "&&"
                    | "||"
                    | "<<"
                    | ">>"
                    | "+="
                    | "-="
                    | "*="
                    | "/="
                    | "%="
            ) {
                let span = idx.span(file_name, source, pos, pos + 2);
                tokens.push(Token {
                    kind: TokenKind::Op,
                    lexeme: two,
                    span,
                });
                pos += 2;
                continue;
            }
        }

        // Single-char operators & punctuation
        let ch_len = ch.len_utf8();
        let lexeme = &source[pos..pos + ch_len];
        let span = idx.span(file_name, source, pos, pos + ch_len);
        match b {
            b'+' | b'-' | b'*' | b'/' | b'%' | b'=' | b'<' | b'>' | b'!' | b'&' | b'|' | b'^'
            | b'~' | b'?' => {
                tokens.push(Token {
                    kind: TokenKind::Op,
                    lexeme,
                    span,
                });
            }
            b'(' | b')' | b'{' | b'}' | b'[' | b']' | b',' | b':' | b';' | b'.' => {
                tokens.push(Token {
                    kind: TokenKind::Punct,
                    lexeme,
                    span,
                });
            }
            _ => {
                diagnostics.push(Diagnostic::new(
                    "AXM-LEX-006",
                    Severity::Error,
                    span,
                    format!("Unexpected character `{lexeme}`."),
                ));
            }
        }
        pos += ch_len;
    }

    let eof_span = idx.span(file_name, source, len, len);
    tokens.push(Token {
        kind: TokenKind::Eof,
        lexeme: "",
        span: eof_span,
    });

    LexResult {
        tokens,
        diagnostics,
    }
}

fn scan_quoted_string(bytes: &[u8], pos: &mut usize, allow_escapes: bool) -> bool {
    while *pos < bytes.len() {
        if allow_escapes && bytes[*pos] == b'\\' {
            *pos = (*pos + 2).min(bytes.len());
            continue;
        }
        if bytes[*pos] == b'"' {
            *pos += 1;
            return true;
        }
        *pos += 1;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lexes_comments_and_doc_comments() {
        let r = lex("/// doc line\n# line comment\n## multi\nline ##\nlet x = 1", "t.axm");
        assert!(r.diagnostics.is_empty());
        assert_eq!(r.tokens[0].kind, TokenKind::DocComment);
        assert!(r.tokens.iter().any(|t| t.lexeme == "let"));
    }

    #[test]
    fn validates_arbitrary_bit_widths() {
        let ok = lex("u1 u128 u4096 i1 i256 i4096", "bits.axm");
        assert!(ok.diagnostics.is_empty());
        assert_eq!(
            ok.tokens
                .iter()
                .filter(|t| t.kind == TokenKind::BitType)
                .count(),
            6
        );
        let bad = lex("u0 u4097 i0", "bad.axm");
        assert_eq!(bad.diagnostics.len(), 3);
        assert!(bad.diagnostics.iter().all(|d| d.code == "AXM-LEX-005"));
    }

    #[test]
    fn lexes_colors_and_domain_units() {
        let src = "#121214 #E5A93C oklch(0.7 0.15 80) 16px 1.5rem 100dvh 10ns 5ms 100MHz 3.2GHz 45deg 64KB 4GB";
        let r = lex(src, "dom.axm");
        assert!(r.diagnostics.is_empty(), "{:?}", r.diagnostics);
        assert_eq!(
            r.tokens.iter().filter(|t| t.kind == TokenKind::ColorLit).count(),
            3
        );
        assert_eq!(
            r.tokens.iter().filter(|t| t.kind == TokenKind::DomainLit).count(),
            10
        );
    }

    #[test]
    fn lexes_interpolated_raw_byte_regex_strings() {
        let src = r#""hello {name}" r"raw\n" b"bytes" re"[a-z]+""#;
        let r = lex(src, "str.axm");
        assert!(r.diagnostics.is_empty(), "{:?}", r.diagnostics);
        assert_eq!(r.tokens[0].kind, TokenKind::InterpString);
        assert_eq!(r.tokens[1].kind, TokenKind::RawString);
        assert_eq!(r.tokens[2].kind, TokenKind::ByteString);
        assert_eq!(r.tokens[3].kind, TokenKind::RegexLit);
    }

    #[test]
    fn lexes_range_without_confusing_float() {
        let r = lex("for i in 1..=10 { let f = 3.14 }", "rng.axm");
        assert!(r.diagnostics.is_empty());
        assert!(r.tokens.iter().any(|t| t.lexeme == "..="));
        assert!(r.tokens.iter().any(|t| t.lexeme == "3.14"));
    }

    #[test]
    fn reports_unterminated_block_comment_and_string() {
        let c = lex("## open forever", "c.axm");
        assert_eq!(c.diagnostics[0].code, "AXM-LEX-001");
        let s = lex("\"unterminated", "s.axm");
        assert_eq!(s.diagnostics[0].code, "AXM-LEX-002");
    }
}
