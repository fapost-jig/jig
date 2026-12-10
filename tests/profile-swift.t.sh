# Tests for the swift profile (domains/verify; profiles-scope-and-languages
# design D1/D2/D4/D5). Its tests of profiles/swift/verify.sh itself were replayed on the
# TypeScript module and left (next/ts/test/profile-swift.test.ts holds the module), and the one test of the real
# `jig verify --changed` path with a project map left for the port's own
# (next/ts/test/verify-installed.test.ts); detection stays here.
# shellcheck shell=bash

# --- detect ------------------------------------------------------------------

test_profile_swift_detected_by_package_swift() {
  fixture_repo
  printf '// swift-tools-version:5.9\n' > Package.swift
  run jig init --from "$JIG_HOME"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "detected profiles:"
  assert_contains "$OUT" "swift"
}

test_profile_swift_not_detected_without_package_swift() {
  fixture_repo
  run jig init --from "$JIG_HOME"
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "swift"
}
