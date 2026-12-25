//! AXM Typed SSA Middle IR, Optimizer & E-Graph Superoptimizer (`axm-ir` v4.0).
//!
//! Lowers `axm_parser::Module` into explicit basic-block SSA IR, runs constant
//! folding/propagation, algebraic identities, E-Graph equality saturation,
//! local CSE, and dead-code elimination while strictly preserving constant-time
//! cryptographic operations (`ct_eq`, `encrypt`, `seal`, `hash`, `blake3`,
//! `sha256`, `zeroize`).

pub mod egraph;

use axm_parser::{Decl, Expr, HwBlock, Module, PortDecl, Stmt};
pub use egraph::{exact_pow2_shift, BestExpr, EClassId, EGraph, ENode};
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

/// Constant-time / side-effectful builtins that must never be folded or dropped.
const CRYPTO_BARRIERS: &[&str] = &[
    "ct_eq", "encrypt", "decrypt", "seal", "hash", "blake3", "sha3", "sha256", "zeroize", "redact",
];

/// SSA value operand.
#[derive(Debug, Clone, PartialEq)]
pub enum IrValue {
    Reg(usize),
    Param(String),
    Int(i64),
    Float(f64),
    Bool(bool),
    Str(String),
    Null,
}

impl IrValue {
    fn as_int(&self) -> Option<i64> {
        match self {
            IrValue::Int(v) => Some(*v),
            _ => None,
        }
    }

    fn fmt_ir(&self) -> String {
        match self {
            IrValue::Reg(r) => format!("%{r}"),
            IrValue::Param(name) => format!("${name}"),
            IrValue::Int(v) => v.to_string(),
            IrValue::Float(f) => format!("{f}"),
            IrValue::Bool(b) => b.to_string(),
            IrValue::Str(s) => format!("\"{}\"", s.replace('"', "\\\"")),
            IrValue::Null => "null".to_string(),
        }
    }
}

/// Binary IR operator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Rem,
    BitAnd,
    BitOr,
    BitXor,
    Shl,
    Shr,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    And,
    Or,
}

impl BinOp {
    pub fn from_str_op(s: &str) -> Option<Self> {
        match s {
            "+" | "+%" => Some(BinOp::Add),
            "-" | "-%" => Some(BinOp::Sub),
            "*" | "*%" => Some(BinOp::Mul),
            "/" => Some(BinOp::Div),
            "%" => Some(BinOp::Rem),
            "&" => Some(BinOp::BitAnd),
            "|" => Some(BinOp::BitOr),
            "^" => Some(BinOp::BitXor),
            "<<" => Some(BinOp::Shl),
            ">>" => Some(BinOp::Shr),
            "==" => Some(BinOp::Eq),
            "!=" => Some(BinOp::Ne),
            "<" => Some(BinOp::Lt),
            "<=" => Some(BinOp::Le),
            ">" => Some(BinOp::Gt),
            ">=" => Some(BinOp::Ge),
            "&&" => Some(BinOp::And),
            "||" => Some(BinOp::Or),
            _ => None,
        }
    }

    pub fn symbol(self) -> &'static str {
        match self {
            BinOp::Add => "+",
            BinOp::Sub => "-",
            BinOp::Mul => "*",
            BinOp::Div => "/",
            BinOp::Rem => "%",
            BinOp::BitAnd => "&",
            BinOp::BitOr => "|",
            BinOp::BitXor => "^",
            BinOp::Shl => "<<",
            BinOp::Shr => ">>",
            BinOp::Eq => "==",
            BinOp::Ne => "!=",
            BinOp::Lt => "<",
            BinOp::Le => "<=",
            BinOp::Gt => ">",
            BinOp::Ge => ">=",
            BinOp::And => "&&",
            BinOp::Or => "||",
        }
    }
}

/// Unary IR operator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UnOp {
    Neg,
    Not,
    BitNot,
}

impl UnOp {
    pub fn from_str_op(s: &str) -> Option<Self> {
        match s {
            "-" => Some(UnOp::Neg),
            "!" => Some(UnOp::Not),
            "~" => Some(UnOp::BitNot),
            _ => None,
        }
    }

    pub fn symbol(self) -> &'static str {
        match self {
            UnOp::Neg => "-",
            UnOp::Not => "!",
            UnOp::BitNot => "~",
        }
    }
}

/// Single SSA instruction.
#[derive(Debug, Clone, PartialEq)]
pub enum IrInst {
    Assign {
        dst: usize,
        value: IrValue,
    },
    BinOp {
        dst: usize,
        op: BinOp,
        left: IrValue,
        right: IrValue,
    },
    UnOp {
        dst: usize,
        op: UnOp,
        operand: IrValue,
    },
    Call {
        dst: Option<usize>,
        callee: String,
        args: Vec<IrValue>,
        is_crypto_barrier: bool,
    },
    LoadVar {
        dst: usize,
        name: String,
    },
    StoreVar {
        name: String,
        value: IrValue,
    },
}

impl IrInst {
    fn dst(&self) -> Option<usize> {
        match self {
            IrInst::Assign { dst, .. }
            | IrInst::BinOp { dst, .. }
            | IrInst::UnOp { dst, .. }
            | IrInst::LoadVar { dst, .. } => Some(*dst),
            IrInst::Call { dst, .. } => *dst,
            IrInst::StoreVar { .. } => None,
        }
    }

    fn is_side_effectful(&self) -> bool {
        matches!(self, IrInst::Call { .. } | IrInst::StoreVar { .. })
    }

    fn collect_read_regs(&self, out: &mut HashSet<usize>) {
        let push = |v: &IrValue, set: &mut HashSet<usize>| {
            if let IrValue::Reg(r) = v {
                set.insert(*r);
            }
        };
        match self {
            IrInst::Assign { value, .. } => push(value, out),
            IrInst::BinOp { left, right, .. } => {
                push(left, out);
                push(right, out);
            }
            IrInst::UnOp { operand, .. } => push(operand, out),
            IrInst::Call { args, .. } => {
                for a in args {
                    push(a, out);
                }
            }
            IrInst::LoadVar { .. } => {}
            IrInst::StoreVar { value, .. } => push(value, out),
        }
    }
}

/// Basic-block terminator.
#[derive(Debug, Clone, PartialEq)]
pub enum Terminator {
    Return(Option<IrValue>),
    Branch(usize),
    CondBranch {
        cond: IrValue,
        then_bb: usize,
        else_bb: usize,
    },
}

/// CFG basic block.
#[derive(Debug, Clone, PartialEq)]
pub struct BasicBlock {
    pub id: usize,
    pub label: String,
    pub insts: Vec<IrInst>,
    pub terminator: Terminator,
}

/// Lowered function definition.
#[derive(Debug, Clone, PartialEq)]
pub struct IrFunction {
    pub name: String,
    pub params: Vec<(String, String)>,
    pub return_type: Option<String>,
    pub blocks: Vec<BasicBlock>,
    pub next_reg: usize,
}

/// Lowered hardware chip metadata.
#[derive(Debug, Clone, PartialEq)]
pub struct IrChip {
    pub name: String,
    pub ports: Vec<PortDecl>,
    pub blocks: Vec<HwBlock>,
}

/// Complete lowered IR module.
#[derive(Debug, Clone, PartialEq)]
pub struct IrModule {
    pub file: String,
    pub functions: Vec<IrFunction>,
    pub chips: Vec<IrChip>,
    pub structs: Vec<String>,
}

/// Optimization metrics collected from real IR transformations.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct IrOptStats {
    pub opt_level: u8,
    pub insts_before: usize,
    pub insts_after: usize,
    pub folded_constants: usize,
    pub egraph_rewrites: usize,
    pub cse_eliminated: usize,
    pub dead_removed: usize,
    pub blocks_pruned: usize,
    pub crypto_barriers_preserved: usize,
}

struct LowerCtx {
    blocks: Vec<BasicBlock>,
    cur_bb: usize,
    next_reg: usize,
    env: HashMap<String, IrValue>,
}

impl LowerCtx {
    fn new() -> Self {
        let entry = BasicBlock {
            id: 0,
            label: "entry".to_string(),
            insts: Vec::new(),
            terminator: Terminator::Return(None),
        };
        Self {
            blocks: vec![entry],
            cur_bb: 0,
            next_reg: 0,
            env: HashMap::new(),
        }
    }

    fn alloc_reg(&mut self) -> usize {
        let r = self.next_reg;
        self.next_reg += 1;
        r
    }

    fn new_block(&mut self, label: &str) -> usize {
        let id = self.blocks.len();
        self.blocks.push(BasicBlock {
            id,
            label: format!("{label}_{id}"),
            insts: Vec::new(),
            terminator: Terminator::Return(None),
        });
        id
    }

    fn emit(&mut self, inst: IrInst) {
        self.blocks[self.cur_bb].insts.push(inst);
    }

    fn set_term(&mut self, term: Terminator) {
        self.blocks[self.cur_bb].terminator = term;
    }

    fn lower_stmts(&mut self, stmts: &[Stmt]) {
        for stmt in stmts {
            self.lower_stmt(stmt);
        }
    }

    fn lower_stmt(&mut self, stmt: &Stmt) {
        match stmt {
            Stmt::Let { name, init, .. } => {
                let val = if let Some(expr) = init {
                    self.lower_expr(expr)
                } else {
                    IrValue::Null
                };
                self.emit(IrInst::StoreVar {
                    name: name.clone(),
                    value: val.clone(),
                });
                self.env.insert(name.clone(), val);
            }
            Stmt::Assign { target, value, .. } => {
                let val = self.lower_expr(value);
                if let Expr::Ident { name, .. } = target {
                    self.emit(IrInst::StoreVar {
                        name: name.clone(),
                        value: val.clone(),
                    });
                    self.env.insert(name.clone(), val);
                }
            }
            Stmt::If {
                cond,
                then_body,
                else_body,
                ..
            } => {
                let cond_val = self.lower_expr(cond);
                let then_bb = self.new_block("then");
                let else_bb = self.new_block("else");
                let merge_bb = self.new_block("merge");
                self.set_term(Terminator::CondBranch {
                    cond: cond_val,
                    then_bb,
                    else_bb,
                });
                let saved_env = self.env.clone();

                self.cur_bb = then_bb;
                self.lower_stmts(then_body);
                if !matches!(self.blocks[self.cur_bb].terminator, Terminator::Return(_)) {
                    self.set_term(Terminator::Branch(merge_bb));
                }

                self.env = saved_env.clone();
                self.cur_bb = else_bb;
                self.lower_stmts(else_body);
                if !matches!(self.blocks[self.cur_bb].terminator, Terminator::Return(_)) {
                    self.set_term(Terminator::Branch(merge_bb));
                }

                self.env = saved_env;
                self.cur_bb = merge_bb;
            }
            Stmt::While { cond, body, .. } => {
                let cond_bb = self.new_block("while_cond");
                let body_bb = self.new_block("while_body");
                let exit_bb = self.new_block("while_exit");
                self.set_term(Terminator::Branch(cond_bb));

                self.cur_bb = cond_bb;
                let cond_val = self.lower_expr(cond);
                self.set_term(Terminator::CondBranch {
                    cond: cond_val,
                    then_bb: body_bb,
                    else_bb: exit_bb,
                });

                self.cur_bb = body_bb;
                self.lower_stmts(body);
                self.set_term(Terminator::Branch(cond_bb));

                self.cur_bb = exit_bb;
            }
            Stmt::For { body, .. } | Stmt::Loop { body, .. } => {
                self.lower_stmts(body);
            }
            Stmt::Match { arms, .. } => {
                for arm in arms {
                    self.lower_stmts(&arm.body);
                }
            }
            Stmt::Return { value, .. } => {
                let v = value.as_ref().map(|e| self.lower_expr(e));
                self.set_term(Terminator::Return(v));
            }
            Stmt::Defer { stmt, .. } => self.lower_stmt(stmt),
            Stmt::Expr(expr) => {
                let _ = self.lower_expr(expr);
            }
            Stmt::Break { .. } | Stmt::Continue { .. } | Stmt::Contract(_) => {}
        }
    }

    fn lower_expr(&mut self, expr: &Expr) -> IrValue {
        match expr {
            Expr::Int { raw, .. } => parse_ir_int(raw)
                .map(IrValue::Int)
                .unwrap_or_else(|| IrValue::Param(raw.clone())),
            Expr::Float { raw, .. } => raw
                .replace('_', "")
                .parse::<f64>()
                .map(IrValue::Float)
                .unwrap_or(IrValue::Null),
            Expr::Bool { value, .. } => IrValue::Bool(*value),
            Expr::Null { .. } => IrValue::Null,
            Expr::Str { raw, .. } => IrValue::Str(raw.clone()),
            Expr::Domain { raw, .. } | Expr::Color { raw, .. } => IrValue::Str(raw.clone()),
            Expr::Ident { name, .. } => {
                if let Some(val) = self.env.get(name) {
                    val.clone()
                } else {
                    let dst = self.alloc_reg();
                    self.emit(IrInst::LoadVar {
                        dst,
                        name: name.clone(),
                    });
                    IrValue::Reg(dst)
                }
            }
            Expr::Unary { op, operand, .. } => {
                let val = self.lower_expr(operand);
                if let Some(uop) = UnOp::from_str_op(op) {
                    let dst = self.alloc_reg();
                    self.emit(IrInst::UnOp {
                        dst,
                        op: uop,
                        operand: val,
                    });
                    IrValue::Reg(dst)
                } else {
                    val
                }
            }
            Expr::Await { expr, .. } => self.lower_expr(expr),
            Expr::Binary {
                op, left, right, ..
            } => {
                let l = self.lower_expr(left);
                let r = self.lower_expr(right);
                if let Some(bop) = BinOp::from_str_op(op) {
                    let dst = self.alloc_reg();
                    self.emit(IrInst::BinOp {
                        dst,
                        op: bop,
                        left: l,
                        right: r,
                    });
                    IrValue::Reg(dst)
                } else {
                    l
                }
            }
            Expr::Call { callee, args, .. } => {
                let callee_name = expr_callee_name(callee);
                let arg_vals: Vec<IrValue> = args.iter().map(|a| self.lower_expr(a)).collect();
                let is_crypto_barrier = CRYPTO_BARRIERS
                    .iter()
                    .any(|b| *b == callee_name || callee_name.ends_with(&format!(".{b}")));
                let dst = self.alloc_reg();
                self.emit(IrInst::Call {
                    dst: Some(dst),
                    callee: callee_name,
                    args: arg_vals,
                    is_crypto_barrier,
                });
                IrValue::Reg(dst)
            }
            Expr::Member {
                object, property, ..
            } => {
                let base = expr_callee_name(object);
                let dst = self.alloc_reg();
                self.emit(IrInst::LoadVar {
                    dst,
                    name: format!("{base}.{property}"),
                });
                IrValue::Reg(dst)
            }
            Expr::Index { object, index, .. } => {
                let _ = self.lower_expr(index);
                self.lower_expr(object)
            }
            Expr::Block { stmts, .. } => {
                self.lower_stmts(stmts);
                IrValue::Null
            }
            Expr::IfExpr {
                cond,
                then_branch,
                else_branch,
                ..
            } => {
                let _ = self.lower_expr(cond);
                self.lower_stmts(then_branch);
                self.lower_stmts(else_branch);
                IrValue::Null
            }
            Expr::MatchExpr { arms, .. } => {
                for arm in arms {
                    self.lower_stmts(&arm.body);
                }
                IrValue::Null
            }
            Expr::Array { items, .. } => {
                for it in items {
                    let _ = self.lower_expr(it);
                }
                IrValue::Null
            }
            Expr::Closure { .. } | Expr::Query { .. } => IrValue::Null,
        }
    }
}

fn expr_callee_name(expr: &Expr) -> String {
    match expr {
        Expr::Ident { name, .. } => name.clone(),
        Expr::Member {
            object, property, ..
        } => format!("{}.{}", expr_callee_name(object), property),
        _ => "anon".to_string(),
    }
}

fn parse_ir_int(raw: &str) -> Option<i64> {
    let clean = raw.replace('_', "");
    if let Some(hex) = clean.strip_prefix("0x").or_else(|| clean.strip_prefix("0X")) {
        i64::from_str_radix(hex, 16).ok()
    } else if let Some(bin) = clean.strip_prefix("0b").or_else(|| clean.strip_prefix("0B")) {
        i64::from_str_radix(bin, 2).ok()
    } else {
        clean.parse::<i64>().ok()
    }
}

/// Lowers a parsed `axm_parser::Module` into `IrModule`.
pub fn lower_module(module: &Module) -> IrModule {
    let mut functions = Vec::new();
    let mut chips = Vec::new();
    let mut structs = Vec::new();

    for decl in &module.decls {
        match decl {
            Decl::Fn {
                name,
                params,
                return_type,
                body,
                ..
            } => {
                let mut ctx = LowerCtx::new();
                for p in params {
                    ctx.env.insert(p.name.clone(), IrValue::Param(p.name.clone()));
                }
                ctx.lower_stmts(body);
                functions.push(IrFunction {
                    name: name.clone(),
                    params: params
                        .iter()
                        .map(|p| (p.name.clone(), p.ty.raw.clone()))
                        .collect(),
                    return_type: return_type.as_ref().map(|t| t.raw.clone()),
                    blocks: ctx.blocks,
                    next_reg: ctx.next_reg,
                });
            }
            Decl::Struct { name, .. } => structs.push(name.clone()),
            Decl::Chip {
                name,
                ports,
                blocks,
                ..
            } => chips.push(IrChip {
                name: name.clone(),
                ports: ports.clone(),
                blocks: blocks.clone(),
            }),
            _ => {}
        }
    }

    IrModule {
        file: module.file.clone(),
        functions,
        chips,
        structs,
    }
}

fn count_insts(ir: &IrModule) -> usize {
    ir.functions
        .iter()
        .flat_map(|f| f.blocks.iter())
        .map(|b| b.insts.len())
        .sum()
}

fn eval_bin_const(op: BinOp, l: i64, r: i64) -> Option<IrValue> {
    Some(match op {
        BinOp::Add => IrValue::Int(l.wrapping_add(r)),
        BinOp::Sub => IrValue::Int(l.wrapping_sub(r)),
        BinOp::Mul => IrValue::Int(l.wrapping_mul(r)),
        BinOp::Div => IrValue::Int(l.checked_div(r)?),
        BinOp::Rem => IrValue::Int(l.checked_rem(r)?),
        BinOp::BitAnd => IrValue::Int(l & r),
        BinOp::BitOr => IrValue::Int(l | r),
        BinOp::BitXor => IrValue::Int(l ^ r),
        BinOp::Shl => {
            if !(0..64).contains(&r) {
                return None;
            }
            IrValue::Int(l.wrapping_shl(r as u32))
        }
        BinOp::Shr => {
            if !(0..64).contains(&r) {
                return None;
            }
            IrValue::Int(l.wrapping_shr(r as u32))
        }
        BinOp::Eq => IrValue::Bool(l == r),
        BinOp::Ne => IrValue::Bool(l != r),
        BinOp::Lt => IrValue::Bool(l < r),
        BinOp::Le => IrValue::Bool(l <= r),
        BinOp::Gt => IrValue::Bool(l > r),
        BinOp::Ge => IrValue::Bool(l >= r),
        BinOp::And | BinOp::Or => return None,
    })
}

fn substitute_val(val: &mut IrValue, consts: &HashMap<usize, IrValue>) {
    if let IrValue::Reg(r) = val {
        if let Some(replacement) = consts.get(r) {
            *val = replacement.clone();
        }
    }
}

/// Optimizes `ir` in place at `opt_level` (`0`, `1`, or `2`).
pub fn optimize_module(ir: &mut IrModule, opt_level: u8) -> IrOptStats {
    let mut stats = IrOptStats {
        opt_level,
        insts_before: count_insts(ir),
        ..IrOptStats::default()
    };

    for func in &mut ir.functions {
        for bb in &func.blocks {
            for inst in &bb.insts {
                if matches!(
                    inst,
                    IrInst::Call {
                        is_crypto_barrier: true,
                        ..
                    }
                ) {
                    stats.crypto_barriers_preserved += 1;
                }
            }
        }
    }

    if opt_level == 0 {
        stats.insts_after = stats.insts_before;
        return stats;
    }

    for func in &mut ir.functions {
        // Level 1+: constant propagation, folding, algebraic identity, E-Graph strength reduction.
        let mut consts: HashMap<usize, IrValue> = HashMap::new();
        for bb in &mut func.blocks {
            let mut cse_table: HashMap<(BinOp, String, String), usize> = HashMap::new();
            let mut new_insts = Vec::with_capacity(bb.insts.len());

            for mut inst in bb.insts.drain(..) {
                match &mut inst {
                    IrInst::Assign { dst, value } => {
                        substitute_val(value, &consts);
                        if !matches!(value, IrValue::Reg(_)) {
                            consts.insert(*dst, value.clone());
                        }
                        new_insts.push(inst);
                    }
                    IrInst::BinOp {
                        dst,
                        op,
                        left,
                        right,
                    } => {
                        substitute_val(left, &consts);
                        substitute_val(right, &consts);
                        if let (Some(a), Some(b)) = (left.as_int(), right.as_int()) {
                            if let Some(folded) = eval_bin_const(*op, a, b) {
                                consts.insert(*dst, folded.clone());
                                stats.folded_constants += 1;
                                new_insts.push(IrInst::Assign {
                                    dst: *dst,
                                    value: folded,
                                });
                                continue;
                            }
                        }
                        // E-Graph pass at opt_level >= 2 for algebraic identities & strength reduction.
                        if opt_level >= 2 {
                            let mut eg = EGraph::new();
                            let lid = match &*left {
                                IrValue::Int(v) => eg.add(ENode::Const(*v)),
                                other => eg.add(ENode::Var(other.fmt_ir())),
                            };
                            let rid = match &*right {
                                IrValue::Int(v) => eg.add(ENode::Const(*v)),
                                other => eg.add(ENode::Var(other.fmt_ir())),
                            };
                            let root = match *op {
                                BinOp::Add => Some(eg.add(ENode::Add(lid, rid))),
                                BinOp::Sub => Some(eg.add(ENode::Sub(lid, rid))),
                                BinOp::Mul => Some(eg.add(ENode::Mul(lid, rid))),
                                BinOp::Div => Some(eg.add(ENode::Div(lid, rid))),
                                BinOp::Rem => Some(eg.add(ENode::Rem(lid, rid))),
                                BinOp::BitAnd => Some(eg.add(ENode::BitAnd(lid, rid))),
                                BinOp::BitOr => Some(eg.add(ENode::BitOr(lid, rid))),
                                BinOp::BitXor => Some(eg.add(ENode::BitXor(lid, rid))),
                                BinOp::Shl => Some(eg.add(ENode::Shl(lid, rid))),
                                BinOp::Shr => Some(eg.add(ENode::Shr(lid, rid))),
                                _ => None,
                            };
                            if let Some(root_id) = root {
                                let rewrites = eg.saturate(3);
                                if rewrites > 0 {
                                    stats.egraph_rewrites += rewrites;
                                    match eg.extract(root_id) {
                                        BestExpr::Const(c) => {
                                            let v = IrValue::Int(c);
                                            consts.insert(*dst, v.clone());
                                            new_insts.push(IrInst::Assign {
                                                dst: *dst,
                                                value: v,
                                            });
                                            continue;
                                        }
                                        BestExpr::Var(sym) => {
                                            let v = if sym == left.fmt_ir() {
                                                left.clone()
                                            } else {
                                                right.clone()
                                            };
                                            consts.insert(*dst, v.clone());
                                            new_insts.push(IrInst::Assign {
                                                dst: *dst,
                                                value: v,
                                            });
                                            continue;
                                        }
                                        BestExpr::Bin {
                                            op: "<<",
                                            left: bl,
                                            right: br,
                                        } if *op == BinOp::Mul => {
                                            if let BestExpr::Const(shift) = *br {
                                                let base = match *bl {
                                                    BestExpr::Var(ref s) if s == &left.fmt_ir() => {
                                                        left.clone()
                                                    }
                                                    _ => right.clone(),
                                                };
                                                *op = BinOp::Shl;
                                                *left = base;
                                                *right = IrValue::Int(shift);
                                            }
                                        }
                                        _ => {}
                                    }
                                }
                            }

                            // Local CSE
                            let key = (*op, left.fmt_ir(), right.fmt_ir());
                            if let Some(&prev_reg) = cse_table.get(&key) {
                                stats.cse_eliminated += 1;
                                consts.insert(*dst, IrValue::Reg(prev_reg));
                                new_insts.push(IrInst::Assign {
                                    dst: *dst,
                                    value: IrValue::Reg(prev_reg),
                                });
                                continue;
                            }
                            cse_table.insert(key, *dst);
                        }
                        new_insts.push(inst);
                    }
                    IrInst::UnOp { dst, op, operand } => {
                        substitute_val(operand, &consts);
                        if let (UnOp::Neg, IrValue::Int(v)) = (*op, operand.clone()) {
                            let res = IrValue::Int(v.wrapping_neg());
                            consts.insert(*dst, res.clone());
                            stats.folded_constants += 1;
                            new_insts.push(IrInst::Assign {
                                dst: *dst,
                                value: res,
                            });
                            continue;
                        }
                        if let (UnOp::Not, IrValue::Bool(b)) = (*op, operand.clone()) {
                            let res = IrValue::Bool(!b);
                            consts.insert(*dst, res.clone());
                            stats.folded_constants += 1;
                            new_insts.push(IrInst::Assign {
                                dst: *dst,
                                value: res,
                            });
                            continue;
                        }
                        if let (UnOp::BitNot, IrValue::Int(v)) = (*op, operand.clone()) {
                            let res = IrValue::Int(!v);
                            consts.insert(*dst, res.clone());
                            stats.folded_constants += 1;
                            new_insts.push(IrInst::Assign {
                                dst: *dst,
                                value: res,
                            });
                            continue;
                        }
                        new_insts.push(inst);
                    }
                    IrInst::Call { args, .. } => {
                        for a in args {
                            substitute_val(a, &consts);
                        }
                        new_insts.push(inst);
                    }
                    IrInst::StoreVar { value, .. } => {
                        substitute_val(value, &consts);
                        new_insts.push(inst);
                    }
                    IrInst::LoadVar { .. } => new_insts.push(inst),
                }
            }
            bb.insts = new_insts;

            match &mut bb.terminator {
                Terminator::Return(Some(v)) => substitute_val(v, &consts),
                Terminator::CondBranch { cond, .. } => substitute_val(cond, &consts),
                _ => {}
            }
        }

        // Dead code elimination (backward liveness over SSA registers).
        let mut live: HashSet<usize> = HashSet::new();
        for bb in &func.blocks {
            match &bb.terminator {
                Terminator::Return(Some(IrValue::Reg(r)))
                | Terminator::CondBranch {
                    cond: IrValue::Reg(r),
                    ..
                } => {
                    live.insert(*r);
                }
                _ => {}
            }
        }
        let mut changed = true;
        while changed {
            changed = false;
            for bb in &func.blocks {
                for inst in bb.insts.iter().rev() {
                    let needed =
                        inst.is_side_effectful() || inst.dst().is_some_and(|d| live.contains(&d));
                    if needed {
                        let before = live.len();
                        inst.collect_read_regs(&mut live);
                        if live.len() != before {
                            changed = true;
                        }
                    }
                }
            }
        }
        for bb in &mut func.blocks {
            let before = bb.insts.len();
            bb.insts.retain(|inst| {
                inst.is_side_effectful() || inst.dst().is_some_and(|d| live.contains(&d))
            });
            stats.dead_removed += before - bb.insts.len();
        }

        // Prune unreachable basic blocks at opt_level >= 2.
        if opt_level >= 2 && func.blocks.len() > 1 {
            let mut reachable = HashSet::new();
            let mut stack = vec![0usize];
            while let Some(id) = stack.pop() {
                if !reachable.insert(id) {
                    continue;
                }
                if let Some(bb) = func.blocks.iter().find(|b| b.id == id) {
                    match bb.terminator {
                        Terminator::Branch(t) => stack.push(t),
                        Terminator::CondBranch {
                            then_bb, else_bb, ..
                        } => {
                            stack.push(then_bb);
                            stack.push(else_bb);
                        }
                        Terminator::Return(_) => {}
                    }
                }
            }
            let before = func.blocks.len();
            func.blocks.retain(|b| reachable.contains(&b.id));
            stats.blocks_pruned += before - func.blocks.len();
        }
    }

    stats.insts_after = count_insts(ir);
    stats
}

/// Renders the IR module in readable SSA text format.
pub fn format_ir(ir: &IrModule) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "; AXM v4.0 SSA IR — {}", ir.file);
    for s in &ir.structs {
        let _ = writeln!(out, "struct {s}");
    }
    for f in &ir.functions {
        let params = f
            .params
            .iter()
            .map(|(n, t)| format!("{n}: {t}"))
            .collect::<Vec<_>>()
            .join(", ");
        let ret = f.return_type.as_deref().unwrap_or("void");
        let _ = writeln!(out, "\nfn {}(${params}) -> {ret} {{", f.name);
        for bb in &f.blocks {
            let _ = writeln!(out, "  {}:", bb.label);
            for inst in &bb.insts {
                match inst {
                    IrInst::Assign { dst, value } => {
                        let _ = writeln!(out, "    %{dst} = {}", value.fmt_ir());
                    }
                    IrInst::BinOp {
                        dst,
                        op,
                        left,
                        right,
                    } => {
                        let _ = writeln!(
                            out,
                            "    %{dst} = {} {} {}",
                            left.fmt_ir(),
                            op.symbol(),
                            right.fmt_ir()
                        );
                    }
                    IrInst::UnOp { dst, op, operand } => {
                        let _ = writeln!(out, "    %{dst} = {}{}", op.symbol(), operand.fmt_ir());
                    }
                    IrInst::Call {
                        dst,
                        callee,
                        args,
                        is_crypto_barrier,
                    } => {
                        let arg_str = args
                            .iter()
                            .map(IrValue::fmt_ir)
                            .collect::<Vec<_>>()
                            .join(", ");
                        let tag = if *is_crypto_barrier {
                            " ; @ct-barrier"
                        } else {
                            ""
                        };
                        if let Some(d) = dst {
                            let _ = writeln!(out, "    %{d} = call {callee}({arg_str}){tag}");
                        } else {
                            let _ = writeln!(out, "    call {callee}({arg_str}){tag}");
                        }
                    }
                    IrInst::LoadVar { dst, name } => {
                        let _ = writeln!(out, "    %{dst} = load {name}");
                    }
                    IrInst::StoreVar { name, value } => {
                        let _ = writeln!(out, "    store {name} = {}", value.fmt_ir());
                    }
                }
            }
            match &bb.terminator {
                Terminator::Return(Some(v)) => {
                    let _ = writeln!(out, "    ret {}", v.fmt_ir());
                }
                Terminator::Return(None) => {
                    let _ = writeln!(out, "    ret");
                }
                Terminator::Branch(t) => {
                    let _ = writeln!(out, "    br bb_{t}");
                }
                Terminator::CondBranch {
                    cond,
                    then_bb,
                    else_bb,
                } => {
                    let _ = writeln!(out, "    cbr {}, bb_{then_bb}, bb_{else_bb}", cond.fmt_ir());
                }
            }
        }
        let _ = writeln!(out, "}}");
    }
    for chip in &ir.chips {
        let _ = writeln!(
            out,
            "\nchip {} ({} ports, {} hw blocks)",
            chip.name,
            chip.ports.len(),
            chip.blocks.len()
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use axm_parser::parse;

    #[test]
    fn egraph_folds_algebraic_and_strength_reduces() {
        let mut eg = EGraph::new();
        let x = eg.add(ENode::Var("x".to_string()));
        let eight = eg.add(ENode::Const(8));
        let mul = eg.add(ENode::Mul(x, eight));
        let rewrites = eg.saturate(4);
        assert!(rewrites > 0);
        assert_eq!(
            eg.extract(mul),
            BestExpr::Bin {
                op: "<<",
                left: Box::new(BestExpr::Var("x".to_string())),
                right: Box::new(BestExpr::Const(3)),
            }
        );

        let zero = eg.add(ENode::Const(0));
        let add_zero = eg.add(ENode::Add(x, zero));
        let sub_self = eg.add(ENode::Sub(x, x));
        eg.saturate(4);
        assert_eq!(eg.extract(add_zero), BestExpr::Var("x".to_string()));
        assert_eq!(eg.extract(sub_self), BestExpr::Const(0));
    }

    #[test]
    fn optimizer_folds_constants_eliminates_dead_code_and_preserves_crypto() {
        let src = r#"
pub fn compute(x: i32, secret: Secret<str>) -> i32 {
  let unused = (10 + 20) * 3
  let rounds = 4 * 8
  let scaled = x * 8
  let ok = ct_eq(secret, "expected")
  return rounds + scaled
}
"#;
        let parsed = parse(src, "opt_test.axm");
        assert!(parsed.diagnostics.is_empty());
        let mut ir = lower_module(&parsed.module);
        let stats = optimize_module(&mut ir, 2);
        assert!(stats.folded_constants >= 2);
        assert!(stats.egraph_rewrites >= 1);
        assert!(stats.dead_removed >= 1);
        assert_eq!(stats.crypto_barriers_preserved, 1);
        let text = format_ir(&ir);
        assert!(text.contains("32"));
        assert!(text.contains("<< 3"));
        assert!(text.contains("@ct-barrier"));
    }

    #[test]
    fn lowers_all_six_flagship_examples() {
        let files = [
            "../../../examples/01_futuresafe_app.axm",
            "../../../examples/02_web_fullstack.axm",
            "../../../examples/03_3d_arcade_game.axm",
            "../../../examples/04_superopt_crypto_cli.axm",
            "../../../examples/05_offline_ai_agent.axm",
            "../../../examples/06_axm_riscv_cpu.axm",
        ];
        for path in files {
            let full = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(path);
            let src = std::fs::read_to_string(&full).expect("example exists");
            let parsed = parse(&src, path);
            let mut ir = lower_module(&parsed.module);
            let stats = optimize_module(&mut ir, 2);
            assert!(stats.insts_after <= stats.insts_before);
        }
    }
}
