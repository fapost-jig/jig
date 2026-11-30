# Tests for the bash readers of the configuration that every other bash command still uses
# (scripts/lib/config.sh: jig_agent_git, jig_ci_timeout, jig_upgrade_merge, the git-flow readers,
# the key registry and its agreement with the call sites, schemas/config.md, the template and the
# docs). They stayed when `jig config` moved to TypeScript (task port-config) and its bash tests,
# tests/config.t.sh, left the checkout: none of these calls `jig config`, whose calls are replayed
# by tests/parity-config-ts.t.sh from that file's copy at v0.51.2.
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
  find "$JIG_HOME/scripts" -type f \( -name jig -o -name jig-session-hook -o -name '*.sh' \) -print0 \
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

test_config_inventory_matches_the_schema_table() {
  fixture_repo
  local declared schema tab
  tab=$(printf '\t')
  declared=$(_config_declared)
  # A key with no default — off until a person sets it — is tabled with a
  # bare `-` in the default column, and reads as the empty default it is.
  schema=$(sed -n -e "s/^| \`\([a-z][A-Za-z0-9_.]*\)\` | \`\([^\`]*\)\` |.*/\1${tab}\2/p" \
    -e "s/^| \`\([a-z][A-Za-z0-9_.]*\)\` | - |.*/\1${tab}/p" \
    "$JIG_HOME/schemas/config.md" | _config_normalise)
  assert_eq "$declared" "$schema" \
    "jig_config_keys and the table in schemas/config.md disagree"
}

test_config_inventory_is_covered_by_the_template_and_the_docs() {
  fixture_repo
  local key esc missing_template="" missing_docs=""

  # Every key a project's own file may answer for has to be in the template,
  # commented or not: a project installed today would otherwise be told on its
  # first day that it is missing a key Jig never offered it.
  while IFS= read -r key; do
    [ -n "$key" ] || continue
    esc=${key//./\\.}
    grep -qE "^#?[[:space:]]*${esc}:" "$JIG_HOME/templates/config.yaml" \
      || missing_template="$missing_template $key"
  done < <(bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    while read -r key rest; do
      jig_config_local_only_key "$key" || printf "%s\n" "$key"
    done < <(jig_config_keys)
  ')
  assert_eq "" "$missing_template" "templates/config.yaml never mentions:$missing_template"

  # And every key, local-only included, is named on the page a person reads.
  while IFS= read -r key; do
    [ -n "$key" ] || continue
    grep -qF "\`$key\`" "$JIG_HOME/docs/configuration.mdx" \
      || missing_docs="$missing_docs $key"
  done < <(_config_declared | cut -f1)
  assert_eq "" "$missing_docs" "docs/configuration.mdx never names:$missing_docs"
}

test_config_local_key_lists_are_inside_the_inventory() {
  fixture_repo
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    for key in $JIG_CFG_LOCAL_KEYS $JIG_CFG_LOCAL_ONLY_KEYS; do
      jig_config_key_known "$key" || printf "%s\n" "$key"
    done
  '
  assert_eq 0 "$RC"
  assert_eq "" "$OUT" "these local keys are in no jig_config_keys row: $OUT"
}

test_config_release_merge_is_local_only() {
  fixture_jig_repo
  printf 'release.merge: human\n' >> .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" \
    "config.local: release.merge in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)"
}

test_config_upgrade_merge_is_local_only() {
  fixture_jig_repo
  printf 'upgrade.merge: human\n' >> .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" \
    "config.local: upgrade.merge in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)"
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

test_config_route_depth_is_local_only() {
  fixture_jig_repo
  printf 'route.depth: lean\n' >> .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" \
    "config.local: route.depth in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)"
}

# Every key has a kind and a description, and what a kind promises is true:
# the fixed sets are what the validator accepts, so a page that offers them
# offers nothing the command then refuses.
test_config_registry_rows_carry_their_metadata() {
  fixture_repo
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    n=0
    while IFS="|" read -r key default kind allowed desc extra; do
      n=$((n + 1))
      [ -z "$extra" ] || { echo "$key: more than five fields"; continue; }
      case "$kind" in
        boolean | choice | duration | number | text | list) ;;
        *) echo "$key: kind \"$kind\" is not one of the kinds"; continue ;;
      esac
      [ -n "$desc" ] || echo "$key: no description"
      case "$desc" in *\\\\*) echo "$key: backslash in description" ;; esac
      case "$kind" in
        boolean | choice) [ -n "$allowed" ] || echo "$key: a $kind with no allowed values" ;;
        *) [ -z "$allowed" ] || echo "$key: allowed values on a $kind" ;;
      esac
      [ "$kind" != boolean ] || [ "$allowed" = true,false ] || echo "$key: a boolean allows true,false"
    done < <(jig_config_key_rows)
    [ "$n" -eq "$(jig_config_keys | wc -l | tr -d " ")" ] || echo "row count differs from jig_config_keys"
    [ "$(jig_config_key_rows | grep -c "^[a-z][A-Za-z0-9_.]*|")" -eq "$n" ] || echo "a row does not start with its key"
  '
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
}

test_config_registry_allowed_values_are_what_the_validator_accepts() {
  fixture_repo
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    while IFS="|" read -r key default kind allowed desc; do
      case "$kind" in boolean | choice) ;; *) continue ;; esac
      jig_config_local_key "$key" || continue
      for v in ${allowed//,/ }; do
        jig_config_value_problem "$key" "$v" >/dev/null || echo "$key: allowed value $v is refused"
      done
      if jig_config_value_problem "$key" "not-one-of-them" >/dev/null; then
        echo "$key: a value outside the set is accepted"
      fi
    done < <(jig_config_key_rows)
  '
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
}

test_config_registry_default_of_a_choice_or_boolean_is_allowed() {
  fixture_repo
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    while IFS="|" read -r key default kind allowed desc; do
      case "$kind" in boolean | choice) ;; *) continue ;; esac
      [ -n "$default" ] || continue
      case ",$allowed," in *",$default,"*) ;; *) echo "$key: default $default is not allowed" ;; esac
    done < <(jig_config_key_rows)
  '
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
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
