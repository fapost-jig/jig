# Tests for `jig init` (domains/install, ADR-0003) that stay in bash: the ones a replay cannot hold to the TypeScript
# port (tests/parity-init-ts.t.sh, _PIT_UNREPLAYABLE says why). Every other test of `jig init` left this file with the
# port: tests/parity-init-ts.t.sh replays them from the baseline v0.51.2, and next/ts/test/init-*.test.ts tests the port.
# shellcheck shell=bash

test_init_link_mode_refuses_before_writing_when_symlinks_copy() {
  # Where `ln -s` copies instead of linking (Git Bash by default), link mode
  # failed in step 7, after config and knowledge had already been written.
  fixture_repo
  local before lndir
  before=$(git status --porcelain)
  lndir=$(stub_ln_copy_dir)
  export PATH="$lndir:$PATH"

  run jig init --from "$JIG_HOME" --link
  assert_eq 1 "$RC"
  assert_contains "$OUT" "--link needs symbolic links"
  assert_no_file .ai/config.yaml
  assert_eq "$before" "$(git status --porcelain)" "a refused init must write nothing"
}

test_init_via_installed_copy_without_from_dies() {
  fixture_jig_repo
  run jig_installed init
  assert_eq 1 "$RC"
  assert_contains "$OUT" "cannot determine the framework source root"
}

test_init_self_install_writes_dot_source() {
  skip_unless_symlinks
  fixture_repo
  # Make the fixture repository itself a framework source root, and run its
  # own dispatcher with no --from so it self-detects (dogfooding/--link).
  cp -R "$JIG_HOME/scripts" "$JIG_HOME/skills" "$JIG_HOME/templates" \
        "$JIG_HOME/profiles" "$JIG_HOME/adapters" .

  run ./scripts/jig init --link
  assert_eq 0 "$RC"

  local source_line
  source_line=$(sed -n 's/^jig\.source: //p' .ai/manifest)
  assert_eq "." "$source_line"

  run ./scripts/jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "initialised: yes"
  assert_contains "$OUT" "source=$(pwd -P)"
}
