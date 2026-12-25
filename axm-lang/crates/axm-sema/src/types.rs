//! Type representation, parsing from `TypeExpr`, and lexical scopes for `axm-sema`.

use axm_diag::Span;
use axm_parser::TypeExpr;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Type {
    Unit,
    Int { signed: bool, bits: u32 },
    Float(u32),
    Bool,
    Str,
    Bytes,
    Secret(Box<Type>),
    Optional(Box<Type>),
    Array(Box<Type>),
    Named(String),
    Unknown,
}

impl Type {
    pub fn from_type_expr(te: &TypeExpr) -> Self {
        Self::from_str_raw(&te.raw, te.is_optional)
    }

    pub fn from_str_raw(raw: &str, force_opt: bool) -> Self {
        let s = raw.trim().replace(' ', "");
        let base_str = s.strip_suffix('?').unwrap_or(&s);
        let is_opt = force_opt || s.ends_with('?');

        let inner = if let Some(rest) = base_str
            .strip_prefix("Secret<")
            .and_then(|r| r.strip_suffix('>'))
        {
            Type::Secret(Box::new(Self::from_str_raw(rest, false)))
        } else if let Some(rest) = base_str
            .strip_prefix("Option<")
            .and_then(|r| r.strip_suffix('>'))
        {
            Type::Optional(Box::new(Self::from_str_raw(rest, false)))
        } else if let Some(rest) = base_str.strip_prefix('[').and_then(|r| r.strip_suffix(']')) {
            let elem = rest.split(';').next().unwrap_or(rest);
            Type::Array(Box::new(Self::from_str_raw(elem, false)))
        } else {
            match base_str {
                "" | "void" | "()" => Type::Unit,
                "bool" => Type::Bool,
                "str" | "String" => Type::Str,
                "bytes" => Type::Bytes,
                "f32" => Type::Float(32),
                "f64" | "float" => Type::Float(64),
                "int" => Type::Int {
                    signed: true,
                    bits: 64,
                },
                "usize" => Type::Int {
                    signed: false,
                    bits: 64,
                },
                "isize" => Type::Int {
                    signed: true,
                    bits: 64,
                },
                "auto" => Type::Unknown,
                other => {
                    if let Some(bits) = other.strip_prefix('u').and_then(|n| n.parse::<u32>().ok()) {
                        Type::Int {
                            signed: false,
                            bits,
                        }
                    } else if let Some(bits) =
                        other.strip_prefix('i').and_then(|n| n.parse::<u32>().ok())
                    {
                        Type::Int { signed: true, bits }
                    } else {
                        Type::Named(other.to_string())
                    }
                }
            }
        };

        if is_opt && !matches!(inner, Type::Optional(_)) {
            Type::Optional(Box::new(inner))
        } else {
            inner
        }
    }

    pub fn is_secret(&self) -> bool {
        matches!(self, Type::Secret(_))
    }

    pub fn is_tainted_raw(raw: &str) -> bool {
        raw.contains("Secret<") || raw.contains("Secret <") || raw.contains("@tainted")
    }
}

#[derive(Debug, Clone)]
pub struct Binding {
    pub ty: Type,
    pub mutable: bool,
    pub tainted: bool,
    pub span: Span,
}

#[derive(Debug, Clone, Default)]
pub struct Scope {
    frames: Vec<HashMap<String, Binding>>,
}

impl Scope {
    pub fn new() -> Self {
        Self {
            frames: vec![HashMap::new()],
        }
    }

    pub fn push(&mut self) {
        self.frames.push(HashMap::new());
    }

    pub fn pop(&mut self) {
        if self.frames.len() > 1 {
            self.frames.pop();
        }
    }

    pub fn insert(&mut self, name: String, binding: Binding) {
        if let Some(top) = self.frames.last_mut() {
            top.insert(name, binding);
        }
    }

    pub fn lookup(&self, name: &str) -> Option<&Binding> {
        for frame in self.frames.iter().rev() {
            if let Some(b) = frame.get(name) {
                return Some(b);
            }
        }
        None
    }

    pub fn contains(&self, name: &str) -> bool {
        self.lookup(name).is_some()
    }
}
