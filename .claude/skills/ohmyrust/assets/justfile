# Canonical task entrypoint for AI coding agents

default:
  @just --list

fmt:
  cargo fmt --all

check:
  cargo fmt --check
  cargo clippy --all-targets --all-features -- -D warnings

test:
  cargo nextest run || cargo test
  @if [ -f src/lib.rs ] || grep -qE '^\[workspace\]|^\[lib\]' Cargo.toml; then cargo test --doc; fi

cov:
  cargo llvm-cov --all-features --workspace

audit:
  cargo deny check
  cargo audit
  cargo machete
