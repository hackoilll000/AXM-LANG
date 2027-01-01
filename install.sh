#!/usr/bin/env bash
set -euo pipefail

# AXM-LANG v0.5.1-beta Universal Installer
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/hackoilll000/AXM-LANG/main/install.sh | bash
# Options:
#   --version=<tag>   Release tag (default: v0.5.1-beta or $AXM_VERSION)
#   --prefix=<dir>    Install directory (default: $HOME/.local/bin or $AXM_INSTALL_DIR)
#   --dry-run         Print detected OS/ARCH, artifact URL, and install target without writing files
#   --local-only      Only install from local release/axmc (verifies OS/ARCH match)

REPO="hackoilll000/AXM-LANG"
VERSION="${AXM_VERSION:-v0.5.1-beta}"
PREFIX="${AXM_INSTALL_DIR:-$HOME/.local/bin}"
DRY_RUN=0
LOCAL_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --version=*) VERSION="${arg#--version=}" ;;
    --prefix=*)  PREFIX="${arg#--prefix=}" ;;
    --dry-run)   DRY_RUN=1 ;;
    --local-only) LOCAL_ONLY=1 ;;
    -h|--help)
      echo "AXM-LANG installer: [--version=<tag>] [--prefix=<dir>] [--dry-run] [--local-only]"
      exit 0
      ;;
  esac
done

raw_os="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$raw_os" in
  linux*)              OS="linux" ;;
  darwin*)             OS="darwin" ;;
  msys*|mingw*|cygwin*) OS="windows" ;;
  *)
    echo "error: unsupported OS '${raw_os}'" >&2
    exit 1
    ;;
esac

raw_arch="$(uname -m)"
case "$raw_arch" in
  x86_64|amd64)   ARCH="x86_64" ;;
  aarch64|arm64)  ARCH="arm64" ;;
  *)
    echo "error: unsupported CPU architecture '${raw_arch}'" >&2
    exit 1
    ;;
esac

EXT="tar.gz"
[ "$OS" = "windows" ] && EXT="zip"
ASSET="axm-${VERSION}-${OS}-${ARCH}.${EXT}"
BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
ASSET_URL="${BASE_URL}/${ASSET}"
SUMS_URL="${BASE_URL}/SHA256SUMS.txt"

echo "AXM-LANG Installer ${VERSION}"
echo "  Detected : ${OS}/${ARCH}"
echo "  Asset    : ${ASSET}"
echo "  URL      : ${ASSET_URL}"
echo "  Prefix   : ${PREFIX}"

verify_sha256() {
  local sums_file="$1"
  local target_name="$2"
  local dir="$3"
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$dir" && grep " ${target_name}$" "$sums_file" | sha256sum -c -)
  elif command -v shasum >/dev/null 2>&1; then
    (cd "$dir" && grep " ${target_name}$" "$sums_file" | shasum -a 256 -c -)
  else
    echo "warn: neither sha256sum nor shasum found; skipping checksum verification." >&2
  fi
}

binary_matches_host() {
  local bin="$1"
  if command -v file >/dev/null 2>&1; then
    local info
    info="$(file -b "$bin" 2>/dev/null || true)"
    case "$OS/$ARCH" in
      linux/x86_64)  echo "$info" | grep -qiE "ELF.*x86-64" ;;
      linux/arm64)   echo "$info" | grep -qiE "ELF.*(aarch64|ARM aarch64)" ;;
      darwin/x86_64) echo "$info" | grep -qiE "Mach-O.*x86_64" ;;
      darwin/arm64)  echo "$info" | grep -qiE "Mach-O.*arm64" ;;
      windows/*)     echo "$info" | grep -qiE "PE32" ;;
      *) return 1 ;;
    esac
  else
    local hdr
    hdr="$(od -An -tx1 -N4 "$bin" 2>/dev/null | tr -d ' \n' || true)"
    [ "$OS" = "linux" ] && [ "$hdr" = "7f454c46" ] && [ "$ARCH" = "x86_64" ]
  fi
}

install_from_dir() {
  local src_dir="$1"
  mkdir -p "$PREFIX"
  cp -f "$src_dir/axmc" "$PREFIX/axmc.tmp" && chmod +x "$PREFIX/axmc.tmp" && mv -f "$PREFIX/axmc.tmp" "$PREFIX/axmc"
  ln -sf "$PREFIX/axmc" "$PREFIX/axm"
  cat > "$PREFIX/axm-lsp" <<'EOF'
#!/usr/bin/env bash
exec "$(cd "$(dirname "$0")" && pwd)/axmc" lsp "$@"
EOF
  chmod +x "$PREFIX/axm-lsp"
  echo "Installed axmc, axm, and axm-lsp into ${PREFIX}"
  case ":${PATH}:" in
    *":${PREFIX}:"*) ;;
    *) echo "Add to PATH: export PATH=\"${PREFIX}:\$PATH\"" ;;
  esac
}

if [ "$DRY_RUN" -eq 1 ]; then
  if [ -f "release/axmc" ] && binary_matches_host "release/axmc"; then
    echo "  Local    : release/axmc matches ${OS}/${ARCH} (available as verified local fallback)"
  fi
  echo "Dry-run complete (no files downloaded or modified)."
  exit 0
fi

# Try local fallback only when explicitly requested or when release download is unavailable and OS/ARCH matches
if [ "$LOCAL_ONLY" -eq 1 ]; then
  if [ ! -f "release/axmc" ]; then
    echo "error: release/axmc not found for --local-only install." >&2
    exit 1
  fi
  if ! binary_matches_host "release/axmc"; then
    echo "error: local release/axmc does not match host ${OS}/${ARCH}." >&2
    exit 1
  fi
  if [ -f "release/SHA256SUMS.txt" ]; then
    verify_sha256 "$PWD/release/SHA256SUMS.txt" "axmc" "$PWD/release"
  fi
  install_from_dir "release"
  exit 0
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/axm-install-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

downloaded=0
if command -v curl >/dev/null 2>&1; then
  if curl -fsSL "$ASSET_URL" -o "$TMP_DIR/$ASSET" && curl -fsSL "$SUMS_URL" -o "$TMP_DIR/SHA256SUMS.txt"; then
    downloaded=1
  fi
elif command -v wget >/dev/null 2>&1; then
  if wget -qO "$TMP_DIR/$ASSET" "$ASSET_URL" && wget -qO "$TMP_DIR/SHA256SUMS.txt" "$SUMS_URL"; then
    downloaded=1
  fi
fi

if [ "$downloaded" -eq 1 ]; then
  verify_sha256 "$TMP_DIR/SHA256SUMS.txt" "$ASSET" "$TMP_DIR"
  mkdir -p "$TMP_DIR/pkg"
  if [ "$EXT" = "tar.gz" ]; then
    tar -xzf "$TMP_DIR/$ASSET" -C "$TMP_DIR/pkg"
  else
    unzip -q "$TMP_DIR/$ASSET" -d "$TMP_DIR/pkg"
  fi
  if [ ! -f "$TMP_DIR/pkg/axmc" ]; then
    echo "error: downloaded archive did not contain axmc binary." >&2
    exit 1
  fi
  if ! binary_matches_host "$TMP_DIR/pkg/axmc"; then
    echo "error: downloaded binary does not match host ${OS}/${ARCH}." >&2
    exit 1
  fi
  install_from_dir "$TMP_DIR/pkg"
  exit 0
fi

# Clean local fallback ONLY if OS/arch matches the host machine
if [ -f "release/axmc" ] && binary_matches_host "release/axmc"; then
  echo "note: GitHub Release asset unavailable; using verified local release/axmc for ${OS}/${ARCH}."
  if [ -f "release/SHA256SUMS.txt" ]; then
    verify_sha256 "$PWD/release/SHA256SUMS.txt" "axmc" "$PWD/release"
  fi
  install_from_dir "release"
  exit 0
fi

echo "error: failed to download ${ASSET_URL} and no matching local release/axmc for ${OS}/${ARCH} was found." >&2
echo "hint: ensure tag ${VERSION} has prebuilt asset ${ASSET} published, or build locally with scripts/bootstrap.sh." >&2
exit 1
