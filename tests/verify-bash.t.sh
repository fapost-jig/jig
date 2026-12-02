# Tests of the bash `jig verify` that a replay cannot hold (ARCHITECTURE.md, Scripts layout; domains/verify).
#
# What was tests/verify.t.sh. Its `jig verify` calls are recorded at v0.51.2 and replayed on the TypeScript port by
# tests/parity-verify-ts.t.sh, and the port's own tests are next/ts/test/verify-*.test.ts. What stays here:
#   - the calls a replay cannot hold to the port (_PVT_UNREPLAYABLE there): a PATH cut down to wrappers in the runner's cache
#     (run_no_tools), the upgrade gate (a replay runs an unreleased checkout, which it reads as unknown), and calls that need a
#     process beside them (a live holder of the run record, a signal during the run, a reader of the live output);
#   - the bash code a run of the TypeScript jig still starts or that the test runner itself uses: the stock profiles' verify.sh
#     and their plans (each moves to its port-profile-<name> task), the shell profile's map, jp_exec and the sweep run in a
#     container, and the run record tests/run.sh takes through _verify_busy_acquire;
#   - checks of this repository's own files (.ai/verify/shell.map) and of `jig config set verify.busy_ttl`.
# shellcheck shell=bash

# run_no_tools <cmd...> — like `run`, but with PATH stripped down to the
# base system directories, so a profile's verify.sh takes its "nothing
# found" skip path deterministically regardless of what happens to be
# installed (composer/go/npm/php/shellcheck) on the machine running the
# tests. git and bash themselves live under /usr/bin and /bin, so the
# dispatcher and every verify.sh shebang still resolve.
# The tools jig and its profiles actually invoke. Anything not on this list
# is invisible to a command run through run_no_tools, which is the point.
_NO_TOOLS_LIST="bash sh git sed awk grep find mktemp cat cp mv rm mkdir sort
tr head tail wc chmod ls date dirname basename cmp paste stat readlink diff env"

# A directory of wrapper scripts for exactly those tools, built once per
# runner invocation under $JIG_TEST_CACHE so the runner's own EXIT trap
# removes it. Reuse is decided by the directory being on disk, not by an
# exported variable: every test runs in its own forked subshell, so a
# variable set by one can never be seen by the next, and the first draft's
# env-var check could not fire even once.
#
# Wrapper scripts, not symlinks: on Windows Git Bash `ln -sf` copies instead
# of linking, which moves each tool binary (bash.exe, env.exe, ...) away
# from msys-2.0.dll in /usr/bin — nothing in the copy can start, so PATH="$bin"
# resolved to nothing and every "skips without toolchain" test hung on
# exit 127 instead of taking the skip path it meant to exercise. A tiny
# `#!/bin/sh; exec '<real path>' "$@"` wrapper has no such dependency: the OS
# reads its own shebang, not PATH, so `/bin/sh` resolves even here (and `sh`
# itself is on _NO_TOOLS_LIST for callers that need it directly).
#
# Published atomically, because tests run in parallel. It used to be filled
# in place and taken as ready once `git` was in it; `git` is third on the
# list, so a test running alongside the one building it could see `git`
# before `sed` and `awk` existed, and fail its `jig verify` with exit 1 —
# seen at 16 workers. Now it is built complete in a private directory and
# published by `mv "$build" "$dir"` — a plain rename, so unlike `ln -s` it
# never risks becoming a copy on Windows in the first place. Verified on
# macOS: when this is the first test to publish, `$dir` does not yet exist
# and the rename lands exactly there. When two tests race, the loser's `mv`
# does not error (a POSIX `mv` onto an existing, non-empty directory nests
# the source *inside* it instead of failing) — but that nested leftover sits
# under a random mktemp name that never collides with a real tool, so `$dir`
# itself still holds exactly the winner's complete, real set of wrapper
# scripts and every lookup through it resolves correctly. `rm -rf "$build"`
# below only fires if the rename itself errors (e.g. a permissions problem);
# it is not what protects against the race, so it is a courtesy, not the
# safety net the "if mv fails, discard the build" framing might suggest.
#
# Resolution goes through `env -i /bin/sh -c`, not a bare `command -v`,
# because the latter answers from the *developer's* shell: on a machine where
# grep is aliased to ugrep it returns the string `grep` rather than a path,
# which produced a self-referential symlink and a `grep: command not found`
# in the middle of a run. A helper built to remove environment dependence
# must not inherit any. PATH is the one thing passed in: the default search
# path of a bare `env -i` shell differs per platform, and under Git Bash it
# leaves out /mingw64/bin, where git lives — the no-tools directory then had
# no git at all and every run died with "not inside a git repository".
# Script-global, never `local`: the EXIT trap below runs after the function
# has returned, and a `local` would be out of scope by then — leaving the
# trap to `rm -rf ""` and the directory to leak, which is exactly what the
# first attempt at this cleanup did (conventions/shell.md).
_NO_TOOLS_TMP=""

_no_tools_bin() {
  local dir build
  if [ -n "${JIG_TEST_CACHE:-}" ]; then
    dir="$JIG_TEST_CACHE/no-tools-bin"
    if [ -d "$dir" ]; then
      printf '%s\n' "$dir"
      return 0
    fi
    build=$(mktemp -d "$JIG_TEST_CACHE/no-tools-bin.XXXXXX")
    _no_tools_fill "$build"
    mv "$build" "$dir" 2>/dev/null || rm -rf "$build"
    printf '%s\n' "$dir"
    return 0
  else
    # No runner cache to live in, and therefore no runner trap to clean up
    # after: this branch owns its directory and removes it itself.
    dir=$(mktemp -d "${TMPDIR:-/tmp}/jig-no-tools.XXXXXX")
    _NO_TOOLS_TMP="$dir"
    trap 'rm -rf "$_NO_TOOLS_TMP"' EXIT INT TERM
  fi
  _no_tools_fill "$dir"
  printf '%s\n' "$dir"
}

# _no_tools_fill <dir> — a wrapper script in <dir> for each tool in
# _NO_TOOLS_LIST, each one `exec`ing the real tool's resolved absolute path.
# Not a symlink (see the comment above _no_tools_bin). The path is single-
# quoted with every embedded quote escaped, so a tool path containing a
# space or a single quote still execs correctly.
_no_tools_fill() {
  local t p esc
  for t in $_NO_TOOLS_LIST; do
    p=$(env -i PATH="$PATH" /bin/sh -c "command -v $t" 2>/dev/null) || continue
    case "$p" in
      /*)
        esc=$(printf '%s' "$p" | sed "s/'/'\\\\''/g")
        {
          printf '#!/bin/sh\n'
          printf "exec '%s' \"\$@\"\n" "$esc"
        } > "$1/$t"
        chmod +x "$1/$t"
        ;;
    esac
  done
  return 0
}

# Run a command with no development toolchain reachable at all.
#
# The previous form set PATH to the system directories and called that "no
# tools". That is only true where development tools live somewhere else: on
# macOS php and go come from /opt/homebrew/bin and fall away, while on a
# Linux CI runner they sit in /usr/bin and stayed perfectly visible — so
# every "skips without toolchain" test passed locally and failed in CI.
run_no_tools() {
  local bin out
  bin=$(_no_tools_bin)
  out=$(_run_out)
  set +e
  ( PATH="$bin" "$@" ) >"$out" 2>&1
  RC=$?
  set -e
  OUT=$(cat "$out")
  rm -f "$out"
  export OUT RC
}

# _fixture_probe_profile <name> <scope-line> — install a fixture profile at
# .ai/profiles/<name> whose verify.sh reports the JIG_VERIFY_SCOPE /
# JIG_VERIFY_FILES it observes (including the contents of the files list, so
# a test can assert on individual changed paths) and touches "<name>.ran" in
# the project root so a test can prove whether it ran at all. <scope-line>
# is a full profile.yaml line (e.g. "scope: [changed]") to declare scope
# support, or "" to omit the key entirely.
_fixture_probe_profile() {
  local name="$1" scope_line="$2"
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\n' "$name"
    printf 'description: fixture profile reporting the scope env vars it receives.\n'
    printf 'detect: always\n'
    [ -z "$scope_line" ] || printf '%s\n' "$scope_line"
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOF
#!/usr/bin/env bash
touch "$name.ran"
echo "$name: scope=\${JIG_VERIFY_SCOPE:-<unset>}"
if [ -n "\${JIG_VERIFY_FILES:-}" ] && [ -f "\${JIG_VERIFY_FILES:-}" ]; then
  echo "$name: files-set"
  cat "\$JIG_VERIFY_FILES"
else
  echo "$name: files-unset"
fi
if [ -n "\${JIG_VERIFY_MAPPED:-}" ] && [ -f "\${JIG_VERIFY_MAPPED:-}" ]; then
  echo "$name: mapped-set"
  cat "\$JIG_VERIFY_MAPPED"
else
  echo "$name: mapped-unset"
fi
exit 0
EOF
  chmod +x ".ai/profiles/$name/verify.sh"
}

# _map_check <map-file> — validate a project map exactly the way `jig verify`
# does, without an installed project: source the framework's own
# scripts/lib/verify.sh in a throwaway subshell and call `_verify_map_check`
# directly. Prints its `<line>: <reason>` output; returns its exit code.
_map_check() {
  bash -c '
    set -eu
    . "$JIG_HOME/scripts/lib/verify.sh"
    _verify_map_check "$1"
  ' _ "$1"
}

# _map_apply <map-file> <path...> — the `_verify_map_apply` decision for each
# path, sourcing the framework's own scripts/lib/verify.sh directly rather
# than going through `jig verify`, so the map protocol's own mechanics
# (precedence, `-`/ALL, `**`/`*`, no filesystem glob expansion, CRLF) are
# tested in isolation from the CLI and from any one profile.
_map_apply() {
  local map="$1" files
  shift
  files=$(_run_out .maplist)
  printf '%s\n' "$@" > "$files"
  bash -c '
    set -eu
    . "$JIG_HOME/scripts/lib/verify.sh"
    _verify_map_apply "$1" "$2"
  ' _ "$map" "$files"
  rm -f "$files"
}

# --- shell profile -----------------------------------------------------------

# Outside a git work tree, _shell_all_scripts falls back to the find-based
# walk it always used. Run the profile script directly, in a plain
# directory with no .git, rather than through `jig verify` — jig itself
# locates the project root via `git rev-parse --show-toplevel`, so a `jig`
# command cannot run at all outside a repository.
test_verify_shell_all_scripts_find_fallback_outside_git_repo() {
  printf '#!/usr/bin/env bash\necho plain\n' > plain.sh
  chmod +x plain.sh
  sc_stub_logging 1.0.0

  profile_checks_env "$JIG_HOME/profiles/shell"
  bash "$JIG_HOME/profiles/shell/verify.sh" >out 2>&1
  rc=$?
  assert_eq 0 "$rc"
  assert_file_contains sc-linted.log plain.sh
}

# --- the "not installed (run jig upgrade)" hint stays actionable (domains/install) -
# Activating a profile in config.yaml after init used to leave the hint a
# dead end: copy mode's own decision table already installed the profile,
# but link mode's `jig upgrade` was a pure no-op. Covers both modes.
#
# Since the stale-install-check task, the framework-level pending gate
# (below) catches this case earlier than the per-profile "not installed"
# check ever runs: activating `shell` without upgrading first now fails as
# a framework staleness problem, not a per-profile one — a strictly earlier
# and more actionable diagnosis of the same root cause, so these two tests
# assert on the new message instead of the old per-profile one.

test_verify_hint_resolved_by_upgrade_copy_mode() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  sc_stub 1.0.0 0
  cat > .ai/config.yaml <<'EOF'
profiles: [generic, shell]
adapters: [claude, codex]
EOF

  run jig verify
  assert_eq 1 "$RC"
  assert_contains "$OUT" "install .ai/profiles/shell/profile.yaml"
  assert_contains "$OUT" "install .ai/profiles/shell/verify.sh"
  assert_contains "$OUT" "FAIL framework: 2 framework files not installed (run jig upgrade)"
  assert_not_contains "$OUT" "RESULT"

  jig upgrade --from "$JIG_HOME" >/dev/null

  run jig verify
  assert_eq 0 "$RC"
  assert_contains "$OUT" "RESULT shell: pass"
  assert_not_contains "$OUT" "not installed"
}

test_verify_hint_resolved_by_upgrade_link_mode() {
  skip_unless_symlinks
  fixture_repo
  jig init --from "$JIG_HOME" --link --profiles generic >/dev/null
  cat > .ai/config.yaml <<'EOF'
profiles: [generic, shell]
adapters: [claude, codex]
EOF
  # generic no longer passes on its own (profiles/generic/verify.sh), so the
  # final run below needs shell to actually pass; a stub keeps that
  # deterministic on a machine with no real shellcheck.
  sc_stub 1.0.0 0

  run jig verify
  assert_eq 1 "$RC"
  assert_contains "$OUT" "link .ai/profiles/shell"
  assert_contains "$OUT" "FAIL framework: 1 framework file not installed (run jig upgrade)"
  assert_not_contains "$OUT" "RESULT"

  jig upgrade --from "$JIG_HOME" >/dev/null

  run jig verify --list --profile shell
  assert_eq 0 "$RC"
  assert_contains "$OUT" "shell: installed"

  run jig verify
  assert_eq 0 "$RC"
  assert_contains "$OUT" "RESULT shell: pass"
  assert_not_contains "$OUT" "not installed"
}

# --- framework staleness gate runs no profile at all (stale-install-check) -
# A pass from a stale install is meaningless: prove no profile's verify.sh
# executes at all while framework files are pending, using a profile that
# *is* installed and would otherwise run cleanly (touching its own ".ran"
# marker) — its absence afterward is the evidence.

test_verify_fails_before_running_any_profile_when_framework_pending() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  sc_stub 1.0.0 0
  _fixture_probe_profile probe ""
  cat > .ai/config.yaml <<'EOF'
profiles: [generic, probe, shell]
adapters: [claude, codex]
EOF

  run jig verify
  assert_eq 1 "$RC"
  assert_contains "$OUT" "install .ai/profiles/shell/profile.yaml"
  assert_contains "$OUT" "install .ai/profiles/shell/verify.sh"
  assert_contains "$OUT" "FAIL framework: 2 framework files not installed (run jig upgrade)"
  assert_not_contains "$OUT" "RESULT"
  assert_not_contains "$OUT" "SKIP"
  assert_no_file probe.ran

  jig upgrade --from "$JIG_HOME" >/dev/null

  run jig verify
  assert_eq 0 "$RC"
  assert_contains "$OUT" "RESULT shell: pass"
  # generic verifies nothing about the code on its own and moved from the
  # pass column to the skip column (profiles/generic/verify.sh); probe and
  # shell still pass, so the run as a whole still does.
  assert_contains "$OUT" "verify: 3 profiles, 2 pass, 0 fail, 1 skip"
  assert_file probe.ran
}

# --- path traversal in profile names (profile-name-validation task) -------

# --- profile-not-installed / no-verify.sh / --profile filter ---------------

# --- --list --------------------------------------------------------------------

# --- php / go / node: skip paths (no toolchain in the fixture) -------------

# A single profile filtered to `php` with nothing on the toolchain checks
# every one of its own checks as skip; the run as a whole then checked
# nothing at all, so cmd_verify's own "nothing was checked" rule fires (rc
# 3, not 0) — this is not a framework-staleness or argument-error failure,
# it is the correct verdict for a project with no PHP toolchain present.
test_verify_php_skips_every_check_without_toolchain() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles php >/dev/null

  run_no_tools jig verify --profile php
  assert_eq 3 "$RC" "$OUT"
  assert_contains "$OUT" "php: tests (phpunit): skip"
  assert_contains "$OUT" "php: static (phpstan): skip"
  assert_contains "$OUT" "php: style (pint): skip"
  assert_contains "$OUT" "php: manifest (composer validate): skip"
  assert_contains "$OUT" "RESULT php: skip"
  assert_contains "$OUT" "verify: 1 profiles, 0 pass, 0 fail, 1 skip"
  assert_contains "$OUT" "verify: nothing was checked"
}

test_verify_php_passes_with_fake_phpunit_binary() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles php >/dev/null
  mkdir -p vendor/bin
  cat > vendor/bin/phpunit <<'EOF'
#!/usr/bin/env bash
echo "OK (0 tests)"
exit 0
EOF
  chmod +x vendor/bin/phpunit

  run_no_tools jig verify --profile php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "php: tests (phpunit): pass"
  assert_contains "$OUT" "RESULT php: pass"
  assert_contains "$OUT" "verify: 1 profiles, 1 pass, 0 fail, 0 skip"
}

test_verify_go_skips_without_toolchain() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles go >/dev/null

  run_no_tools jig verify --profile go
  # See the comment on test_verify_php_skips_every_check_without_toolchain:
  # every check skips, so the run checked nothing (rc 3), not a pass.
  assert_eq 3 "$RC" "$OUT"
  assert_contains "$OUT" "go: static (go vet): skip"
  assert_contains "$OUT" "go: tests (go test): skip"
  assert_contains "$OUT" "RESULT go: skip"
  assert_contains "$OUT" "verify: 1 profiles, 0 pass, 0 fail, 1 skip"
  assert_contains "$OUT" "verify: nothing was checked"
}

test_verify_node_skips_without_toolchain() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles node >/dev/null
  printf '{"scripts": {"test": "echo ok", "lint": "echo ok"}}\n' > package.json

  run_no_tools jig verify --profile node
  # See the comment on test_verify_php_skips_every_check_without_toolchain:
  # every check skips, so the run checked nothing (rc 3), not a pass.
  assert_eq 3 "$RC" "$OUT"
  assert_contains "$OUT" "node: tests (npm test): skip"
  assert_contains "$OUT" "node: lint (npm run lint): skip"
  assert_contains "$OUT" "RESULT node: skip"
  assert_contains "$OUT" "verify: 1 profiles, 0 pass, 0 fail, 1 skip"
  assert_contains "$OUT" "verify: nothing was checked"
}

# --- laravel: a layer over php, its tests run through artisan -----------------
# laravel has no verify.sh and no checks of its own: it extends php, and its one
# row, `checks.tests.command: php artisan test`, replaces php's command for the
# role `tests` (schemas/profile.md, Layer overrides). The suite is php's, runs
# once, and is labelled by the runner behind artisan.

# _lv_install — a Laravel project as `jig init` activates it (laravel alone in
# `profiles:`; php comes in as its base) with an `artisan`, a `php` that logs
# what `artisan test` was handed to artisan.log, a vendor/bin/phpunit that logs
# to phpunit.log, and a passing composer, so a composer on the machine does not
# decide the result.
_lv_install() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles laravel >/dev/null
  : > artisan
  mkdir -p stub-bin vendor/bin
  cat > stub-bin/php <<STUB
#!/usr/bin/env bash
if [ "\$1" = "artisan" ] && [ "\$2" = "test" ]; then
  shift 2
  printf '%s\n' "\$*" >> "$PWD/artisan.log"
  exit 0
fi
exit 127
STUB
  cat > vendor/bin/phpunit <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then
  printf 'PHPUnit 11.0.0\n'
  exit 0
fi
printf '%s\n' "\$*" >> "$PWD/phpunit.log"
exit 0
STUB
  # shellcheck disable=SC2016  # a script written for the stub to expand, not this shell
  printf '#!/usr/bin/env bash\n[ "$1" = --version ] && echo "Composer 2.8.0"\nexit 0\n' > stub-bin/composer
  chmod +x stub-bin/php stub-bin/composer vendor/bin/phpunit
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# _lv_committed — the project as a commit, so a later change is what
# `jig verify --changed` narrows to.
_lv_committed() {
  git add -A >/dev/null 2>&1
  git commit -qm base >/dev/null 2>&1
}

test_verify_laravel_alone_without_tools_skips_the_suite() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles laravel >/dev/null

  run_no_tools jig verify --profile laravel
  # Every check skips, so the run checked nothing (rc 3), not a pass.
  assert_eq 3 "$RC" "$OUT"
  assert_contains "$OUT" "php: tests (phpunit): skip (not found in vendor/bin)"
  assert_contains "$OUT" "RESULT php: skip"
}

# A project profile with a suite of its own replaces laravel's tests with
# `covers: [laravel:tests]`; the cover reaches php's role down the chain.
_lv_myapp() {
  mkdir -p .ai/profiles/myapp
  printf 'name: myapp\ndescription: the project runs its own suite.\nscope: [changed, map]\ncovers: [laravel:tests]\n' \
    > .ai/profiles/myapp/profile.yaml
  # shellcheck disable=SC2016  # a script written for the stub to expand, not this shell
  printf '#!/usr/bin/env bash\necho "myapp: ran mapped=$(cat "${JIG_VERIFY_MAPPED:-/dev/null}" | tr "\\t\\n" ":;")"\nexit 0\n' \
    > .ai/profiles/myapp/verify.sh
  printf 'profiles: [laravel, myapp]\nadapters: [claude, codex]\n' > .ai/config.yaml
}

# _verify_profile_maps_v: the maps that exist for a profile, the pure layers it
# runs the tests of first (topmost first), then its own; relative paths.
test_verify_profile_maps_lists_the_existing_maps_layers_first() {
  fixture_repo
  local n
  for n in php laravel; do
    mkdir -p "root/$n"
    printf '#!/usr/bin/env bash\nexit 0\n' > "root/$n/verify.sh"
  done
  printf 'name: php\nchecks: [tests]\nchecks.tests.command: phpunit\n' > root/php/profile.yaml
  printf 'name: laravel\nextends: php\n' > root/laravel/profile.yaml
  mkdir -p root/warehouse root/shop .ai/verify
  printf 'name: warehouse\nextends: laravel\n' > root/warehouse/profile.yaml
  printf 'name: shop\nextends: warehouse\n' > root/shop/profile.yaml
  # shellcheck disable=SC2016  # expanded by the inner bash -c, not this shell
  local call='e=$(printf "shop\twarehouse\nwarehouse\tlaravel\nlaravel\tphp\n"); _verify_profile_maps_v v "$PWD/root" php "$e"; printf "[%s]" "$v"'
  # shellcheck disable=SC2016  # expanded by the inner bash -c, not this shell
  local harness='
    JIG_LIB="$JIG_HOME/scripts/lib"
    JIG_PROJECT="$(pwd)"
    export JIG_LIB JIG_PROJECT
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/profiles.sh"; . "$JIG_LIB/verify.sh"
  '
  run bash -c "$harness$call"
  assert_eq "[]" "$OUT" "$OUT"
  : > .ai/verify/shop.map
  : > .ai/verify/php.map
  run bash -c "$harness$call"
  assert_eq "[.ai/verify/shop.map .ai/verify/php.map]" "$OUT" "$OUT"
}

# The same, run by the project's own copy of jig, which has no source at hand to
# read the stock profile from: the manifest says jig placed laravel, and a placed
# profile with neither a verify.sh nor an extends runs its checks nowhere.
test_verify_a_kept_old_laravel_profile_yaml_fails_loudly_without_the_source() {
  _lv_install
  rm -f .ai/profiles/laravel/verify.sh
  printf 'name: laravel\ndescription: edited.\ndetect: [artisan]\nrequires: [php]\nscope: [changed]\n' \
    > .ai/profiles/laravel/profile.yaml
  run env -u JIG_SOURCE bash .ai/scripts/jig verify
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "FAIL laravel: a profile jig installed, with neither a verify.sh nor an extends, so its checks run nowhere"
  assert_not_contains "$OUT" "SKIP laravel: no verify.sh"
}

# --- scope protocol (--changed / --base) (ADR-0013) -------------------------

test_verify_explain_all_shipped_profiles_never_call_project_tools() {
  fixture_repo
  mkdir -p fake-bin vendor/bin .venv/bin node_modules/.bin tests
  for tool in go cargo swift dart flutter dotnet gradle mvn php composer bundle npm pnpm yarn bun shellcheck poetry; do
    cat > "fake-bin/$tool" <<EOF
#!/bin/sh
printf '%s\\n' '$tool' >> '$PWD/tool-called'
exit 98
EOF
    chmod +x "fake-bin/$tool"
  done
  for tool in phpunit phpstan pint; do cp fake-bin/go "vendor/bin/$tool"; done
  for tool in ruff mypy pytest; do cp fake-bin/go ".venv/bin/$tool"; done
  for tool in jest eslint; do cp fake-bin/go "node_modules/.bin/$tool"; done
  printf '{"scripts":{"test":"jest","lint":"eslint .","typecheck":"tsc"},"devDependencies":{"jest":"*"}}\n' > package.json
  printf '    rubocop (1.0)\n    rspec-core (1.0)\n' > Gemfile.lock
  printf '<project/>\n' > pom.xml
  printf 'plugins {}\n' > build.gradle
  printf '[package]\nname = "sample"\n' > Cargo.toml
  printf 'module example.com/sample\n' > go.mod
  printf 'name: sample\n' > pubspec.yaml
  printf '<?php\n' > artisan
  printf '#!/bin/sh\nexit 98\n' > tests/run.sh
  chmod +x tests/run.sh
  printf 'sample.go\n' > changed
  printf 'package sample\n' > sample.go

  for profile in dart dotnet generic go jvm node php python ruby rust shell swift; do
    run env PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 \
      JIG_VERIFY_SCOPE=changed JIG_VERIFY_FILES="$PWD/changed" \
      bash "$JIG_HOME/profiles/$profile/verify.sh"
    assert_eq 0 "$RC"
    assert_contains "$OUT" "PLAN $profile:"
    assert_no_file tool-called
  done
}

test_verify_explain_shell_common_code_widens_to_full_tests() {
  fixture_repo
  mkdir -p scripts/lib tests
  printf '#!/bin/sh\nexit 98\n' > tests/run.sh
  chmod +x tests/run.sh
  printf 'test_one() { :; }\n' > tests/one.t.sh
  printf ':\n' > scripts/lib/common.sh
  printf 'scripts/lib/common.sh\n' > changed

  profile_checks_env "$JIG_HOME/profiles/shell"
  run env JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
  assert_not_contains "$OUT" "shell: tests (tests/run.sh): pass"
}

# The shell profile has its own selection logic for each check. Exercise the
# plan and the real path against the same tree and changed-file list: a new
# check or a new skip condition must not leave a green but blind preview.
test_verify_explain_shell_plan_agrees_with_actual_checks() {
  fixture_repo
  mkdir -p scripts/lib tests
  printf '#!/bin/sh\nexit 0\n' > scripts/example.sh
  printf ':\n' > scripts/lib/common.sh
  printf '# shellcheck settings\n' > .shellcheckrc
  printf 'test_example() { :; }\n' > tests/example.t.sh
  printf '#!/bin/sh\nprintf called >> tests-called\nexit 0\n' > tests/run.sh
  chmod +x tests/run.sh
  sc_stub 1.0.0 0

  local scenario plan run_output plan_checks run_checks check state actual
  for scenario in docs config common test_file no_runner; do
    rm -f tests-called
    chmod +x tests/run.sh
    case "$scenario" in
      docs) printf 'README.md\n' > changed ;;
      config) printf '.shellcheckrc\n' > changed ;;
      common) printf 'scripts/lib/common.sh\n' > changed ;;
      test_file) printf 'tests/example.t.sh\n' > changed ;;
      no_runner)
        printf 'scripts/example.sh\n' > changed
        chmod -x tests/run.sh
        ;;
    esac

    profile_checks_env "$JIG_HOME/profiles/shell"
    run env JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
      JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/shell/verify.sh"
    assert_eq 0 "$RC"
    plan="$OUT"
    assert_no_file tests-called

    run env JIG_VERIFY_SCOPE=changed JIG_VERIFY_FILES="$PWD/changed" \
      bash "$JIG_HOME/profiles/shell/verify.sh"
    case "$RC" in 0|2) ;; *) fail "$scenario: real shell profile exited $RC: $OUT" ;; esac
    run_output="$OUT"

    plan_checks=$(printf '%s\n' "$plan" | awk -F ': ' '$1 == "PLAN shell" { print $2 }')
    run_checks=$(printf '%s\n' "$run_output" | awk -F ': ' '$1 == "shell" { print $2 }')
    assert_eq "$(printf 'lint (shellcheck)\ntests (tests/run.sh)')" "$plan_checks"
    assert_eq "$plan_checks" "$run_checks"

    while IFS= read -r check; do
      [ -n "$check" ] || continue
      state=$(printf '%s\n' "$plan" | awk -F ': ' -v name="$check" \
        '$1 == "PLAN shell" && $2 == name { split($3, words, " "); print words[1] }')
      actual=$(printf '%s\n' "$run_output" | awk -F ': ' -v name="$check" \
        '$1 == "shell" && $2 == name { split($3, words, " "); print words[1] }')
      case "$state:$actual" in
        skip:skip|full:pass|filtered:pass) ;;
        *) fail "$scenario: plan says $check $state, run says $actual" ;;
      esac
    done <<EOF
$plan_checks
EOF
  done
}

test_verify_explain_go_and_jest_name_possible_full_run() {
  fixture_repo
  mkdir -p fake-bin pkg node_modules/.bin
  for tool in go npm; do
    printf '#!/bin/sh\nprintf called >> "%s"\nexit 98\n' "$PWD/tool-called" > "fake-bin/$tool"
    chmod +x "fake-bin/$tool"
  done
  cp fake-bin/go node_modules/.bin/jest
  printf 'module example.com/sample\n' > go.mod
  printf 'package pkg\n' > pkg/sample.go
  printf 'pkg/sample.go\n' > changed
  profile_checks_env "$JIG_HOME/profiles/go"
  run env PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/go/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN go: static (go vet): filtered"
  assert_contains "$OUT" "PLAN go: tests (go test): conditional"
  assert_contains "$OUT" "full set possible"
  assert_no_file tool-called

  printf '{"scripts":{"test":"jest"},"devDependencies":{"jest":"*"}}\n' > package.json
  printf 'export const answer = 42;\n' > source.js
  printf 'source.js\n' > changed
  profile_checks_env "$JIG_HOME/profiles/node"
  run env PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/node/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN node: tests (npm test): conditional"
  assert_contains "$OUT" "full set possible"
  assert_no_file tool-called
}

test_verify_explain_go_and_jest_under_ci_do_not_name_a_possible_full_set() {
  fixture_repo
  mkdir -p fake-bin pkg node_modules/.bin
  for tool in go npm; do
    printf '#!/bin/sh\nprintf called >> "%s"\nexit 98\n' "$PWD/tool-called" > "fake-bin/$tool"
    chmod +x "fake-bin/$tool"
  done
  cp fake-bin/go node_modules/.bin/jest
  printf 'module example.com/sample\n' > go.mod
  printf 'package pkg\n' > pkg/sample.go
  printf 'pkg/sample.go\n' > changed
  profile_checks_env "$JIG_HOME/profiles/go"
  run env JIG_VERIFY_FULL_RUN=ci PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/go/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN go: static (go vet): filtered"
  assert_contains "$OUT" "PLAN go: tests (go test): conditional"
  assert_not_contains "$OUT" "full set possible"
  assert_no_file tool-called

  printf '{"scripts":{"test":"jest"},"devDependencies":{"jest":"*"}}\n' > package.json
  printf 'export const answer = 42;\n' > source.js
  printf 'source.js\n' > changed
  profile_checks_env "$JIG_HOME/profiles/node"
  run env JIG_VERIFY_FULL_RUN=ci PATH="$PWD/fake-bin:$PATH" JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/node/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN node: tests (npm test): conditional"
  assert_not_contains "$OUT" "full set possible"
  assert_no_file tool-called
}

test_verify_explain_empty_changed_scope_names_each_skipped_check() {
  fixture_repo
  : > changed
  profile_checks_env "$JIG_HOME/profiles/shell"
  run env JIG_VERIFY_EXPLAIN=1 JIG_VERIFY_SCOPE=changed \
    JIG_VERIFY_FILES="$PWD/changed" bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "PLAN shell: lint (shellcheck): skip (scope: changed, no changed files)"
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): skip (scope: changed, no changed files)"
}

# --- reproducibility: the verdict names the linter that produced it ----------

# Put a fake `shellcheck` on PATH, the way hk_stub_gh does for the forge tier.
# Two reasons over asserting against the real binary: the tests then run on a
# machine that has no shellcheck at all — an early `return 0` would be logged
# `ok` by this harness, which has no skip, making the test a silent pass — and
# the asserted version is fixed instead of whatever the runner happens to ship.
#
# Usage: sc_stub <version> <lint-exit-code>
sc_stub() {
  mkdir -p stub-bin
  cat > stub-bin/shellcheck <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then
  printf 'ShellCheck - shell script analysis tool\n'
  printf 'version: $1\n'
  printf 'license: GNU General Public License, version 3\n'
  exit 0
fi
exit $2
STUB
  chmod +x stub-bin/shellcheck
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# Like sc_stub, but also records every path it is invoked with (skipping
# flags) to sc-linted.log, one per line, so a test can assert on exactly
# which files reached the linter rather than only on the overall verdict.
# Always reports version 1.0.0-shaped output and passes.
#
# Usage: sc_stub_logging <version>
sc_stub_logging() {
  mkdir -p stub-bin
  cat > stub-bin/shellcheck <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then
  printf 'ShellCheck - shell script analysis tool\n'
  printf 'version: $1\n'
  printf 'license: GNU General Public License, version 3\n'
  exit 0
fi
for a in "\$@"; do
  case "\$a" in
    -*) continue ;;
  esac
  printf '%s\n' "\$a" >> "$PWD/sc-linted.log"
done
exit 0
STUB
  chmod +x stub-bin/shellcheck
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# --- CI-backed projects: verify.full_run (ADR-0041) -------------------------
# `verify.full_run: ci` in .ai/config.yaml is the project's claim that CI runs
# the full set; a flag-less `jig verify` then narrows to what changed since
# the merge base with the current task's base, or git.base_branch without one,
# unless CI is set or --full is given.

# A task cut from an epic is measured from the epic (ADR-0039), not from
# git.base_branch: otherwise every task re-runs the whole epic's diff.
# _verify_epic_fixture <task-id>... — main, epic/x with a sibling's file, and
# task/kt cut from the epic with its own; each <task-id> is a live task on
# task/kt whose recorded base is epic/x.
_verify_epic_fixture() {
  local id
  fixture_jig_repo
  _fixture_probe_profile probe "scope: [changed]"
  cat >> .ai/config.yaml <<'EOF'
verify.full_run: ci
EOF
  git add -A
  git commit -q -m "add probe profile"
  git checkout -q -b epic/x
  echo sibling > sibling.txt
  git add sibling.txt
  git commit -q -m "a sibling task merged into the epic"
  git checkout -q -b task/kt
  echo own > own.txt
  git add own.txt
  git commit -q -m "the task's own work"
  for id in "$@"; do
    jig task new "$id" >/dev/null
    printf 'branch: task/kt\nbase_branch: epic/x\n' >> ".ai/workspace/tasks/$id/state"
  done
}

# --- project map: JIG_VERIFY_MAPPED protocol (ADR-0041) --------------------
# `.ai/verify/<profile>.map` is parsed once by `jig verify` itself and handed
# to a profile declaring `scope: [changed, map]` as JIG_VERIFY_MAPPED; a
# profile that only declares `scope: [changed]` must never see it, even when
# a map file happens to exist on disk.

# --- map protocol mechanics (_verify_map_check / _verify_map_apply) --------
# Exercised directly against the framework's own functions, without an
# installed project or a call to `jig verify`, so the map's own precedence
# and glob rules are pinned down in isolation (ADR-0041; schemas/verify-map.md).

# --- own map: this repository's .ai/verify/shell.map (ADR-0041) ------------

test_verify_own_shell_map_is_valid() {
  assert_exit 0 _map_check "$JIG_HOME/.ai/verify/shell.map"
}

test_verify_own_shell_map_decides_known_paths() {
  local out
  out=$(_map_apply "$JIG_HOME/.ai/verify/shell.map" \
    "scripts/jig-session-hook" \
    "adapters/claude/adapter.sh" \
    "profiles/shell/verify.sh" \
    "scripts/jig" \
    "templates/gitignore" \
    "skills/jig-review/SKILL.md" \
    "tests/routing/jig-review.cases" \
    "templates/AGENTS.md" \
    "AGENTS.md" \
    "docs/install.mdx" \
    "docs/manual-control.mdx" \
    "skills/jig-task/references/priority.md" \
    "docs/concepts.mdx" \
    ".ai/manifest" \
    "scripts/lib/land.sh")
  assert_contains "$out" "$(printf 'scripts/jig-session-hook\thousekeeping::')"
  assert_contains "$out" "$(printf 'adapters/claude/adapter.sh\tadapters::')"
  assert_contains "$out" "$(printf 'profiles/shell/verify.sh\tprofiles:: verify-bash::')"
  assert_contains "$out" "$(printf 'scripts/jig\tdispatcher::')"
  assert_contains "$out" "$(printf 'templates/gitignore\tinit:: upgrade::')"
  assert_contains "$out" "$(printf 'skills/jig-review/SKILL.md\trouting::')"
  assert_contains "$out" "$(printf 'tests/routing/jig-review.cases\trouting::')"
  # One template is read by a suite the general templates/** line does not
  # name, and the specific line above it must win.
  assert_contains "$out" "$(printf 'templates/AGENTS.md\tinit:: upgrade:: adapters::')"
  # Prose, and the one page that is not prose. Both halves are asserted
  # together on purpose (conventions/detectors.md): a map that reports nothing
  # passes this test as easily as a correct one, so the line it must report
  # sits beside the lines it must stay silent about.
  assert_contains "$out" "$(printf 'docs/install.mdx\tadapters::test_docs_agents_section_matches_the_template')"
  assert_contains "$out" "$(printf 'docs/manual-control.mdx\tadapters::test_docs_priority_scale_matches_the_skill')"
  assert_contains "$out" "$(printf 'skills/jig-task/references/priority.md\tadapters::test_docs_priority_scale_matches_the_skill')"
  assert_contains "$out" "$(printf 'docs/concepts.mdx\t-')"
  assert_contains "$out" "$(printf 'AGENTS.md\t-')"
  assert_contains "$out" "$(printf '.ai/manifest\t-')"
  assert_contains "$out" "$(printf 'scripts/lib/land.sh\t?')"
}

# --- shell profile: map-driven and unmatched-filter narrowing --------------

# A tiny project with its own executable tests/run.sh stub, so a test can
# assert exactly which filter(s) the shell profile narrowed to without
# invoking this repository's own (heavy) test runner recursively. Logs each
# invocation's arguments to run-log, one call per line; "(full)" for a call
# with none.
_fixture_shell_scope_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles shell >/dev/null
  mkdir -p tests
  cat > tests/run.sh <<'EOF'
#!/usr/bin/env bash
if [ $# -eq 0 ]; then
  echo "(full)" >> run-log
else
  printf '%s\n' "$@" >> run-log
fi
exit 0
EOF
  chmod +x tests/run.sh
}

# --- shell profile: a change to a shared library narrows by function -------
#
# A script with no test file of its own used to be ALL. Now the functions the
# diff edited are looked up in the other scripts, transitively, and the tests
# of the scripts that mention them run. Anything the diff cannot name — a new
# or removed function, a global — stays ALL.

_fixture_shell_lib_project() {
  _fixture_shell_scope_project
  mkdir -p scripts/lib
  cat > scripts/lib/shared.sh <<'EOS'
# shared helpers
SHARED_GLOBAL=1

fa() {
  printf 'a\n'
}

fb() {
  printf 'b\n'
}

# one-line function
fc() { printf 'c\n'; }
EOS
  printf '#!/usr/bin/env bash\nuse_a() {\n  fa\n}\n' > scripts/lib/one.sh
  printf '#!/usr/bin/env bash\nuse_b() {\n  fb\n}\n' > scripts/lib/two.sh
  printf '#!/usr/bin/env bash\nuse_one() {\n  use_a\n}\n' > scripts/lib/three.sh
  printf 'test_x() { :; }\n' > tests/one.t.sh
  printf 'test_x() { :; }\n' > tests/two.t.sh
  printf 'test_x() { :; }\n' > tests/three.t.sh
  sc_stub 1.0.0 0
  git add -A
  git commit -q -m "baseline"
}

# _edit_fn <name> — add a line to the body of a function in the shared library.
_edit_fn() {
  awk -v fn="$1" '{ print } index($0, fn "() {") == 1 { print "  : edited" }' \
    scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
}

# Run the narrowed shell profile (explain) the way `jig verify --changed` does.
_shell_lib_plan() {
  run jig verify --explain --changed --profile shell
  assert_eq 0 "$RC"
}

test_verify_shell_library_function_edit_narrows_to_its_callers_tests() {
  _fixture_shell_lib_project
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): filtered (test filters: two::)"

  git checkout -q scripts/lib/shared.sh
  _edit_fn fa
  _shell_lib_plan
  # fa is called by use_a (one.sh), which three.sh calls: both tests, not two.
  assert_contains "$OUT" "test filters: one::,three::"
  assert_not_contains "$OUT" "two::"
}

test_verify_shell_library_function_without_callers_stays_full() {
  _fixture_shell_lib_project
  sed 's/^fc() { printf/fc() { : edited; printf/' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  git diff --quiet scripts/lib/shared.sh && fail "the edit did not land"
  _shell_lib_plan
  # fc has no caller anywhere: nobody can say what reaches it, so the full set.
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
}

# A one-line function must not lend its name to the function after it when the
# callers are scanned: use_a follows nop in one.sh, and three.sh calls use_a.
test_verify_shell_library_one_line_function_does_not_hide_the_next_one() {
  _fixture_shell_lib_project
  printf '#!/usr/bin/env bash\nnop() { :; }\nuse_a() {\n  fa\n}\n' > scripts/lib/one.sh
  git add -A
  git commit -q -m "one-line function before the caller"
  _edit_fn fa
  _shell_lib_plan
  assert_contains "$OUT" "test filters: one::,three::"
}

test_verify_shell_library_comment_only_change_reaches_no_test() {
  _fixture_shell_lib_project
  sed 's/^# one-line function$/# a one-line function/' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "no changed file maps to this check"
}

test_verify_shell_library_changes_the_diff_cannot_name_stay_full() {
  _fixture_shell_lib_project
  # A global, outside any function.
  sed 's/^SHARED_GLOBAL=1$/SHARED_GLOBAL=2/' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
  git checkout -q scripts/lib/shared.sh

  # A new function: nothing calls it yet, so its callers cannot be listed.
  printf '\nfd() { :; }\n' >> scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
  git checkout -q scripts/lib/shared.sh

  # A removed function.
  sed '/^fb() {$/,/^}$/d' scripts/lib/shared.sh > shared.new
  mv shared.new scripts/lib/shared.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
  git checkout -q scripts/lib/shared.sh

  # A brand new file.
  printf 'fz() { :; }\n' > scripts/lib/fresh.sh
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
}

test_verify_shell_library_caller_without_a_test_keeps_the_full_set() {
  _fixture_shell_lib_project
  printf '#!/usr/bin/env bash\nuse_b2() {\n  fb\n}\n' > scripts/lib/untested.sh
  git add -A
  git commit -q -m "a caller nobody tests"
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"
}

# The project map answers for a caller the change did not touch: a script with
# no .sh name is ALL by the built-in rules and would otherwise widen the run.
test_verify_shell_library_caller_is_mapped_by_the_project_map() {
  _fixture_shell_lib_project
  printf '#!/usr/bin/env bash\nfb\n' > scripts/entry
  chmod +x scripts/entry
  git add -A
  git commit -q -m "entry script"
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "PLAN shell: tests (tests/run.sh): full"

  git checkout -q scripts/lib/shared.sh
  mkdir -p .ai/verify
  printf 'scripts/entry two::\n' > .ai/verify/shell.map
  git add -A
  git commit -q -m "map"
  _edit_fn fb
  _shell_lib_plan
  assert_contains "$OUT" "test filters: two::)"
}

# --- shell profile: ALL beside filters under verify.full_run: ci -----------

# --- shell profile: .shellcheckrc widens the lint to the whole tree --------

# --- a run that dies is not a pass (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass) ---
# A profile that started and did not finish is a third outcome, `incomplete`,
# never folded into `fail`: exit 3 is the profile itself saying so, and
# 128+N is the profile killed by a signal, which every stack profile reports
# through jp_run/jp_incomplete (scripts/lib/profile.sh) without being taught
# to.

# --- one run per clone (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass) ---
# `jig verify` takes a run record shared by every worktree of the clone
# (`.ai/runtime/verify/busy/run`) and waits while another run holds it. CI is
# unset and JIG_VERIFY_BUSY_HELD is unset for every test (tests/run.sh), so
# the mechanism runs for real here unless a test sets verify.busy_ttl: 0.

# verify.busy_ttl: 0 is the escape hatch: a live record is ignored outright,
# nothing waits and nothing is written.
# verify_uutils_mkdir — put first on PATH a `mkdir` that answers as uutils' does at its
# worst: success though the directory is already there (Ubuntu 25.10 and
# later; adr-20261023-a-claim-is-an-exclusive-create).
verify_uutils_mkdir() {
  local real
  real=$(command -v mkdir)
  mkdir -p uubin
  printf '#!/bin/sh\nexec "%s" -p "$@"\n' "$real" > uubin/mkdir
  chmod +x uubin/mkdir
  PATH="$PWD/uubin:$PATH"
}

# `run` is the claim of the record, not `busy/`: where `mkdir` succeeds for a
# second maker, the second claim still fails and the first record stands.
test_verify_busy_claim_excludes_a_second_where_mkdir_excludes_nobody() {
  verify_uutils_mkdir
  mkdir -p rt
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/verify.sh"
    JIG_PROJECT=first; _verify_busy_claim "$PWD/rt" || exit 3
    JIG_PROJECT=second; _verify_busy_claim "$PWD/rt" && exit 4
    exit 0'
  assert_eq 0 "$RC" "the second claim was granted (rc $RC): $OUT"
  assert_file_contains rt/busy/run "checkout: first"
}

# Registering a key in JIG_CFG_LOCAL_KEYS is not one edit but three (see
# tests/checkout.t.sh's own checkout.busy_ttl test): the list, the value
# check in jig_config_value_problem, and schemas/config.md.
test_verify_busy_ttl_config_set_accepts_duration_and_rejects_garbage() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null

  run jig config set verify.busy_ttl 5m --local
  assert_eq 0 "$RC"

  run jig config show --local
  assert_eq 0 "$RC"
  assert_contains "$OUT" "verify.busy_ttl: 5m"
  assert_not_contains "$OUT" "ignored: verify.busy_ttl"

  run jig config set verify.busy_ttl nonsense --local
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not a duration"
}

# --- the jp_* interface exception (adr-20260918 amendment 2026-09-25) --------
#
# The amendment claims two things about changing jp_run's verdict for a killed
# check. Both are claims about profiles nobody here wrote, so both are run, not
# argued.

# --- a run that checked nothing is not a pass (M7) ---------------------------
#
# `cmd_verify` used to end in `[ "$failn" -eq 0 ]`, so a set of pure skips
# answered 0 — success on a project not one line of which had been examined,
# and `jig task ship` and the autopilot read that code. The rule is the
# domain's own ("a skip is not a pass"); these tests hold the exit code to it,
# and hold the new rule to its bounds so it cannot swallow a real answer.

# The scenario the external review exhibited: the shell profile active, with
# no linter on PATH and no tests/run.sh, plus generic. Every check skips, and
# before this rule the run answered 0.
test_verify_shell_without_tools_and_generic_together_check_nothing() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic,shell >/dev/null
  assert_no_file tests/run.sh

  run_no_tools jig verify --profile generic,shell
  assert_eq 3 "$RC"
  assert_contains "$OUT" "RESULT generic: skip"
  assert_contains "$OUT" "RESULT shell: skip"
  assert_contains "$OUT" "verify: nothing was checked, so this is not a pass"
}

# --- the cut inside "nothing was checked" ------------------------------------
#
# Two states used to be one. They differ by **whether there was anything to
# check**, and each of the two tests below reddens on exactly the mistake the
# other one guards against: run them against a `cmd_verify` that treats both
# alike and one of them fails whichever way it was collapsed.

# --- shell profile: shellcheck under verify.full_run: ci ---------------------

# --- a profile covers a check of another (covers / checks) --------------------
# A profile declares `covers: [<profile>:<check>]`; the covered profile names
# the check (`checks: [<check>]`) and is handed `JIG_VERIFY_COVERED` only when
# the cover holds in this run (adr-20261107-a-profile-covers-a-check-of-another).

# _fixture_cover_profile <name> [<line>...] — a project profile whose
# verify.sh prints the JIG_VERIFY_COVERED it observes and passes; each <line>
# is added to its profile.yaml.
_fixture_cover_profile() {
  local name="$1" line
  shift
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\n' "$name"
    printf 'description: fixture profile reporting its covered checks.\n'
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOS
#!/usr/bin/env bash
echo "$name: covered=\${JIG_VERIFY_COVERED-<unset>}"
echo "$name: own: pass"
exit 0
EOS
}

# _node_cover_project — a node project with a `test` script and an npm on
# PATH that logs what it is asked to run, plus a project profile `upper`
# declaring it runs node's tests itself.
_node_cover_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles node >/dev/null
  printf '{"scripts": {"test": "x"}}\n' > package.json
  mkdir -p stub-bin
  cat > stub-bin/npm <<STUB
#!/usr/bin/env bash
if [ "\$1" = "--version" ]; then echo 10.0.0; exit 0; fi
printf '%s\n' "\$*" >> "$PWD/npm.log"
exit 0
STUB
  chmod +x stub-bin/npm
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  _fixture_cover_profile upper "covers: [node:tests]" "scope: [explain]"
  printf 'profiles: [node, upper]\nadapters: [claude, codex]\n' > .ai/config.yaml
}

# --- a profile declares its checks in a table (checks.<role>.<field>) ------------
# `jig verify` lints the table, hands it down as JIG_VERIFY_CHECKS to a profile
# that has one, and unsets the variable for every other profile
# (adr-20261117-a-profile-declares-its-checks-in-a-table).

# _fixture_table_profile <name> [<line>...] — a project profile whose
# verify.sh asks the library for its `tests` check and runs `echo` with the
# command line the table gave it; each <line> is added to its profile.yaml.
_fixture_table_profile() {
  local name="$1" line
  shift
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\n' "$name"
    printf 'description: fixture profile reading its check table.\n'
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<'EOS'
#!/usr/bin/env bash
. "$(dirname "$0")/../../scripts/lib/profile.sh"
jp_begin tbl
if [ -n "${JIG_VERIFY_CHECKS:-}" ]; then echo "checks-file=set"; else echo "checks-file=<unset>"; fi
jp_check_cmd tests "echoer" full echo base || jp_end
jp_run echoer "" "${JP_CMD[@]}"
jp_end
EOS
}

_table_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  _fixture_table_profile tbl "scope: [explain]" "checks: [tests]" \
    "checks.tests.command: echo" "checks.tests.full: --full  # all of it"
  printf 'profiles: [generic, tbl]\nadapters: [claude, codex]\n' > .ai/config.yaml
}

# --- profile stacks (extends) ---------------------------------------------------

# _fixture_stack_base <name> — a project profile that runs, answers a preview
# and leaves <name>.ran behind.
_fixture_stack_base() {
  local name="$1"
  mkdir -p ".ai/profiles/$name"
  printf 'name: %s\nscope: [explain]\n' "$name" > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOS
#!/usr/bin/env bash
if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
  echo "PLAN $name: tests: full (fixture)"
  exit 0
fi
touch "$name.ran"
echo "$name: own: pass"
exit 0
EOS
}

# _fixture_stack_layer <name> <base> [<extra profile.yaml line>...] — a pure
# layer: a profile.yaml and nothing else.
_fixture_stack_layer() {
  local name="$1" base="$2" line
  shift 2
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\nextends: %s\n' "$name" "$base"
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
}

# --- a layer overrides a check of its base (adr-20261118-a-layer-overrides-its-bases-checks-by-role) --

# _fixture_override_base <name> [<extra profile.yaml line>...] — a profile with a
# check table of two roles that asks the library for each check's command line
# and reports it, as `<name>: <role>: pass (cmd <words>)` (a `PLAN … full (cmd
# <words>)` under --explain). BASE_MODE=narrowed asks `tests` for its narrowed
# line, with the selection `s1 s2`.
_fixture_override_base() {
  local name="$1" line
  shift
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\nscope: [explain]\nchecks: [tests, lint]\n' "$name"
    printf 'checks.tests.command: run-tests\nchecks.tests.full: --all\n'
    printf 'checks.tests.narrowed: --some {selection}\n'
    printf 'checks.lint.command: lint\n'
    for line in "$@"; do printf '%s\n' "$line"; done
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOS
#!/usr/bin/env bash
. "\$(dirname "\$0")/../../scripts/lib/profile.sh"
jp_begin $name
for role in tests lint; do
  jp_covered "\$role" "\$role" && continue
  mode=full
  [ "\$role" = tests ] && mode=\${BASE_MODE:-full}
  jp_check_cmd "\$role" "\$role" "\$mode" -- s1 s2 || continue
  if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
    jp_plan "\$role" full "cmd \${JP_CMD[*]}"
  else
    jp_pass "\$role" "cmd \${JP_CMD[*]}"
  fi
done
[ -z "\${JIG_VERIFY_EXPLAIN:-}" ] || exit 0
jp_end
EOS
}

# _override_project <layer-line>... — a base and a pure layer `top` over it, the
# layer's profile.yaml lines given. The tests that passed lines are replayed now
# (tests/parity-verify-ts.t.sh); the one left here passes none.
# shellcheck disable=SC2120
_override_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  _fixture_override_base base
  _fixture_stack_layer top base "$@"
}

# --- a run whose checks were all dropped ------------------------------------------

# _layer_refused <reason> <layer-line>... — `top` over `base` with those lines
# fails the whole run, in a run and in a preview, and nothing ran.
_layer_refused() {
  local want="$1"
  shift
  rm -rf .ai/profiles/top
  _fixture_stack_layer top base "$@"
  rm -f base.ran
  run jig verify --profile top
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "FAIL top: profile.yaml:"
  assert_contains "$OUT" "$want"
  assert_not_contains "$OUT" "RESULT"
  assert_no_file base.ran
  run jig verify --explain --profile top
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "PLAN top: error (profile.yaml:"
  assert_contains "$OUT" "$want"
  assert_not_contains "$OUT" "PLAN base"
}

test_verify_refuses_a_layer_whose_override_cannot_work() {
  _override_project
  _layer_refused "role 'nope' is in no checks: of top's chain (base)" 'checks.nope.full: --x'
  _layer_refused "drop must be exactly true" 'checks.tests.drop: false'
  _layer_refused "checks.tests.drop cannot be combined with another field of tests" \
    'checks.tests.drop: true' 'checks.tests.full: --x'
  _layer_refused "command cannot be []" 'checks.tests.command: []'
  # a pure layer lists no checks of its own, even an empty-looking one
  _layer_refused "a layer with no verify.sh runs no check of its own, so checks: must be empty" \
    'checks: [tests]'
}

# --- covers and overrides ---------------------------------------------------------

# _cover_override_project — `up` covers `low:tests`; `warehouse` is a pure layer
# over `up`. Both bases have a table and stand their checks down through the
# library.
_cover_override_project() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  _fixture_override_base up 'covers: [low:tests]'
  _fixture_override_base low
  _fixture_stack_layer warehouse up
  printf 'profiles: [generic, warehouse, low]\nadapters: [claude, codex]\n' > .ai/config.yaml
}

# --- the shell profile's check table (adr-20261117-a-profile-declares-its-checks-in-a-table) --

# _sh_table_fixture — a repository with one script, plus stubs of tests/run.sh
# and of the linter that log their arguments, one line per call.
_sh_table_fixture() {
  fixture_repo
  mkdir -p scripts tests stub-bin
  printf '#!/usr/bin/env bash\necho x\n' > scripts/a.sh
  chmod +x scripts/a.sh
  printf '#!/bin/sh\necho "$*" >> "%s/runsh.log"\nexit 0\n' "$PWD" > tests/run.sh
  chmod +x tests/run.sh
  printf 'test_one() { :; }\n' > tests/a.t.sh
  # shellcheck disable=SC2016 # the stub's own $1 and $*, expanded when it runs
  printf '#!/bin/sh\n[ "$1" = --version ] && { echo "version: 0.9.0"; exit 0; }\necho "$*" >> "%s/sc.log"\nexit 0\n' "$PWD" > stub-bin/shellcheck
  chmod +x stub-bin/shellcheck
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  profile_checks_env "$JIG_HOME/profiles/shell"
}

# Every command line the shell profile runs, in a full and a narrowed run,
# is the one it ran before the table.
test_verify_shell_check_table_keeps_every_command_line() {
  _sh_table_fixture
  run bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$(cat sc.log)" "-s bash -e SC1091 scripts/a.sh"
  assert_eq "" "$(cat runsh.log)"
  assert_contains "$OUT" "shell: lint (shellcheck): pass"
  assert_contains "$OUT" "shell: tests (tests/run.sh): pass"

  rm -f sc.log runsh.log
  printf 'tests/a.t.sh\n' > changed
  run env JIG_VERIFY_SCOPE=changed JIG_VERIFY_FILES="$PWD/changed" \
    bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 0 "$RC" "$OUT"
  assert_eq "a::" "$(cat runsh.log)"
}

# A profile.yaml from before the table beside this verify.sh fails both
# checks, and runs neither tool.
test_verify_shell_check_table_missing_fails_loudly() {
  _sh_table_fixture
  unset JIG_VERIFY_CHECKS
  run bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "shell: lint (shellcheck): fail (profile.yaml names no check 'lint'; carry your edits onto the stock profile's new profile.yaml)"
  assert_contains "$OUT" "shell: tests (tests/run.sh): fail (profile.yaml names no check 'tests'; carry your edits onto the stock profile's new profile.yaml)"
  assert_no_file sc.log
  assert_no_file runsh.log
}

# Every role the shell profile lists can be taken over by another profile.
test_verify_shell_every_role_can_be_covered() {
  _sh_table_fixture
  JIG_VERIFY_COVERED="lint=other tests=other"
  export JIG_VERIFY_COVERED
  run bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 2 "$RC" "$OUT"
  assert_eq "shell: lint (shellcheck): skip (scope: covered by other, shell:lint)
shell: tests (tests/run.sh): skip (scope: covered by other, shell:tests)" "$OUT"
  assert_no_file sc.log
  assert_no_file runsh.log

  JIG_VERIFY_EXPLAIN=1 run bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 0 "$RC" "$OUT"
  assert_eq "PLAN shell: lint (shellcheck): skip (scope: covered by other, shell:lint)
PLAN shell: tests (tests/run.sh): skip (scope: covered by other, shell:tests)" "$OUT"

  JIG_VERIFY_COVERED="lint=other"
  run bash "$JIG_HOME/profiles/shell/verify.sh"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "shell: tests (tests/run.sh): pass"
  assert_no_file sc.log
  unset JIG_VERIFY_COVERED
}

# --- jig verify --files <list>|- ---------------------------------------------
# The named files replace the computed changed list, and a full set is never
# started: profiles are told `ci` whatever verify.full_run says.

# _fixture_files_profile <name> <scope-line> — a profile that reports the list,
# JIG_VERIFY_FULL_RUN and JIG_VERIFY_BASE it received, and says its full set was
# left to CI the way jp_full_left_to_ci does.
_fixture_files_profile() {
  local name="$1" scope_line="$2"
  mkdir -p ".ai/profiles/$name"
  {
    printf 'name: %s\n' "$name"
    printf 'description: fixture profile reporting what --files hands it.\n'
    printf 'detect: always\n'
    [ -z "$scope_line" ] || printf '%s\n' "$scope_line"
  } > ".ai/profiles/$name/profile.yaml"
  cat > ".ai/profiles/$name/verify.sh" <<EOT
#!/usr/bin/env bash
if [ -n "\${JIG_VERIFY_EXPLAIN:-}" ]; then
  echo "PLAN $name: tests: filtered (named files)"
  exit 0
fi
touch "$name.ran"
echo "$name: full-run=\${JIG_VERIFY_FULL_RUN:-<unset>} base=[\${JIG_VERIFY_BASE:-}]"
if [ -n "\${JIG_VERIFY_FILES:-}" ]; then
  sed 's/^/$name: file /' "\$JIG_VERIFY_FILES"
fi
echo "$name: tests: pass (scope: 1 filters, full set left to CI)"
exit 0
EOT
  chmod +x ".ai/profiles/$name/verify.sh"
}

_fixture_files_repo() {
  fixture_jig_repo
  _fixture_files_profile probe "scope: [changed, explain]"
  git add -A
  git commit -q -m "add probe profile"
}

# --- one run per shared container (the environment record) -------------------
# Clones whose checks run through one `docker exec … <container>` prefix share
# that container, so they also wait for each other. The record lives in the
# machine's cache directory (XDG_CACHE_HOME here), not in any clone.

# _verify_env_fixture <container> — a project whose checks run in <container>
# through a `docker` stub on PATH, with the cache directory under this test's
# directory and a passing probe profile.
_verify_env_fixture() {
  local container="$1"
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  jig config set verify.busy_ttl 5m --local >/dev/null
  jig config set run.exec "docker exec -i -w /srv/app $container" --local >/dev/null
  mkdir -p stub-bin
  cat > stub-bin/docker <<'STUB'
#!/usr/bin/env bash
shift
while [ $# -gt 0 ]; do
  case "$1" in
    -u|-w) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
exec "$@"
STUB
  chmod +x stub-bin/docker
  PATH="$PWD/stub-bin:$PATH"
  XDG_CACHE_HOME="$PWD/cache"
  export XDG_CACHE_HOME
  _fixture_probe_profile probe "scope: [environment]"
}

# --- processes a run leaves in the container (adr-20261125-verify-ends-the-processes-it-started) ---
# Stopping `jig verify` does not stop what `docker exec` started in the
# container. Every command a profile runs under a prefix carries
# JIG_VERIFY_RUN=<token>; an interrupted run ends its own token's processes, a
# later run ends those of a token whose host pid is gone. The `docker` stub
# runs the command on this machine, so the "container" is this machine's
# /proc: the tests that read it skip where there is none (macOS).

_verify_orphans_need_proc() {
  case "$(uname -s)" in
    MINGW* | CYGWIN* | MSYS*) skip "Windows shells have no /proc environ of processes started through a stub" ;;
  esac
  [ -r "/proc/$$/environ" ] || skip "no readable /proc here (macOS): the processes of a container cannot be walked"
}

# _verify_orphans_gone <pid> — true when the process is gone or only a zombie.
_verify_orphans_gone() {
  [ -d "/proc/$1" ] || return 0
  grep '^State:[[:space:]]*Z' "/proc/$1/status" >/dev/null 2>&1
}

# _verify_orphans_wait_gone <pid> — wait up to 20 s for it to be gone.
_verify_orphans_wait_gone() {
  local until=$((SECONDS + 20))
  while [ "$SECONDS" -lt "$until" ]; do
    ! _verify_orphans_gone "$1" || return 0
    sleep 0.2
  done
  return 1
}

# _verify_orphans_detaching_stub — a `docker` whose client dies without taking
# the command with it, as `docker exec` without a TTY behaves: a command that
# carries the token (jp_exec's `env JIG_VERIFY_RUN=…`) runs in its own session,
# its pid in container.pid, and the stub waits for it like the client does.
_verify_orphans_detaching_stub() {
  command -v setsid >/dev/null 2>&1 || skip "no setsid here"
  cat > stub-bin/docker <<STUB
#!/usr/bin/env bash
shift
while [ \$# -gt 0 ]; do
  case "\$1" in
    -u|-w) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
if [ "\$1" = env ]; then
  ( setsid "\$@" </dev/null >/dev/null 2>&1 & echo \$! > "$PWD/container.pid" )
  until [ -s "$PWD/container.pid" ]; do sleep 0.1; done
  pid=\$(cat "$PWD/container.pid")
  while kill -0 "\$pid" 2>/dev/null; do sleep 0.2; done
  exit 0
fi
exec "\$@"
STUB
  chmod +x stub-bin/docker
}

test_verify_orphans_jp_exec_adds_the_token_only_under_a_prefix_and_with_a_token() {
  mkdir -p stub-bin
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s/wrap.log"\nshift\nexec "$@"\n' "$PWD" > stub-bin/wrap
  chmod +x stub-bin/wrap
  run bash -c '
    PATH="$(pwd)/stub-bin:$PATH"
    . "$JIG_HOME/scripts/lib/profile.sh"
    JIG_RUN_EXEC="wrap box" JIG_VERIFY_RUN_TOKEN=123-456 jp_exec echo with-token
    JIG_RUN_EXEC="wrap box" JIG_VERIFY_RUN_TOKEN="" jp_exec echo without-token
    unset JIG_RUN_EXEC
    f() { echo "ran on the host: $*"; }
    JIG_VERIFY_RUN_TOKEN=123-456 jp_exec f no-prefix
  '
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "with-token"
  assert_contains "$OUT" "ran on the host: no-prefix"
  assert_eq "box env JIG_VERIFY_RUN=123-456 echo with-token
box echo without-token" "$(cat wrap.log)"
}

test_verify_orphans_the_helper_ends_only_the_exact_token() {
  _verify_orphans_need_proc
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_PROJECT=$PWD
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/runenv.sh"
    RUNENV_EXEC="env"; RUNENV_WHERE="the test"
    h=$JIG_VERIFY_RUN_HOST
    env JIG_VERIFY_RUN=$h-111-222 sleep 120 & a=$!
    env JIG_VERIFY_RUN=$h-111-2222 sleep 120 & b=$!
    env JIG_VERIFY_RUN_TOKEN=$h-111-222 sleep 120 & c=$!
    env X=JIG_VERIFY_RUN=$h-111-222 sleep 120 & d=$!
    sleep 120 & e=$!
    sleep 1
    runenv_list_tokens_v listed
    printf "listed: %s \n" "$(printf "%s" "$listed" | tr "\n" " ")"
    runenv_end_token_v n $h-111-222
    echo "ended=$n"
    wait "$a" 2>/dev/null; kill -0 "$a" 2>/dev/null && echo "a=alive" || echo "a=gone"
    for p in b c d e; do eval "pp=\$$p"; kill -0 "$pp" 2>/dev/null && echo "$p=alive" || echo "$p=gone"; done
    kill "$b" "$c" "$d" "$e" 2>/dev/null; wait 2>/dev/null; true'
  assert_eq 0 "$RC" "$OUT"
  # Each listed token stands between blanks, so 111-222 cannot match inside 111-2222.
  assert_contains "$OUT" " $JIG_VERIFY_RUN_HOST-111-222 "
  assert_contains "$OUT" " $JIG_VERIFY_RUN_HOST-111-2222 "
  assert_contains "$OUT" "ended=1"
  assert_contains "$OUT" "a=gone"
  assert_contains "$OUT" "b=alive"
  assert_contains "$OUT" "c=alive"
  assert_contains "$OUT" "d=alive"
  assert_contains "$OUT" "e=alive"
}

test_verify_orphans_the_helper_kills_what_ignores_term() {
  _verify_orphans_need_proc
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_PROJECT=$PWD
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/runenv.sh"
    RUNENV_EXEC="env"; RUNENV_WHERE="the test"
    h=$JIG_VERIFY_RUN_HOST
    env JIG_VERIFY_RUN=$h-333-444 sh -c "trap \"\" TERM; sleep 120; sleep 120" & a=$!
    sleep 1
    runenv_end_token_v n $h-333-444 1
    echo "ended=$n"
    runenv_list_tokens_v listed
    case "$listed" in *-333-444*) echo still-listed ;; *) echo not-listed ;; esac
    kill -9 "$a" 2>/dev/null; wait 2>/dev/null; true'
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "ended=0"
  assert_contains "$OUT" "not-listed"
}

# --- the record's ttl is its holder's; a run releases only its own ------------

# _verify_ttl_age_stamp <seconds> — a `touch -t` stamp that many seconds ago.
_verify_ttl_age_stamp() {
  date -v-"$1"S +%Y%m%d%H%M.%S 2>/dev/null || date -d "$1 seconds ago" +%Y%m%d%H%M.%S
}

test_verify_busy_claim_records_the_holders_ttl() {
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    JIG_PROJECT=me; _verify_busy_claim "$PWD/rt" 7200 || exit 3'
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains rt/busy/run "ttl: 7200"
}

test_verify_own_release_leaves_a_record_of_another_pid() {
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: /other\npid: 999999\nttl: 60\n' > .ai/runtime/verify/busy/run
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    _verify_busy_release "$PWD/.ai/runtime/verify" own'
  assert_eq 0 "$RC" "$OUT"
  assert_file_exists .ai/runtime/verify/busy/run
  # Taking over a dead or expired record passes no `own`, and still removes it.
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    _verify_busy_release "$PWD/.ai/runtime/verify"'
  assert_eq 0 "$RC" "$OUT"
  assert_no_file .ai/runtime/verify/busy
  # A record of this very process is given back by its own release.
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; JIG_AI_DIR=.ai; JIG_PROJECT=me
    . "$JIG_LIB/common.sh"; . "$JIG_LIB/verify.sh"
    _verify_busy_claim "$PWD/.ai/runtime/verify" 60 || exit 3
    _verify_busy_release "$PWD/.ai/runtime/verify" own'
  assert_eq 0 "$RC" "$OUT"
  assert_no_file .ai/runtime/verify/busy
}


# --- calls a replay cannot hold: a process beside the run ----------------------
# A live holder of the run record the run waits for, a TERM sent during the run, and a reader of the live output that
# answers it: the replay runs the one call alone, so none of them is there (_PVT_UNREPLAYABLE in tests/parity-verify-ts.t.sh).

test_verify_waits_for_a_live_record_then_proceeds_once_it_is_freed() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  # Long on purpose: the expiry must not be what frees the record, or the test
  # would pass for the wrong reason. Only the holder dying may free it.
  jig config set verify.busy_ttl 5m --local >/dev/null
  # generic itself has nothing to check (profiles/generic/verify.sh); what
  # this test needs is a profile that runs and passes, to show the run
  # proceeded normally once the record was freed.
  _fixture_probe_profile probe ""

  sleep 120 &
  local holder_pid=$!
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: /elsewhere\npid: %s\n' "$holder_pid" > .ai/runtime/verify/busy/run

  # The holder is killed only once the run has said, itself, that it is
  # waiting — never after a fixed pause. A pause races the run's own startup:
  # kill too early and the run takes the record over without waiting, which is
  # a green test for the wrong reason and a red one whenever the machine is
  # loaded. The deadline is wall-clock and sized for a loaded machine, and a
  # passing test leaves at the first poll that succeeds
  # (conventions/shell.md, testing).
  "$JIG_BIN" verify --profile probe > verify-out.log 2>&1 &
  local verify_pid=$!
  local start=$SECONDS
  until grep -q "waiting for it" verify-out.log 2>/dev/null; do
    if ! kill -0 "$verify_pid" 2>/dev/null; then
      kill "$holder_pid" 2>/dev/null || true
      # The record's own state names the branch that failed: still
      # `/elsewhere` means the run looked somewhere else, rewritten means it
      # judged the holder dead and took it over.
      fail "verify finished without ever saying it was waiting: $(cat verify-out.log); record now: $(cat .ai/runtime/verify/busy/run 2>&1); holder alive: $(kill -0 "$holder_pid" 2>/dev/null && echo yes || echo no); stat -f: [$(stat -f '%m' .ai/runtime/verify/busy/run 2>&1)]; stat -c: [$(stat -c '%Y' .ai/runtime/verify/busy/run 2>&1)]"
    fi
    if [ $((SECONDS - start)) -ge 60 ]; then
      kill "$holder_pid" 2>/dev/null || true
      kill "$verify_pid" 2>/dev/null || true
      fail "verify never said it was waiting within 60s: $(cat verify-out.log)"
    fi
    sleep 1
  done

  kill "$holder_pid" 2>/dev/null || true
  local rc=0
  wait "$verify_pid" || rc=$?

  assert_eq 0 "$rc"
  assert_file_contains verify-out.log "verify: waited"
  assert_file_contains verify-out.log "RESULT probe: pass"

  wait 2>/dev/null || true
}

test_verify_sees_a_live_record_when_the_first_stat_answers_like_gnu() {
  fixture_repo
  jig init --from "$JIG_HOME" --profiles generic >/dev/null
  jig config set verify.busy_ttl 5m --local >/dev/null
  _fixture_probe_profile probe ""

  mkdir -p stub
  cat > stub/stat <<'STUB'
#!/bin/sh
if [ "$1" = "-f" ]; then
  shift
  for a in "$@"; do
    [ -e "$a" ] && printf '  File: "%s"\n    ID: 0 Namelen: 255\n' "$a"
  done
  exit 1
fi
if [ "$1" = "-c" ]; then
  printf '%s\n' "${JIG_TEST_FAKE_MTIME:-}"
  exit 0
fi
exit 1
STUB
  chmod +x stub/stat

  sleep 120 &
  local holder_pid=$!
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: /elsewhere\npid: %s\n' "$holder_pid" > .ai/runtime/verify/busy/run

  PATH="$PWD/stub:$PATH" JIG_TEST_FAKE_MTIME="$(date +%s)" \
    "$JIG_BIN" verify --profile probe > gnu-out.log 2>&1 &
  local verify_pid=$!
  local start=$SECONDS
  until grep -q "waiting for it" gnu-out.log 2>/dev/null; do
    if ! kill -0 "$verify_pid" 2>/dev/null; then
      kill "$holder_pid" 2>/dev/null || true
      fail "the run never saw the record under a GNU-shaped stat: $(cat gnu-out.log); record now: $(cat .ai/runtime/verify/busy/run 2>&1)"
    fi
    if [ $((SECONDS - start)) -ge 60 ]; then
      kill "$holder_pid" 2>/dev/null || true
      kill "$verify_pid" 2>/dev/null || true
      fail "no waiting line within 60s under a GNU-shaped stat: $(cat gnu-out.log)"
    fi
    sleep 1
  done

  kill "$holder_pid" 2>/dev/null || true
  local rc=0
  wait "$verify_pid" || rc=$?
  assert_eq 0 "$rc"
  assert_file_contains gnu-out.log "verify: waited"
  wait 2>/dev/null || true
}

test_verify_env_waits_for_a_live_record_of_another_clone_then_proceeds() {
  _verify_env_fixture shared-php
  sleep 120 &
  local holder_pid=$!
  mkdir -p cache/jig/verify-env/shared-php/busy
  printf 'checkout: /other-clone\npid: %s\n' "$holder_pid" > cache/jig/verify-env/shared-php/busy/run

  "$JIG_BIN" verify --profile probe > verify-out.log 2>&1 &
  local verify_pid=$!
  local start=$SECONDS
  until grep -q "waiting for it" verify-out.log 2>/dev/null; do
    if ! kill -0 "$verify_pid" 2>/dev/null; then
      kill "$holder_pid" 2>/dev/null || true
      fail "verify finished without ever waiting: $(cat verify-out.log)"
    fi
    if [ $((SECONDS - start)) -ge 60 ]; then
      kill "$holder_pid" "$verify_pid" 2>/dev/null || true
      fail "verify never said it was waiting within 60s: $(cat verify-out.log)"
    fi
    sleep 1
  done
  assert_file_contains verify-out.log "verify: another run holds the environment shared-php (in /other-clone, started"
  assert_file_contains verify-out.log "set verify.busy_ttl: 0 in .ai/config.local.yaml never to wait"
  # The clone's own record was taken first, and is held while waiting.
  assert_file_contains .ai/runtime/verify/busy/run "pid: "

  kill "$holder_pid" 2>/dev/null || true
  local rc=0
  wait "$verify_pid" || rc=$?
  assert_eq 0 "$rc"
  assert_file_contains verify-out.log "for the run in /other-clone (environment shared-php)"
  assert_file_contains verify-out.log "RESULT probe: pass"
  assert_no_file cache/jig/verify-env/shared-php/busy
  assert_no_file .ai/runtime/verify/busy
  wait 2>/dev/null || true
}

test_verify_env_waiter_believes_the_holders_ttl_in_the_record() {
  _verify_env_fixture shared-php
  jig config set verify.busy_ttl 30m --local >/dev/null
  sleep 120 &
  local holder_pid=$!
  mkdir -p cache/jig/verify-env/shared-php/busy
  printf 'checkout: /other-clone\npid: %s\nttl: 7200\n' "$holder_pid" > cache/jig/verify-env/shared-php/busy/run
  touch -t "$(_verify_ttl_age_stamp 1860)" cache/jig/verify-env/shared-php/busy/run

  "$JIG_BIN" verify --profile probe > verify-out.log 2>&1 &
  local verify_pid=$! start=$SECONDS
  until grep -q "waiting for it" verify-out.log 2>/dev/null; do
    if ! kill -0 "$verify_pid" 2>/dev/null; then
      kill "$holder_pid" 2>/dev/null || true
      fail "verify took a record whose holder's ttl had not run out: $(cat verify-out.log)"
    fi
    if [ $((SECONDS - start)) -ge 60 ]; then
      kill "$holder_pid" "$verify_pid" 2>/dev/null || true
      fail "verify never said it was waiting within 60s: $(cat verify-out.log)"
    fi
    sleep 1
  done
  assert_file_contains cache/jig/verify-env/shared-php/busy/run "ttl: 7200"
  kill "$holder_pid" 2>/dev/null || true
  local rc=0
  wait "$verify_pid" || rc=$?
  assert_eq 0 "$rc"
  assert_contains "$(cat verify-out.log)" "RESULT probe: pass"
  wait 2>/dev/null || true
}

test_verify_env_term_during_a_run_releases_both_records() {
  _verify_env_fixture shared-php
  cat > .ai/profiles/probe/verify.sh <<'PROBE'
#!/usr/bin/env bash
: > probe.started
sleep 120
exit 0
PROBE
  "$JIG_BIN" verify --profile probe > verify-out.log 2>&1 &
  local verify_pid=$! until=$((SECONDS + 60))
  until [ -f probe.started ]; do
    if [ "$SECONDS" -ge "$until" ] || ! kill -0 "$verify_pid" 2>/dev/null; then
      kill "$verify_pid" 2>/dev/null || true
      fail "the probe never started: $(cat verify-out.log)"
    fi
    sleep 0.2
  done
  assert_file_exists cache/jig/verify-env/shared-php/busy/run
  kill -TERM "$verify_pid"
  until=$((SECONDS + 60))
  while kill -0 "$verify_pid" 2>/dev/null; do
    [ "$SECONDS" -lt "$until" ] || { kill -KILL "$verify_pid" 2>/dev/null || true; fail "verify did not end after TERM: $(cat verify-out.log)"; }
    sleep 0.2
  done
  wait "$verify_pid" 2>/dev/null || true
  assert_no_file cache/jig/verify-env/shared-php/busy
  assert_no_file .ai/runtime/verify/busy
}

test_verify_narrowed_run_streams_the_profiles_lines_as_they_come() {
  _fixture_files_repo
  # A profile that prints a progress line, then waits for the test to have
  # seen it: under a run that held the output until the profile exited the
  # line never shows in time and the profile gives up.
  cat > .ai/profiles/probe/verify.sh <<'EOT'
#!/usr/bin/env bash
[ -z "${JIG_VERIFY_EXPLAIN:-}" ] || { echo "PLAN probe: tests: filtered (named files)"; exit 0; }
echo "probe: 63 / 287 ( 21%)"
i=0
while [ ! -f go ] && [ "$i" -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
[ -f go ] || { echo "probe: tests: fail (nobody saw the progress line)"; exit 1; }
echo "probe: tests: pass (scope: 1 filters, full set left to CI)"
EOT
  "$JIG_BIN" verify --files a.sh --profile probe > verify-out.log 2>&1 &
  local pid=$! i=0
  until grep -q "63 / 287" verify-out.log 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 200 ] || break
    sleep 0.1
  done
  touch go
  wait "$pid"
  local rc=$?
  OUT=$(cat verify-out.log)
  assert_eq 0 "$rc" "$OUT"
  assert_contains "$OUT" "probe: tests: pass"
  # The summary still reads the kept output: the full set left to --files.
  assert_contains "$OUT" "verify: 1 check(s) left their full set to the task's jig verify (--files)"
}

