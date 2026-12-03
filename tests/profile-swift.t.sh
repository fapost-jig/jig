# Tests for the swift profile (domains/verify; profiles-scope-and-languages
# design D1/D2/D4/D5). Its tests of profiles/swift/verify.sh itself were replayed on the
# TypeScript module and left (tests/parity-profile-swift-ts.t.sh); detection stays here, and
# so does the one test of the real `jig verify --changed` path, which exercises the core's
# own map parsing too.
# shellcheck shell=bash

# _swift_package — a minimal Package.swift and one source file, so a
# scoped run has something other than documentation to narrow around.
_swift_package() {
  mkdir -p Sources/App
  printf '// swift-tools-version:5.9\n' > Package.swift
  printf 'print("hi")\n' > Sources/App/main.swift
}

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

# --- the real jig verify --changed path, with a committed .ai/verify/swift.map

test_profile_swift_real_verify_changed_reads_project_map() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles swift >/dev/null
  _swift_package
  mkdir -p .ai/verify
  printf 'docs/*.md -\n' > .ai/verify/swift.map
  mkdir -p docs
  printf '# guide\n' > docs/guide.md
  git add -A
  git commit -q -m "package"
  printf '# guide, updated\n' >> docs/guide.md

  local stub_dir="$JIG_TEST_TMP-stub-bin"
  mkdir -p "$stub_dir"
  cat > "$stub_dir/swift" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$PWD/swift.log"
if [ "\$1" = "--version" ]; then printf 'Swift version 5.9\n'; exit 0; fi
exit 0
STUB
  chmod +x "$stub_dir/swift"
  PATH="$stub_dir:$PATH"
  export PATH

  run jig verify --changed --profile swift
  # Every check skipped, and every one of them for a scope reason (the map
  # itself says so: "only documentation changed") — the swift profile covers
  # this project and its toolchain is fine, this diff simply never reaches
  # it. That is the third state, not the "install the project's tools"
  # refusal: exit 0, not 3 (verify-knows-a-change-maps-to-no-check).
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "map .ai/verify/swift.map"
  assert_contains "$OUT" "swift: build (swift build): skip (scope: only documentation changed)"
  assert_contains "$OUT" "swift: tests (swift test): skip (scope: only documentation changed)"
  assert_contains "$OUT" "RESULT swift: skip"
  assert_contains "$OUT" "verify: every check in scope skipped"
  assert_not_contains "$OUT" "install the project's tools"
  assert_not_contains "$(cat swift.log)" "build"
  assert_not_contains "$(cat swift.log)" "test"
}
