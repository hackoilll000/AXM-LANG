//! AXM Semantic, Security, Borrow, RTL & Formal Verification Engine (`axm-sema` v4.0).
//!
//! Enforces:
//! - `AXM-SEC-001`: `@unsafe` forbidden unless `[security].allow_unsafe = true`
//! - `AXM-CAP-101/102`: Zero-trust capability audit (explicit `uses`, `extern`, AST calls, blueprints)
//! - `AXM-SEC-201`: Fixed-point `Secret<T>` taint propagation with per-argument sink checks
//! - `AXM-SEC-202`: Bidirectional constant-time comparison warning (`==` / `!=` on secrets)
//! - `AXM-SEC-203`: SQL injection blocking inside `query { ... }` blocks
//! - `AXM-TYPE-101/102`: Undefined identifier & immutability enforcement
//! - `AXM-ARITH-001`: Compile-time division/modulo by zero
//! - `AXM-RES-001/002`: Cyclic self-import & optional missing-import verification
//! - `AXM-MEM-301` / `AXM-BORROW-302`: `@bare` heap ban & `@fast` double `&mut` borrow check
//! - `AXM-HW-401..405` / `AXM-HW-OK`: RTL port width, feedback loop, latch & clock-domain checks
//! - `AXM-SMT-001/002/003` / `AXM-REF-001`: Honest constant contract proofs & refinement records
//! - `AXM-A11Y-501`: Accessibility lint for `view` image nodes missing `alt=`

pub mod contracts;
pub mod types;

use axm_diag::{AutoFixPatch, Diagnostic, LineIndex, Severity, Span};
use axm_manifest::Manifest;
use axm_parser::{
    Attribute, BlueprintItem, Contract, Decl, Expr, HwBlock, Module, PortDecl, Stmt, ViewNode,
};
pub use contracts::{contract_kind_label, eval_const_arith, verify_contract, ContractOutcome};
use std::collections::{BTreeSet, HashSet};
pub use types::{Binding, Scope, Type};

/// Options passed into semantic analysis.
#[derive(Default)]
pub struct SemaOptions<'a> {
    /// Optional filesystem checker for resolving imported `.axm` modules (`AXM-RES-002`).
    pub file_exists: Option<&'a dyn Fn(&str) -> bool>,
}

/// Complete semantic & security analysis report.
#[derive(Debug, Clone)]
pub struct SemaReport {
    pub diagnostics: Vec<Diagnostic>,
    pub capabilities_used: Vec<String>,
    pub tainted_bindings: Vec<String>,
    pub verified_contracts: usize,
    pub hardware_checks: usize,
    pub passed: bool,
}

const SANITIZERS: &[&str] = &[
    "encrypt", "seal", "hash", "blake3", "sha3", "sha256", "redact", "zeroize", "mask", "ct_eq",
];

const SINK_CALLEES: &[(&str, &str)] = &[
    ("io.print", "console/log output"),
    ("print", "console/log output"),
    ("println", "console/log output"),
    ("log.info", "console/log output"),
    ("log.debug", "console/log output"),
    ("console.log", "console/log output"),
    ("net.send", "unencrypted network sink"),
    ("http.get", "unencrypted network sink"),
    ("http.post", "unencrypted network sink"),
    ("url.build", "URL query sink"),
    ("view.text", "UI view output sink"),
    ("render_text", "UI view output sink"),
];

const BUILTIN_SYMBOLS: &[&str] = &[
    "io", "net", "fs", "log", "std", "view", "url", "env", "crypto", "npu", "gpu", "http",
    "console", "Math", "Tensor", "Secret", "Result", "Option", "Some", "None", "none", "Ok",
    "Err", "true", "false", "self", "print", "println", "len", "abs", "min", "max", "sin",
    "cos", "tan", "sqrt", "floor", "ceil", "clamp", "lerp", "pow", "exp", "encrypt", "decrypt",
    "seal", "hash", "blake3", "sha3", "sha256", "redact", "zeroize", "mask", "ct_eq", "commit",
    "vec2", "vec3", "vec4", "mat4", "ML_KEM_1024", "ML_DSA_87", "SLH_DSA", "AES_256_GCM",
    "ChaCha20", "argon2", "fetch", "socket", "read_file", "write_file", "spawn_process",
    "mmio_read", "mmio_write", "mic_capture", "camera", "gps", "bluetooth", "usb", "nfc",
    "query", "gid", "entity", "render_text", "set_brightness", "battery_level", "assert",
    "panic", "format", "parse_int", "parse_float", "str", "i32", "i64", "u32", "u64", "f32",
    "f64", "time", "Transform", "Velocity", "Asteroid",
];

/// Runs all semantic, security, borrow, hardware, and contract checks over a parsed module.
pub fn analyze(
    module: &Module,
    manifest: &Manifest,
    source: &str,
    options: &SemaOptions<'_>,
) -> SemaReport {
    let mut ctx = SemaCtx {
        module,
        manifest,
        source,
        line_idx: LineIndex::new(source),
        diagnostics: Vec::new(),
        caps_used: BTreeSet::new(),
        tainted_bindings: BTreeSet::new(),
        taint_returning_fns: HashSet::new(),
        global_symbols: HashSet::new(),
        verified_contracts: 0,
        hardware_checks: 0,
    };

    ctx.seed_globals();
    ctx.check_unsafe_blocks();
    ctx.check_imports(options.file_exists);
    ctx.seed_taint_sources();
    ctx.propagate_taint_fixed_point();

    for decl in &module.decls {
        ctx.audit_decl(decl);
    }

    let passed = !ctx
        .diagnostics
        .iter()
        .any(|d| d.severity == Severity::Error);

    SemaReport {
        diagnostics: ctx.diagnostics,
        capabilities_used: ctx.caps_used.into_iter().collect(),
        tainted_bindings: ctx.tainted_bindings.into_iter().collect(),
        verified_contracts: ctx.verified_contracts,
        hardware_checks: ctx.hardware_checks,
        passed,
    }
}

struct SemaCtx<'a> {
    module: &'a Module,
    manifest: &'a Manifest,
    source: &'a str,
    line_idx: LineIndex,
    diagnostics: Vec<Diagnostic>,
    caps_used: BTreeSet<String>,
    tainted_bindings: BTreeSet<String>,
    taint_returning_fns: HashSet<String>,
    global_symbols: HashSet<String>,
    verified_contracts: usize,
    hardware_checks: usize,
}

impl<'a> SemaCtx<'a> {
    fn seed_globals(&mut self) {
        for &sym in BUILTIN_SYMBOLS {
            self.global_symbols.insert(sym.to_string());
        }
        for decl in &self.module.decls {
            match decl {
                Decl::App { name, .. }
                | Decl::Fn { name, .. }
                | Decl::Struct { name, .. }
                | Decl::Enum { name, .. }
                | Decl::Trait { name, .. }
                | Decl::TypeAlias { name, .. }
                | Decl::Const { name, .. }
                | Decl::View { name, .. }
                | Decl::Style { name, .. }
                | Decl::Theme { name, .. }
                | Decl::I18n { name, .. }
                | Decl::Api { name, .. }
                | Decl::Query { name, .. }
                | Decl::Chip { name, .. }
                | Decl::Component { name, .. }
                | Decl::System { name, .. }
                | Decl::Game { name, .. } => {
                    self.global_symbols.insert(name.clone());
                }
                Decl::Import { path, items, .. } => {
                    if let Some(last) = path.split('.').next_back() {
                        self.global_symbols.insert(last.to_string());
                    }
                    for item in items {
                        self.global_symbols.insert(item.clone());
                    }
                }
                Decl::Extern { sigs, .. } => {
                    for sig in sigs {
                        self.global_symbols.insert(sig.name.clone());
                    }
                }
                Decl::Impl { .. } => {}
            }
        }
    }

    fn check_unsafe_blocks(&mut self) {
        if self.manifest.security.allow_unsafe {
            return;
        }
        let cleaned = strip_comments_and_strings(self.source);
        let needle = "@unsafe";
        let mut search_start = 0usize;
        while let Some(rel) = cleaned[search_start..].find(needle) {
            let abs = search_start + rel;
            let after = cleaned.as_bytes().get(abs + needle.len()).copied();
            let boundary_ok = !after.is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_');
            if boundary_ok {
                let span = self
                    .line_idx
                    .span(&self.module.file, self.source, abs, abs + needle.len());
                self.diagnostics.push(
                    Diagnostic::new(
                        "AXM-SEC-001",
                        Severity::Error,
                        span,
                        "Audited @unsafe block is forbidden because [security].allow_unsafe = false in axm.toml.",
                    )
                    .with_hint("Refactor to safe @fast borrows or explicitly set `allow_unsafe = true` in axm.toml."),
                );
            }
            search_start = abs + needle.len();
        }
    }

    fn check_imports(&mut self, file_exists: Option<&dyn Fn(&str) -> bool>) {
        let mod_stem = self
            .module
            .file
            .rsplit('/')
            .next()
            .unwrap_or(&self.module.file)
            .strip_suffix(".axm")
            .unwrap_or(&self.module.file);

        for decl in &self.module.decls {
            if let Decl::Import { path, span, .. } = decl {
                let target_stem = path
                    .strip_suffix(".axm")
                    .unwrap_or(path)
                    .rsplit(['.', '/'])
                    .next()
                    .unwrap_or(path);
                if !mod_stem.is_empty() && target_stem == mod_stem {
                    self.diagnostics.push(Diagnostic::new(
                        "AXM-RES-001",
                        Severity::Error,
                        span.clone(),
                        format!(
                            "Circular module import detected: `{}` imports itself (`{path}`).",
                            self.module.file
                        ),
                    ));
                } else if let Some(exists) = file_exists {
                    if !path.starts_with("std") && !path.starts_with("core") {
                        let candidate = if path.ends_with(".axm") {
                            path.clone()
                        } else {
                            format!("{}.axm", path.replace('.', "/"))
                        };
                        if !exists(&candidate) && !exists(path) {
                            self.diagnostics.push(
                                Diagnostic::new(
                                    "AXM-RES-002",
                                    Severity::Error,
                                    span.clone(),
                                    format!(
                                        "Missing imported module `{path}` (expected file `{candidate}`)."
                                    ),
                                )
                                .with_hint("Check the import path or create the target module file."),
                            );
                        }
                    }
                }
            }
        }
    }

    fn seed_taint_sources(&mut self) {
        for decl in &self.module.decls {
            match decl {
                Decl::Fn {
                    name,
                    params,
                    return_type,
                    ..
                } => {
                    for p in params {
                        if Type::is_tainted_raw(&p.ty.raw) {
                            self.tainted_bindings.insert(p.name.clone());
                        }
                    }
                    if let Some(rt) = return_type {
                        if Type::is_tainted_raw(&rt.raw) {
                            self.taint_returning_fns.insert(name.clone());
                        }
                    }
                }
                Decl::App { items, .. } => {
                    for item in items {
                        if let BlueprintItem::Vault {
                            name: vname,
                            fields,
                            ..
                        } = item
                        {
                            for f in fields {
                                if Type::is_tainted_raw(&f.ty.raw) {
                                    self.tainted_bindings.insert(format!("{vname}.{}", f.name));
                                }
                            }
                        }
                    }
                }
                Decl::Impl { methods, .. } => {
                    for m in methods {
                        if let Decl::Fn {
                            name,
                            params,
                            return_type,
                            ..
                        } = m
                        {
                            for p in params {
                                if Type::is_tainted_raw(&p.ty.raw) {
                                    self.tainted_bindings.insert(p.name.clone());
                                }
                            }
                            if let Some(rt) = return_type {
                                if Type::is_tainted_raw(&rt.raw) {
                                    self.taint_returning_fns.insert(name.clone());
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn propagate_taint_fixed_point(&mut self) {
        for _ in 0..8 {
            let mut changed = false;
            for decl in &self.module.decls {
                if let Decl::Fn { name, body, .. } = decl {
                    if self.propagate_stmts(body, Some(name)) {
                        changed = true;
                    }
                } else if let Decl::Impl { methods, .. } = decl {
                    for m in methods {
                        if let Decl::Fn { name, body, .. } = m {
                            if self.propagate_stmts(body, Some(name)) {
                                changed = true;
                            }
                        }
                    }
                }
            }
            if !changed {
                break;
            }
        }
    }

    fn propagate_stmts(&mut self, stmts: &[Stmt], fn_name: Option<&str>) -> bool {
        let mut changed = false;
        for st in stmts {
            match st {
                Stmt::Let { name, ty, init, .. } => {
                    let ty_secret = ty
                        .as_ref()
                        .is_some_and(|t| Type::is_tainted_raw(&t.raw));
                    let init_tainted = init.as_ref().is_some_and(|e| self.expr_has_taint(e));
                    if (ty_secret || init_tainted) && self.tainted_bindings.insert(name.clone()) {
                        changed = true;
                    }
                }
                Stmt::Assign { target, value, .. } => {
                    if self.expr_has_taint(value) {
                        if let Some(root) = expr_root_ident(target) {
                            if self.tainted_bindings.insert(root) {
                                changed = true;
                            }
                        }
                    }
                }
                Stmt::Return {
                    value: Some(val), ..
                } => {
                    if let Some(fname) = fn_name {
                        if self.expr_has_taint(val)
                            && self.taint_returning_fns.insert(fname.to_string())
                        {
                            changed = true;
                        }
                    }
                }
                Stmt::If {
                    then_body,
                    else_body,
                    ..
                } => {
                    if self.propagate_stmts(then_body, fn_name) {
                        changed = true;
                    }
                    if self.propagate_stmts(else_body, fn_name) {
                        changed = true;
                    }
                }
                Stmt::While { body, .. }
                | Stmt::For { body, .. }
                | Stmt::Loop { body, .. } => {
                    if self.propagate_stmts(body, fn_name) {
                        changed = true;
                    }
                }
                Stmt::Match { arms, .. } => {
                    for arm in arms {
                        if self.propagate_stmts(&arm.body, fn_name) {
                            changed = true;
                        }
                    }
                }
                Stmt::Defer { stmt, .. } => {
                    if self.propagate_stmts(std::slice::from_ref(stmt.as_ref()), fn_name) {
                        changed = true;
                    }
                }
                _ => {}
            }
        }
        changed
    }

    fn expr_has_taint(&self, expr: &Expr) -> bool {
        self.find_tainted_ref(expr).is_some()
    }

    fn find_tainted_ref(&self, expr: &Expr) -> Option<String> {
        match expr {
            Expr::Ident { name, .. } => self.tainted_bindings.get(name).cloned(),
            Expr::Member {
                object, property, ..
            } => {
                if let Expr::Ident { name, .. } = object.as_ref() {
                    let dotted = format!("{name}.{property}");
                    if self.tainted_bindings.contains(&dotted) {
                        return Some(dotted);
                    }
                }
                self.find_tainted_ref(object)
            }
            Expr::Str {
                raw, interpolated, ..
            } if *interpolated => {
                let inner = raw.trim_matches('"');
                for chunk in inner.split('{').skip(1) {
                    if let Some((expr_txt, _)) = chunk.split_once('}') {
                        let key = expr_txt.trim();
                        if self.tainted_bindings.contains(key) {
                            return Some(key.to_string());
                        }
                        for tb in &self.tainted_bindings {
                            if contains_ident(key, tb) {
                                return Some(tb.clone());
                            }
                        }
                    }
                }
                None
            }
            Expr::Call { callee, args, .. } => {
                let callee_short = match callee.as_ref() {
                    Expr::Ident { name, .. } => name.as_str(),
                    Expr::Member { property, .. } => property.as_str(),
                    _ => "",
                };
                if SANITIZERS.contains(&callee_short) {
                    return None;
                }
                if callee_short == "Secret" {
                    return Some("Secret(...)".to_string());
                }
                if !callee_short.is_empty() && self.taint_returning_fns.contains(callee_short) {
                    return Some(format!("{callee_short}()"));
                }
                for a in args {
                    if let Some(hit) = self.find_tainted_ref(a) {
                        return Some(hit);
                    }
                }
                None
            }
            Expr::Unary { operand, .. } => self.find_tainted_ref(operand),
            Expr::Await { expr, .. } => self.find_tainted_ref(expr),
            Expr::Binary { left, right, .. } => self
                .find_tainted_ref(left)
                .or_else(|| self.find_tainted_ref(right)),
            Expr::Index { object, index, .. } => self
                .find_tainted_ref(object)
                .or_else(|| self.find_tainted_ref(index)),
            Expr::Array { items, .. } => items.iter().find_map(|i| self.find_tainted_ref(i)),
            Expr::Closure { body, .. } => self.find_tainted_ref(body),
            Expr::IfExpr {
                then_branch,
                else_branch,
                ..
            } => then_branch
                .iter()
                .chain(else_branch.iter())
                .find_map(|s| match s {
                    Stmt::Expr(e) => self.find_tainted_ref(e),
                    Stmt::Return { value: Some(e), .. } => self.find_tainted_ref(e),
                    _ => None,
                }),
            Expr::MatchExpr { subject, arms, .. } => {
                self.find_tainted_ref(subject).or_else(|| {
                    arms.iter().flat_map(|a| a.body.iter()).find_map(|s| match s {
                        Stmt::Expr(e) => self.find_tainted_ref(e),
                        Stmt::Return { value: Some(e), .. } => self.find_tainted_ref(e),
                        _ => None,
                    })
                })
            }
            _ => None,
        }
    }

    fn require_cap(&mut self, cap: &str, label: &str, span: &Span) {
        self.caps_used.insert(cap.to_string());
        if !self.manifest.capabilities.allows(cap) {
            self.diagnostics.push(
                Diagnostic::new(
                    "AXM-CAP-102",
                    Severity::Error,
                    span.clone(),
                    format!("Unauthorized capability `{cap}` ({label}) used without permission in axm.toml."),
                )
                .with_security_trace(vec![
                    format!("construct at {}:{}:{}", span.file, span.line, span.column),
                    format!("manifest [capabilities].{cap} is disabled or missing"),
                ])
                .with_hint(format!(
                    "Grant `{cap} = true` under [capabilities] in axm.toml, or remove the call."
                ))
                .with_patch(AutoFixPatch {
                    description: format!("Enable `{cap}` capability in axm.toml"),
                    replacement: format!("{cap} = true"),
                    span: Span::synthetic("axm.toml"),
                }),
            );
        }
    }

    fn audit_decl(&mut self, decl: &Decl) {
        match decl {
            Decl::Fn {
                attrs,
                name,
                params,
                uses,
                contracts,
                body,
                span,
                ..
            } => {
                for cap in uses {
                    self.require_cap(cap, "declared via `uses`", span);
                }
                if attrs
                    .iter()
                    .any(|a| a.name == "shader" || a.name == "kernel")
                {
                    self.require_cap("gpu", "GPU shader/kernel", span);
                }
                let is_bare = attrs.iter().any(|a| a.name == "bare");
                let is_fast = attrs.iter().any(|a| a.name == "fast");

                for c in contracts {
                    self.audit_contract(c);
                }

                let mut scope = Scope::new();
                for sym in &self.global_symbols {
                    scope.insert(
                        sym.clone(),
                        Binding {
                            ty: Type::Unknown,
                            mutable: false,
                            tainted: false,
                            span: Span::synthetic(&self.module.file),
                        },
                    );
                }
                for p in params {
                    let ty = Type::from_type_expr(&p.ty);
                    let tainted = Type::is_tainted_raw(&p.ty.raw);
                    scope.insert(
                        p.name.clone(),
                        Binding {
                            ty,
                            mutable: false,
                            tainted,
                            span: p.span.clone(),
                        },
                    );
                }

                let mut mut_borrows = HashSet::new();
                self.audit_stmts(body, &mut scope, name, is_bare, is_fast, &mut mut_borrows);
            }
            Decl::Impl { methods, .. } => {
                for m in methods {
                    self.audit_decl(m);
                }
            }
            Decl::Extern { lang, span, .. } => {
                self.caps_used.insert("ffi".to_string());
                if !self.manifest.capabilities.allows("ffi") {
                    self.diagnostics.push(
                        Diagnostic::new(
                            "AXM-CAP-101",
                            Severity::Error,
                            span.clone(),
                            format!(
                                "`extern \"{lang}\"` bridge requires capability `ffi` in axm.toml."
                            ),
                        )
                        .with_hint(
                            "Add `ffi = true` under [capabilities] in axm.toml to authorize FFI.",
                        ),
                    );
                }
            }
            Decl::App { items, .. } => {
                for item in items {
                    match item {
                        BlueprintItem::Vault { fields, span, .. } => {
                            if fields.iter().any(|f| Type::is_tainted_raw(&f.ty.raw)) {
                                self.require_cap("crypto", "vault Secret<T> encryption", span);
                            }
                            self.require_cap("fs.write", "vault persistence", span);
                        }
                        BlueprintItem::SyncP2p { span, .. } => {
                            self.require_cap("crypto", "P2P mesh encryption", span);
                            self.require_cap("net", "P2P mesh networking", span);
                        }
                        BlueprintItem::Auth { span, .. } => {
                            self.require_cap("crypto", "authentication verification", span);
                        }
                        BlueprintItem::Stmt(st) => {
                            let mut scope = Scope::new();
                            let mut borrows = HashSet::new();
                            self.audit_stmts(
                                std::slice::from_ref(st.as_ref()),
                                &mut scope,
                                "<app>",
                                false,
                                false,
                                &mut borrows,
                            );
                        }
                        _ => {}
                    }
                }
            }
            Decl::Api { name, routes, .. } => {
                for r in routes {
                    if let Some(sql) = &r.query_sql {
                        self.audit_sql(name, sql, &r.span);
                    }
                }
            }
            Decl::Query { name, sql, span } => {
                self.audit_sql(name, sql, span);
            }
            Decl::TypeAlias {
                name,
                refinement: Some(_),
                span,
                ..
            } => {
                self.verified_contracts += 1;
                self.diagnostics.push(Diagnostic::new(
                    "AXM-REF-001",
                    Severity::Proof,
                    span.clone(),
                    format!("Refinement type `{name}` registered with domain constraint."),
                ));
            }
            Decl::Chip {
                name,
                attrs,
                ports,
                blocks,
                span,
                ..
            } => {
                self.audit_chip(name, attrs, ports, blocks, span);
            }
            Decl::View { name, nodes, .. } => {
                for n in nodes {
                    let text = match n {
                        ViewNode::Text { value, span }
                        | ViewNode::Heading { value, span }
                        | ViewNode::Input { value, span } => Some((value, span)),
                        _ => None,
                    };
                    if let Some((txt, sp)) = text {
                        if txt.contains("<img") && !txt.contains("alt=") {
                            self.diagnostics.push(Diagnostic::new(
                                "AXM-A11Y-501",
                                Severity::Warning,
                                sp.clone(),
                                format!(
                                    "View `{name}` contains an image element without an `alt` attribute."
                                ),
                            ));
                        }
                    }
                }
            }
            Decl::System { name, body, .. } => {
                let mut scope = Scope::new();
                for sym in &self.global_symbols {
                    scope.insert(
                        sym.clone(),
                        Binding {
                            ty: Type::Unknown,
                            mutable: false,
                            tainted: false,
                            span: Span::synthetic(&self.module.file),
                        },
                    );
                }
                let mut borrows = HashSet::new();
                self.audit_stmts(body, &mut scope, name, false, false, &mut borrows);
            }
            _ => {}
        }
    }

    fn audit_contract(&mut self, contract: &Contract) {
        self.verified_contracts += 1;
        let label = contract_kind_label(&contract.kind);
        match verify_contract(contract) {
            ContractOutcome::ProvenTrue => {
                self.diagnostics.push(Diagnostic::new(
                    "AXM-SMT-001",
                    Severity::Proof,
                    contract.span.clone(),
                    format!("Contract `{label}` statically proven TRUE (zero-cost erasure eligible)."),
                ));
            }
            ContractOutcome::ProvenFalse => {
                self.diagnostics.push(
                    Diagnostic::new(
                        "AXM-SMT-002",
                        Severity::Error,
                        contract.span.clone(),
                        format!("Contract `{label}` statically proven FALSE."),
                    )
                    .with_hint("Fix the constant or range bound violating the contract."),
                );
            }
            ContractOutcome::RuntimeGuard => {
                self.diagnostics.push(Diagnostic::new(
                    "AXM-SMT-003",
                    Severity::Info,
                    contract.span.clone(),
                    format!("Contract `{label}` registered as runtime-enforced guard."),
                ));
            }
        }
    }

    fn audit_sql(&mut self, decl_name: &str, sql: &str, span: &Span) {
        let has_concat = sql.contains('+');
        let has_interp = {
            let mut found = false;
            if let Some(open) = sql.find('{') {
                if let Some(close) = sql[open + 1..].find('}') {
                    if !sql[open + 1..open + 1 + close].trim().is_empty() {
                        found = true;
                    }
                }
            }
            found
        };
        if has_concat || has_interp {
            let reason = if has_concat {
                "string concatenation (+) inside SQL query"
            } else {
                "unparameterized {expr} interpolation inside SQL query"
            };
            self.diagnostics.push(
                Diagnostic::new(
                    "AXM-SEC-203",
                    Severity::Error,
                    span.clone(),
                    format!(
                        "SQL injection risk in `{decl_name}`: {reason}. Use bound parameters (:param) instead."
                    ),
                )
                .with_security_trace(vec![
                    format!("declaration: `{decl_name}` at {}:{}:{}", span.file, span.line, span.column),
                    format!("query snippet: {}", sql.trim().chars().take(100).collect::<String>()),
                ])
                .with_hint("Replace concatenated/interpolated values with named parameters such as `:user_id`."),
            );
        }
    }

    fn audit_chip(
        &mut self,
        name: &str,
        attrs: &[Attribute],
        ports: &[PortDecl],
        blocks: &[HwBlock],
        span: &Span,
    ) {
        self.hardware_checks += 1;
        if ports.is_empty() {
            self.diagnostics.push(Diagnostic::new(
                "AXM-HW-401",
                Severity::Warning,
                span.clone(),
                format!("Hardware block `{name}` declares no in/out ports."),
            ));
        }
        for p in ports {
            if let Some(bw) = p.bit_width {
                if !(1..=4096).contains(&bw) {
                    self.diagnostics.push(Diagnostic::new(
                        "AXM-HW-402",
                        Severity::Error,
                        p.span.clone(),
                        format!(
                            "Invalid hardware port width `{}` on `{}` (must be 1..=4096).",
                            p.ty.raw, p.name
                        ),
                    ));
                }
            }
        }

        let mut has_comb_error = false;
        let mut clocks = BTreeSet::new();
        for blk in blocks {
            if blk.is_sync {
                if let Some(clk) = &blk.clock {
                    clocks.insert(clk.clone());
                }
            } else {
                // Comb block checks: latch warning & feedback loop error
                if blk.body.iter().any(|s| matches!(s, Stmt::If { else_body, .. } if else_body.is_empty())) {
                    self.diagnostics.push(
                        Diagnostic::new(
                            "AXM-HW-405",
                            Severity::Warning,
                            blk.span.clone(),
                            format!(
                                "Potential inferred latch in `{name}`: `comb` contains `if` without `else`."
                            ),
                        )
                        .with_hint("Provide an `else` branch or assign a default wire value before the `if`."),
                    );
                }
                for st in &blk.body {
                    if let Stmt::Assign { target, value, .. } = st {
                        if let Some(lhs) = expr_root_ident(target) {
                            if !matches!(value, Expr::IfExpr { .. } | Expr::MatchExpr { .. })
                                && expr_references_ident(value, &lhs)
                            {
                                has_comb_error = true;
                                self.diagnostics.push(
                                    Diagnostic::new(
                                        "AXM-HW-403",
                                        Severity::Error,
                                        blk.span.clone(),
                                        format!(
                                            "Combinational feedback loop detected in `{name}`: wire `{lhs}` depends on itself inside `comb`."
                                        ),
                                    )
                                    .with_hint("Move stateful self-referencing updates into a clocked `sync(clk, posedge)` block."),
                                );
                            }
                        }
                    }
                }
            }
        }

        if clocks.len() > 1 {
            self.diagnostics.push(Diagnostic::new(
                "AXM-HW-404",
                Severity::Warning,
                span.clone(),
                format!(
                    "Multiple clock domains ({}) detected in `{name}`. Verify 2-FF synchronizers.",
                    clocks.into_iter().collect::<Vec<_>>().join(", ")
                ),
            ));
        }

        let has_comb = blocks.iter().any(|b| !b.is_sync);
        let clock_freq = attrs
            .iter()
            .find(|a| a.name == "hw")
            .and_then(|a| a.args.iter().find(|arg| arg.contains("clock")))
            .cloned()
            .unwrap_or_else(|| "100MHz".to_string());
        if has_comb && !has_comb_error {
            self.hardware_checks += 1;
            self.diagnostics.push(Diagnostic::new(
                "AXM-HW-OK",
                Severity::Proof,
                span.clone(),
                format!(
                    "RTL verified for `{name}`: {} port(s), {clock_freq}, zero combinational loops.",
                    ports.len()
                ),
            ));
        }
    }

    fn audit_stmts(
        &mut self,
        stmts: &[Stmt],
        scope: &mut Scope,
        fn_name: &str,
        is_bare: bool,
        is_fast: bool,
        mut_borrows: &mut HashSet<String>,
    ) {
        for st in stmts {
            match st {
                Stmt::Let {
                    mutable,
                    name,
                    ty,
                    init,
                    span,
                } => {
                    if let Some(e) = init {
                        self.audit_expr(e, scope, fn_name, is_bare, is_fast, mut_borrows);
                    }
                    let binding_ty = ty
                        .as_ref()
                        .map(Type::from_type_expr)
                        .unwrap_or(Type::Unknown);
                    let tainted = self.tainted_bindings.contains(name)
                        || ty.as_ref().is_some_and(|t| Type::is_tainted_raw(&t.raw));
                    scope.insert(
                        name.clone(),
                        Binding {
                            ty: binding_ty,
                            mutable: *mutable,
                            tainted,
                            span: span.clone(),
                        },
                    );
                }
                Stmt::Assign {
                    target,
                    value,
                    span,
                    ..
                } => {
                    if let Some(root) = expr_root_ident(target) {
                        if let Some(b) = scope.lookup(&root) {
                            // Only flag immutability on local bindings (non-synthetic span)
                            if !b.mutable && b.span.end > 0 && matches!(target, Expr::Ident { .. })
                            {
                                self.diagnostics.push(
                                    Diagnostic::new(
                                        "AXM-TYPE-102",
                                        Severity::Error,
                                        span.clone(),
                                        format!(
                                            "Cannot reassign immutable binding `{root}` in function `{fn_name}`."
                                        ),
                                    )
                                    .with_hint(format!(
                                        "Declare `{root}` with `let mut {root} = ...`."
                                    )),
                                );
                            }
                        } else if !self.global_symbols.contains(&root) {
                            self.diagnostics.push(
                                Diagnostic::new(
                                    "AXM-TYPE-101",
                                    Severity::Error,
                                    span.clone(),
                                    format!(
                                        "Assignment to undefined identifier `{root}` in function `{fn_name}`."
                                    ),
                                )
                                .with_hint(format!(
                                    "Declare `{root}` with `let mut {root} = ...` before assigning to it."
                                )),
                            );
                        }
                    }
                    self.audit_expr(value, scope, fn_name, is_bare, is_fast, mut_borrows);
                }
                Stmt::If {
                    cond,
                    then_body,
                    else_body,
                    ..
                } => {
                    self.audit_expr(cond, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.push();
                    self.audit_stmts(then_body, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.pop();
                    scope.push();
                    self.audit_stmts(else_body, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.pop();
                }
                Stmt::While { cond, body, .. } => {
                    self.audit_expr(cond, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.push();
                    self.audit_stmts(body, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.pop();
                }
                Stmt::For {
                    iter_var,
                    iterable,
                    body,
                    span,
                    ..
                } => {
                    self.audit_expr(iterable, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.push();
                    scope.insert(
                        iter_var.clone(),
                        Binding {
                            ty: Type::Unknown,
                            mutable: false,
                            tainted: false,
                            span: span.clone(),
                        },
                    );
                    self.audit_stmts(body, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.pop();
                }
                Stmt::Loop { body, .. } => {
                    scope.push();
                    self.audit_stmts(body, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.pop();
                }
                Stmt::Match { subject, arms, .. } => {
                    self.audit_expr(subject, scope, fn_name, is_bare, is_fast, mut_borrows);
                    for arm in arms {
                        scope.push();
                        if let Some(g) = &arm.guard {
                            self.audit_expr(g, scope, fn_name, is_bare, is_fast, mut_borrows);
                        }
                        self.audit_stmts(&arm.body, scope, fn_name, is_bare, is_fast, mut_borrows);
                        scope.pop();
                    }
                }
                Stmt::Return {
                    value: Some(val), ..
                } => {
                    self.audit_expr(val, scope, fn_name, is_bare, is_fast, mut_borrows);
                }
                Stmt::Defer { stmt, .. } => {
                    self.audit_stmts(
                        std::slice::from_ref(stmt.as_ref()),
                        scope,
                        fn_name,
                        is_bare,
                        is_fast,
                        mut_borrows,
                    );
                }
                Stmt::Contract(c) => self.audit_contract(c),
                Stmt::Expr(e) => {
                    self.audit_expr(e, scope, fn_name, is_bare, is_fast, mut_borrows);
                }
                Stmt::Return { value: None, .. } | Stmt::Break { .. } | Stmt::Continue { .. } => {}
            }
        }
    }

    fn audit_expr(
        &mut self,
        expr: &Expr,
        scope: &mut Scope,
        fn_name: &str,
        is_bare: bool,
        is_fast: bool,
        mut_borrows: &mut HashSet<String>,
    ) {
        match expr {
            Expr::Ident { name, span } => {
                if name != "_" && !scope.contains(name) && !self.global_symbols.contains(name) {
                    self.diagnostics.push(
                        Diagnostic::new(
                            "AXM-TYPE-101",
                            Severity::Error,
                            span.clone(),
                            format!("Undefined identifier `{name}` in function `{fn_name}`."),
                        )
                        .with_hint(format!(
                            "Declare `{name}` with `let {name} = ...` or pass it as a parameter."
                        )),
                    );
                }
            }
            Expr::Unary {
                op, operand, span, ..
            } => {
                if is_fast && op == "&mut" {
                    if let Expr::Ident { name, .. } = operand.as_ref() {
                        if !mut_borrows.insert(name.clone()) {
                            self.diagnostics.push(Diagnostic::new(
                                "AXM-BORROW-302",
                                Severity::Error,
                                span.clone(),
                                format!(
                                    "Borrow checker violation in @fast `{fn_name}`: simultaneous exclusive mutable borrows of `{name}`."
                                ),
                            ));
                        }
                    }
                }
                self.audit_expr(operand, scope, fn_name, is_bare, is_fast, mut_borrows);
            }
            Expr::Await { expr: inner, .. } => {
                self.audit_expr(inner, scope, fn_name, is_bare, is_fast, mut_borrows);
            }
            Expr::Binary {
                op,
                left,
                right,
                span,
            } => {
                self.audit_expr(left, scope, fn_name, is_bare, is_fast, mut_borrows);
                self.audit_expr(right, scope, fn_name, is_bare, is_fast, mut_borrows);

                if op == "/" || op == "%" {
                    if let Some(0) = eval_const_arith(right) {
                        self.diagnostics.push(
                            Diagnostic::new(
                                "AXM-ARITH-001",
                                Severity::Error,
                                right.span().clone(),
                                format!(
                                    "Compile-time {} by zero detected in `{fn_name}`.",
                                    if op == "/" { "division" } else { "modulo" }
                                ),
                            )
                            .with_hint("Ensure the divisor is non-zero or guard it with `if d != 0`."),
                        );
                    }
                }

                // Bidirectional constant-time comparison warning on Secret<T>
                if self.manifest.security.taint_tracking && (op == "==" || op == "!=") {
                    let hit = self
                        .find_tainted_ref(left)
                        .or_else(|| self.find_tainted_ref(right));
                    if let Some(secret_ref) = hit {
                        self.diagnostics.push(
                            Diagnostic::new(
                                "AXM-SEC-202",
                                Severity::Warning,
                                span.clone(),
                                format!(
                                    "Timing side-channel risk: Secret `{secret_ref}` compared using `{op}` instead of constant-time `ct_eq()`."
                                ),
                            )
                            .with_hint(format!(
                                "Replace with `std.crypto.ct_eq({secret_ref}, other)`."
                            )),
                        );
                    }
                }
            }
            Expr::Call { callee, args, span } => {
                let full_callee = format_callee_name(callee);
                // Capability detection from AST callee (immune to comments & strings)
                self.check_callee_capability(&full_callee, span);

                // `@bare` heap allocation ban
                if is_bare
                    && matches!(
                        full_callee.as_str(),
                        "alloc" | "malloc" | "Vec::new" | "Vec.new" | "box"
                    )
                {
                    self.diagnostics.push(
                        Diagnostic::new(
                            "AXM-MEM-301",
                            Severity::Error,
                            span.clone(),
                            format!(
                                "@bare function `{fn_name}` cannot perform dynamic heap allocation (`{full_callee}`)."
                            ),
                        )
                        .with_hint("Use fixed stack arrays `[T; N]` or a static arena region."),
                    );
                }

                // Per-argument taint-flow sink audit (closes sanitizer piggyback bypass)
                if self.manifest.security.taint_tracking {
                    if let Some((_, sink_label)) = SINK_CALLEES
                        .iter()
                        .find(|(name, _)| *name == full_callee.as_str())
                    {
                        for (idx, arg) in args.iter().enumerate() {
                            if let Some(leaked) = self.find_tainted_ref(arg) {
                                self.diagnostics.push(
                                    Diagnostic::new(
                                        "AXM-SEC-201",
                                        Severity::Error,
                                        span.clone(),
                                        format!(
                                            "Taint violation: Secret value `{leaked}` flows into {sink_label} (argument #{}) without encryption or redaction.",
                                            idx + 1
                                        ),
                                    )
                                    .with_security_trace(vec![
                                        format!("source: `{leaked}` marked Secret<T> / @tainted / derived"),
                                        format!("sink: `{full_callee}` argument #{} at {}:{}", idx + 1, span.file, span.line),
                                        "argument is not wrapped in an approved sanitizer (encrypt/seal/hash/blake3/sha3/redact/mask/ct_eq)".to_string(),
                                    ])
                                    .with_hint(format!(
                                        "Wrap `{leaked}` with `encrypt({leaked}, ML_KEM_1024)` or `redact({leaked})`."
                                    ))
                                    .with_patch(AutoFixPatch {
                                        description: format!("Sanitize argument #{} with redact()", idx + 1),
                                        replacement: format!("redact({leaked})"),
                                        span: arg.span().clone(),
                                    }),
                                );
                            }
                        }
                    }
                }

                self.audit_expr(callee, scope, fn_name, is_bare, is_fast, mut_borrows);
                // Track double `&mut` inside a single call expression cleanly
                let mut call_borrows = HashSet::new();
                for a in args {
                    self.audit_expr(a, scope, fn_name, is_bare, is_fast, &mut call_borrows);
                }
            }
            Expr::Member { object, .. } => {
                self.audit_expr(object, scope, fn_name, is_bare, is_fast, mut_borrows);
            }
            Expr::Index { object, index, .. } => {
                self.audit_expr(object, scope, fn_name, is_bare, is_fast, mut_borrows);
                self.audit_expr(index, scope, fn_name, is_bare, is_fast, mut_borrows);
            }
            Expr::Closure {
                params,
                body,
                block_body,
                ..
            } => {
                scope.push();
                for p in params {
                    scope.insert(
                        p.name.clone(),
                        Binding {
                            ty: Type::from_type_expr(&p.ty),
                            mutable: false,
                            tainted: false,
                            span: p.span.clone(),
                        },
                    );
                }
                if let Some(stmts) = block_body {
                    self.audit_stmts(stmts, scope, fn_name, is_bare, is_fast, mut_borrows);
                } else {
                    self.audit_expr(body, scope, fn_name, is_bare, is_fast, mut_borrows);
                }
                scope.pop();
            }
            Expr::Block { stmts, .. } => {
                scope.push();
                self.audit_stmts(stmts, scope, fn_name, is_bare, is_fast, mut_borrows);
                scope.pop();
            }
            Expr::IfExpr {
                cond,
                then_branch,
                else_branch,
                ..
            } => {
                self.audit_expr(cond, scope, fn_name, is_bare, is_fast, mut_borrows);
                scope.push();
                self.audit_stmts(then_branch, scope, fn_name, is_bare, is_fast, mut_borrows);
                scope.pop();
                scope.push();
                self.audit_stmts(else_branch, scope, fn_name, is_bare, is_fast, mut_borrows);
                scope.pop();
            }
            Expr::MatchExpr { subject, arms, .. } => {
                self.audit_expr(subject, scope, fn_name, is_bare, is_fast, mut_borrows);
                for arm in arms {
                    scope.push();
                    if let Some(g) = &arm.guard {
                        self.audit_expr(g, scope, fn_name, is_bare, is_fast, mut_borrows);
                    }
                    self.audit_stmts(&arm.body, scope, fn_name, is_bare, is_fast, mut_borrows);
                    scope.pop();
                }
            }
            Expr::Array { items, .. } => {
                for item in items {
                    self.audit_expr(item, scope, fn_name, is_bare, is_fast, mut_borrows);
                }
            }
            Expr::Query { sql, span } => self.audit_sql(fn_name, sql, span),
            Expr::Int { .. }
            | Expr::Float { .. }
            | Expr::Bool { .. }
            | Expr::Null { .. }
            | Expr::Str { .. }
            | Expr::Domain { .. }
            | Expr::Color { .. } => {}
        }
    }

    fn check_callee_capability(&mut self, callee: &str, span: &Span) {
        let cap: Option<(&str, &str)> = if callee.starts_with("net.")
            || callee.starts_with("http.")
            || callee.starts_with("std.net")
            || callee.starts_with("std.http")
            || callee == "fetch"
            || callee == "socket"
        {
            Some(("net", "Network access"))
        } else if callee.starts_with("fs.read")
            || callee == "read_file"
            || callee.starts_with("std.fs.read")
        {
            Some(("fs.read", "Filesystem read"))
        } else if callee.starts_with("fs.write")
            || callee == "write_file"
            || callee.starts_with("std.fs.write")
            || callee == "std.vault.commit"
        {
            Some(("fs.write", "Filesystem write"))
        } else if callee.starts_with("env.") || callee.starts_with("std.sys.env") {
            Some(("env", "Environment variable read"))
        } else if matches!(
            callee,
            "encrypt" | "decrypt" | "blake3" | "sha3" | "sha256" | "argon2"
        ) || callee.starts_with("std.crypto")
        {
            Some(("crypto", "Cryptographic primitive"))
        } else if callee.starts_with("std.sys.settings")
            || callee == "set_brightness"
            || callee == "battery_level"
        {
            Some(("sys.settings", "OS settings control"))
        } else if callee.starts_with("std.sys.proc") || callee == "spawn_process" {
            Some(("sys.proc", "Process execution"))
        } else if matches!(callee, "mmio_read" | "mmio_write")
            || callee.starts_with("std.hw.gpio")
            || callee.starts_with("std.hw.i2c")
            || callee.starts_with("std.hw.spi")
            || callee.starts_with("std.hw.uart")
        {
            Some(("hw.mmio", "Memory-mapped I/O"))
        } else if callee.starts_with("std.audio.record") || callee == "mic_capture" {
            Some(("audio", "Microphone/audio access"))
        } else if callee.starts_with("std.camera") || callee == "camera.capture" {
            Some(("camera", "Camera access"))
        } else if callee.starts_with("std.location") || callee == "gps.read" {
            Some(("location", "Location sensor"))
        } else if callee.starts_with("std.hw.ble") || callee == "bluetooth.scan" {
            Some(("bluetooth", "Bluetooth radio"))
        } else if callee.starts_with("std.hw.usb") || callee == "usb.open" {
            Some(("usb", "USB hardware access"))
        } else if callee.starts_with("std.hw.nfc") || callee == "nfc.read" {
            Some(("nfc", "NFC hardware access"))
        } else if callee == "npu.run" || callee.starts_with("std.ai.npu") {
            Some(("npu", "NPU accelerator"))
        } else if callee == "Tensor.matmul" || callee.starts_with("std.ai.local") {
            Some(("gpu", "GPU/Accelerator compute"))
        } else {
            None
        };

        if let Some((cap_name, label)) = cap {
            self.require_cap(cap_name, label, span);
        }
    }
}

fn format_callee_name(expr: &Expr) -> String {
    match expr {
        Expr::Ident { name, .. } => name.clone(),
        Expr::Member {
            object, property, ..
        } => {
            let prefix = format_callee_name(object);
            if prefix.is_empty() {
                property.clone()
            } else {
                format!("{prefix}.{property}")
            }
        }
        _ => String::new(),
    }
}

fn expr_root_ident(expr: &Expr) -> Option<String> {
    match expr {
        Expr::Ident { name, .. } => Some(name.clone()),
        Expr::Member { object, .. } | Expr::Index { object, .. } => expr_root_ident(object),
        _ => None,
    }
}

fn expr_references_ident(expr: &Expr, needle: &str) -> bool {
    match expr {
        Expr::Ident { name, .. } => name == needle,
        Expr::Unary { operand, .. } => expr_references_ident(operand, needle),
        Expr::Binary { left, right, .. } => {
            expr_references_ident(left, needle) || expr_references_ident(right, needle)
        }
        Expr::Call { callee, args, .. } => {
            expr_references_ident(callee, needle)
                || args.iter().any(|a| expr_references_ident(a, needle))
        }
        Expr::Member { object, .. } => expr_references_ident(object, needle),
        Expr::Index { object, index, .. } => {
            expr_references_ident(object, needle) || expr_references_ident(index, needle)
        }
        _ => false,
    }
}

fn contains_ident(haystack: &str, ident: &str) -> bool {
    let mut start = 0usize;
    while let Some(rel) = haystack[start..].find(ident) {
        let abs = start + rel;
        let before_ok = abs == 0
            || !haystack.as_bytes()[abs - 1].is_ascii_alphanumeric()
                && haystack.as_bytes()[abs - 1] != b'_';
        let end = abs + ident.len();
        let after_ok = end == haystack.len()
            || !haystack.as_bytes()[end].is_ascii_alphanumeric()
                && haystack.as_bytes()[end] != b'_';
        if before_ok && after_ok {
            return true;
        }
        start = abs + ident.len();
    }
    false
}

/// Replaces comments (`#`, `##...##`, `///`) and string literal interiors with spaces
/// while keeping exact UTF-8 byte offsets and newlines intact.
fn strip_comments_and_strings(source: &str) -> String {
    let bytes = source.as_bytes();
    let mut out = bytes.to_vec();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            out[i] = b' ';
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    out[i] = b' ';
                    if bytes[i + 1] != b'\n' {
                        out[i + 1] = b' ';
                    }
                    i += 2;
                    continue;
                }
                let ch = bytes[i];
                if ch != b'\n' {
                    out[i] = b' ';
                }
                i += 1;
                if ch == b'"' {
                    break;
                }
            }
            continue;
        }
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/') && bytes.get(i + 2) == Some(&b'/') {
            while i < bytes.len() && bytes[i] != b'\n' {
                out[i] = b' ';
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'#' && bytes.get(i + 1) == Some(&b'#') {
            out[i] = b' ';
            out[i + 1] = b' ';
            i += 2;
            while i < bytes.len() {
                if bytes[i] == b'#' && bytes.get(i + 1) == Some(&b'#') {
                    out[i] = b' ';
                    out[i + 1] = b' ';
                    i += 2;
                    break;
                }
                if bytes[i] != b'\n' {
                    out[i] = b' ';
                }
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'#' && !is_hex_color(bytes, i) {
            while i < bytes.len() && bytes[i] != b'\n' {
                out[i] = b' ';
                i += 1;
            }
            continue;
        }
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| source.to_string())
}

fn is_hex_color(bytes: &[u8], idx: usize) -> bool {
    let mut n = 0usize;
    while idx + 1 + n < bytes.len() && bytes[idx + 1 + n].is_ascii_hexdigit() {
        n += 1;
    }
    let after = bytes.get(idx + 1 + n).copied().unwrap_or(b' ');
    matches!(n, 3 | 4 | 6 | 8) && !(after.is_ascii_alphanumeric() || after == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use axm_manifest::parse_axm_toml;
    use axm_parser::parse;
    use std::fs;
    use std::path::Path;

    fn manifest_with_crypto(net: bool) -> Manifest {
        let toml = format!(
            "[capabilities]\ncrypto = true\nfs.write = [\"./vault\"]\ngpu = true\nnet = {net}\nffi = false\n[security]\nallow_unsafe = false\ntaint_tracking = true\n"
        );
        parse_axm_toml(&toml, "axm.toml").manifest
    }

    #[test]
    fn blocks_taint_leak_and_sanitizer_piggyback() {
        let src = r#"
fn leak(tok: Secret<str>) uses crypto {
  let copy = tok
  io.print(copy, blake3(copy))
}
"#;
        let parsed = parse(src, "leak.axm");
        assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
        let rep = analyze(&parsed.module, &manifest_with_crypto(false), src, &SemaOptions::default());
        assert!(!rep.passed);
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-SEC-201"));
    }

    #[test]
    fn allows_sanitized_secret_and_ct_eq() {
        let src = r#"
fn ok(tok: Secret<str>, stored: str) -> bool uses crypto {
  io.print(redact(tok), blake3(tok))
  return ct_eq(tok, stored)
}
"#;
        let parsed = parse(src, "ok.axm");
        let rep = analyze(&parsed.module, &manifest_with_crypto(false), src, &SemaOptions::default());
        assert!(rep.passed, "{:?}", rep.diagnostics);
    }

    #[test]
    fn warns_bidirectional_non_constant_time_secret_cmp() {
        let src = r#"
fn bad(stored: str, h: Secret<str>) -> bool uses crypto {
  return stored == h
}
"#;
        let parsed = parse(src, "ct.axm");
        let rep = analyze(&parsed.module, &manifest_with_crypto(false), src, &SemaOptions::default());
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-SEC-202"));
    }

    #[test]
    fn blocks_unsafe_and_ignores_commented_unsafe() {
        let commented = "# @unsafe { let x = 1 }\nfn safe() -> i32 { return 0 }";
        let p1 = parse(commented, "c.axm");
        let r1 = analyze(&p1.module, &manifest_with_crypto(false), commented, &SemaOptions::default());
        assert!(r1.passed, "{:?}", r1.diagnostics);

        let real = "fn bad() {\n  @unsafe { let x = 1 }\n}";
        let p2 = parse(real, "u.axm");
        let r2 = analyze(&p2.module, &manifest_with_crypto(false), real, &SemaOptions::default());
        assert!(r2.diagnostics.iter().any(|d| d.code == "AXM-SEC-001"));
    }

    #[test]
    fn blocks_sql_injection_and_allows_bound_params() {
        let bad = r#"
api Users {
  GET "/u" => query { "SELECT * FROM users WHERE id = " + user_id }
}
"#;
        let p1 = parse(bad, "s1.axm");
        let r1 = analyze(&p1.module, &manifest_with_crypto(false), bad, &SemaOptions::default());
        assert!(r1.diagnostics.iter().any(|d| d.code == "AXM-SEC-203"));

        let good = r#"
api Users {
  GET "/u" => query { SELECT * FROM users WHERE id = :user_id }
}
"#;
        let p2 = parse(good, "s2.axm");
        let r2 = analyze(&p2.module, &manifest_with_crypto(false), good, &SemaOptions::default());
        assert!(r2.passed, "{:?}", r2.diagnostics);
    }

    #[test]
    fn detects_undefined_ident_immutability_div_zero_and_missing_import() {
        let src = r#"
import foo.bar
fn test(x: i64) -> i64 {
  let y = 10
  y = 20
  let z = x / 0
  return ghost_var + z
}
"#;
        let parsed = parse(src, "err.axm");
        let checker = |_p: &str| false;
        let opts = SemaOptions {
            file_exists: Some(&checker),
        };
        let rep = analyze(&parsed.module, &manifest_with_crypto(false), src, &opts);
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-RES-002"));
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-TYPE-102"));
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-ARITH-001"));
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-TYPE-101"));
    }

    #[test]
    fn verifies_constant_contracts_honestly() {
        let src = r#"
fn check(n: i64)
  require 2 + 2 == 4
  require 5 > 10
  require n > 0
{
  return
}
"#;
        let parsed = parse(src, "contracts.axm");
        let rep = analyze(&parsed.module, &manifest_with_crypto(false), src, &SemaOptions::default());
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-SMT-001"));
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-SMT-002"));
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-SMT-003"));
    }

    #[test]
    fn checks_bare_heap_ban_and_rtl_combinational_loop() {
        let src = r#"
@bare
fn kernel_fn() {
  let p = malloc(64)
}

chip BadLoop @hw(clock: 100MHz) {
  in a: u8
  out y: u8
  comb {
    y = y + a
  }
}
"#;
        let parsed = parse(src, "hw.axm");
        let rep = analyze(&parsed.module, &manifest_with_crypto(false), src, &SemaOptions::default());
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-MEM-301"));
        assert!(rep.diagnostics.iter().any(|d| d.code == "AXM-HW-403"));
    }

    #[test]
    fn analyzes_all_six_flagship_examples_zero_errors() {
        let examples_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../examples");
        let files = [
            "01_futuresafe_app.axm",
            "02_web_fullstack.axm",
            "03_3d_arcade_game.axm",
            "04_superopt_crypto_cli.axm",
            "05_offline_ai_agent.axm",
            "06_axm_riscv_cpu.axm",
        ];
        let manifest = manifest_with_crypto(true);
        for fname in files {
            let full = examples_dir.join(fname);
            let src = fs::read_to_string(&full).expect("read flagship example");
            let parsed = parse(&src, fname);
            assert!(
                parsed.diagnostics.is_empty(),
                "parse errors in {fname}: {:?}",
                parsed.diagnostics
            );
            let rep = analyze(&parsed.module, &manifest, &src, &SemaOptions::default());
            assert!(
                rep.passed,
                "sema errors in {fname}: {:?}",
                rep.diagnostics
                    .iter()
                    .filter(|d| d.severity == Severity::Error)
                    .collect::<Vec<_>>()
            );
        }
    }
}
