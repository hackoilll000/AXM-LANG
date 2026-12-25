//! Pure-Rust execution VM for AXM v4.0 (`axm-codegen`).
//!
//! Runs `main()` directly using real `axm-crypto` SHA-256 and constant-time
//! `ct_eq` primitives, string interpolation, loops, recursion, and conditionals.

use axm_crypto::{ct_eq, sha256_hex};
use axm_parser::{Decl, Expr, Module, Stmt};
use std::collections::HashMap;
use std::fmt;
use std::io::Write;

/// Runtime value inside the AXM VM.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Int(i64),
    Float(f64),
    Bool(bool),
    Str(String),
    List(Vec<Value>),
    Null,
}

impl Value {
    fn as_int(&self) -> i64 {
        match self {
            Value::Int(i) => *i,
            Value::Float(f) => *f as i64,
            Value::Bool(b) => i64::from(*b),
            _ => 0,
        }
    }

    fn as_bool(&self) -> bool {
        match self {
            Value::Bool(b) => *b,
            Value::Int(i) => *i != 0,
            Value::Float(f) => *f != 0.0,
            Value::Str(s) => !s.is_empty(),
            Value::List(l) => !l.is_empty(),
            Value::Null => false,
        }
    }
}

impl fmt::Display for Value {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Value::Int(i) => write!(f, "{i}"),
            Value::Float(x) => write!(f, "{x}"),
            Value::Bool(b) => write!(f, "{b}"),
            Value::Str(s) => write!(f, "{s}"),
            Value::List(items) => {
                let parts: Vec<String> = items.iter().map(ToString::to_string).collect();
                write!(f, "[{}]", parts.join(", "))
            }
            Value::Null => write!(f, "null"),
        }
    }
}

enum Flow {
    None,
    Return(Value),
    Break,
    Continue,
}

struct Vm<'a> {
    fns: HashMap<String, &'a Decl>,
    stdout: &'a mut dyn Write,
}

impl<'a> Vm<'a> {
    fn call_fn(&mut self, name: &str, args: Vec<Value>) -> Result<Value, String> {
        // Builtins
        match name {
            "io.print" | "print" | "println" => {
                let line = args
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
                    .join(" ");
                writeln!(self.stdout, "{line}").map_err(|e| e.to_string())?;
                return Ok(Value::Null);
            }
            "sha256" | "blake3" | "hash" => {
                let input = args.first().map(ToString::to_string).unwrap_or_default();
                return Ok(Value::Str(sha256_hex(input.as_bytes())));
            }
            "ct_eq" => {
                let a = args.first().map(ToString::to_string).unwrap_or_default();
                let b = args.get(1).map(ToString::to_string).unwrap_or_default();
                return Ok(Value::Bool(ct_eq(a.as_bytes(), b.as_bytes())));
            }
            "encrypt" | "seal" => {
                let input = args.first().map(ToString::to_string).unwrap_or_default();
                let digest = sha256_hex(input.as_bytes());
                return Ok(Value::Str(format!("sealed:{}", &digest[..16])));
            }
            "redact" => return Ok(Value::Str("[REDACTED]".to_string())),
            "zeroize" => return Ok(Value::Null),
            "len" => {
                return Ok(Value::Int(match args.first() {
                    Some(Value::Str(s)) => s.len() as i64,
                    Some(Value::List(l)) => l.len() as i64,
                    _ => 0,
                }));
            }
            "abs" => {
                return Ok(Value::Int(
                    args.first().map(Value::as_int).unwrap_or(0).abs(),
                ));
            }
            "min" => {
                let a = args.first().map(Value::as_int).unwrap_or(0);
                let b = args.get(1).map(Value::as_int).unwrap_or(0);
                return Ok(Value::Int(a.min(b)));
            }
            "max" => {
                let a = args.first().map(Value::as_int).unwrap_or(0);
                let b = args.get(1).map(Value::as_int).unwrap_or(0);
                return Ok(Value::Int(a.max(b)));
            }
            _ => {}
        }

        let Some(Decl::Fn { params, body, .. }) = self.fns.get(name).copied() else {
            return Err(format!("undefined function '{name}'"));
        };
        let mut env: HashMap<String, Value> = HashMap::new();
        for (i, p) in params.iter().enumerate() {
            env.insert(
                p.name.clone(),
                args.get(i).cloned().unwrap_or(Value::Null),
            );
        }
        match self.exec_block(body, &mut env)? {
            Flow::Return(v) => Ok(v),
            _ => Ok(Value::Null),
        }
    }

    fn exec_block(
        &mut self,
        stmts: &[Stmt],
        env: &mut HashMap<String, Value>,
    ) -> Result<Flow, String> {
        for stmt in stmts {
            match stmt {
                Stmt::Let { name, init, .. } => {
                    let v = match init {
                        Some(expr) => self.eval_expr(expr, env)?,
                        None => Value::Null,
                    };
                    if name != "_" {
                        env.insert(name.clone(), v);
                    }
                }
                Stmt::Assign {
                    target, op, value, ..
                } => {
                    let rhs = self.eval_expr(value, env)?;
                    if let Expr::Ident { name, .. } = target {
                        let next = match op.as_str() {
                            "+=" => Value::Int(
                                env.get(name).map(Value::as_int).unwrap_or(0) + rhs.as_int(),
                            ),
                            "-=" => Value::Int(
                                env.get(name).map(Value::as_int).unwrap_or(0) - rhs.as_int(),
                            ),
                            _ => rhs,
                        };
                        env.insert(name.clone(), next);
                    }
                }
                Stmt::If {
                    cond,
                    then_body,
                    else_body,
                    ..
                } => {
                    let branch = if self.eval_expr(cond, env)?.as_bool() {
                        then_body
                    } else {
                        else_body
                    };
                    match self.exec_block(branch, env)? {
                        Flow::None => {}
                        other => return Ok(other),
                    }
                }
                Stmt::While { cond, body, .. } => {
                    let mut steps = 0usize;
                    while self.eval_expr(cond, env)?.as_bool() {
                        steps += 1;
                        if steps > 10_000_000 {
                            return Err("loop iteration limit exceeded".to_string());
                        }
                        match self.exec_block(body, env)? {
                            Flow::None | Flow::Continue => {}
                            Flow::Break => break,
                            Flow::Return(v) => return Ok(Flow::Return(v)),
                        }
                    }
                }
                Stmt::For {
                    iter_var,
                    iterable:
                        Expr::Binary {
                            op, left, right, ..
                        },
                    body,
                    ..
                } => {
                    let start = self.eval_expr(left, env)?.as_int();
                    let end = self.eval_expr(right, env)?.as_int();
                    let inclusive = op == "..=";
                    let mut cur = start;
                    while if inclusive { cur <= end } else { cur < end } {
                        env.insert(iter_var.clone(), Value::Int(cur));
                        match self.exec_block(body, env)? {
                            Flow::None | Flow::Continue => {}
                            Flow::Break => break,
                            Flow::Return(v) => return Ok(Flow::Return(v)),
                        }
                        cur += 1;
                    }
                }
                Stmt::Return { value, .. } => {
                    let v = match value {
                        Some(expr) => self.eval_expr(expr, env)?,
                        None => Value::Null,
                    };
                    return Ok(Flow::Return(v));
                }
                Stmt::Break { .. } => return Ok(Flow::Break),
                Stmt::Continue { .. } => return Ok(Flow::Continue),
                Stmt::Expr(expr) => {
                    let _ = self.eval_expr(expr, env)?;
                }
                Stmt::Contract(_)
                | Stmt::Loop { .. }
                | Stmt::Match { .. }
                | Stmt::Defer { .. }
                | Stmt::For { .. } => {}
            }
        }
        Ok(Flow::None)
    }

    fn interpolate(&self, raw: &str, env: &HashMap<String, Value>) -> String {
        let mut out = String::new();
        let chars: Vec<char> = raw.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '{' {
                let start = i + 1;
                let mut end = start;
                while end < chars.len() && chars[end] != '}' {
                    end += 1;
                }
                if end < chars.len() {
                    let key: String = chars[start..end].iter().collect();
                    let trimmed = key.trim();
                    if let Some(v) = env.get(trimmed) {
                        out.push_str(&v.to_string());
                        i = end + 1;
                        continue;
                    }
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }

    fn eval_expr(&mut self, expr: &Expr, env: &HashMap<String, Value>) -> Result<Value, String> {
        match expr {
            Expr::Int { raw, .. } => {
                let clean = raw.replace('_', "");
                let val = if let Some(h) = clean.strip_prefix("0x").or_else(|| clean.strip_prefix("0X"))
                {
                    i64::from_str_radix(h, 16).unwrap_or(0)
                } else if let Some(b) = clean.strip_prefix("0b").or_else(|| clean.strip_prefix("0B"))
                {
                    i64::from_str_radix(b, 2).unwrap_or(0)
                } else {
                    clean.parse::<i64>().unwrap_or(0)
                };
                Ok(Value::Int(val))
            }
            Expr::Float { raw, .. } => {
                Ok(Value::Float(raw.replace('_', "").parse::<f64>().unwrap_or(0.0)))
            }
            Expr::Bool { value, .. } => Ok(Value::Bool(*value)),
            Expr::Null { .. } => Ok(Value::Null),
            Expr::Str { raw, .. } => {
                let inner = raw
                    .strip_prefix("f\"")
                    .or_else(|| raw.strip_prefix("r\""))
                    .or_else(|| raw.strip_prefix("b\""))
                    .or_else(|| raw.strip_prefix('"'))
                    .and_then(|s| s.strip_suffix('"'))
                    .unwrap_or(raw);
                Ok(Value::Str(self.interpolate(inner, env)))
            }
            Expr::Domain { raw, .. } | Expr::Color { raw, .. } => Ok(Value::Str(raw.clone())),
            Expr::Ident { name, .. } => Ok(env
                .get(name)
                .cloned()
                .unwrap_or_else(|| Value::Str(name.clone()))),
            Expr::Unary { op, operand, .. } => {
                let v = self.eval_expr(operand, env)?;
                Ok(match op.as_str() {
                    "-" => Value::Int(-v.as_int()),
                    "!" => Value::Bool(!v.as_bool()),
                    "~" => Value::Int(!v.as_int()),
                    _ => v,
                })
            }
            Expr::Await { expr, .. } => self.eval_expr(expr, env),
            Expr::Binary {
                op, left, right, ..
            } => {
                let l = self.eval_expr(left, env)?;
                let r = self.eval_expr(right, env)?;
                Ok(match op.as_str() {
                    "+" | "+%" => match (&l, &r) {
                        (Value::Str(a), b) => Value::Str(format!("{a}{b}")),
                        (a, Value::Str(b)) => Value::Str(format!("{a}{b}")),
                        (Value::Float(a), Value::Float(b)) => Value::Float(a + b),
                        _ => Value::Int(l.as_int().wrapping_add(r.as_int())),
                    },
                    "-" | "-%" => Value::Int(l.as_int().wrapping_sub(r.as_int())),
                    "*" | "*%" => Value::Int(l.as_int().wrapping_mul(r.as_int())),
                    "/" => {
                        let rv = r.as_int();
                        if rv == 0 {
                            return Err("division by zero".to_string());
                        }
                        Value::Int(l.as_int() / rv)
                    }
                    "%" => {
                        let rv = r.as_int();
                        if rv == 0 {
                            return Err("modulo by zero".to_string());
                        }
                        Value::Int(l.as_int() % rv)
                    }
                    "&" => Value::Int(l.as_int() & r.as_int()),
                    "|" => Value::Int(l.as_int() | r.as_int()),
                    "^" => Value::Int(l.as_int() ^ r.as_int()),
                    "<<" => Value::Int(l.as_int().wrapping_shl(r.as_int() as u32)),
                    ">>" => Value::Int(l.as_int().wrapping_shr(r.as_int() as u32)),
                    "==" => Value::Bool(l == r),
                    "!=" => Value::Bool(l != r),
                    "<" => Value::Bool(l.as_int() < r.as_int()),
                    "<=" => Value::Bool(l.as_int() <= r.as_int()),
                    ">" => Value::Bool(l.as_int() > r.as_int()),
                    ">=" => Value::Bool(l.as_int() >= r.as_int()),
                    "&&" => Value::Bool(l.as_bool() && r.as_bool()),
                    "||" => Value::Bool(l.as_bool() || r.as_bool()),
                    _ => Value::Null,
                })
            }
            Expr::Call { callee, args, .. } => {
                let name = match callee.as_ref() {
                    Expr::Ident { name, .. } => name.clone(),
                    Expr::Member {
                        object, property, ..
                    } => {
                        let base = match object.as_ref() {
                            Expr::Ident { name, .. } => name.clone(),
                            _ => String::new(),
                        };
                        format!("{base}.{property}")
                    }
                    _ => return Err("unsupported call target".to_string()),
                };
                let mut evaluated = Vec::with_capacity(args.len());
                for a in args {
                    evaluated.push(self.eval_expr(a, env)?);
                }
                self.call_fn(&name, evaluated)
            }
            Expr::Array { items, .. } => {
                let mut out = Vec::with_capacity(items.len());
                for it in items {
                    out.push(self.eval_expr(it, env)?);
                }
                Ok(Value::List(out))
            }
            Expr::Index { object, index, .. } => {
                let obj = self.eval_expr(object, env)?;
                let idx = self.eval_expr(index, env)?.as_int() as usize;
                match obj {
                    Value::List(items) => Ok(items.get(idx).cloned().unwrap_or(Value::Null)),
                    _ => Ok(Value::Null),
                }
            }
            _ => Ok(Value::Null),
        }
    }
}

/// Executes `main()` of `module`, writing printed output to `stdout`.
pub fn run_module(module: &Module, stdout: &mut dyn Write) -> Result<i64, String> {
    let mut fns: HashMap<String, &Decl> = HashMap::new();
    for d in &module.decls {
        if let Decl::Fn { name, .. } = d {
            fns.insert(name.clone(), d);
        }
    }
    if !fns.contains_key("main") {
        writeln!(stdout, "(no main() entry point in {})", module.file)
            .map_err(|e| e.to_string())?;
        return Ok(0);
    }
    let mut vm = Vm { fns, stdout };
    let ret = vm.call_fn("main", Vec::new())?;
    Ok(ret.as_int())
}
