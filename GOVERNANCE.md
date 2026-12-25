# AXM-LANG Governance

**Creator & Lead Maintainer:** AYUSH MONDAL (`YT: TRB FIREOPS`)

## Project Scope
AXM-LANG is an open-source systems programming language, multi-target compiler workbench, and hardware synthesis toolchain licensed under the **Apache License, Version 2.0**.

## Decision-Making Process
- **Lead Maintainer:** AYUSH MONDAL holds ultimate architectural and release authority to ensure language consistency, zero-trust security invariants, and performance standards.
- **Community Contributions:** Contributions are welcomed via Pull Requests and reviewed against strict verification gates (lint checks, test suites, formal proof obligations, and benchmark parity).
- **Security & Safety:** Changes that weaken security boundaries (`axm.toml` capability enforcement, `Secret<T>` taint tracking, or memory safety) or introduce compiler stubs are automatically rejected.
