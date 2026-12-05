#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../src-tauri"

registry="registry+https://github.com/rust-lang/crates.io-index"
root="$(awk '/^\[package\]/ { p = 1; next } /^\[/ { p = 0 } p && /^name *=/ { gsub(/"/, "", $3); print $3; exit }' Cargo.toml)"
patched="$(awk '/^\[patch\.crates-io\]/ { p = 1; next } /^\[/ { p = 0 } p && /^[A-Za-z0-9_-]+ *=/ { print $1 }' Cargo.toml | tr '\n' ' ')"
lock="$(mktemp)"
trap 'rm -f "$lock"' EXIT

awk -v names="$patched" -v root="$root" -v registry="$registry" '
  BEGIN { split(names, list, " "); for (i in list) patched[list[i]] = 1 }
  function flush() {
    if (name != "" && name != root && !src) {
      if (!(name in patched) || !sub(/\nversion = "[^"]*"/, "&\nsource = \"" registry "\"", blk)) {
        print "path package not audited as crates.io package: " name > "/dev/stderr"; failed = 1
      }
      marked[name] = 1
    }
    printf "%s", blk
    blk = ""; name = ""; src = 0
  }
  /^\[\[package\]\]/ { flush() }
  { blk = blk $0 "\n" }
  /^name = / { name = $3; gsub(/"/, "", name) }
  /^source = / { src = 1 }
  END {
    flush()
    for (n in patched) if (!(n in marked)) { print "vendored crate missing from Cargo.lock: " n > "/dev/stderr"; failed = 1 }
    exit failed
  }
' Cargo.lock > "$lock"

echo "auditing vendored crates as crates.io packages: $patched" >&2
cargo audit --file "$lock" "$@"
