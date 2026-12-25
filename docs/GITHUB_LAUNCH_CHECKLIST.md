# GitHub Launch & Discoverability Checklist (AXM-LANG v4.1.0)

Use this checklist when pushing `v4.1.0` to `https://github.com/hackoilll000/AXM-LANG` to maximize search discoverability, click-through rate, and developer onboarding.

---

## 1. Repository "About" Metadata (Gear icon on GitHub repo home)

- **Description** (under 350 chars — copy verbatim):
  > Offline-first, zero-trust systems programming language & compiler targeting ~16 KB native C11, Web, WGSL & SystemVerilog. Built-in Secret<T> taint analysis (AXM-SEC-201), formal interval proofs & AI-native llms.txt spec.
- **Website**:
  > `https://github.com/hackoilll000/AXM-LANG#readme`
  *(Update to your docs/playground URL if you deploy one.)*
- **Include in the home page**:
  - [x] Releases
  - [ ] Packages (optional)
  - [ ] Environments (optional)

---

## 2. GitHub Repository Topics (Search & SEO)

Add these exact topics (maximum 20 allowed on GitHub):

```text
programming-language
compiler
systems-programming
c11
simd
zero-trust
security
taint-analysis
formal-verification
ai-native
llms-txt
rust
typescript
systemverilog
wgsl
riscv
cryptography
static-analysis
developer-tools
open-source
```

---

## 3. Social Preview Image (`1280×640`)

GitHub's Social Preview upload accepts PNG, JPG, or GIF (recommended `1280×640`, < 1 MB). Our crisp vector source lives at:

- **`assets/social-preview.svg`** (`1280×640` exact dimensions, zero external dependencies).

### Export SVG → PNG and Upload
1. Rasterize locally (choose any one tool):
   ```bash
   # Option A: Inkscape
   inkscape assets/social-preview.svg --export-type=png --export-width=1280 --export-height=640 -o social-preview.png

   # Option B: librsvg
   rsvg-convert -w 1280 -h 640 assets/social-preview.svg -o social-preview.png

   # Option C: Chromium / Chrome headless
   chromium --headless --screenshot=social-preview.png --window-size=1280,640 "file://$PWD/assets/social-preview.svg"
   ```
2. Open GitHub → **Settings** → **General** → **Social preview** → **Edit** → **Upload an image...**
3. Select `social-preview.png` and verify the cropped card looks crisp on dark/light link unfurls (X/Twitter, Discord, LinkedIn, Slack).

---

## 4. Visual Assets Sanity Check

Confirm all 5 self-contained SVGs render on GitHub (both dark & light themes):

- [ ] `assets/axm-banner.svg` — README hero banner (`1200×320`)
- [ ] `assets/social-preview.svg` — Social preview source (`1280×640`)
- [ ] `assets/benchmark-speed.svg` — Speed & binary size chart (`docs/BENCHMARKS.md` real data)
- [ ] `assets/benchmark-security.svg` — `03_secret_vault` LOC & `AXM-SEC-201` matrix
- [ ] `assets/terminal-demo.svg` — Real `axm check examples/cookbook/08_secret_leak_rejected.axm` output

---

## 5. Pre-Release & Tag Verification Gate

Run all checks locally before tagging `v4.1.0`:

```bash
npm run lint                                                    # 0 TypeScript errors
npm run axm -- test                                             # 203/203 passed
npm run axm -- bench                                            # Verify benchmark parity
cargo test --manifest-path axm-lang/Cargo.toml --workspace      # 42/42 Rust tests
cargo clippy --manifest-path axm-lang/Cargo.toml --all-targets -- -D warnings
```

Then tag and publish the GitHub Release:

```bash
git add .
git commit -m "chore(release): AXM-LANG v4.1.0 visuals, SEO, and launch docs"
git tag -a v4.1.0 -m "AXM-LANG v4.1.0 — Visuals, Cookbook, AI-Native Spec & C11 Optimizer"
git push origin main --tags
```

- [ ] Enable **GitHub Discussions** (optional community Q&A)
- [ ] Pin `assets/axm-banner.svg` / `CHANGELOG.md` notes in the `v4.1.0` Release description
- [ ] Double-check `README.md` badges, links, and `02_dot_product` honest methodology note render cleanly on GitHub
