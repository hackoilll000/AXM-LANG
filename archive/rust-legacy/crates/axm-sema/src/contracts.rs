//! Pure-Rust constant arithmetic evaluator and honest contract verifier.

use axm_parser::{Contract, ContractKind, Expr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContractOutcome {
    ProvenTrue,
    ProvenFalse,
    RuntimeGuard,
}

/// Evaluates a pure constant integer expression, returning `None` on dynamic
/// references, syntax mismatch, or division/modulo by zero.
pub fn eval_const_arith(expr: &Expr) -> Option<i128> {
    match expr {
        Expr::Int { raw, .. } => parse_int_literal(raw),
        Expr::Unary { op, operand, .. } => {
            let v = eval_const_arith(operand)?;
            match op.as_str() {
                "-" => v.checked_neg(),
                "+" => Some(v),
                "~" => Some(!v),
                _ => None,
            }
        }
        Expr::Binary {
            op, left, right, ..
        } => {
            let a = eval_const_arith(left)?;
            let b = eval_const_arith(right)?;
            match op.as_str() {
                "+" | "+%" => a.checked_add(b),
                "-" | "-%" => a.checked_sub(b),
                "*" | "*%" => a.checked_mul(b),
                "/" => {
                    if b == 0 {
                        None
                    } else {
                        a.checked_div(b)
                    }
                }
                "%" => {
                    if b == 0 {
                        None
                    } else {
                        a.checked_rem(b)
                    }
                }
                "&" => Some(a & b),
                "|" => Some(a | b),
                "^" => Some(a ^ b),
                "<<" => u32::try_from(b).ok().and_then(|s| a.checked_shl(s)),
                ">>" => u32::try_from(b).ok().and_then(|s| a.checked_shr(s)),
                _ => None,
            }
        }
        _ => None,
    }
}

pub fn parse_int_literal(raw: &str) -> Option<i128> {
    let cleaned = raw.replace('_', "");
    if let Some(hex) = cleaned.strip_prefix("0x").or_else(|| cleaned.strip_prefix("0X")) {
        i128::from_str_radix(hex, 16).ok()
    } else if let Some(bin) = cleaned.strip_prefix("0b").or_else(|| cleaned.strip_prefix("0B")) {
        i128::from_str_radix(bin, 2).ok()
    } else if let Some(oct) = cleaned.strip_prefix("0o").or_else(|| cleaned.strip_prefix("0O")) {
        i128::from_str_radix(oct, 8).ok()
    } else {
        cleaned.parse::<i128>().ok()
    }
}

/// Checks whether a contract expression is statically proven true, proven false,
/// or requires a runtime guard.
pub fn verify_contract(contract: &Contract) -> ContractOutcome {
    let _ = &contract.kind;
    verify_bool_expr(&contract.expr)
}

pub fn verify_bool_expr(expr: &Expr) -> ContractOutcome {
    match expr {
        Expr::Bool { value: true, .. } => ContractOutcome::ProvenTrue,
        Expr::Bool { value: false, .. } => ContractOutcome::ProvenFalse,
        Expr::Unary { op, operand, .. } if op == "!" => match verify_bool_expr(operand) {
            ContractOutcome::ProvenTrue => ContractOutcome::ProvenFalse,
            ContractOutcome::ProvenFalse => ContractOutcome::ProvenTrue,
            ContractOutcome::RuntimeGuard => ContractOutcome::RuntimeGuard,
        },
        Expr::Binary {
            op, left, right, ..
        } => {
            if op == "in" {
                if let Expr::Binary {
                    op: range_op,
                    left: lo_expr,
                    right: hi_expr,
                    ..
                } = right.as_ref()
                {
                    if range_op == ".." || range_op == "..=" {
                        if let (Some(v), Some(lo), Some(hi)) = (
                            eval_const_arith(left),
                            eval_const_arith(lo_expr),
                            eval_const_arith(hi_expr),
                        ) {
                            let ok = if range_op == "..=" {
                                v >= lo && v <= hi
                            } else {
                                v >= lo && v < hi
                            };
                            return if ok {
                                ContractOutcome::ProvenTrue
                            } else {
                                ContractOutcome::ProvenFalse
                            };
                        }
                    }
                }
                return ContractOutcome::RuntimeGuard;
            }

            if matches!(op.as_str(), "==" | "!=" | "<=" | ">=" | "<" | ">") {
                if let (Some(a), Some(b)) = (eval_const_arith(left), eval_const_arith(right)) {
                    let ok = match op.as_str() {
                        "==" => a == b,
                        "!=" => a != b,
                        "<=" => a <= b,
                        ">=" => a >= b,
                        "<" => a < b,
                        ">" => a > b,
                        _ => false,
                    };
                    return if ok {
                        ContractOutcome::ProvenTrue
                    } else {
                        ContractOutcome::ProvenFalse
                    };
                }
                // Reflexive comparison: `x == x`, `x != x`, `x <= x`, `x >= x`
                if let (Expr::Ident { name: ln, .. }, Expr::Ident { name: rn, .. }) =
                    (left.as_ref(), right.as_ref())
                {
                    if ln == rn {
                        return match op.as_str() {
                            "==" | "<=" | ">=" => ContractOutcome::ProvenTrue,
                            "!=" | "<" | ">" => ContractOutcome::ProvenFalse,
                            _ => ContractOutcome::RuntimeGuard,
                        };
                    }
                }
                return ContractOutcome::RuntimeGuard;
            }

            if op == "&&" {
                let l = verify_bool_expr(left);
                let r = verify_bool_expr(right);
                return match (l, r) {
                    (ContractOutcome::ProvenFalse, _) | (_, ContractOutcome::ProvenFalse) => {
                        ContractOutcome::ProvenFalse
                    }
                    (ContractOutcome::ProvenTrue, ContractOutcome::ProvenTrue) => {
                        ContractOutcome::ProvenTrue
                    }
                    _ => ContractOutcome::RuntimeGuard,
                };
            }

            if op == "||" {
                let l = verify_bool_expr(left);
                let r = verify_bool_expr(right);
                return match (l, r) {
                    (ContractOutcome::ProvenTrue, _) | (_, ContractOutcome::ProvenTrue) => {
                        ContractOutcome::ProvenTrue
                    }
                    (ContractOutcome::ProvenFalse, ContractOutcome::ProvenFalse) => {
                        ContractOutcome::ProvenFalse
                    }
                    _ => ContractOutcome::RuntimeGuard,
                };
            }

            ContractOutcome::RuntimeGuard
        }
        _ => ContractOutcome::RuntimeGuard,
    }
}

pub fn contract_kind_label(kind: &ContractKind) -> &'static str {
    match kind {
        ContractKind::Require => "require",
        ContractKind::Ensure => "ensure",
        ContractKind::Invariant => "invariant",
        ContractKind::Prove => "prove",
    }
}
