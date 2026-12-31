#!/usr/bin/env bash
set -euo pipefail
# AXM-LANG 0.5.0-beta Universal Installer (Linux x86-64/ARM64 glibc 2.27+ & macOS ARM64)
PREFIX="${AXM_INSTALL_DIR:-$HOME/.local/bin}"
mkdir -p "$PREFIX"
OS="$(uname -s)"
ARCH="$(uname -m)"
echo "Installing AXM-LANG 0.5.0-beta for ${OS}/${ARCH} -> ${PREFIX}"
if [ -f "release/axmc" ]; then
  if [ -f "release/SHA256SUMS.txt" ] && command -v sha256sum >/dev/null 2>&1; then
    (cd release && sha256sum -c SHA256SUMS.txt --ignore-missing)
  fi
  cp -f release/axmc "$PREFIX/axmc.tmp" && chmod +x "$PREFIX/axmc.tmp" && mv -f "$PREFIX/axmc.tmp" "$PREFIX/axmc"
  ln -sf "$PREFIX/axmc" "$PREFIX/axm"
  cat > "$PREFIX/axm-lsp" <<'EOF'
#!/usr/bin/env bash
exec "$(dirname "$0")/axmc" lsp "$@"
EOF
  chmod +x "$PREFIX/axm-lsp"
  echo "Installed axmc, axm, and axm-lsp into $PREFIX"
else
  echo "error: release/axmc not found; run scripts/bootstrap.sh first." >&2
  exit 1
fi
