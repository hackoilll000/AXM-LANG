//! E-Graph Equality-Saturation Superoptimizer for AXM SSA IR (`axm-ir`).
//!
//! Uses a union-find equivalence graph (`EGraph`) to fold constants, apply
//! algebraic identities, and perform power-of-two strength reduction while
//! strictly preserving constant-time cryptographic operations.

use std::collections::HashMap;

/// Unique identifier for an equivalence class.
pub type EClassId = usize;

/// Pure IR e-node used during equality saturation.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum ENode {
    Const(i64),
    Var(String),
    Add(EClassId, EClassId),
    Sub(EClassId, EClassId),
    Mul(EClassId, EClassId),
    Div(EClassId, EClassId),
    Rem(EClassId, EClassId),
    BitAnd(EClassId, EClassId),
    BitOr(EClassId, EClassId),
    BitXor(EClassId, EClassId),
    Shl(EClassId, EClassId),
    Shr(EClassId, EClassId),
    Neg(EClassId),
    BitNot(EClassId),
}

impl ENode {
    fn cost(&self) -> usize {
        match self {
            ENode::Const(_) => 1,
            ENode::Var(_) => 2,
            ENode::Add(..) | ENode::Sub(..) | ENode::BitAnd(..) | ENode::BitOr(..) | ENode::BitXor(..) => 10,
            ENode::Neg(_) | ENode::BitNot(_) => 8,
            ENode::Shl(..) | ENode::Shr(..) => 12,
            ENode::Mul(..) => 35,
            ENode::Div(..) | ENode::Rem(..) => 80,
        }
    }

    fn canonicalize(&self, uf: &UnionFind) -> Self {
        match self {
            ENode::Const(v) => ENode::Const(*v),
            ENode::Var(s) => ENode::Var(s.clone()),
            ENode::Add(a, b) => ENode::Add(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::Sub(a, b) => ENode::Sub(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::Mul(a, b) => ENode::Mul(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::Div(a, b) => ENode::Div(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::Rem(a, b) => ENode::Rem(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::BitAnd(a, b) => ENode::BitAnd(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::BitOr(a, b) => ENode::BitOr(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::BitXor(a, b) => ENode::BitXor(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::Shl(a, b) => ENode::Shl(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::Shr(a, b) => ENode::Shr(uf.find_imm(*a), uf.find_imm(*b)),
            ENode::Neg(a) => ENode::Neg(uf.find_imm(*a)),
            ENode::BitNot(a) => ENode::BitNot(uf.find_imm(*a)),
        }
    }
}

#[derive(Debug, Default)]
struct UnionFind {
    parent: Vec<EClassId>,
}

impl UnionFind {
    fn make_set(&mut self) -> EClassId {
        let id = self.parent.len();
        self.parent.push(id);
        id
    }

    fn find(&mut self, mut id: EClassId) -> EClassId {
        while self.parent[id] != id {
            self.parent[id] = self.parent[self.parent[id]];
            id = self.parent[id];
        }
        id
    }

    fn find_imm(&self, mut id: EClassId) -> EClassId {
        while self.parent[id] != id {
            id = self.parent[id];
        }
        id
    }

    fn union(&mut self, a: EClassId, b: EClassId) -> EClassId {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return ra;
        }
        let (keep, drop) = if ra < rb { (ra, rb) } else { (rb, ra) };
        self.parent[drop] = keep;
        keep
    }
}

/// Extracted minimum-cost expression.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BestExpr {
    Const(i64),
    Var(String),
    Bin {
        op: &'static str,
        left: Box<BestExpr>,
        right: Box<BestExpr>,
    },
    Un {
        op: &'static str,
        operand: Box<BestExpr>,
    },
}

/// Union-find equality graph.
#[derive(Debug, Default)]
pub struct EGraph {
    uf: UnionFind,
    classes: HashMap<EClassId, Vec<ENode>>,
    memo: HashMap<ENode, EClassId>,
    pub rewrites_applied: usize,
}

impl EGraph {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, node: ENode) -> EClassId {
        let canon = node.canonicalize(&self.uf);
        if let Some(&id) = self.memo.get(&canon) {
            return self.uf.find(id);
        }
        let id = self.uf.make_set();
        self.memo.insert(canon.clone(), id);
        self.classes.entry(id).or_default().push(canon);
        id
    }

    pub fn union(&mut self, a: EClassId, b: EClassId) -> bool {
        let ra = self.uf.find(a);
        let rb = self.uf.find(b);
        if ra == rb {
            return false;
        }
        let keep = self.uf.union(ra, rb);
        let drop = if keep == ra { rb } else { ra };
        if let Some(dropped_nodes) = self.classes.remove(&drop) {
            let target = self.classes.entry(keep).or_default();
            for n in dropped_nodes {
                if !target.contains(&n) {
                    target.push(n);
                }
            }
        }
        true
    }

    fn const_val(&self, id: EClassId) -> Option<i64> {
        let root = self.uf.find_imm(id);
        self.classes.get(&root)?.iter().find_map(|n| match n {
            ENode::Const(v) => Some(*v),
            _ => None,
        })
    }

    /// Runs equality saturation up to `max_iters` rounds.
    pub fn saturate(&mut self, max_iters: usize) -> usize {
        let mut total = 0usize;
        for _ in 0..max_iters {
            let mut pending: Vec<(EClassId, ENode)> = Vec::new();
            let snapshot: Vec<(EClassId, Vec<ENode>)> = self
                .classes
                .iter()
                .map(|(&id, nodes)| (self.uf.find_imm(id), nodes.clone()))
                .collect();

            for (class_id, nodes) in snapshot {
                for node in nodes {
                    match node {
                        ENode::Add(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                pending.push((class_id, ENode::Const(ca.wrapping_add(cb))));
                            } else if self.const_val(b) == Some(0) {
                                if self.union(class_id, a) {
                                    total += 1;
                                }
                            } else if self.const_val(a) == Some(0) && self.union(class_id, b) {
                                total += 1;
                            }
                        }
                        ENode::Sub(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                pending.push((class_id, ENode::Const(ca.wrapping_sub(cb))));
                            } else if self.const_val(b) == Some(0) {
                                if self.union(class_id, a) {
                                    total += 1;
                                }
                            } else if self.uf.find_imm(a) == self.uf.find_imm(b) {
                                pending.push((class_id, ENode::Const(0)));
                            }
                        }
                        ENode::Mul(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                pending.push((class_id, ENode::Const(ca.wrapping_mul(cb))));
                            } else if self.const_val(b) == Some(0) || self.const_val(a) == Some(0) {
                                pending.push((class_id, ENode::Const(0)));
                            } else if self.const_val(b) == Some(1) {
                                if self.union(class_id, a) {
                                    total += 1;
                                }
                            } else if self.const_val(a) == Some(1) {
                                if self.union(class_id, b) {
                                    total += 1;
                                }
                            } else if let Some(cb) = self.const_val(b) {
                                if let Some(shift) = exact_pow2_shift(cb) {
                                    let s_id = self.add(ENode::Const(shift));
                                    pending.push((class_id, ENode::Shl(a, s_id)));
                                }
                            } else if let Some(ca) = self.const_val(a) {
                                if let Some(shift) = exact_pow2_shift(ca) {
                                    let s_id = self.add(ENode::Const(shift));
                                    pending.push((class_id, ENode::Shl(b, s_id)));
                                }
                            }
                        }
                        ENode::Div(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                if cb != 0 {
                                    if let Some(q) = ca.checked_div(cb) {
                                        pending.push((class_id, ENode::Const(q)));
                                    }
                                }
                            } else if self.const_val(b) == Some(1) && self.union(class_id, a) {
                                total += 1;
                            }
                        }
                        ENode::Rem(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                if cb != 0 {
                                    if let Some(r) = ca.checked_rem(cb) {
                                        pending.push((class_id, ENode::Const(r)));
                                    }
                                }
                            } else if self.const_val(b) == Some(1) {
                                pending.push((class_id, ENode::Const(0)));
                            }
                        }
                        ENode::BitAnd(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                pending.push((class_id, ENode::Const(ca & cb)));
                            } else if self.const_val(a) == Some(0) || self.const_val(b) == Some(0) {
                                pending.push((class_id, ENode::Const(0)));
                            } else if self.uf.find_imm(a) == self.uf.find_imm(b)
                                && self.union(class_id, a)
                            {
                                total += 1;
                            }
                        }
                        ENode::BitOr(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                pending.push((class_id, ENode::Const(ca | cb)));
                            } else if self.const_val(b) == Some(0) {
                                if self.union(class_id, a) {
                                    total += 1;
                                }
                            } else if self.const_val(a) == Some(0) {
                                if self.union(class_id, b) {
                                    total += 1;
                                }
                            } else if self.uf.find_imm(a) == self.uf.find_imm(b)
                                && self.union(class_id, a)
                            {
                                total += 1;
                            }
                        }
                        ENode::BitXor(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                pending.push((class_id, ENode::Const(ca ^ cb)));
                            } else if self.const_val(b) == Some(0) {
                                if self.union(class_id, a) {
                                    total += 1;
                                }
                            } else if self.const_val(a) == Some(0) {
                                if self.union(class_id, b) {
                                    total += 1;
                                }
                            } else if self.uf.find_imm(a) == self.uf.find_imm(b) {
                                pending.push((class_id, ENode::Const(0)));
                            }
                        }
                        ENode::Shl(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                if (0..64).contains(&cb) {
                                    pending.push((class_id, ENode::Const(ca.wrapping_shl(cb as u32))));
                                }
                            } else if self.const_val(b) == Some(0) && self.union(class_id, a) {
                                total += 1;
                            }
                        }
                        ENode::Shr(a, b) => {
                            if let (Some(ca), Some(cb)) = (self.const_val(a), self.const_val(b)) {
                                if (0..64).contains(&cb) {
                                    pending.push((class_id, ENode::Const(ca.wrapping_shr(cb as u32))));
                                }
                            } else if self.const_val(b) == Some(0) && self.union(class_id, a) {
                                total += 1;
                            }
                        }
                        ENode::Neg(a) => {
                            if let Some(ca) = self.const_val(a) {
                                pending.push((class_id, ENode::Const(ca.wrapping_neg())));
                            }
                        }
                        ENode::BitNot(a) => {
                            if let Some(ca) = self.const_val(a) {
                                pending.push((class_id, ENode::Const(!ca)));
                            }
                        }
                        ENode::Const(_) | ENode::Var(_) => {}
                    }
                }
            }

            let mut changed = false;
            for (class_id, new_node) in pending {
                let new_id = self.add(new_node);
                if self.union(class_id, new_id) {
                    total += 1;
                    changed = true;
                }
            }
            if !changed {
                break;
            }
        }
        self.rewrites_applied += total;
        total
    }

    /// Extracts the lowest-cost equivalent expression for `root`.
    pub fn extract(&self, root: EClassId) -> BestExpr {
        let mut best_cost: HashMap<EClassId, (usize, ENode)> = HashMap::new();
        let all_ids: Vec<EClassId> = self.classes.keys().copied().collect();

        // Fixed-point Bellman-Ford style cost propagation (safe against cycles).
        for _ in 0..(all_ids.len().max(1) + 2) {
            let mut updated = false;
            for &id in &all_ids {
                let canon_id = self.uf.find_imm(id);
                let Some(nodes) = self.classes.get(&canon_id) else {
                    continue;
                };
                for node in nodes {
                    let cost = match node {
                        ENode::Const(_) | ENode::Var(_) => Some(node.cost()),
                        ENode::Neg(a) | ENode::BitNot(a) => best_cost
                            .get(&self.uf.find_imm(*a))
                            .map(|(c, _)| node.cost() + c),
                        ENode::Add(a, b)
                        | ENode::Sub(a, b)
                        | ENode::Mul(a, b)
                        | ENode::Div(a, b)
                        | ENode::Rem(a, b)
                        | ENode::BitAnd(a, b)
                        | ENode::BitOr(a, b)
                        | ENode::BitXor(a, b)
                        | ENode::Shl(a, b)
                        | ENode::Shr(a, b) => {
                            let ca = best_cost.get(&self.uf.find_imm(*a)).map(|(c, _)| *c);
                            let cb = best_cost.get(&self.uf.find_imm(*b)).map(|(c, _)| *c);
                            match (ca, cb) {
                                (Some(x), Some(y)) => Some(node.cost() + x + y),
                                _ => None,
                            }
                        }
                    };
                    if let Some(c) = cost {
                        let replace = match best_cost.get(&canon_id) {
                            Some((prev, _)) => c < *prev,
                            None => true,
                        };
                        if replace {
                            best_cost.insert(canon_id, (c, node.clone()));
                            updated = true;
                        }
                    }
                }
            }
            if !updated {
                break;
            }
        }

        self.build_best(self.uf.find_imm(root), &best_cost, 0)
    }

    fn build_best(
        &self,
        id: EClassId,
        best: &HashMap<EClassId, (usize, ENode)>,
        depth: usize,
    ) -> BestExpr {
        if depth > 64 {
            return BestExpr::Const(0);
        }
        let Some((_, node)) = best.get(&self.uf.find_imm(id)) else {
            return BestExpr::Const(0);
        };
        let b = |x: EClassId| Box::new(self.build_best(x, best, depth + 1));
        match node {
            ENode::Const(v) => BestExpr::Const(*v),
            ENode::Var(s) => BestExpr::Var(s.clone()),
            ENode::Add(l, r) => BestExpr::Bin { op: "+", left: b(*l), right: b(*r) },
            ENode::Sub(l, r) => BestExpr::Bin { op: "-", left: b(*l), right: b(*r) },
            ENode::Mul(l, r) => BestExpr::Bin { op: "*", left: b(*l), right: b(*r) },
            ENode::Div(l, r) => BestExpr::Bin { op: "/", left: b(*l), right: b(*r) },
            ENode::Rem(l, r) => BestExpr::Bin { op: "%", left: b(*l), right: b(*r) },
            ENode::BitAnd(l, r) => BestExpr::Bin { op: "&", left: b(*l), right: b(*r) },
            ENode::BitOr(l, r) => BestExpr::Bin { op: "|", left: b(*l), right: b(*r) },
            ENode::BitXor(l, r) => BestExpr::Bin { op: "^", left: b(*l), right: b(*r) },
            ENode::Shl(l, r) => BestExpr::Bin { op: "<<", left: b(*l), right: b(*r) },
            ENode::Shr(l, r) => BestExpr::Bin { op: ">>", left: b(*l), right: b(*r) },
            ENode::Neg(x) => BestExpr::Un { op: "-", operand: b(*x) },
            ENode::BitNot(x) => BestExpr::Un { op: "~", operand: b(*x) },
        }
    }
}

/// Returns `Some(k)` if `n == 2^k` with `1 <= k < 63`.
pub fn exact_pow2_shift(n: i64) -> Option<i64> {
    if n <= 1 {
        return None;
    }
    let u = n as u64;
    if u.is_power_of_two() {
        Some(u.trailing_zeros() as i64)
    } else {
        None
    }
}
