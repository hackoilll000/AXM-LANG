# `src/` — Stage-0 Bootstrap & Browser Workbench (`workbench/`)

> **Status: `workbench/` (Stage-0 Bootstrap & Interactive Browser IDE — secondary to `compiler_axm/`)**

The single canonical AXM-LANG compiler is **`compiler_axm/`** (`axmc`, self-hosted in AXM).

`src/` serves two roles:
1. **Stage-0 Bootstrap Compiler (`src/axm/`, `src/cli/axm.ts`):** Compiles `compiler_axm/main.axm` into `build/axmc_stage1` during a clean checkout bootstrap (`bash scripts/bootstrap.sh`), and provides secondary multi-target workbench emitters (`--target=web|sv|wgsl|llvm`) plus `axm lsp`, `axm pkg`, `axm sim`, and `axm test`.
2. **Browser Workbench (`src/App.tsx`, `src/components/`):** React/Vite interactive playground running client-side without Node.js dependencies.

Any language syntax/semantic rule MUST live first in the canonical specification ([`../docs/axm_grammar.ebnf`](../docs/axm_grammar.ebnf) and [`../docs/AXM_LLM_SPEC.md`](../docs/AXM_LLM_SPEC.md)) and **`compiler_axm/`**.
