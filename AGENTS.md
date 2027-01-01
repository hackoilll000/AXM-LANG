# AGENTS.md — AI-Agent Engineering Guide for AXM-LANG 0.5.1-beta

**Creator:** AYUSH MONDAL (`YT: TRB FIREOPS`) · **License:** Apache-2.0

This repository hosts **AXM-LANG 0.5.1-beta ("Universal AI-First App, Web & Systems Toolchain")**, a self-hosted zero-trust language that compiles pure `.axm` source into **v1+v2 signed Android `.apk` files, WebAssembly 1.0 bundles, iOS `.app` bundles, Desktop GUI binaries, and zero-libc native ELF64 executables** with zero Gradle, Java, Node.js, or Chromium dependencies.

## First-Try Rules (Read Before Writing `.axm`)
1. Run `axmc guide list`, `axmc show --sig <sym>`, or `axmc map 'std.ui.*'` before guessing APIs.
2. Declare capabilities (`[capabilities]`) and app metadata (`[app]`, `[android]`, `[web]`, `[ios]`, `[desktop]`) in `axm.toml` first.
3. Add explicit return types to every function, and declare `uses fs.read` / `fs.write` / `net` / `crypto` when calling capability-gated functions.
4. Use `Enum::Variant` or `Enum.Variant` consistently and keep `match` exhaustive (`_` fallback).
5. `str_substr(s, start, end)` uses an **exclusive** end index.

## Universal Build Commands
- **Android APK (v1 + v2):** `axmc build --apk [--keystore=<pem>]` -> `dist/<name>.apk`
- **Web / Wasm32:** `axmc build --web` -> `dist/web/{app.wasm, index.html, axm_web_runtime.js}`
- **iOS Bundle:** `axmc build --ios` -> `dist/ios/<Name>.app/{Info.plist, libaxm_app.a, AxmUIKitShim.m}`
- **Desktop GUI:** `axmc build --desktop` -> `dist/<name>` (X11 via `dlopen("libX11.so.6")`, headless-safe)
- **Native CLI:** `axmc build <file.axm> --target=native-x64 --release` (or `--release-unchecked`)
- **Check (JSON):** `axmc check <file.axm> --error-format=json`
- **Test (JSON):** `axmc test <file.axm> --json`
- **Scaffold:** `axmc new <apk|web|api|desktop|cli> <name>`
- **LSP Server:** `axmc lsp` (JSON-RPC 2.0 over stdio)
- **Packages:** `axmc pkg add github.com/<owner>/<repo>@<tag>` (SHA-256 pinned in `axm.lock`)

## Iron Rule — NEVER Weaken Contracts or Broaden Permissions
- Fix the **implementation** when `AXM-TYPE-101`, `AXM-ARITH-001`, `AXM-SEC-201/202/203`, `AXM-MEM-301/302`, `AXM-CAP-001`, or `AXM-EFF-501` fires.
- Never delete/loosen `require`/`ensure`/`invariant`, never set `allow_unsafe = true` to silence an error, and never emit stubs or fake hashes.
- Never run hand-rolled unaudited crypto for TLS; use system TLS libraries (`libssl.so.3`/`libssl.so.1.1`, `libssl.dylib`/`libcrypto.dylib`, `winhttp.dll`/`secur32.dll`) via dynamic loading or browser `fetch`.
