# Tests for a person's actions on a task's pull request (scripts/lib/prdo.sh;
# adr-20261114-a-persons-pull-request-action-does-not-read-agent-git), on a gh
# and a glab that answer from files: what the replays of the TypeScript port
# (tests/parity-task-prdo-ts.t.sh, tests/parity-land-ts.t.sh) leave here.
# shellcheck shell=bash

# --- fixtures ------------------------------------------------------------------

# pd_split <command...> — run it with stdout in OUT and stderr in ERR.
pd_split() {
  local out err
  out=$(_run_out)
  err=$(_run_out .err)
  ( "$@" ) >"$out" 2>"$err"
  RC=$?
  OUT=$(cat "$out")
  ERR=$(cat "$err")
  rm -f "$out" "$err"
  export OUT RC ERR
}

# pd_code — the failure code of the envelope in OUT.
pd_code() {
  printf '%s\n' "$OUT" | sed -n 's/.*"error":{"code":"\([^"]*\)".*/\1/p'
}

# pd_stub_gh — a `gh` that answers from files in the test directory and logs
# every call to gh.log:
#   gh-view      `<STATE>|<isDraft>|<base>|<head>|<mergeable>|<mergeStateStatus>`
#                (default: an open, clean pull request at HEAD into main);
#                gh-view.fail makes `pr view` fail
#   gh-review    `<decision>|<latest review states>|<requested reviewers>`
#   gh-checks    one check a line: name, bucket, link, started, completed, tabbed
#   gh-rules     `<approvals>|<required checks>`; gh-rules.fail fails the call
#   gh-merge.rc / gh-edit.rc  the exit codes of `pr merge` and `pr edit`
# `pr merge` and `pr edit` keep their arguments in gh-merge.argv, gh-edit.argv.
pd_stub_gh() {
  mkdir -p stub-bin
  cat > stub-bin/gh <<'STUB'
#!/usr/bin/env bash
d="$PD_DIR"
printf '%s\n' "$*" >> "$d/gh.log"
val() { if [ -f "$d/$1" ]; then cat "$d/$1"; else printf '%s\n' "$2"; fi; }
view() {
  if [ -f "$d/gh-view.fail" ]; then printf 'HTTP 502: bad gateway\n' >&2; exit 1; fi
  val gh-view "OPEN|false|main|$(git -C "$d" rev-parse HEAD)|MERGEABLE|CLEAN"
}
checks() {
  val gh-checks "$(printf 'test\tpass\thttps://ci.example/1\t2026-11-13T10:00:00Z\t2026-11-13T10:07:00Z')"
}
case "$1 $2" in
  "auth status") exit 0 ;;
  "api user") val gh-self me ;;
  "api graphql") printf 'alice\tAlice Smith\nbob\tBob Sikora\nme\tMe Myself\n' ;;
  "api repos/{owner}/{repo}/rules/branches/main")
    [ ! -f "$d/gh-rules.fail" ] || { printf 'HTTP 403\n' >&2; exit 1; }
    val gh-rules "1|test" ;;
  "pr list") ;;
  "pr view")
    case "$*" in
      *reviewDecision*) val gh-review "|" ;;
      *"--json state,isDraft"*) view ;;
      *"--json state --jq"*) view | cut -d'|' -f1 ;;
      *"isDraft,headRefOid"*) view | awk -F'|' '{ print $2, $4 }' ;;
    esac ;;
  "pr checks")
    case "$*" in
      *"--json bucket"*) checks | cut -f2 ;;
      *) checks ;;
    esac
    [ ! -f "$d/gh-checks.pending" ] || exit 8 ;;
  "repo view") val gh-repo "true true true" ;;
  "pr merge")
    shift 2
    printf '%s\n' "$@" > "$d/gh-merge.argv"
    rc=$(val gh-merge.rc 0)
    [ "$rc" -eq 0 ] || printf 'GraphQL: Base branch policy prohibits the merge\n' >&2
    exit "$rc" ;;
  "pr edit")
    shift 2
    printf '%s\n' "$@" > "$d/gh-edit.argv"
    rc=$(val gh-edit.rc 0)
    [ "$rc" -eq 0 ] || printf 'GraphQL: Resource not accessible\n' >&2
    exit "$rc" ;;
esac
STUB
  chmod +x stub-bin/gh
}

# pd_stub_glab — the same for `glab`, logged to glab.log:
#   glab-mr        the merge request's JSON (default: open, clean, at HEAD)
#   glab-jobs      the head pipeline's jobs
#   glab-approvals the approvals endpoint's answer
#   glab-merge.rc / glab-update.rc  the exit codes of `mr merge` and `mr update`
# `mr merge` and `mr update` keep their arguments in glab-merge.argv and
# glab-update.argv.
pd_stub_glab() {
  mkdir -p stub-bin
  cat > stub-bin/glab <<'STUB'
#!/usr/bin/env bash
d="$PD_DIR"
printf '%s\n' "$*" >> "$d/glab.log"
val() { if [ -f "$d/$1" ]; then cat "$d/$1"; else printf '%s\n' "$2"; fi; }
head=$(git -C "$d" rev-parse HEAD)
case "$1 $2" in
  "auth status") exit 0 ;;
  "mr view")
    if [ -f "$d/glab-mr" ]; then cat "$d/glab-mr"; else
      printf '{"iid":99,"state":"opened","author":{"id":1,"username":"me","state":"active"},"draft":false,"has_conflicts":false,"detailed_merge_status":"mergeable","target_branch":"main","sha":"%s","reviewers":[],"head_pipeline":{"id":5,"sha":"%s","status":"success"}}\n' "$head" "$head"
    fi ;;
  "api user") printf '{"id":1,"username":"me","name":"Me Myself"}\n' ;;
  "api --paginate")
    printf '%s\n' '{"id":2,"username":"alice","name":"Alice Smith","state":"active"}' '{"id":3,"username":"bob","name":"Bob Sikora","state":"active"}' '{"id":1,"username":"me","name":"Me Myself","state":"active"}' ;;
  "api projects/:id/merge_requests/99/approvals") val glab-approvals '{"approved":true,"approvals_required":0,"approved_by":[]}' ;;
  "api projects/:id/pipelines/5/jobs?per_page=100") val glab-jobs '[]' ;;
  "api projects/:id") printf '{"id":1,"merge_method":"merge","squash_option":"default_off"}\n' ;;
  "mr update")
    shift 2
    printf '%s\n' "$@" > "$d/glab-update.argv"
    rc=$(val glab-update.rc 0)
    [ "$rc" -eq 0 ] || printf 'ERROR: 403 Forbidden\n' >&2
    exit "$rc" ;;
  "mr merge")
    shift 2
    printf '%s\n' "$@" > "$d/glab-merge.argv"
    rc=$(val glab-merge.rc 0)
    [ "$rc" -eq 0 ] || printf 'ERROR: 405 Method Not Allowed\n' >&2
    exit "$rc" ;;
esac
STUB
  chmod +x stub-bin/glab
}

# pd_setup <github|gitlab> [state-key:value...] — a project on that forge with
# a bare origin, the forge stubbed, and task T-1 on branch task/T-1 with its
# pull request open, the knowledge decision recorded.
pd_setup() {
  local kind="$1" url
  shift
  fixture_jig_repo
  sed "s|^forge:.*|forge: $kind|" .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  git clone -q --bare . origin.git
  git remote add origin "$PWD/origin.git"
  git fetch -q origin
  printf '%s\n' origin.git stub-bin 'gh-*' 'glab-*' '*.log' '*.argv' '*.tmp' >> .git/info/exclude
  PD_DIR=$PWD
  export PD_DIR
  if [ "$kind" = github ]; then
    pd_stub_gh
    url=https://github.com/example/example/pull/99
  else
    pd_stub_glab
    url=https://gitlab.example/example/example/-/merge_requests/99
  fi
  PATH="$PWD/stub-bin:$PATH"
  export PATH
  git branch -q task/T-1
  fixture_task T-1 task/T-1 active knowledge_consolidated:true "pr_url:$url" "$@"
}

# pd_state <id> <key> — a key of the task's state.
pd_state() {
  sed -n "s/^$2: //p" ".ai/workspace/tasks/$1/state" | head -n 1
}

# --- merge-pr -----------------------------------------------------------------
#
# `jig task request-review` and `jig task merge-pr` are held to their recordings
# on the TypeScript port by tests/parity-task-prdo-ts.t.sh; their tests left this
# file with the port. What stays is the one the replay cannot hold to the port.

# pd_refused <code> — the merge was refused with <code>, nothing merged, the
# task as it was.
pd_refused() {
  assert_eq 1 "$RC" "$ERR"
  assert_eq "$1" "$(pd_code)" "$OUT"
  assert_no_file gh-merge.argv
  assert_no_file glab-merge.argv
  assert_eq active "$(pd_state T-1 status)"
}

test_prdo_merge_pr_refuses_while_a_ship_waits_for_ci() {
  pd_setup github
  mkdir -p .ai/runtime/shipping
  printf 'pid: %s\nsince: 2026-11-13T10:00:00Z\ndeadline: %s\n' "$$" "$(( $(date +%s) + 3600 ))" > .ai/runtime/shipping/T-1
  pd_split jig task merge-pr T-1 --by human --json
  pd_refused ship-running
  assert_contains "$OUT" "since 2026-11-13T10:00:00Z"
}

# --- pr-status ----------------------------------------------------------------
#
# `jig task pr-status` is held to its recordings on the TypeScript port by
# tests/parity-land-ts.t.sh; its tests left this file with the port. What stays
# are the readers bash still shares with `task land` and housekeeping.

# jig_pr_approval_github_v is the one place GitHub's words for a review become
# jig's: `task pr-status`, `task land` and housekeeping's forge cache all read
# them through it, so a change request wins, a requested reviewer is waited
# for, and a decision this does not know is never an approval.
test_prdo_github_review_words_are_decided_in_one_function() {
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/common.sh"
    for row in "APPROVED|APPROVED|" "APPROVED|APPROVED|ann" "CHANGES_REQUESTED|APPROVED|" \
      "|CHANGES_REQUESTED,APPROVED|" "REVIEW_REQUIRED||" "REVIEW_REQUIRED|APPROVED|" "|APPROVED|" \
      "null|APPROVED,COMMENTED|" "||" "||bo" "SOMETHING_NEW|APPROVED|" "CHANGES_REQUESTED||ann"; do
      dec=${row%%|*}; rest=${row#*|}; reviews=${rest%%|*}; pending=${rest#*|}
      jig_pr_approval_github_v w "$dec" "$reviews" "$pending"
      printf "%s " "$w"
    done'
  assert_eq 0 "$RC"
  assert_eq "approved waiting changes changes none none approved approved none waiting unknown changes " "$OUT"
}

# forgecache_entry_url finds a pull request by its whole address: pull/1 is
# not the line of pull/12 written before it, and a line that ends at its url
# (no <mergeable> column) is found too.
test_prdo_forge_cache_finds_a_pull_request_by_its_whole_url() {
  run bash -c '
    JIG_LIB="$JIG_HOME/scripts/lib"; . "$JIG_LIB/forgecache.sh"
    t=$(printf "\t")
    cache="task/b${t}staging${t}open${t}green${t}2026-11-14T00:00:00Z${t}bbb${t}https://f.test/pull/12${t}mergeable${t}approved${t}-
task/a${t}staging${t}open${t}red${t}2026-11-14T00:00:00Z${t}aaa${t}https://f.test/pull/1"
    forgecache_entry_url "$cache" https://f.test/pull/1
    printf "%s|%s|%s|%s|%s\n" "$_FORGECACHE_HEAD" "$_FORGECACHE_BASE" "$_FORGECACHE_CI" "$_FORGECACHE_REVIEW" "$_FORGECACHE_MERGEABLE"
    forgecache_entry_url "$cache" https://f.test/pull/12
    printf "%s|%s|%s|%s\n" "$_FORGECACHE_HEAD" "$_FORGECACHE_CI" "$_FORGECACHE_REVIEW" "$_FORGECACHE_MERGEABLE"
    forgecache_entry_url "$cache" https://f.test/pull/2
    printf "[%s]\n" "$_FORGECACHE_HEAD$_FORGECACHE_STATE"'
  assert_eq 0 "$RC" "$OUT"
  assert_eq "task/a|staging|red||
task/b|green|approved|mergeable
[]" "$OUT"
}

# pd_jq_filter <file> <function> [n] — the n-th (default first) single-quoted --jq
# filter in <function> of <file>, as the script spells it; the tests run it
# through jq in place of gh's own gojq.
pd_jq_filter() {
  awk -v fn="$2" -v n="${3:-1}" '
    index($0, fn "() {") == 1 { on = 1 }
    on {
      line = $0
      if (!inq) {
        i = index(line, "--jq '\''")
        if (!i) next
        line = substr(line, i + 6)
        inq = 1
        seen++
      }
      j = index(line, "'\''")
      if (j) {
        if (seen == n) { printf "%s", substr(line, 1, j - 1); exit }
        inq = 0
      } else if (seen == n) print line
    }' "$1"
}

test_prdo_protection_filter_prints_the_approvals_and_the_checks_a_base_requires() {
  command -v jq >/dev/null 2>&1 || skip "jq is not here to run gh's filters"
  local filter
  filter=$(pd_jq_filter "$JIG_HOME/scripts/lib/prdo.sh" _prdo_protection)
  assert_contains "$filter" "required_approving_review_count" "the filter was not found"
  # The most approvals any rule asks and the check contexts, sorted and once
  # each; no pull_request rule, or none at all, asks for no approval.
  assert_eq '2|a,b' "$(printf '%s' '[{"type":"pull_request","parameters":{"required_approving_review_count":2}},{"type":"pull_request","parameters":{"required_approving_review_count":1}},{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"b"},{"context":"a"},{"context":"a"}]}},{"type":"required_status_checks","parameters":{}}]' | jq -r "$filter" | tr -d '\r')" "two pull_request rules and a repeated context"
  assert_eq '0|ci' "$(printf '%s' '[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"ci"}]}},{"type":"deletion"}]' | jq -r "$filter" | tr -d '\r')" "a check and no pull_request rule"
  assert_eq '0|' "$(printf '%s' '[]' | jq -r "$filter" | tr -d '\r')" "no rules at all"
  assert_eq '0|' "$(printf '%s' '[{"type":"pull_request","parameters":{"required_approving_review_count":0}}]' | jq -r "$filter" | tr -d '\r')" "a pull_request rule asking for none"
}
