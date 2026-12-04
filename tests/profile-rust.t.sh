# Tests for the rust profile (domains/verify; profiles-scope-and-languages
# design D1/D2/D4/D5). Its tests of profiles/rust/verify.sh itself were replayed on the
# TypeScript module and left (tests/parity-profile-rust-ts.t.sh); detection stays here, and
# so does the one test of the real `jig verify --changed` path, which exercises the core's
# own map parsing too.
# shellcheck shell=bash

# _rust_workspace — a two-crate workspace: crate-a (crates/a) and crate-b
# (crates/b), plus a root workspace manifest with no [package] of its own.
_rust_workspace() {
  mkdir -p crates/a/src crates/b/src
  cat > Cargo.toml <<'EOF'
[workspace]
members = ["crates/a", "crates/b"]
EOF
  cat > crates/a/Cargo.toml <<'EOF'
[package]
name = "crate-a"
version = "0.1.0"
EOF
  printf 'pub fn a() {}\n' > crates/a/src/lib.rs
  cat > crates/b/Cargo.toml <<'EOF'
[package]
name = "crate-b"
version = "0.1.0"
EOF
  printf 'pub fn b() {}\n' > crates/b/src/lib.rs
}

# --- detect ------------------------------------------------------------------

test_profile_rust_detected_by_cargo_toml() {
  fixture_repo
  printf '[package]\nname = "x"\nversion = "0.1.0"\n' > Cargo.toml
  run jig init --from "$JIG_HOME"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "detected profiles:"
  assert_contains "$OUT" "rust"
}

test_profile_rust_not_detected_without_cargo_toml() {
  fixture_repo
  run jig init --from "$JIG_HOME"
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "rust"
}

# --- the real jig verify --changed path, with a committed .ai/verify/rust.map
#
# `jig verify --changed` (no --base) diffs against HEAD but still counts
# every untracked file as changed (RULES.md), so the workspace, the map and
# everything `jig init` created are committed first; only the later edit to
# crates/a/src/lib.rs is left uncommitted, and the stub `cargo` lives
# outside the repository entirely so it never appears in the changed-file
# list itself.

test_profile_rust_real_verify_changed_reads_project_map() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles rust >/dev/null
  _rust_workspace
  mkdir -p .ai/verify
  printf 'crates/a/src/lib.rs crate-b\n' > .ai/verify/rust.map
  git add -A
  git commit -q -m "workspace"
  printf 'pub fn a2() {}\n' >> crates/a/src/lib.rs

  local stub_dir="$JIG_TEST_TMP-stub-bin"
  mkdir -p "$stub_dir"
  cat > "$stub_dir/cargo" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/cargo.log"
if [ "\$1 \$2" = "fmt --version" ]; then printf 'rustfmt 1.7.0-stable\n'; exit 0; fi
if [ "\$1 \$2" = "clippy --version" ]; then printf 'clippy 0.1.77\n'; exit 0; fi
if [ "\$1" = "--version" ]; then printf 'cargo 1.77.0\n'; exit 0; fi
exit 0
STUB
  chmod +x "$stub_dir/cargo"
  PATH="$stub_dir:$PATH"
  export PATH

  run jig verify --changed --profile rust
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "RESULT rust: pass"
  assert_contains "$OUT" "map .ai/verify/rust.map"
  assert_contains "$OUT" "scope: crates crate-b"
  assert_file_contains cargo.log "test -p crate-b"
}
