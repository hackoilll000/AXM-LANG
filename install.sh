#!/usr/bin/env sh
# AXM-LANG 1-line installer for Linux and macOS
# Usage: curl -fsSL https://raw.githubusercontent.com/hackoilll000/AXM-LANG/main/install.sh | sh
set -eu

REPO="hackoilll000/AXM-LANG"
INSTALL_DIR="${AXM_INSTALL_DIR:-$HOME/.axm/bin}"
VERSION="${AXM_VERSION:-latest}"

log() { printf '%s\n' "[axm-install] $*"; }
die() { printf '%s\n' "[axm-install] ERROR: $*" >&2; exit 1; }

need_cmd() {
  command -v "$1" >/dev/null 2>&1
}

verify_sha256() {
  file="$1"
  expected="$2"
  if need_cmd sha256sum; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  elif need_cmd shasum; then
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  else
    die "Neither sha256sum nor shasum found; cannot verify download integrity."
  fi
  if [ "$actual" != "$expected" ]; then
    die "SHA-256 mismatch for $file (expected $expected, got $actual)"
  fi
  log "SHA-256 verified: $actual"
}

detect_target() {
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m)"
  case "$os" in
    linux) os="linux" ;;
    darwin) os="macos" ;;
    *) die "Unsupported OS: $os (use install.ps1 on Windows)" ;;
  esac
  case "$arch" in
    x86_64|amd64) arch="x64" ;;
    arm64|aarch64) arch="arm64" ;;
    *) die "Unsupported architecture: $arch" ;;
  esac
  printf '%s-%s' "$os" "$arch"
}

download() {
  url="$1"
  out="$2"
  if need_cmd curl; then
    curl -fsSL "$url" -o "$out"
  elif need_cmd wget; then
    wget -qO "$out" "$url"
  else
    die "Neither curl nor wget found."
  fi
}

build_from_source() {
  log "Falling back to building AXM-LANG from source..."
  need_cmd git || die "git is required to build from source."
  need_cmd bash || die "bash is required to run scripts/bootstrap.sh."
  need_cmd gcc || need_cmd clang || die "A C11 compiler (gcc or clang) is required to build from source."

  src_tmp="$TMPDIR_AXM/src"
  if [ "$VERSION" = "latest" ]; then
    git clone --depth 1 "https://github.com/${REPO}.git" "$src_tmp"
  else
    git clone --depth 1 --branch "$VERSION" "https://github.com/${REPO}.git" "$src_tmp"
  fi

  (cd "$src_tmp" && bash scripts/bootstrap.sh)
  [ -x "$src_tmp/build/axmc_stage2" ] || die "Source build did not produce build/axmc_stage2."

  mkdir -p "$INSTALL_DIR"
  cp "$src_tmp/build/axmc_stage2" "$INSTALL_DIR/axm"
  chmod +x "$INSTALL_DIR/axm"
  for tool in axmgrep axmjq; do
    if [ -x "$src_tmp/build/$tool" ]; then
      cp "$src_tmp/build/$tool" "$INSTALL_DIR/$tool"
      chmod +x "$INSTALL_DIR/$tool"
    fi
  done
  log "Built and installed self-hosted AXM compiler to $INSTALL_DIR/axm"
}

TARGET="$(detect_target)"
ASSET="axm-${TARGET}.tar.gz"
TMPDIR_AXM="$(mktemp -d "${TMPDIR:-/tmp}/axm-install-XXXXXX")"
trap 'rm -rf "$TMPDIR_AXM"' EXIT

if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi

log "Detected platform: $TARGET"
log "Checking release asset: ${BASE_URL}/${ASSET}"

if download "${BASE_URL}/${ASSET}" "$TMPDIR_AXM/${ASSET}" 2>/dev/null && \
   download "${BASE_URL}/SHA256SUMS.txt" "$TMPDIR_AXM/SHA256SUMS.txt" 2>/dev/null; then
  EXPECTED="$(grep -E "[[:space:]]\*?${ASSET}\$" "$TMPDIR_AXM/SHA256SUMS.txt" | awk '{print $1}' | head -n 1 || true)"
  if [ -n "$EXPECTED" ]; then
    verify_sha256 "$TMPDIR_AXM/${ASSET}" "$EXPECTED"
    mkdir -p "$TMPDIR_AXM/extract" "$INSTALL_DIR"
    tar -xzf "$TMPDIR_AXM/${ASSET}" -C "$TMPDIR_AXM/extract"
    if [ -f "$TMPDIR_AXM/extract/axm" ]; then
      cp "$TMPDIR_AXM/extract/axm" "$INSTALL_DIR/axm"
    elif [ -f "$TMPDIR_AXM/extract/axmc" ]; then
      cp "$TMPDIR_AXM/extract/axmc" "$INSTALL_DIR/axm"
    else
      die "Release archive did not contain an 'axm' or 'axmc' binary."
    fi
    chmod +x "$INSTALL_DIR/axm"
    for tool in axmgrep axmjq; do
      if [ -f "$TMPDIR_AXM/extract/$tool" ]; then
        cp "$TMPDIR_AXM/extract/$tool" "$INSTALL_DIR/$tool"
        chmod +x "$INSTALL_DIR/$tool"
      fi
    done
    log "Installed $INSTALL_DIR/axm"
  else
    log "Warning: $ASSET not listed in SHA256SUMS.txt."
    build_from_source
  fi
else
  log "Prebuilt release asset not available for $TARGET ($VERSION)."
  build_from_source
fi

# Verify installed binary runs
if "$INSTALL_DIR/axm" --version >/dev/null 2>&1; then
  log "Verified: $("$INSTALL_DIR/axm" --version)"
fi

case ":${PATH}:" in
  *":${INSTALL_DIR}:"*)
    log "Done! Run 'axm --help' to get started."
    ;;
  *)
    log "Add AXM-LANG to your PATH by adding this line to your shell profile (~/.bashrc, ~/.zshrc, etc.):"
    printf '\n  export PATH="%s:$PATH"\n\n' "$INSTALL_DIR"
    ;;
esac
