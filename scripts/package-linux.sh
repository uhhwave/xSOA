#!/usr/bin/env bash
# Builds a self-contained Linux tarball plus .deb, .rpm and Arch .pkg.tar.zst.
# Usage: scripts/package-linux.sh v0.3.2 [build-dir] [out-dir]
set -euo pipefail

VERSION="${1#v}"
BUILD_DIR="${2:-swift/.build/release}"
OUT_DIR="${3:-dist}"
BIN="$BUILD_DIR/xsoa"

if [[ ! -x "$BIN" ]]; then
  echo "missing release binary: $BIN" >&2
  exit 1
fi

SWIFT_LIB_DIR=""
for base in \
  "$(dirname "$(readlink -f "$(command -v swift)")")/../lib/swift/linux" \
  "/usr/local/swift/usr/lib/swift/linux" \
  "/usr/lib/swift/linux"; do
  if [[ -f "$base/libswiftCore.so" ]]; then
    SWIFT_LIB_DIR="$base"
    break
  fi
done
if [[ -z "$SWIFT_LIB_DIR" ]]; then
  found="$(find / -name libswiftCore.so -print -quit 2>/dev/null || true)"
  [[ -n "$found" ]] || { echo "cannot locate libswiftCore.so" >&2; exit 1; }
  SWIFT_LIB_DIR="$(dirname "$found")"
fi
echo "Swift runtime libs: $SWIFT_LIB_DIR"

WRAPPER='#!/bin/sh
set -eu
LIBDIR=$(CDPATH= cd -- "$(dirname -- "$0")/../lib/xsoa" && pwd)
LD_LIBRARY_PATH="$LIBDIR${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export LD_LIBRARY_PATH
exec "$LIBDIR/xsoa-bin" "$@"
'

make_payload() {
  local root="$1"
  rm -rf "$root"
  mkdir -p "$root/usr/bin" "$root/usr/lib/xsoa"
  printf '%s' "$WRAPPER" > "$root/usr/bin/xsoa"
  chmod +x "$root/usr/bin/xsoa"
  cp "$BIN" "$root/usr/lib/xsoa/xsoa-bin"
  if [[ -d "$BUILD_DIR/xsoa_XSOACore.bundle" ]]; then
    cp -R "$BUILD_DIR/xsoa_XSOACore.bundle" "$root/usr/lib/xsoa/"
  fi
  cp "$SWIFT_LIB_DIR"/*.so "$root/usr/lib/xsoa/"
}

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Generic tarball (fallback installer, no root required).
make_payload "$WORK/bundle"
tar -czf "$OUT_DIR/xsoa-linux-x86_64.tar.gz" -C "$WORK/bundle" .

# Debian / Ubuntu.
make_payload "$WORK/deb"
mkdir -p "$WORK/deb/DEBIAN"
cat > "$WORK/deb/DEBIAN/control" <<EOF
Package: xsoa
Version: $VERSION
Section: utils
Priority: optional
Architecture: amd64
Depends: libc6, libstdc++6, libgcc-s1, zlib1g
Maintainer: wave <wave@wavee.ovh>
Homepage: https://github.com/uhhwave/xSOA
Description: Fast, reversible Spotify desktop performance layer
 xSOA injects a small runtime into Spotify's web UI, applies reversible bundle
 patches, manages launch flags and provides a memory trimmer.
EOF
dpkg-deb --root-owner-group --build "$WORK/deb" "$OUT_DIR/xsoa_${VERSION}_amd64.deb"

# Fedora / RHEL.
make_payload "$WORK/rpm/SOURCES/payload"
mkdir -p "$WORK/rpm/SPECS" "$WORK/rpm/BUILD" "$WORK/rpm/RPMS" "$WORK/rpm/SRPMS"
cat > "$WORK/rpm/SPECS/xsoa.spec" <<EOF
Name: xsoa
Version: $VERSION
Release: 1%{?dist}
Summary: Fast, reversible Spotify desktop performance layer
License: AGPL-3.0-only
URL: https://github.com/uhhwave/xSOA
Packager: xSOA CI <xsoa@wavee.ovh>
BuildArch: x86_64
Requires: glibc, libstdc++, libgcc

%description
xSOA injects a small runtime into Spotify's web UI, applies reversible bundle
patches, manages launch flags and provides a memory trimmer.

%install
mkdir -p %{buildroot}/usr/bin %{buildroot}/usr/lib/xsoa
cp -a %{_sourcedir}/payload/usr/bin/. %{buildroot}/usr/bin/
cp -a %{_sourcedir}/payload/usr/lib/xsoa/. %{buildroot}/usr/lib/xsoa/

%files
/usr/bin/xsoa
/usr/lib/xsoa/*
EOF
rpmbuild --define "_topdir $WORK/rpm" -bb "$WORK/rpm/SPECS/xsoa.spec"
cp "$WORK/rpm/RPMS/x86_64/xsoa-${VERSION}-1."*.rpm "$OUT_DIR/"

# Arch Linux (.pkg.tar.zst).
make_payload "$WORK/arch"
cat > "$WORK/arch/.PKGINFO" <<EOF
pkgname = xsoa
pkgver = ${VERSION}-1
pkgdesc = Fast, reversible Spotify desktop performance layer
url = https://github.com/uhhwave/xSOA
license = AGPL-3.0-only
arch = x86_64
depend = glibc
depend = gcc-libs
packager = xSOA CI <xsoa@wavee.ovh>
EOF
cat > "$WORK/arch/.BUILDINFO" <<EOF
builddate = $(date +%s)
builddir = /build/xsoa
packager = xSOA CI <xsoa@wavee.ovh>
EOF
tar --zstd -cf "$OUT_DIR/xsoa-${VERSION}-1-x86_64.pkg.tar.zst" -C "$WORK/arch" .PKGINFO .BUILDINFO usr

echo "Packaged into $OUT_DIR"
ls -lh "$OUT_DIR"
