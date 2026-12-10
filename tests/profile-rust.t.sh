# Tests for the rust profile (domains/verify; profiles-scope-and-languages
# design D1/D2/D4/D5). Its tests of profiles/rust/verify.sh itself were replayed on the
# TypeScript module and left (next/ts/test/profile-rust.test.ts holds the module), and the one test of the real
# `jig verify --changed` path with a project map left for the port's own
# (next/ts/test/verify-installed.test.ts); detection stays here.
# shellcheck shell=bash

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
