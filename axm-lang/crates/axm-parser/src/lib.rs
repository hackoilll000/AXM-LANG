//! Recursive-descent + Pratt precedence parser for AXM v4.0 (`axm-parser`).
//! Includes panic-mode error recovery, single- and multi-line Intent Blueprints,
//! balanced-brace `comb`/`sync` hardware blocks, `view`/`api`/`theme`/`style`/`i18n`,
//! and full core logic (`fn`, `struct`, `enum`, `trait`, `impl`, `match`, closures,
//! `defer`, `loop`, `async`/`await`, refinement `where`, and `|>`).

pub mod ast;

pub use ast::*;
use axm_diag::{Diagnostic, Severity, Span};
use axm_lexer::{lex, Token, TokenKind};

#[derive(Debug, Clone)]
pub struct ParseResult {
    pub module: Module,
    pub diagnostics: Vec<Diagnostic>,
}

/// Parses an AXM source file into a typed AST with error recovery.
pub fn parse(source: &str, file_name: &str) -> ParseResult {
    let lex_res = lex(source, file_name);
    let mut parser = Parser {
        source,
        file: file_name.to_string(),
        tokens: lex_res.tokens,
        pos: 0,
        diagnostics: lex_res.diagnostics,
    };
    let decls = parser.parse_module();
    ParseResult {
        module: Module {
            file: file_name.to_string(),
            decls,
        },
        diagnostics: parser.diagnostics,
    }
}

struct Parser<'a> {
    source: &'a str,
    file: String,
    tokens: Vec<Token<'a>>,
    pos: usize,
    diagnostics: Vec<Diagnostic>,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<&Token<'a>> {
        self.tokens.get(self.pos)
    }

    fn peek_offset(&self, offset: usize) -> Option<&Token<'a>> {
        self.tokens.get(self.pos + offset)
    }

    fn peek_lexeme(&self) -> &str {
        self.peek().map(|t| t.lexeme).unwrap_or("")
    }

    fn peek_kind(&self) -> TokenKind {
        self.peek().map(|t| t.kind).unwrap_or(TokenKind::Eof)
    }

    fn at_eof(&self) -> bool {
        self.peek_kind() == TokenKind::Eof
    }

    fn advance(&mut self) -> Option<Token<'a>> {
        if self.pos < self.tokens.len() {
            let tok = self.tokens[self.pos].clone();
            if tok.kind != TokenKind::Eof {
                self.pos += 1;
            }
            Some(tok)
        } else {
            None
        }
    }

    fn skip_newlines(&mut self) {
        while matches!(self.peek_kind(), TokenKind::Newline | TokenKind::DocComment) {
            self.advance();
        }
    }

    fn eat_lexeme(&mut self, lexeme: &str) -> bool {
        if self.peek_lexeme() == lexeme {
            self.advance();
            true
        } else {
            false
        }
    }

    fn expect_lexeme(&mut self, lexeme: &str, code: &str, msg: &str) -> Option<Token<'a>> {
        if self.peek_lexeme() == lexeme {
            self.advance()
        } else {
            let span = self
                .peek()
                .map(|t| t.span.clone())
                .unwrap_or_else(|| Span::synthetic(&self.file));
            self.diagnostics.push(Diagnostic::new(
                code,
                Severity::Error,
                span,
                format!("{msg} (found `{}`)", self.peek_lexeme()),
            ));
            None
        }
    }

    fn current_span(&self) -> Span {
        self.peek()
            .map(|t| t.span.clone())
            .unwrap_or_else(|| Span::synthetic(&self.file))
    }

    /// Panic-mode recovery: advance until a likely declaration boundary.
    fn sync_to_decl(&mut self) {
        while !self.at_eof() {
            if self.peek_kind() == TokenKind::At {
                return;
            }
            if matches!(
                self.peek_lexeme(),
                "pub"
                    | "app"
                    | "site"
                    | "fn"
                    | "async"
                    | "struct"
                    | "enum"
                    | "trait"
                    | "impl"
                    | "type"
                    | "const"
                    | "import"
                    | "extern"
                    | "view"
                    | "style"
                    | "theme"
                    | "i18n"
                    | "api"
                    | "server"
                    | "query"
                    | "chip"
                    | "circuit"
                    | "component"
                    | "system"
                    | "game"
            ) {
                return;
            }
            self.advance();
        }
    }

    /// Panic-mode recovery inside a block: advance to newline or `}`.
    fn sync_to_stmt(&mut self) {
        while !self.at_eof() {
            if self.peek_lexeme() == "}" || self.peek_kind() == TokenKind::Newline {
                return;
            }
            self.advance();
        }
    }

    fn parse_module(&mut self) -> Vec<Decl> {
        let mut decls = Vec::new();
        loop {
            self.skip_newlines();
            if self.at_eof() {
                break;
            }
            let attrs = self.parse_attributes();
            self.skip_newlines();
            let is_pub = self.eat_lexeme("pub");
            let is_async = if self.peek_lexeme() == "async" && self.peek_offset(1).map(|t| t.lexeme) == Some("fn") {
                self.advance();
                true
            } else {
                false
            };

            match self.parse_decl(attrs, is_pub, is_async) {
                Some(d) => decls.push(d),
                None => {
                    let span = self.current_span();
                    let found = self.peek_lexeme().to_string();
                    self.diagnostics.push(Diagnostic::new(
                        "AXM-PAR-001",
                        Severity::Error,
                        span,
                        format!("Unexpected top-level token `{found}`."),
                    ));
                    self.advance();
                    self.sync_to_decl();
                }
            }
        }
        decls
    }

    fn parse_attributes(&mut self) -> Vec<Attribute> {
        let mut attrs = Vec::new();
        while self.peek_kind() == TokenKind::At {
            let start = self.advance().unwrap().span;
            let name = self.advance().map(|t| t.lexeme.to_string()).unwrap_or_default();
            let mut args = Vec::new();
            let mut end = start.clone();
            if self.eat_lexeme("(") {
                let mut buf = String::new();
                let mut depth = 1usize;
                while !self.at_eof() && depth > 0 {
                    let tok = self.advance().unwrap();
                    match tok.lexeme {
                        "(" => {
                            depth += 1;
                            buf.push('(');
                        }
                        ")" => {
                            depth -= 1;
                            if depth == 0 {
                                end = tok.span;
                                if !buf.trim().is_empty() {
                                    args.push(buf.trim().to_string());
                                }
                            } else {
                                buf.push(')');
                            }
                        }
                        "," if depth == 1 => {
                            if !buf.trim().is_empty() {
                                args.push(buf.trim().to_string());
                            }
                            buf.clear();
                        }
                        other => {
                            if !buf.is_empty() && tok.kind != TokenKind::Newline {
                                buf.push(' ');
                            }
                            buf.push_str(other.trim());
                        }
                    }
                }
            }
            attrs.push(Attribute {
                name,
                args,
                span: start.merge(&end),
            });
            self.skip_newlines();
        }
        attrs
    }

    fn parse_decl(&mut self, attrs: Vec<Attribute>, is_pub: bool, is_async: bool) -> Option<Decl> {
        let kw = self.peek_lexeme().to_string();
        match kw.as_str() {
            "app" | "site" => Some(self.parse_app(kw == "site", attrs)),
            "fn" => Some(self.parse_fn(attrs, is_pub, is_async)),
            "struct" => Some(self.parse_struct(attrs, is_pub)),
            "enum" => Some(self.parse_enum(attrs, is_pub)),
            "trait" => Some(self.parse_trait(is_pub)),
            "impl" => Some(self.parse_impl()),
            "type" => Some(self.parse_type_alias(is_pub)),
            "const" => Some(self.parse_const(is_pub)),
            "import" => Some(self.parse_import()),
            "extern" => Some(self.parse_extern()),
            "view" => Some(self.parse_view(attrs)),
            "style" => Some(self.parse_kv_block("style")),
            "theme" => Some(self.parse_kv_block("theme")),
            "i18n" => Some(self.parse_i18n()),
            "api" | "server" => Some(self.parse_api(kw == "server", attrs)),
            "query" => Some(self.parse_query_decl()),
            "chip" | "circuit" => Some(self.parse_chip(kw == "circuit", attrs)),
            "component" => Some(self.parse_component()),
            "system" => Some(self.parse_system(attrs)),
            "game" => Some(self.parse_game(attrs)),
            _ => None,
        }
    }

    fn parse_ident_name(&mut self) -> (String, Span) {
        if let Some(tok) = self.peek().cloned() {
            if matches!(
                tok.kind,
                TokenKind::Ident | TokenKind::Keyword | TokenKind::BitType
            ) {
                self.advance();
                return (tok.lexeme.to_string(), tok.span);
            }
        }
        let span = self.current_span();
        self.diagnostics.push(Diagnostic::new(
            "AXM-PAR-002",
            Severity::Error,
            span.clone(),
            format!("Expected identifier, found `{}`.", self.peek_lexeme()),
        ));
        ("<error>".to_string(), span)
    }

    fn parse_generics(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        if !self.eat_lexeme("<") {
            return out;
        }
        while !self.at_eof() && self.peek_lexeme() != ">" {
            if self.peek_lexeme() == "," {
                self.advance();
                continue;
            }
            let (name, _) = self.parse_ident_name();
            out.push(name);
            // Skip optional trait bound `: Foo + Bar`
            if self.eat_lexeme(":") {
                while !self.at_eof() && !matches!(self.peek_lexeme(), "," | ">") {
                    self.advance();
                }
            }
        }
        self.eat_lexeme(">");
        out
    }

    fn parse_type_expr(&mut self) -> TypeExpr {
        let start = self.current_span();
        let mut raw = String::new();
        let mut angle_depth = 0usize;
        let mut paren_depth = 0usize;
        let mut end = start.clone();

        while !self.at_eof() {
            let lex = self.peek_lexeme();
            if angle_depth == 0
                && paren_depth == 0
                && matches!(
                    lex,
                    "," | ")" | "|" | "{" | "}" | "=" | "->" | "=>" | "where" | "uses" | "require"
                        | "ensure" | "invariant" | "prove" | ";"
                )
            {
                break;
            }
            if angle_depth == 0 && paren_depth == 0 && self.peek_kind() == TokenKind::Newline {
                break;
            }
            if angle_depth == 0 && paren_depth == 0 && lex == "!" {
                break;
            }
            let tok = self.advance().unwrap();
            if tok.lexeme == "<" {
                angle_depth += 1;
            } else if tok.lexeme == ">" && angle_depth > 0 {
                angle_depth -= 1;
            } else if tok.lexeme == "(" {
                paren_depth += 1;
            } else if tok.lexeme == ")" && paren_depth > 0 {
                paren_depth -= 1;
            }
            end = tok.span;
            raw.push_str(tok.lexeme);
        }

        let mut error_type = None;
        if self.eat_lexeme("!") {
            let err_ty = self.parse_type_expr();
            end = err_ty.span.clone();
            error_type = Some(err_ty.raw);
        }

        let is_optional = raw.ends_with('?');
        TypeExpr {
            raw: raw.trim().to_string(),
            is_optional,
            error_type,
            span: start.merge(&end),
        }
    }

    fn parse_params(&mut self) -> Vec<Param> {
        let mut params = Vec::new();
        if !self.eat_lexeme("(") {
            return params;
        }
        self.skip_newlines();
        while !self.at_eof() && self.peek_lexeme() != ")" {
            let p_start = self.current_span();
            self.eat_lexeme("mut");
            let (name, _) = self.parse_ident_name();
            let ty = if self.eat_lexeme(":") {
                self.parse_type_expr()
            } else {
                TypeExpr {
                    raw: "auto".to_string(),
                    is_optional: false,
                    error_type: None,
                    span: p_start.clone(),
                }
            };
            let span = p_start.merge(&ty.span);
            params.push(Param { name, ty, span });
            self.skip_newlines();
            if !self.eat_lexeme(",") {
                break;
            }
            self.skip_newlines();
        }
        self.expect_lexeme(")", "AXM-PAR-003", "Expected `)` after parameter list");
        params
    }

    fn parse_uses_caps(&mut self) -> Vec<String> {
        let mut caps = Vec::new();
        if !self.eat_lexeme("uses") {
            return caps;
        }
        loop {
            if self.at_eof()
                || self.peek_kind() == TokenKind::Newline
                || matches!(
                    self.peek_lexeme(),
                    "{" | "require" | "ensure" | "invariant" | "prove"
                )
            {
                break;
            }
            let (mut cap, _) = self.parse_ident_name();
            while self.eat_lexeme(".") {
                let (part, _) = self.parse_ident_name();
                cap.push('.');
                cap.push_str(&part);
            }
            caps.push(cap);
            if !self.eat_lexeme(",") {
                break;
            }
        }
        caps
    }

    fn parse_contract(&mut self) -> Contract {
        let tok = self.advance().unwrap();
        let kind = match tok.lexeme {
            "require" => ContractKind::Require,
            "ensure" => ContractKind::Ensure,
            "invariant" => ContractKind::Invariant,
            _ => ContractKind::Prove,
        };
        let expr = self.parse_expr(0);
        let span = tok.span.merge(expr.span());
        Contract { kind, expr, span }
    }

    fn parse_fn(&mut self, mut attrs: Vec<Attribute>, is_pub: bool, is_async: bool) -> Decl {
        let start = self.advance().unwrap().span; // `fn`
        let (name, _) = self.parse_ident_name();
        let generics = self.parse_generics();
        let params = self.parse_params();
        let return_type = if self.eat_lexeme("->") {
            Some(self.parse_type_expr())
        } else {
            None
        };
        let uses = self.parse_uses_caps();
        attrs.extend(self.parse_attributes());
        self.skip_newlines();

        let mut contracts = Vec::new();
        while matches!(
            self.peek_lexeme(),
            "require" | "ensure" | "invariant" | "prove"
        ) {
            contracts.push(self.parse_contract());
            self.skip_newlines();
        }

        let body = if self.peek_lexeme() == "{" {
            self.parse_block()
        } else {
            self.diagnostics.push(Diagnostic::new(
                "AXM-PAR-004",
                Severity::Error,
                self.current_span(),
                format!("Expected `{{` for body of function `{name}`."),
            ));
            Vec::new()
        };

        Decl::Fn {
            is_pub,
            is_async,
            attrs,
            name,
            generics,
            params,
            return_type,
            uses,
            contracts,
            body,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_app(&mut self, is_site: bool, mut attrs: Vec<Attribute>) -> Decl {
        let start = self.advance().unwrap().span; // `app` | `site`
        let (name, _) = self.parse_ident_name();
        attrs.extend(self.parse_attributes());
        self.skip_newlines();
        let mut items = Vec::new();

        if self.expect_lexeme("{", "AXM-PAR-011", "Expected `{` to open blueprint body").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                if self.peek_lexeme() == "vault" {
                    items.push(self.parse_vault_item());
                } else if self.peek_lexeme() == "ui"
                    && self.peek_offset(1).map(|t| t.lexeme) == Some(".")
                    && self.peek_offset(2).map(|t| t.lexeme) == Some("auto")
                {
                    items.push(self.parse_named_blueprint_call("ui.auto", true));
                } else if self.peek_lexeme() == "sync"
                    && self.peek_offset(1).map(|t| t.lexeme) == Some(".")
                    && self.peek_offset(2).map(|t| t.lexeme) == Some("p2p")
                {
                    items.push(self.parse_named_blueprint_call("sync.p2p", false));
                } else if self.peek_lexeme() == "crud" {
                    items.push(self.parse_named_blueprint_call("crud", true));
                } else if self.peek_lexeme() == "auth" {
                    items.push(self.parse_named_blueprint_call("auth", false));
                } else {
                    items.push(BlueprintItem::Stmt(Box::new(self.parse_stmt())));
                }
            }
            self.expect_lexeme("}", "AXM-PAR-011", "Expected `}` to close blueprint body");
        }

        Decl::App {
            is_site,
            name,
            attrs,
            items,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_vault_item(&mut self) -> BlueprintItem {
        let start = self.advance().unwrap().span; // `vault`
        let (name, _) = self.parse_ident_name();
        self.skip_newlines();
        let mut fields = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-012", "Expected `{` in vault declaration").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let f_start = self.current_span();
                let is_pub = self.eat_lexeme("pub");
                let (fname, _) = self.parse_ident_name();
                self.expect_lexeme(":", "AXM-PAR-012", "Expected `:` in vault field");
                let ty = self.parse_type_expr();
                let span = f_start.merge(&ty.span);
                fields.push(Field {
                    name: fname,
                    ty,
                    is_pub,
                    span,
                });
                self.eat_lexeme(",");
            }
            self.expect_lexeme("}", "AXM-PAR-012", "Expected `}` to close vault declaration");
        }
        BlueprintItem::Vault {
            name,
            fields,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_named_blueprint_call(&mut self, kind: &str, has_target: bool) -> BlueprintItem {
        let start = self.current_span();
        // Consume callee tokens (`ui`, `.`, `auto` or `crud`)
        self.advance();
        if kind.contains('.') {
            self.advance(); // `.`
            self.advance(); // method
        }
        let mut target = None;
        let mut options = Vec::new();
        if self.expect_lexeme("(", "AXM-PAR-012", &format!("Expected `(` for `{kind}`")).is_some()
        {
            self.skip_newlines();
            let mut first = true;
            while !self.at_eof() && self.peek_lexeme() != ")" {
                if first && has_target && self.peek_offset(1).map(|t| t.lexeme) != Some(":") {
                    target = Some(self.advance().unwrap().lexeme.to_string());
                } else {
                    let key = self.advance().unwrap().lexeme.to_string();
                    let val = if self.eat_lexeme(":") || self.eat_lexeme("=") {
                        self.advance().map(|t| t.lexeme.to_string()).unwrap_or_default()
                    } else {
                        "true".to_string()
                    };
                    options.push((key, val));
                }
                first = false;
                self.skip_newlines();
                if !self.eat_lexeme(",") {
                    break;
                }
                self.skip_newlines();
            }
            self.expect_lexeme(")", "AXM-PAR-012", &format!("Expected `)` to close `{kind}`"));
        }
        let span = start.merge(&self.current_span());
        match kind {
            "ui.auto" => BlueprintItem::UiAuto {
                target,
                options,
                span,
            },
            "crud" => BlueprintItem::Crud {
                target,
                options,
                span,
            },
            "auth" => BlueprintItem::Auth { options, span },
            _ => BlueprintItem::SyncP2p { options, span },
        }
    }

    fn parse_struct(&mut self, attrs: Vec<Attribute>, is_pub: bool) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        let generics = self.parse_generics();
        self.skip_newlines();
        let mut fields = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-005", "Expected `{` in struct").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let f_start = self.current_span();
                let f_pub = self.eat_lexeme("pub");
                let (fname, _) = self.parse_ident_name();
                self.expect_lexeme(":", "AXM-PAR-005", "Expected `:` in struct field");
                let ty = self.parse_type_expr();
                fields.push(Field {
                    name: fname,
                    span: f_start.merge(&ty.span),
                    ty,
                    is_pub: f_pub,
                });
                self.eat_lexeme(",");
            }
            self.expect_lexeme("}", "AXM-PAR-005", "Expected `}` closing struct");
        }
        Decl::Struct {
            is_pub,
            attrs,
            name,
            generics,
            fields,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_enum(&mut self, attrs: Vec<Attribute>, is_pub: bool) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        let generics = self.parse_generics();
        self.skip_newlines();
        let mut variants = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-005", "Expected `{` in enum").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let (vname, vspan) = self.parse_ident_name();
                let payload = if self.peek_lexeme() == "(" || self.peek_lexeme() == "{" {
                    Some(self.consume_balanced_raw())
                } else {
                    None
                };
                variants.push(EnumVariant {
                    name: vname,
                    payload,
                    span: vspan,
                });
                self.eat_lexeme(",");
            }
            self.expect_lexeme("}", "AXM-PAR-005", "Expected `}` closing enum");
        }
        Decl::Enum {
            is_pub,
            attrs,
            name,
            generics,
            variants,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_trait(&mut self, is_pub: bool) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        let generics = self.parse_generics();
        self.skip_newlines();
        let mut methods = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-005", "Expected `{` in trait").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                if self.eat_lexeme("fn") {
                    methods.push(self.parse_fn_sig());
                } else {
                    self.advance();
                }
            }
            self.expect_lexeme("}", "AXM-PAR-005", "Expected `}` closing trait");
        }
        Decl::Trait {
            is_pub,
            name,
            generics,
            methods,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_fn_sig(&mut self) -> FnSig {
        let (name, start) = self.parse_ident_name();
        let params = self.parse_params();
        let return_type = if self.eat_lexeme("->") {
            Some(self.parse_type_expr())
        } else {
            None
        };
        let end = return_type
            .as_ref()
            .map(|t| t.span.clone())
            .unwrap_or_else(|| start.clone());
        self.eat_lexeme(";");
        FnSig {
            name,
            params,
            return_type,
            span: start.merge(&end),
        }
    }

    fn parse_impl(&mut self) -> Decl {
        let start = self.advance().unwrap().span;
        let (first, _) = self.parse_ident_name();
        let (trait_name, target) = if self.eat_lexeme("for") {
            let (t, _) = self.parse_ident_name();
            (Some(first), t)
        } else {
            (None, first)
        };
        self.skip_newlines();
        let mut methods = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-005", "Expected `{` in impl").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let m_attrs = self.parse_attributes();
                let m_pub = self.eat_lexeme("pub");
                let m_async = self.eat_lexeme("async");
                if self.peek_lexeme() == "fn" {
                    methods.push(self.parse_fn(m_attrs, m_pub, m_async));
                } else {
                    self.advance();
                }
            }
            self.expect_lexeme("}", "AXM-PAR-005", "Expected `}` closing impl");
        }
        Decl::Impl {
            target,
            trait_name,
            methods,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_type_alias(&mut self, is_pub: bool) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        self.expect_lexeme("=", "AXM-PAR-006", "Expected `=` in type alias");
        let ty = self.parse_type_expr();
        let refinement = if self.eat_lexeme("where") {
            Some(self.parse_expr(0))
        } else {
            None
        };
        Decl::TypeAlias {
            is_pub,
            name,
            ty,
            refinement,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_const(&mut self, is_pub: bool) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        let ty = if self.eat_lexeme(":") {
            Some(self.parse_type_expr())
        } else {
            None
        };
        self.expect_lexeme("=", "AXM-PAR-006", "Expected `=` in const declaration");
        let value = self.parse_expr(0);
        Decl::Const {
            is_pub,
            name,
            ty,
            value,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_import(&mut self) -> Decl {
        let start = self.advance().unwrap().span;
        let (mut path, _) = self.parse_ident_name();
        let mut items = Vec::new();
        while self.eat_lexeme(".") || self.eat_lexeme("::") {
            if self.eat_lexeme("{") {
                while !self.at_eof() && self.peek_lexeme() != "}" {
                    let (item, _) = self.parse_ident_name();
                    items.push(item);
                    self.eat_lexeme(",");
                }
                self.eat_lexeme("}");
                break;
            }
            let (seg, _) = self.parse_ident_name();
            path.push('.');
            path.push_str(&seg);
        }
        Decl::Import {
            path,
            items,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_extern(&mut self) -> Decl {
        let start = self.advance().unwrap().span;
        let lang = self
            .advance()
            .map(|t| t.lexeme.trim_matches('"').to_string())
            .unwrap_or_else(|| "C".to_string());
        self.skip_newlines();
        let mut sigs = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-005", "Expected `{` in extern block").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                if self.eat_lexeme("fn") {
                    sigs.push(self.parse_fn_sig());
                } else {
                    self.advance();
                }
            }
            self.expect_lexeme("}", "AXM-PAR-005", "Expected `}` closing extern block");
        }
        Decl::Extern {
            lang,
            sigs,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_view(&mut self, mut attrs: Vec<Attribute>) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        attrs.extend(self.parse_attributes());
        self.skip_newlines();
        let mut nodes = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-008", "Expected `{` in view").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let n_start = self.current_span();
                match self.peek_lexeme() {
                    "state" => {
                        self.advance();
                        let (sname, _) = self.parse_ident_name();
                        let ty = if self.eat_lexeme(":") {
                            Some(self.parse_type_expr())
                        } else {
                            None
                        };
                        self.expect_lexeme("=", "AXM-PAR-008", "Expected `=` in view state");
                        let init = self.parse_expr(0);
                        let span = n_start.merge(init.span());
                        nodes.push(ViewNode::State {
                            name: sname,
                            ty,
                            init: Box::new(init),
                            span,
                        });
                    }
                    "heading" => {
                        self.advance();
                        let val = self.read_line_rest();
                        nodes.push(ViewNode::Heading {
                            value: val,
                            span: n_start.merge(&self.current_span()),
                        });
                    }
                    "text" => {
                        self.advance();
                        let val = self.read_line_rest();
                        nodes.push(ViewNode::Text {
                            value: val,
                            span: n_start.merge(&self.current_span()),
                        });
                    }
                    "input" => {
                        self.advance();
                        let val = self.read_line_rest();
                        nodes.push(ViewNode::Input {
                            value: val,
                            span: n_start.merge(&self.current_span()),
                        });
                    }
                    "button" => {
                        self.advance();
                        let label = self
                            .advance()
                            .map(|t| t.lexeme.trim_matches('"').to_string())
                            .unwrap_or_default();
                        let on_click = if self.eat_lexeme("on_click") && self.eat_lexeme("=") {
                            self.advance().map(|t| t.lexeme.to_string())
                        } else {
                            None
                        };
                        nodes.push(ViewNode::Button {
                            label,
                            on_click,
                            span: n_start.merge(&self.current_span()),
                        });
                    }
                    "list" => {
                        self.advance();
                        let source = self.read_line_rest();
                        nodes.push(ViewNode::List {
                            source,
                            span: n_start.merge(&self.current_span()),
                        });
                    }
                    "layout" => {
                        self.advance();
                        self.eat_lexeme(":");
                        let spec = self.read_line_rest();
                        nodes.push(ViewNode::Layout {
                            spec,
                            span: n_start.merge(&self.current_span()),
                        });
                    }
                    "gate" => {
                        self.advance();
                        let expr = self.read_line_rest();
                        nodes.push(ViewNode::Gate {
                            expr,
                            span: n_start.merge(&self.current_span()),
                        });
                    }
                    _ => {
                        self.advance();
                    }
                }
            }
            self.expect_lexeme("}", "AXM-PAR-008", "Expected `}` closing view");
        }
        Decl::View {
            name,
            attrs,
            nodes,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_kv_block(&mut self, kind: &str) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        self.skip_newlines();
        let mut pairs = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-008", "Expected `{`").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let key = self.advance().unwrap().lexeme.to_string();
                self.eat_lexeme(":");
                let val = self.read_line_rest();
                pairs.push((key, val));
            }
            self.expect_lexeme("}", "AXM-PAR-008", "Expected `}`");
        }
        let span = start.merge(&self.current_span());
        if kind == "style" {
            Decl::Style {
                name,
                props: pairs,
                span,
            }
        } else {
            Decl::Theme {
                name,
                tokens: pairs,
                span,
            }
        }
    }

    fn parse_i18n(&mut self) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        self.skip_newlines();
        let mut locales = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-008", "Expected `{` in i18n").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let loc = self.advance().unwrap().lexeme.to_string();
                self.eat_lexeme(":");
                let body = if self.peek_lexeme() == "{" {
                    self.consume_balanced_raw()
                } else {
                    self.read_line_rest()
                };
                locales.push((loc, body));
            }
            self.expect_lexeme("}", "AXM-PAR-008", "Expected `}` closing i18n");
        }
        Decl::I18n {
            name,
            locales,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_api(&mut self, is_server: bool, mut attrs: Vec<Attribute>) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        attrs.extend(self.parse_attributes());
        self.skip_newlines();
        let mut routes = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-013", "Expected `{` in api/server").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let r_start = self.current_span();
                let method = self.advance().unwrap().lexeme.to_string();
                let path = self
                    .advance()
                    .map(|t| t.lexeme.trim_matches('"').to_string())
                    .unwrap_or_default();
                let mut query_sql = None;
                let mut handler = String::new();
                if self.eat_lexeme("->") || self.eat_lexeme("=>") {
                    if self.peek_lexeme() == "query" {
                        self.advance();
                        query_sql = Some(self.consume_balanced_raw());
                        handler = "query".to_string();
                    } else {
                        handler = self.advance().map(|t| t.lexeme.to_string()).unwrap_or_default();
                    }
                }
                routes.push(ApiRoute {
                    method,
                    path,
                    handler,
                    query_sql,
                    span: r_start.merge(&self.current_span()),
                });
            }
            self.expect_lexeme("}", "AXM-PAR-013", "Expected `}` closing api/server");
        }
        Decl::Api {
            is_server,
            name,
            attrs,
            routes,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_query_decl(&mut self) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        self.skip_newlines();
        let sql = if self.peek_lexeme() == "{" {
            self.consume_balanced_raw()
        } else {
            self.read_line_rest()
        };
        Decl::Query {
            name,
            sql,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_chip(&mut self, is_circuit: bool, mut attrs: Vec<Attribute>) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        attrs.extend(self.parse_attributes());
        self.skip_newlines();
        let mut ports = Vec::new();
        let mut blocks = Vec::new();

        if self.expect_lexeme("{", "AXM-PAR-010", "Expected `{` in chip").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                match self.peek_lexeme() {
                    "in" | "out" | "inout" | "wire" | "reg" | "mem" => {
                        let p_start = self.current_span();
                        let dir = match self.advance().unwrap().lexeme {
                            "in" => PortDir::In,
                            "out" => PortDir::Out,
                            "inout" => PortDir::InOut,
                            "wire" => PortDir::Wire,
                            "reg" => PortDir::Reg,
                            _ => PortDir::Mem,
                        };
                        let (pname, _) = self.parse_ident_name();
                        self.expect_lexeme(":", "AXM-PAR-010", "Expected `:` in port declaration");
                        let ty = self.parse_type_expr();
                        let bit_width = ty
                            .raw
                            .strip_prefix('u')
                            .or_else(|| ty.raw.strip_prefix('i'))
                            .and_then(|s| s.parse::<u32>().ok());
                        ports.push(PortDecl {
                            dir,
                            name: pname,
                            span: p_start.merge(&ty.span),
                            ty,
                            bit_width,
                        });
                        self.eat_lexeme(",");
                    }
                    "comb" => {
                        let b_start = self.advance().unwrap().span;
                        self.skip_newlines();
                        let raw_body = self.peek_balanced_slice();
                        let body = self.parse_block();
                        blocks.push(HwBlock {
                            is_sync: false,
                            clock: None,
                            edge: None,
                            body,
                            raw_body,
                            span: b_start.merge(&self.current_span()),
                        });
                    }
                    "sync" => {
                        let b_start = self.advance().unwrap().span;
                        let mut clock = None;
                        let mut edge = Some(HwEdge::Posedge);
                        if self.eat_lexeme("(") {
                            let (clk_name, _) = self.parse_ident_name();
                            clock = Some(clk_name);
                            if self.eat_lexeme(",") || self.eat_lexeme(".") {
                                let edge_tok = self.advance().map(|t| t.lexeme).unwrap_or("posedge");
                                edge = if edge_tok == "negedge" {
                                    Some(HwEdge::Negedge)
                                } else {
                                    Some(HwEdge::Posedge)
                                };
                            }
                            self.eat_lexeme(")");
                        }
                        self.skip_newlines();
                        let raw_body = self.peek_balanced_slice();
                        let body = self.parse_block();
                        blocks.push(HwBlock {
                            is_sync: true,
                            clock,
                            edge,
                            body,
                            raw_body,
                            span: b_start.merge(&self.current_span()),
                        });
                    }
                    _ => {
                        self.advance();
                    }
                }
            }
            self.expect_lexeme("}", "AXM-PAR-010", "Expected `}` closing chip");
        }

        Decl::Chip {
            is_circuit,
            name,
            attrs,
            ports,
            blocks,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_component(&mut self) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        self.skip_newlines();
        let mut fields = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-005", "Expected `{` in component").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let f_start = self.current_span();
                let f_pub = self.eat_lexeme("pub");
                let (fname, _) = self.parse_ident_name();
                self.expect_lexeme(":", "AXM-PAR-005", "Expected `:` in component field");
                let ty = self.parse_type_expr();
                fields.push(Field {
                    name: fname,
                    span: f_start.merge(&ty.span),
                    ty,
                    is_pub: f_pub,
                });
                self.eat_lexeme(",");
            }
            self.expect_lexeme("}", "AXM-PAR-005", "Expected `}` closing component");
        }
        Decl::Component {
            name,
            fields,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_system(&mut self, mut attrs: Vec<Attribute>) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        attrs.extend(self.parse_attributes());
        self.skip_newlines();
        let body = if self.peek_lexeme() == "{" {
            self.parse_block()
        } else {
            self.diagnostics.push(Diagnostic::new(
                "AXM-PAR-004",
                Severity::Error,
                self.current_span(),
                format!("Expected `{{` for system `{name}`."),
            ));
            Vec::new()
        };
        Decl::System {
            name,
            attrs,
            body,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_game(&mut self, mut attrs: Vec<Attribute>) -> Decl {
        let start = self.advance().unwrap().span;
        let (name, _) = self.parse_ident_name();
        attrs.extend(self.parse_attributes());
        self.skip_newlines();
        let mut props = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-008", "Expected `{` in game declaration").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let key = self.advance().unwrap().lexeme.to_string();
                self.eat_lexeme(":");
                let val = self.read_line_rest();
                props.push((key, val));
            }
            self.expect_lexeme("}", "AXM-PAR-008", "Expected `}` closing game declaration");
        }
        Decl::Game {
            name,
            attrs,
            props,
            span: start.merge(&self.current_span()),
        }
    }

    fn peek_balanced_slice(&self) -> String {
        if self.peek_lexeme() != "{" {
            return String::new();
        }
        let open_byte = self.peek().unwrap().span.start + 1;
        let mut depth = 0usize;
        let mut idx = self.pos;
        while let Some(tok) = self.tokens.get(idx) {
            if tok.kind == TokenKind::Eof {
                break;
            }
            if tok.lexeme == "{" {
                depth += 1;
            } else if tok.lexeme == "}" {
                depth -= 1;
                if depth == 0 {
                    let close_byte = tok.span.start;
                    if close_byte >= open_byte && close_byte <= self.source.len() {
                        return self.source[open_byte..close_byte].trim().to_string();
                    }
                    break;
                }
            }
            idx += 1;
        }
        String::new()
    }

    fn consume_balanced_raw(&mut self) -> String {
        let Some(open) = self.peek().cloned() else {
            return String::new();
        };
        let (open_ch, close_ch) = match open.lexeme {
            "{" => ("{", "}"),
            "(" => ("(", ")"),
            _ => return self.read_line_rest(),
        };
        let open_byte = open.span.end;
        let mut depth = 0usize;
        while !self.at_eof() {
            let tok = self.advance().unwrap();
            if tok.lexeme == open_ch {
                depth += 1;
            } else if tok.lexeme == close_ch {
                depth -= 1;
                if depth == 0 {
                    let end_byte = tok.span.start;
                    if end_byte >= open_byte && end_byte <= self.source.len() {
                        return self.source[open_byte..end_byte].trim().to_string();
                    }
                    return String::new();
                }
            }
        }
        String::new()
    }

    fn read_line_rest(&mut self) -> String {
        let start = self.peek().map(|t| t.span.start).unwrap_or(self.source.len());
        let mut end = start;
        let mut brace_depth = 0usize;
        while !self.at_eof() {
            if brace_depth == 0 && (self.peek_kind() == TokenKind::Newline || self.peek_lexeme() == "}") {
                break;
            }
            let tok = self.advance().unwrap();
            if tok.lexeme == "{" {
                brace_depth += 1;
            } else if tok.lexeme == "}" && brace_depth > 0 {
                brace_depth -= 1;
            }
            end = tok.span.end;
        }
        if end >= start && end <= self.source.len() {
            self.source[start..end].trim().to_string()
        } else {
            String::new()
        }
    }

    fn parse_block(&mut self) -> Vec<Stmt> {
        let mut stmts = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-004", "Expected `{` to start block").is_none() {
            return stmts;
        }
        loop {
            self.skip_newlines();
            if self.at_eof() || self.peek_lexeme() == "}" {
                break;
            }
            stmts.push(self.parse_stmt());
        }
        self.expect_lexeme("}", "AXM-PAR-004", "Expected `}` to close block");
        stmts
    }

    fn parse_stmt(&mut self) -> Stmt {
        self.skip_newlines();
        let start = self.current_span();

        match self.peek_lexeme() {
            "let" => {
                self.advance();
                let mutable = self.eat_lexeme("mut");
                let (name, _) = self.parse_ident_name();
                let ty = if self.eat_lexeme(":") {
                    Some(self.parse_type_expr())
                } else {
                    None
                };
                let init = if self.eat_lexeme("=") {
                    Some(self.parse_expr(0))
                } else {
                    None
                };
                self.eat_lexeme(";");
                Stmt::Let {
                    mutable,
                    name,
                    ty,
                    init,
                    span: start.merge(&self.current_span()),
                }
            }
            "return" => {
                self.advance();
                let value = if self.peek_kind() == TokenKind::Newline
                    || matches!(self.peek_lexeme(), "}" | ";")
                    || self.at_eof()
                {
                    None
                } else {
                    Some(self.parse_expr(0))
                };
                self.eat_lexeme(";");
                Stmt::Return {
                    value,
                    span: start.merge(&self.current_span()),
                }
            }
            "defer" => {
                self.advance();
                let inner = self.parse_stmt();
                let span = start.merge(&self.current_span());
                Stmt::Defer {
                    stmt: Box::new(inner),
                    span,
                }
            }
            "break" => {
                let sp = self.advance().unwrap().span;
                self.eat_lexeme(";");
                Stmt::Break { span: sp }
            }
            "continue" => {
                let sp = self.advance().unwrap().span;
                self.eat_lexeme(";");
                Stmt::Continue { span: sp }
            }
            "if" => self.parse_if_stmt(),
            "while" => {
                self.advance();
                let cond = self.parse_expr(0);
                self.skip_newlines();
                let body = self.parse_block();
                Stmt::While {
                    cond,
                    body,
                    span: start.merge(&self.current_span()),
                }
            }
            "for" | "par_for" => {
                let is_parallel = self.advance().unwrap().lexeme == "par_for";
                let (iter_var, _) = self.parse_ident_name();
                self.expect_lexeme("in", "AXM-PAR-007", "Expected `in` after loop variable");
                let iterable = self.parse_expr(0);
                self.skip_newlines();
                let body = self.parse_block();
                Stmt::For {
                    is_parallel,
                    iter_var,
                    iterable,
                    body,
                    span: start.merge(&self.current_span()),
                }
            }
            "loop" => {
                self.advance();
                self.skip_newlines();
                let body = self.parse_block();
                Stmt::Loop {
                    body,
                    span: start.merge(&self.current_span()),
                }
            }
            "match" => {
                let (subject, arms, span) = self.parse_match_parts();
                Stmt::Match {
                    subject,
                    arms,
                    span,
                }
            }
            "require" | "ensure" | "invariant" | "prove" => {
                let c = self.parse_contract();
                self.eat_lexeme(";");
                Stmt::Contract(c)
            }
            _ => {
                let expr = self.parse_expr(0);
                if matches!(self.peek_lexeme(), "=" | "+=" | "-=" | "*=" | "/=" | "%=") {
                    let op = self.advance().unwrap().lexeme.to_string();
                    let value = self.parse_expr(0);
                    let span = expr.span().merge(value.span());
                    self.eat_lexeme(";");
                    Stmt::Assign {
                        target: expr,
                        op,
                        value,
                        span,
                    }
                } else {
                    self.eat_lexeme(";");
                    Stmt::Expr(expr)
                }
            }
        }
    }

    fn parse_if_stmt(&mut self) -> Stmt {
        let start = self.advance().unwrap().span; // `if`
        let cond = self.parse_expr(0);
        self.skip_newlines();
        let then_body = self.parse_block();
        self.skip_newlines();
        let else_body = if self.eat_lexeme("else") {
            self.skip_newlines();
            if self.peek_lexeme() == "if" {
                vec![self.parse_if_stmt()]
            } else {
                self.parse_block()
            }
        } else {
            Vec::new()
        };
        Stmt::If {
            cond,
            then_body,
            else_body,
            span: start.merge(&self.current_span()),
        }
    }

    fn parse_match_parts(&mut self) -> (Expr, Vec<MatchArm>, Span) {
        let start = self.advance().unwrap().span; // `match`
        let subject = self.parse_expr(0);
        self.skip_newlines();
        let mut arms = Vec::new();
        if self.expect_lexeme("{", "AXM-PAR-009", "Expected `{` in match").is_some() {
            loop {
                self.skip_newlines();
                if self.at_eof() || self.peek_lexeme() == "}" {
                    break;
                }
                let a_start = self.current_span();
                let mut pattern = String::new();
                while !self.at_eof() && !matches!(self.peek_lexeme(), "=>" | "if" | "}") {
                    if !pattern.is_empty() {
                        pattern.push(' ');
                    }
                    pattern.push_str(self.advance().unwrap().lexeme);
                }
                let guard = if self.eat_lexeme("if") {
                    Some(self.parse_expr(0))
                } else {
                    None
                };
                self.expect_lexeme("=>", "AXM-PAR-009", "Expected `=>` in match arm");
                self.skip_newlines();
                let body = if self.peek_lexeme() == "{" {
                    self.parse_block()
                } else {
                    let e = self.parse_expr(0);
                    vec![Stmt::Expr(e)]
                };
                self.eat_lexeme(",");
                arms.push(MatchArm {
                    pattern: pattern.trim().to_string(),
                    guard,
                    body,
                    span: a_start.merge(&self.current_span()),
                });
            }
            self.expect_lexeme("}", "AXM-PAR-009", "Expected `}` closing match");
        }
        let span = start.merge(&self.current_span());
        (subject, arms, span)
    }

    /// Pratt binding power for binary operators.
    fn infix_bp(op: &str) -> Option<(u8, u8)> {
        match op {
            "|>" | ".." | "..=" => Some((2, 3)),
            "||" | "??" => Some((4, 5)),
            "&&" => Some((6, 7)),
            "|" => Some((8, 9)),
            "^" => Some((10, 11)),
            "&" => Some((12, 13)),
            "==" | "!=" => Some((14, 15)),
            "<" | "<=" | ">" | ">=" | "in" => Some((16, 17)),
            "<<" | ">>" => Some((18, 19)),
            "+" | "-" | "+%" | "-%" => Some((20, 21)),
            "*" | "/" | "%" | "*%" => Some((22, 23)),
            _ => None,
        }
    }

    /// Full Pratt precedence expression parser.
    pub fn parse_expr(&mut self, min_bp: u8) -> Expr {
        let mut lhs = self.parse_prefix();
        loop {
            // Postfix: call `(...)`, member `.x` / `?.x`, index `[i]`, `as T`
            match self.peek_lexeme() {
                "(" => {
                    self.advance();
                    let mut args = Vec::new();
                    self.skip_newlines();
                    while !self.at_eof() && self.peek_lexeme() != ")" {
                        // Allow named args like `search: true`
                        if self.peek_offset(1).map(|t| t.lexeme) == Some(":") {
                            self.advance(); // key
                            self.advance(); // `:`
                        }
                        args.push(self.parse_expr(0));
                        self.skip_newlines();
                        if !self.eat_lexeme(",") {
                            break;
                        }
                        self.skip_newlines();
                    }
                    let close = self
                        .expect_lexeme(")", "AXM-PAR-004", "Expected `)` after call arguments")
                        .map(|t| t.span)
                        .unwrap_or_else(|| lhs.span().clone());
                    let span = lhs.span().merge(&close);
                    lhs = Expr::Call {
                        callee: Box::new(lhs),
                        args,
                        span,
                    };
                    continue;
                }
                "." | "?." => {
                    let optional = self.advance().unwrap().lexeme == "?.";
                    let (property, pspan) = self.parse_ident_name();
                    let span = lhs.span().merge(&pspan);
                    lhs = Expr::Member {
                        object: Box::new(lhs),
                        property,
                        optional,
                        span,
                    };
                    continue;
                }
                "[" => {
                    self.advance();
                    let index = self.parse_expr(0);
                    let close = self
                        .expect_lexeme("]", "AXM-PAR-004", "Expected `]` after index expression")
                        .map(|t| t.span)
                        .unwrap_or_else(|| index.span().clone());
                    let span = lhs.span().merge(&close);
                    lhs = Expr::Index {
                        object: Box::new(lhs),
                        index: Box::new(index),
                        span,
                    };
                    continue;
                }
                _ => {}
            }

            let op = self.peek_lexeme().to_string();
            let Some((l_bp, r_bp)) = Self::infix_bp(&op) else {
                break;
            };
            if l_bp < min_bp {
                break;
            }
            self.advance();
            self.skip_newlines();
            let rhs = self.parse_expr(r_bp);
            let span = lhs.span().merge(rhs.span());
            lhs = Expr::Binary {
                op,
                left: Box::new(lhs),
                right: Box::new(rhs),
                span,
            };
        }
        lhs
    }

    fn parse_prefix(&mut self) -> Expr {
        let Some(tok) = self.peek().cloned() else {
            return Expr::Null {
                span: Span::synthetic(&self.file),
            };
        };

        // Unary operators
        if matches!(tok.lexeme, "-" | "!" | "~" | "&" | "*") {
            self.advance();
            let operand = self.parse_prefix();
            let span = tok.span.merge(operand.span());
            return Expr::Unary {
                op: tok.lexeme.to_string(),
                operand: Box::new(operand),
                span,
            };
        }

        // `await expr`
        if tok.lexeme == "await" {
            self.advance();
            let inner = self.parse_prefix();
            let span = tok.span.merge(inner.span());
            return Expr::Await {
                expr: Box::new(inner),
                span,
            };
        }

        // Closure `|x: T, y| expr` or `|x| { ... }`
        if tok.lexeme == "|" {
            return self.parse_closure();
        }

        // Parenthesized expression
        if tok.lexeme == "(" {
            self.advance();
            let inner = self.parse_expr(0);
            self.expect_lexeme(")", "AXM-PAR-004", "Expected `)`");
            return inner;
        }

        // Array literal `[a, b, c]`
        if tok.lexeme == "[" {
            let start = self.advance().unwrap().span;
            let mut items = Vec::new();
            self.skip_newlines();
            while !self.at_eof() && self.peek_lexeme() != "]" {
                items.push(self.parse_expr(0));
                self.skip_newlines();
                if !self.eat_lexeme(",") {
                    break;
                }
                self.skip_newlines();
            }
            let close = self
                .expect_lexeme("]", "AXM-PAR-004", "Expected `]`")
                .map(|t| t.span)
                .unwrap_or_else(|| start.clone());
            return Expr::Array {
                items,
                span: start.merge(&close),
            };
        }

        // Block expression `{ ... }`
        if tok.lexeme == "{" {
            let start = tok.span.clone();
            let stmts = self.parse_block();
            return Expr::Block {
                stmts,
                span: start.merge(&self.current_span()),
            };
        }

        // `if` expression
        if tok.lexeme == "if" {
            if let Stmt::If {
                cond,
                then_body,
                else_body,
                span,
            } = self.parse_if_stmt()
            {
                return Expr::IfExpr {
                    cond: Box::new(cond),
                    then_branch: then_body,
                    else_branch: else_body,
                    span,
                };
            }
        }

        // `match` expression
        if tok.lexeme == "match" {
            let (subject, arms, span) = self.parse_match_parts();
            return Expr::MatchExpr {
                subject: Box::new(subject),
                arms,
                span,
            };
        }

        // Inline `query { SELECT ... }`
        if tok.lexeme == "query" && self.peek_offset(1).map(|t| t.lexeme) == Some("{") {
            let start = self.advance().unwrap().span;
            let sql = self.consume_balanced_raw();
            return Expr::Query {
                sql,
                span: start.merge(&self.current_span()),
            };
        }

        // Literals & identifiers
        self.advance();
        match tok.kind {
            TokenKind::Number => {
                if tok.lexeme.contains('.') && !tok.lexeme.starts_with("0x") {
                    Expr::Float {
                        raw: tok.lexeme.to_string(),
                        span: tok.span,
                    }
                } else {
                    Expr::Int {
                        raw: tok.lexeme.to_string(),
                        span: tok.span,
                    }
                }
            }
            TokenKind::DomainLit => Expr::Domain {
                raw: tok.lexeme.to_string(),
                span: tok.span,
            },
            TokenKind::ColorLit => Expr::Color {
                raw: tok.lexeme.to_string(),
                span: tok.span,
            },
            TokenKind::StringLit
            | TokenKind::InterpString
            | TokenKind::RawString
            | TokenKind::ByteString
            | TokenKind::RegexLit => Expr::Str {
                raw: tok.lexeme.to_string(),
                interpolated: tok.kind == TokenKind::InterpString,
                span: tok.span,
            },
            TokenKind::Keyword if tok.lexeme == "true" => Expr::Bool {
                value: true,
                span: tok.span,
            },
            TokenKind::Keyword if tok.lexeme == "false" => Expr::Bool {
                value: false,
                span: tok.span,
            },
            TokenKind::Keyword if tok.lexeme == "null" => Expr::Null { span: tok.span },
            TokenKind::Ident | TokenKind::Keyword | TokenKind::BitType => Expr::Ident {
                name: tok.lexeme.to_string(),
                span: tok.span,
            },
            _ => {
                self.diagnostics.push(Diagnostic::new(
                    "AXM-PAR-006",
                    Severity::Error,
                    tok.span.clone(),
                    format!("Expected expression, found `{}`.", tok.lexeme),
                ));
                self.sync_to_stmt();
                Expr::Null { span: tok.span }
            }
        }
    }

    fn parse_closure(&mut self) -> Expr {
        let start = self.advance().unwrap().span; // `|`
        let mut params = Vec::new();
        while !self.at_eof() && self.peek_lexeme() != "|" {
            let p_start = self.current_span();
            let (name, _) = self.parse_ident_name();
            let ty = if self.eat_lexeme(":") {
                self.parse_type_expr()
            } else {
                TypeExpr {
                    raw: "auto".to_string(),
                    is_optional: false,
                    error_type: None,
                    span: p_start.clone(),
                }
            };
            params.push(Param {
                name,
                span: p_start.merge(&ty.span),
                ty,
            });
            if !self.eat_lexeme(",") {
                break;
            }
        }
        self.expect_lexeme("|", "AXM-PAR-006", "Expected closing `|` in closure");
        if self.peek_lexeme() == "{" {
            let stmts = self.parse_block();
            let span = start.merge(&self.current_span());
            Expr::Closure {
                params,
                body: Box::new(Expr::Null { span: span.clone() }),
                block_body: Some(stmts),
                span,
            }
        } else {
            let body = self.parse_expr(0);
            let span = start.merge(body.span());
            Expr::Closure {
                params,
                body: Box::new(body),
                block_body: None,
                span,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_core_logic_generics_contracts_and_closures() {
        let src = r#"
pub async fn compute<T>(x: T, n: i64) -> i64 uses crypto, fs.write
  require n > 0
{
  let mut acc = 0
  defer io.print("done")
  for i in 1..=n {
    let double = |v: i64| v * 2
    acc += double(i)
  }
  match acc {
    0 => 1,
    _ => acc,
  }
  return acc
}
"#;
        let res = parse(src, "core.axm");
        assert!(res.diagnostics.is_empty(), "{:?}", res.diagnostics);
        assert_eq!(res.module.decls.len(), 1);
        match &res.module.decls[0] {
            Decl::Fn {
                is_pub,
                is_async,
                name,
                generics,
                uses,
                contracts,
                body,
                ..
            } => {
                assert!(*is_pub && *is_async);
                assert_eq!(name, "compute");
                assert_eq!(generics, &vec!["T".to_string()]);
                assert_eq!(uses, &vec!["crypto".to_string(), "fs.write".to_string()]);
                assert_eq!(contracts.len(), 1);
                assert_eq!(body.len(), 5);
            }
            other => panic!("expected Decl::Fn, got {other:?}"),
        }
    }

    #[test]
    fn parses_pratt_precedence_and_pipe() {
        let res = parse("fn p() { let y = 1 + 2 * 3 |> scale }", "pratt.axm");
        assert!(res.diagnostics.is_empty(), "{:?}", res.diagnostics);
        if let Decl::Fn { body, .. } = &res.module.decls[0] {
            if let Stmt::Let {
                init: Some(Expr::Binary { op, left, .. }),
                ..
            } = &body[0]
            {
                assert_eq!(op, "|>");
                assert!(matches!(**left, Expr::Binary { ref op, .. } if op == "+"));
            } else {
                panic!("unexpected AST shape");
            }
        }
    }

    #[test]
    fn parses_multiline_blueprints() {
        let src = r#"
app FutureSafe @dark @pqc {
  vault Notes {
    title: str,
    body: Secret<str>,
  }
  ui.auto(
    Notes,
    search: true,
    theme: #121214
  )
  crud(Notes, audit: true)
  auth(mode: "passkey")
  sync.p2p(
    mesh: "offline",
    encryption: "ML-KEM-1024"
  )
}
"#;
        let res = parse(src, "bp.axm");
        assert!(res.diagnostics.is_empty(), "{:?}", res.diagnostics);
        if let Decl::App { items, .. } = &res.module.decls[0] {
            assert_eq!(items.len(), 5);
            assert!(matches!(items[0], BlueprintItem::Vault { .. }));
            assert!(matches!(items[1], BlueprintItem::UiAuto { .. }));
            assert!(matches!(items[2], BlueprintItem::Crud { .. }));
            assert!(matches!(items[3], BlueprintItem::Auth { .. }));
            assert!(matches!(items[4], BlueprintItem::SyncP2p { .. }));
        } else {
            panic!("expected Decl::App");
        }
    }

    #[test]
    fn parses_nested_hardware_comb_and_sync_blocks() {
        let src = r#"
chip Alu {
  in clk: u1
  in op: u2
  in a: u8
  in b: u8
  out res: u8
  comb {
    match op {
      0 => {
        if a == b {
          res = 1
        } else {
          res = a + b
        }
      }
      _ => {
        res = 0
      }
    }
  }
  sync(clk, posedge) {
    if op == 0 {
      res = a
    } else {
      res = b
    }
  }
}
"#;
        let res = parse(src, "alu.axm");
        assert!(res.diagnostics.is_empty(), "{:?}", res.diagnostics);
        if let Decl::Chip { ports, blocks, .. } = &res.module.decls[0] {
            assert_eq!(ports.len(), 5);
            assert_eq!(blocks.len(), 2);
            assert!(!blocks[0].is_sync);
            assert!(blocks[1].is_sync);
            assert!(blocks[0].raw_body.contains("else"));
            assert!(blocks[1].raw_body.contains("else"));
        } else {
            panic!("expected Decl::Chip");
        }
    }

    #[test]
    fn parses_omni_domain_decls_and_recovers_from_errors() {
        let src = r#"
theme Dark { bg: #121214 }
style Card { padding: 16px }
i18n Copy { en: { title: "AXM" } }
view Panel {
  state count: i64 = 0
  heading "Title"
  button "Inc" on_click=inc
}
server Api {
  GET "/notes" => query { SELECT id FROM notes }
}
@shader(fragment)
fn shade() -> i32 { return 0 }
type KeyBits = u16 where self in 256..=1024
struct User { name: str }
enum ResultState { Ok, Err }
trait Hashable { fn hash() -> i64 }
impl Hashable for User { fn hash() -> i64 { return 1 } }
"#;
        let res = parse(src, "omni.axm");
        assert!(res.diagnostics.is_empty(), "{:?}", res.diagnostics);
        assert_eq!(res.module.decls.len(), 11);

        // Error recovery: malformed token followed by valid function
        let bad = "??? garbage\nfn recovered() -> i32 { return 42 }";
        let rbad = parse(bad, "recover.axm");
        assert!(!rbad.diagnostics.is_empty());
        assert!(rbad
            .module
            .decls
            .iter()
            .any(|d| matches!(d, Decl::Fn { name, .. } if name == "recovered")));
    }

    #[test]
    fn parses_all_six_flagship_examples_zero_errors() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../examples");
        let entries = std::fs::read_dir(dir).expect("examples dir must exist");
        let mut count = 0usize;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("axm") {
                let src = std::fs::read_to_string(&path).unwrap();
                let res = parse(&src, path.file_name().unwrap().to_str().unwrap());
                assert!(
                    res.diagnostics.is_empty(),
                    "failed parsing {}: {:?}",
                    path.display(),
                    res.diagnostics
                );
                count += 1;
            }
        }
        assert_eq!(count, 6);
    }
}
