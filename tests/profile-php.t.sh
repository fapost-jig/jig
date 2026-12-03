# Tests for the php profile (ADR-0041, adr-20260918-profiles-narrow-per-check-with-project-tools; domains/verify) that go
# through `jig verify` or make no profile call. The tests that ran profiles/php/verify.sh directly left this file with the
# profile's TypeScript module (task port-profile-php): tests/parity-profile-php-ts.t.sh replays them from the baseline
# v0.51.2 on the module, and tests/parity-verify-ts.t.sh replays the `jig verify` calls of the ones here.
# shellcheck shell=bash

# _php_install — a fixture repository with the php profile installed and a
# composer.json (so `detect` would also find it), no other setup.
_php_install() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles php >/dev/null
  profile_checks_env .ai/profiles/php
  printf '{}\n' > composer.json
}

# _php_stub_tool <name> <version> <rc> <log> — vendor/bin/<name>: answers
# `--version`, otherwise appends the arguments it received (one line, space
# joined) to <log> and exits <rc>.
_php_stub_tool() {
  local name="$1" version="$2" rc="$3" log="$4"
  mkdir -p vendor/bin
  cat > "vendor/bin/$name" <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then
  printf '%s\n' "$version"
  exit 0
fi
printf '%s\n' "\$*" >> "$PWD/$log"
exit $rc
STUB
  chmod +x "vendor/bin/$name"
}

# _composer_stub <version> <rc> <log> — a `composer` on PATH with the same
# shape as _php_stub_tool, since composer is stack toolchain (PATH), not a
# vendor/bin dev tool (adr-20260918-profiles-narrow-per-check-with-project-tools).
_composer_stub() {
  local version="$1" rc="$2" log="$3"
  mkdir -p stub-bin
  cat > stub-bin/composer <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then
  printf '%s\n' "$version"
  exit 0
fi
printf '%s\n' "\$*" >> "$PWD/$log"
exit $rc
STUB
  chmod +x stub-bin/composer
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# _php_no_tools_bin — a fresh directory of wrapper scripts for exactly the
# tools a profile run needs to reach git/bash/coreutils, resolved through
# `env -i` so an aliased `grep` on the developer's shell cannot leak in
# (conventions/shell.md). Not cached across tests (unlike verify.t.sh's
# run_no_tools, which every test file would need its own copy of): each
# test using this builds its own directory, and there is no shared state to
# race on.
_php_no_tools_bin() {
  local dir t p esc
  dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-php-no-tools.XXXXXX")
  for t in bash sh git sed awk grep find mktemp cat cp mv rm mkdir sort \
           tr head tail wc chmod ls date dirname basename cmp paste stat \
           readlink diff env; do
    p=$(env -i PATH="$PATH" /bin/sh -c "command -v $t" 2>/dev/null) || continue
    case "$p" in
      /*)
        esc=$(printf '%s' "$p" | sed "s/'/'\\\\''/g")
        {
          printf '#!/bin/sh\n'
          printf "exec '%s' \"\$@\"\n" "$esc"
        } > "$dir/$t"
        chmod +x "$dir/$t"
        ;;
    esac
  done
  printf '%s\n' "$dir"
}

# _php_no_tools <cmd...> — like run, but with PATH stripped to exactly the
# tools above, so composer (and any vendor/bin resolution, which does not
# use PATH at all) is deterministically unreachable regardless of what the
# machine running the tests happens to have installed.
_php_no_tools() {
  local bin
  bin=$(_php_no_tools_bin)
  PATH="$bin" run "$@"
}

# --- detect ------------------------------------------------------------------

test_profile_php_detected_for_composer_json() {
  fixture_repo
  printf '{}\n' > composer.json
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/common.sh"
    . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"
    profiles_detect "$JIG_HOME/profiles"
  '
  assert_eq 0 "$RC"
  assert_contains "$OUT" "php"
}

# --- full mode: unchanged observable behaviour, no tools ---------------------

test_profile_php_full_mode_skips_every_check_without_toolchain() {
  _php_install
  _php_no_tools jig verify --profile php
  # Every check skipped, so the run checked nothing and says so, exit 3
  # (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass).
  assert_eq 3 "$RC" "$OUT"
  assert_contains "$OUT" "php: tests (phpunit): skip (not found in vendor/bin)"
  assert_contains "$OUT" "php: static (phpstan): skip (not found in vendor/bin)"
  assert_contains "$OUT" "php: style (pint): skip (not found in vendor/bin)"
  assert_contains "$OUT" "php: manifest (composer validate): skip (composer not found in PATH)"
  assert_contains "$OUT" "RESULT php: skip"
}

# --- pass / fail / version per check ------------------------------------------

test_profile_php_phpunit_pass_and_fail_report_version() {
  _php_install
  _php_stub_tool phpunit 9.9.9 0 phpunit.log
  run jig verify --profile php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "php: tests (phpunit): pass (9.9.9)"

  _php_stub_tool phpunit 9.9.9 1 phpunit.log
  run jig verify --profile php
  assert_eq 1 "$RC"
  assert_contains "$OUT" "php: tests (phpunit): fail (9.9.9)"
}

test_profile_php_pest_fallback_when_phpunit_absent() {
  _php_install
  _php_stub_tool pest 3.1.0 0 pest.log
  run jig verify --profile php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "php: tests (pest): pass (3.1.0)"
  assert_not_contains "$OUT" "php: tests (phpunit):"
}

test_profile_php_phpstan_pass_and_fail_report_version() {
  _php_install
  _php_stub_tool phpstan 1.10.0 0 phpstan.log
  run jig verify --profile php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "php: static (phpstan): pass (1.10.0)"

  _php_stub_tool phpstan 1.10.0 1 phpstan.log
  run jig verify --profile php
  assert_eq 1 "$RC"
  assert_contains "$OUT" "php: static (phpstan): fail (1.10.0)"
}

test_profile_php_pint_pass_and_fail_report_version() {
  _php_install
  _php_stub_tool pint 1.0.0 0 pint.log
  run jig verify --profile php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "php: style (pint): pass (1.0.0)"

  _php_stub_tool pint 1.0.0 1 pint.log
  run jig verify --profile php
  assert_eq 1 "$RC"
  assert_contains "$OUT" "php: style (pint): fail (1.0.0)"
}

test_profile_php_composer_validate_pass_and_fail_report_version() {
  _php_install
  _composer_stub 2.7.0 0 composer.log
  run jig verify --profile php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "php: manifest (composer validate): pass (2.7.0)"

  _composer_stub 2.7.0 1 composer.log
  run jig verify --profile php
  assert_eq 1 "$RC"
  assert_contains "$OUT" "php: manifest (composer validate): fail (2.7.0)"
}

test_profile_php_composer_validate_always_runs_in_full_mode() {
  # Full mode: composer.json/lock did not "change" (there is no scope), and
  # the check still runs — narrowing only applies to a scoped run.
  _php_install
  _composer_stub 2.7.0 0 composer.log
  run jig verify --profile php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "php: manifest (composer validate): pass"
  assert_file_contains composer.log "validate"
}

# --- the profile names nobody above it ------------------------------------------

test_profile_php_source_names_no_profile_above_it() {
  # php names its own check; the profile that covers it is declared there,
  # in that profile's `covers`, never here.
  run grep -n -i -e laravel -e artisan "$JIG_HOME/profiles/php/verify.sh"
  assert_eq 1 "$RC" "$OUT"
}
