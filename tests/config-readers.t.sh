# Tests for the bash readers of the configuration that every other bash command still uses
# (scripts/lib/config.sh: jig_agent_git, jig_ci_timeout, jig_upgrade_merge, the git-flow readers, and
# the inventory's agreement with the bash call sites). They call bash library functions directly and
# go with the bash libraries (delete-bash); the port's own decisions are tested in
# next/ts/test/config-*.test.ts, which also hold the registry's agreement with schemas/config.md, the
# template, the docs and jig-setup (task bash-tests-to-ts-5).
# shellcheck shell=bash

test_jig_agent_git_reports_invalid_value_and_fails() {
  fixture_repo
  mkdir -p .ai
  printf 'agent.git: yolo\n' > .ai/config.local.yaml

  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    jig_agent_git
  '
  assert_eq 1 "$RC"
  assert_eq "yolo" "$OUT"
}

test_jig_agent_git_v_answers_in_the_callers_shell_and_keeps_the_invalid_value() {
  fixture_repo
  mkdir -p .ai

  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    rc=0; jig_agent_git_v v || rc=$?; printf "%s:%s " "$v" "$rc"
    printf "agent.git: yolo\n" > .ai/config.local.yaml
    rc=0; jig_agent_git_v v || rc=$?; printf "%s:%s" "$v" "$rc"
  '
  assert_eq 0 "$RC"
  assert_eq "none:0 yolo:1" "$OUT"
}

test_jig_ci_timeout_default_leading_zeros_and_failure() {
  fixture_repo
  mkdir -p .ai

  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    jig_ci_timeout
  '
  assert_eq 0 "$RC"
  assert_eq "30" "$OUT"

  printf 'agent.ci_timeout: 007\n' > .ai/config.local.yaml
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    jig_ci_timeout
  '
  assert_eq 0 "$RC"
  assert_eq "7" "$OUT"

  printf 'agent.ci_timeout: abc\n' > .ai/config.local.yaml
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    jig_ci_timeout
  '
  assert_eq 1 "$RC"
  assert_eq "abc" "$OUT"
}

# _config_normalise — a `<key><TAB><default>` stream with each default reduced
# to the space-separated form a reader is handed: `[claude, codex]` is how a
# person writes a list in the file, `claude codex` is what `cfg_list` gets as
# its default, and the two must not be called a disagreement.
_config_normalise() {
  awk -F'\t' '{
    d = $2
    gsub(/[][]/, "", d); gsub(/,/, " ", d)
    gsub(/  +/, " ", d); sub(/^ /, "", d); sub(/ $/, "", d)
    print $1 "\t" d
  }' | sort -u
}

# _config_declared — the inventory, normalised.
_config_declared() {
  bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_config_keys | awk "{ key = \$1; \$1 = \"\"; sub(/^ /, \"\"); print key \"\t\" \$0 }"
  ' | _config_normalise
}

# _config_read_sites — `<key><TAB><default>` for every literal call to a
# config reader in the framework's own scripts, computed, not listed.
# `cfg_v <var> <key> [default]` is read past its variable name. Comment
# lines are skipped, and a key written as a variable cannot match, so a reader
# called with one would go unseen — today none is, and the inventory test
# below is what would notice it as a missing key.
_config_read_sites() {
  # shellcheck disable=SC2016  # an awk program, not a shell expansion
  find "$JIG_HOME/scripts" -type f \( -name jig -o -name '*.sh' \) -print0 \
    | xargs -0 awk '
        /^[[:space:]]*#/ { next }
        {
          line = $0
          while (match(line, /(^|[^A-Za-z0-9_.])(cfg|cfg_bool|cfg_list|cfg_list_lines|cfg_v[ \t]+[A-Za-z_][A-Za-z0-9_]*)[ \t]+[a-z][A-Za-z0-9_.]*/)) {
            seg = substr(line, RSTART, RLENGTH)
            line = substr(line, RSTART + RLENGTH)
            n = split(seg, part, /[ \t]+/)
            rest = line
            sub(/^[ \t]+/, "", rest)
            dflt = ""
            if (substr(rest, 1, 1) == "\"") {
              body = substr(rest, 2)
              if (match(body, /"/)) dflt = substr(body, 1, RSTART - 1)
            } else if (match(rest, /^[^ \t)|;&]+/)) {
              dflt = substr(rest, RSTART, RLENGTH)
            }
            print part[n] "\t" dflt
          }
        }
    ' | _config_normalise
}

test_config_inventory_matches_every_reader_call_site() {
  fixture_repo
  local declared sites worktree_default
  declared=$(_config_declared)
  sites=$(_config_read_sites)

  # `git.worktree_root` is the one key whose real default is not at its call
  # site: `cfg git.worktree_root ""`, and _task_worktree_root then builds
  # `../<project>.worktrees` from the project's own directory name, which no
  # literal could hold. Asserted rather than waved through, so that a literal
  # appearing there later fails here and has to be reconciled.
  worktree_default=$(printf '%s\n' "$sites" | awk -F'\t' '$1 == "git.worktree_root" { print $2 }')
  assert_eq "" "$worktree_default" \
    "git.worktree_root now passes a default at its call site; reconcile it with jig_config_keys"
  sites=$(printf '%s\n' "$sites" \
    | sed "s|^git\.worktree_root$(printf '\t')\$|git.worktree_root$(printf '\t')../<project>.worktrees|")

  # sort -u collapses repeated reads of one key, so two rows for the same key
  # mean two different defaults for it — which this comparison reports as
  # surely as a key nobody declared.
  assert_eq "$declared" "$sites" \
    "jig_config_keys and the cfg/cfg_bool/cfg_list call sites in scripts/ disagree"
}

test_config_upgrade_merge_reads_agent_by_default_and_human_when_invalid() {
  fixture_jig_repo
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    jig_require_repo
    rc=0; a=$(jig_upgrade_merge) || rc=$?
    printf "%s:%s " "$a" "$rc"
    printf "upgrade.merge: sometimes\n" > .ai/config.local.yaml
    rc=0; a=$(jig_upgrade_merge) || rc=$?
    printf "%s:%s" "$a" "$rc"'
  assert_eq "agent:0 human:1" "$OUT"
}

# _flow_ask <function> — what a config.sh reader of the git flow answers here.
_flow_ask() {
  run bash -c "
    JIG_PROJECT=\$(pwd -P); JIG_LIB=\"\$JIG_HOME/scripts/lib\"
    . \"\$JIG_LIB/common.sh\"; . \"\$JIG_LIB/config.sh\"
    $1"
}

test_git_flow_problems_name_what_cannot_work() {
  fixture_jig_repo
  _flow_ask jig_git_flow_problems
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"

  printf 'git.flow: staging\n' >> .ai/config.yaml
  _flow_ask jig_git_flow_problems
  assert_contains "$OUT" "needs the name of the staging branch"

  printf 'git.staging_branch: refs/heads/stage\n' >> .ai/config.yaml
  _flow_ask jig_git_flow_problems
  assert_contains "$OUT" "'refs/heads/stage' is a ref"
}

test_git_flow_problems_refuse_the_base_branch_and_unknown_bricks() {
  fixture_jig_repo
  printf 'git.flow: staging\ngit.staging_branch: main\ngit.staging_review: maybe\n' >> .ai/config.yaml
  _flow_ask jig_git_flow_problems
  assert_contains "$OUT" "'main' is the base branch"
  assert_contains "$OUT" "git.staging_review: 'maybe'"
}

test_git_flow_offer_reads_origin_and_stops_once_a_flow_is_named() {
  fixture_jig_repo
  git update-ref refs/remotes/origin/staging HEAD
  _flow_ask jig_staging_offer
  assert_eq "staging" "$OUT"

  printf 'git.flow: direct\n' >> .ai/config.yaml
  _flow_ask jig_staging_offer
  assert_eq "" "$OUT"
}

test_git_flow_problems_refuse_an_unknown_flow() {
  fixture_jig_repo
  printf 'git.flow: trunk\n' >> .ai/config.yaml
  _flow_ask jig_git_flow_problems
  assert_contains "$OUT" "git.flow: 'trunk' is not a flow"
}

test_git_flow_problems_name_a_name_git_rejects_and_every_brick() {
  fixture_jig_repo
  printf 'git.flow: staging\ngit.staging_branch: bad..name\ngit.staging_land: x\ngit.promote_merge: z\n' >> .ai/config.yaml
  _flow_ask jig_git_flow_problems
  assert_contains "$OUT" "git rejects the name 'bad..name'"
  assert_contains "$OUT" "git.staging_land: 'x'"
  assert_contains "$OUT" "git.promote_merge: 'z'"
}
