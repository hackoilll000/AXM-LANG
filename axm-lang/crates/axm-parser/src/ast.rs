//! Typed Abstract Syntax Tree (AST) for AXM v4.0 (`axm-parser`).

use axm_diag::Span;

#[derive(Debug, Clone, PartialEq)]
pub struct Module {
    pub file: String,
    pub decls: Vec<Decl>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Attribute {
    pub name: String,
    pub args: Vec<String>,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TypeExpr {
    pub raw: String,
    pub is_optional: bool,
    pub error_type: Option<String>,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Param {
    pub name: String,
    pub ty: TypeExpr,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Field {
    pub name: String,
    pub ty: TypeExpr,
    pub is_pub: bool,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ContractKind {
    Require,
    Ensure,
    Invariant,
    Prove,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Contract {
    pub kind: ContractKind,
    pub expr: Expr,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decl {
    App {
        is_site: bool,
        name: String,
        attrs: Vec<Attribute>,
        items: Vec<BlueprintItem>,
        span: Span,
    },
    Fn {
        is_pub: bool,
        is_async: bool,
        attrs: Vec<Attribute>,
        name: String,
        generics: Vec<String>,
        params: Vec<Param>,
        return_type: Option<TypeExpr>,
        uses: Vec<String>,
        contracts: Vec<Contract>,
        body: Vec<Stmt>,
        span: Span,
    },
    Struct {
        is_pub: bool,
        attrs: Vec<Attribute>,
        name: String,
        generics: Vec<String>,
        fields: Vec<Field>,
        span: Span,
    },
    Enum {
        is_pub: bool,
        attrs: Vec<Attribute>,
        name: String,
        generics: Vec<String>,
        variants: Vec<EnumVariant>,
        span: Span,
    },
    Trait {
        is_pub: bool,
        name: String,
        generics: Vec<String>,
        methods: Vec<FnSig>,
        span: Span,
    },
    Impl {
        target: String,
        trait_name: Option<String>,
        methods: Vec<Decl>,
        span: Span,
    },
    TypeAlias {
        is_pub: bool,
        name: String,
        ty: TypeExpr,
        refinement: Option<Expr>,
        span: Span,
    },
    Const {
        is_pub: bool,
        name: String,
        ty: Option<TypeExpr>,
        value: Expr,
        span: Span,
    },
    Import {
        path: String,
        items: Vec<String>,
        span: Span,
    },
    Extern {
        lang: String,
        sigs: Vec<FnSig>,
        span: Span,
    },
    View {
        name: String,
        attrs: Vec<Attribute>,
        nodes: Vec<ViewNode>,
        span: Span,
    },
    Style {
        name: String,
        props: Vec<(String, String)>,
        span: Span,
    },
    Theme {
        name: String,
        tokens: Vec<(String, String)>,
        span: Span,
    },
    I18n {
        name: String,
        locales: Vec<(String, String)>,
        span: Span,
    },
    Api {
        is_server: bool,
        name: String,
        attrs: Vec<Attribute>,
        routes: Vec<ApiRoute>,
        span: Span,
    },
    Query {
        name: String,
        sql: String,
        span: Span,
    },
    Chip {
        is_circuit: bool,
        name: String,
        attrs: Vec<Attribute>,
        ports: Vec<PortDecl>,
        blocks: Vec<HwBlock>,
        span: Span,
    },
    Component {
        name: String,
        fields: Vec<Field>,
        span: Span,
    },
    System {
        name: String,
        attrs: Vec<Attribute>,
        body: Vec<Stmt>,
        span: Span,
    },
    Game {
        name: String,
        attrs: Vec<Attribute>,
        props: Vec<(String, String)>,
        span: Span,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct EnumVariant {
    pub name: String,
    pub payload: Option<String>,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FnSig {
    pub name: String,
    pub params: Vec<Param>,
    pub return_type: Option<TypeExpr>,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub enum BlueprintItem {
    Vault {
        name: String,
        fields: Vec<Field>,
        span: Span,
    },
    UiAuto {
        target: Option<String>,
        options: Vec<(String, String)>,
        span: Span,
    },
    Crud {
        target: Option<String>,
        options: Vec<(String, String)>,
        span: Span,
    },
    Auth {
        options: Vec<(String, String)>,
        span: Span,
    },
    SyncP2p {
        options: Vec<(String, String)>,
        span: Span,
    },
    Stmt(Box<Stmt>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum ViewNode {
    State {
        name: String,
        ty: Option<TypeExpr>,
        init: Box<Expr>,
        span: Span,
    },
    Heading {
        value: String,
        span: Span,
    },
    Text {
        value: String,
        span: Span,
    },
    Input {
        value: String,
        span: Span,
    },
    Button {
        label: String,
        on_click: Option<String>,
        span: Span,
    },
    List {
        source: String,
        span: Span,
    },
    Layout {
        spec: String,
        span: Span,
    },
    Gate {
        expr: String,
        span: Span,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApiRoute {
    pub method: String,
    pub path: String,
    pub handler: String,
    pub query_sql: Option<String>,
    pub span: Span,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PortDir {
    In,
    Out,
    InOut,
    Wire,
    Reg,
    Mem,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PortDecl {
    pub dir: PortDir,
    pub name: String,
    pub ty: TypeExpr,
    pub bit_width: Option<u32>,
    pub span: Span,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HwEdge {
    Posedge,
    Negedge,
}

#[derive(Debug, Clone, PartialEq)]
pub struct HwBlock {
    pub is_sync: bool,
    pub clock: Option<String>,
    pub edge: Option<HwEdge>,
    pub body: Vec<Stmt>,
    pub raw_body: String,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Stmt {
    Let {
        mutable: bool,
        name: String,
        ty: Option<TypeExpr>,
        init: Option<Expr>,
        span: Span,
    },
    Assign {
        target: Expr,
        op: String,
        value: Expr,
        span: Span,
    },
    If {
        cond: Expr,
        then_body: Vec<Stmt>,
        else_body: Vec<Stmt>,
        span: Span,
    },
    While {
        cond: Expr,
        body: Vec<Stmt>,
        span: Span,
    },
    For {
        is_parallel: bool,
        iter_var: String,
        iterable: Expr,
        body: Vec<Stmt>,
        span: Span,
    },
    Loop {
        body: Vec<Stmt>,
        span: Span,
    },
    Match {
        subject: Expr,
        arms: Vec<MatchArm>,
        span: Span,
    },
    Return {
        value: Option<Expr>,
        span: Span,
    },
    Defer {
        stmt: Box<Stmt>,
        span: Span,
    },
    Break {
        span: Span,
    },
    Continue {
        span: Span,
    },
    Contract(Contract),
    Expr(Expr),
}

#[derive(Debug, Clone, PartialEq)]
pub struct MatchArm {
    pub pattern: String,
    pub guard: Option<Expr>,
    pub body: Vec<Stmt>,
    pub span: Span,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Int {
        raw: String,
        span: Span,
    },
    Float {
        raw: String,
        span: Span,
    },
    Bool {
        value: bool,
        span: Span,
    },
    Null {
        span: Span,
    },
    Str {
        raw: String,
        interpolated: bool,
        span: Span,
    },
    Domain {
        raw: String,
        span: Span,
    },
    Color {
        raw: String,
        span: Span,
    },
    Ident {
        name: String,
        span: Span,
    },
    Unary {
        op: String,
        operand: Box<Expr>,
        span: Span,
    },
    Await {
        expr: Box<Expr>,
        span: Span,
    },
    Binary {
        op: String,
        left: Box<Expr>,
        right: Box<Expr>,
        span: Span,
    },
    Call {
        callee: Box<Expr>,
        args: Vec<Expr>,
        span: Span,
    },
    Member {
        object: Box<Expr>,
        property: String,
        optional: bool,
        span: Span,
    },
    Index {
        object: Box<Expr>,
        index: Box<Expr>,
        span: Span,
    },
    Closure {
        params: Vec<Param>,
        body: Box<Expr>,
        block_body: Option<Vec<Stmt>>,
        span: Span,
    },
    Block {
        stmts: Vec<Stmt>,
        span: Span,
    },
    IfExpr {
        cond: Box<Expr>,
        then_branch: Vec<Stmt>,
        else_branch: Vec<Stmt>,
        span: Span,
    },
    MatchExpr {
        subject: Box<Expr>,
        arms: Vec<MatchArm>,
        span: Span,
    },
    Array {
        items: Vec<Expr>,
        span: Span,
    },
    Query {
        sql: String,
        span: Span,
    },
}

impl Expr {
    pub fn span(&self) -> &Span {
        match self {
            Expr::Int { span, .. }
            | Expr::Float { span, .. }
            | Expr::Bool { span, .. }
            | Expr::Null { span }
            | Expr::Str { span, .. }
            | Expr::Domain { span, .. }
            | Expr::Color { span, .. }
            | Expr::Ident { span, .. }
            | Expr::Unary { span, .. }
            | Expr::Await { span, .. }
            | Expr::Binary { span, .. }
            | Expr::Call { span, .. }
            | Expr::Member { span, .. }
            | Expr::Index { span, .. }
            | Expr::Closure { span, .. }
            | Expr::Block { span, .. }
            | Expr::IfExpr { span, .. }
            | Expr::MatchExpr { span, .. }
            | Expr::Array { span, .. }
            | Expr::Query { span, .. } => span,
        }
    }
}
