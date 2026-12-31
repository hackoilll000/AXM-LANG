---
name: axm-lang
description: Build Android APKs, WebAssembly apps, iOS bundles, Desktop GUIs, REST APIs, and ultra-fast native binaries using AXM-LANG 0.5.0-beta.
---

# AXM-LANG 0.5.0-beta Agent Skill

Use `release/axmc` (or installed `axmc` / `axm`) directly — zero Node.js, Gradle, Java, or Chromium required.

## Discovery Commands
- `axmc guide list` / `axmc guide <topic>` (`syntax`, `enums`, `ownership`, `apk`, `web`, `ui`, `android`, `http`, `ffi`, `pitfalls`, `cli`)
- `axmc show --sig <symbol>` (e.g., `std.android.toast`)
- `axmc map <glob>` (e.g., `'std.ui.*'`, `'std.android.*'`)

## Universal Build Targets
- `axmc build --apk [--keystore=<pem>]` -> signed `dist/<name>.apk` (binary AXML `AndroidManifest.xml`, `classes.dex`, 4096-byte page-aligned `lib/arm64-v8a/libaxm_app.so`, APK v1 signature)
- `axmc build --web` -> `dist/web/{app.wasm, index.html, axm_web_runtime.js (<4 KB)}`
- `axmc build --ios` -> `dist/ios/<Name>.app/{Info.plist, libaxm_app.a, AxmUIKitShim.m}`
- `axmc build --desktop` -> GUI binary (`dlopen("libX11.so.6")`, headless-safe)
- `axmc build <file.axm> --target=native-x64 --release` (zero-libc ELF64)

## Verification & Testing Loop
- Check: `axmc check <file.axm> --error-format=json` (strict JSON `ok`, `file`, `line`, `col`, `code`, `message`, `hint`)
- Test: `axmc test <file.axm> --json` (uses `std/test` `MemFs`, `NetOffline`, `FixedClock`, shrinking property tests)
- Scaffold: `axmc new <apk|web|api|desktop|cli> <name>`
- LSP: `axmc lsp` (JSON-RPC 2.0 over stdio)
- Packages: `axmc pkg add github.com/<owner>/<repo>@<tag>`
