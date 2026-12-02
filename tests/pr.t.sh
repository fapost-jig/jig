# What of `jig pr` (scripts/lib/pr.sh) is tested in bash. The command itself is the TypeScript port's
# (next/ts/src/core/pr/): its bash tests are replayed on the port from the baseline v0.51.2 of this file by
# tests/parity-pr-ts.t.sh, and left this file with the port. What stays is what is not `jig pr` itself: a library
# function of pr.sh, `jig housekeeping` beside a fetched pull request, and jig_glab_fields of common.sh.
# shellcheck shell=bash

# _pr_repo [jig] — the test directory holds `origin.git` (bare), `bin/gh` (a
# stub) and `clone/`, the person's clone, which the test is left in. The clone
# reaches origin as https://github.com/acme/widget.git through insteadOf, and
# origin publishes pull request 7 as refs/pull/7/head: one commit adding
# feature.txt on top of main, a branch the clone itself never had. With `jig`,
# Jig is installed in the clone.
_pr_repo() {
  local top="$PWD" sha
  git init -q --bare origin.git
  mkdir clone
  cd clone || return 1
  if [ "${1:-}" = jig ]; then
    fixture_jig_repo
    git add -A >/dev/null 2>&1
    git commit -q -m "install jig" >/dev/null 2>&1 || true
  else
    fixture_repo
  fi
  printf 'old\n' > old.txt
  git add old.txt
  git commit -q -m "old"
  git push -q "$top/origin.git" main
  git checkout -q -b feature
  printf 'new\n' > feature.txt
  git rm -q old.txt
  git add feature.txt
  git commit -q -m "feature"
  git push -q "$top/origin.git" feature:refs/pull/7/head
  git checkout -q main
  git branch -q -D feature
  git remote add origin https://github.com/acme/widget.git
  git config url."$top/origin.git".insteadOf https://github.com/acme/widget.git
  sha=$(git --git-dir="$top/origin.git" rev-parse refs/pull/7/head)
  _pr_stub_gh "$top/bin" "$sha"
  PATH="$top/bin:$PATH"
  export PATH
  unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
}

# _pr_stub_gh <dir> <head> — a gh that stands in for GitHub. `auth status`
# prints <dir>/auth; `auth token --user <login>` prints `tok-<login>` for an
# account <dir>/auth names. `api` answers each endpoint with a file of <dir>
# holding what its --jq filter would print — `api` (the pull request), `repo`,
# `compare`, `files`, `reviews`, `comments`, and `reviews.fu` and
# `comments.fu` for the filters of jig pr followup; `<file>.<login>` first, the
# login being the one the token in GH_TOKEN stands for — and `user` with that
# login. A POST copies its --input file to <dir>/posted.<n>.<endpoint>, prints
# 900<n> as the new id, and lands every <dir>/*.landed file (the read-back
# after it). `text` answers the head branch, title and body of the pull
# request (the filter naming `.head.ref`), one a line, the body last. Every call
# goes to <dir>/calls and each filter to <dir>/jq.<file>.
_pr_stub_gh() {
  local main
  mkdir -p "$1"
  main=$(git rev-parse main)
  printf 'main\t%s\topen\t%s\tfalse\t2\n' "$2" "$main" > "$1/api"
  printf 'false true true false false false\n' > "$1/repo"
  printf '%s\n' "$main" > "$1/compare"
  printf 'F\tadded\t1\t1\nN\tfeature.txt\nH\t@@ -0,0 +1 @@\nF\tremoved\t1\t1\nN\told.txt\nH\t@@ -1 +0,0 @@\n' > "$1/files"
  printf 'feature\nAdd a feature\n' > "$1/text"
  : > "$1/reviews"
  : > "$1/comments"
  : > "$1/reviews.fu"
  : > "$1/comments.fu"
  printf 'alice\n' > "$1/active"
  cat > "$1/auth" <<'EOF'
github.com
  ✓ Logged in to github.com account alice (keyring)
  - Active account: true
EOF
  cat > "$1/gh" <<STUB
#!/bin/sh
d='$1'
printf '%s\n' "\$*" >> "\$d/calls"
tok="\${GH_TOKEN:-\${GH_ENTERPRISE_TOKEN:-}}"
case "\$tok" in
  tok-*) who=\${tok#tok-} ;;
  '') who=\$(cat "\$d/active") ;;
  *) who=\$(cat "\$d/envlogin" 2>/dev/null || echo env) ;;
esac
case "\$1" in
  auth)
    case "\$2" in
      status) cat "\$d/auth"; exit 1 ;;
      token)
        shift 2
        user=""
        while [ \$# -gt 0 ]; do
          case "\$1" in --user) user="\$2"; shift 2 ;; *) shift ;; esac
        done
        [ ! -f "\$d/old-gh" ] || exit 1
        grep -q "account \$user " "\$d/auth" || exit 1
        printf 'tok-%s\n' "\$user"
        ;;
      *) exit 1 ;;
    esac
    ;;
  api)
    shift
    method=GET input="" ep="" jq=""
    while [ \$# -gt 0 ]; do
      case "\$1" in
        --hostname) shift 2 ;;
        --jq) jq="\$2"; shift 2 ;;
        --method) method="\$2"; shift 2 ;;
        --input) input="\$2"; shift 2 ;;
        --paginate) shift ;;
        *) ep="\$1"; shift ;;
      esac
    done
    ep=\${ep%%\?*}
    case "\$ep" in
      user) printf '%s\n' "\$who"; exit 0 ;;
      repos/*/*/pulls/*/comments/*/replies) key=replies ;;
      repos/*/*/pulls/*/files) key=files ;;
      repos/*/*/pulls/*/reviews) key=reviews ;;
      repos/*/*/pulls/*/comments) key=comments ;;
      repos/*/*/compare/*) key=compare ;;
      repos/*/*/pulls/*) key=api ;;
      repos/*/*) key=repo ;;
      *) exit 1 ;;
    esac
    case "\$jq" in *'"S\t'* | *'"C\t'*) key="\$key.fu" ;; esac
    case "\$jq" in *'.head.ref'*) key=text ;; esac
    printf '%s\n' "\$jq" > "\$d/jq.\$key"
    if [ "\$method" = POST ]; then
      n=\$(cat "\$d/npost" 2>/dev/null || echo 0)
      n=\$((n + 1))
      echo "\$n" > "\$d/npost"
      cp "\$input" "\$d/posted.\$n.\$key"
      if [ -f "\$d/refuse-post" ]; then echo 'HTTP 422: Unprocessable Entity' >&2; exit 1; fi
      for f in "\$d"/*.landed; do
        if [ -f "\$f" ]; then mv "\$f" "\${f%.landed}"; fi
      done
      echo "900\$n"
      exit 0
    fi
    if [ -f "\$d/\$key.\$who" ]; then cat "\$d/\$key.\$who"
    elif [ -f "\$d/\$key" ]; then cat "\$d/\$key"
    else exit 1
    fi
    ;;
  *) exit 1 ;;
esac
STUB
  chmod +x "$1/gh"
}

_pr_url="https://github.com/acme/widget/pull/7"

# --- the issue pattern of the base ---------------------------------------------

# The pattern is read by a setter called as a plain command, so the temp file it
# makes is registered in the caller's shell (conventions/shell.md): a script of
# its own, because the test's own shell would hide a registration lost in $(...).
# shellcheck disable=SC2016 # the script body is written single-quoted on purpose
test_pr_issue_pattern_setter_registers_its_temp_file_in_the_caller() {
  local with without
  git init -q cfgrepo
  git -C cfgrepo config user.email t@example.com
  git -C cfgrepo config user.name t
  git -C cfgrepo commit -q --allow-empty -m none
  without=$(git -C cfgrepo rev-parse HEAD)
  mkdir -p cfgrepo/.ai
  printf 'task.issue_pattern: "[A-Z]+-[0-9]+"\n' > cfgrepo/.ai/config.yaml
  git -C cfgrepo add .ai/config.yaml
  git -C cfgrepo commit -q -m config
  with=$(git -C cfgrepo rev-parse HEAD)
  {
    printf '#!/usr/bin/env bash\nset -eu\nJIG_LIB="%s/scripts/lib"\n' "$JIG_HOME"
    printf '. "%s/scripts/lib/common.sh"\n. "%s/scripts/lib/config.sh"\n. "%s/scripts/lib/pr.sh"\n' "$JIG_HOME" "$JIG_HOME" "$JIG_HOME"
    printf 'JIG_PROJECT="%s"\n' "$PWD/cfgrepo"
    printf '_pr_issue_pattern_at_v v "$1"\n'
    printf 'printf "%%s" "$v" > "$2"\n'
    printf 'printf "%%s\\n" "$_JIG_EXIT_FILES" | grep -c "jig-pr-config\\." > "$3" || true\n'
  } > pattern-script.sh
  bash pattern-script.sh "$with" with.val with.reg
  assert_eq '[A-Z]+-[0-9]+' "$(cat with.val)"
  assert_eq 1 "$(cat with.reg)"
  bash pattern-script.sh "$without" without.val without.reg
  assert_eq '' "$(cat without.val)"
  assert_eq 1 "$(cat without.reg)"
}

# --- housekeeping -----------------------------------------------------------------

test_pr_housekeeping_leaves_a_fetched_pull_request_alone() {
  _pr_repo jig
  run jig pr fetch "$_pr_url"
  assert_eq 0 "$RC" "$OUT"
  local head
  head=$(git rev-parse refs/jig/pr/7/head)
  run jig housekeeping --verbose
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" ".pr-7"
  assert_file ../clone.worktrees/.pr-7/feature.txt
  assert_eq "$head" "$(git rev-parse refs/jig/pr/7/head)"
  assert_file .ai/workspace/pr/7/record
  if grep -q 'pr-7' .ai/runtime/housekeeping.log 2>/dev/null; then fail "housekeeping logged the review tree"; fi
}

# --- jig_glab_fields -------------------------------------------------------------

# jig_glab_fields (scripts/lib/common.sh) splits glab's compact array into its
# top-level objects: nested assignee and reviewer objects stay in their row.
test_glab_fields_keeps_a_merge_request_with_several_assignees_whole() {
  local json
  json='[{"iid":1,"title":"fix {a} and \"}{\" too \\","state":"opened","target_branch":"main","assignees":[{"id":1,"web_url":"https://g.example/ann"},{"id":2,"web_url":"https://g.example/bob"}],"reviewers":[{"id":3,"web_url":"https://g.example/cy"},{"id":4,"web_url":"https://g.example/di"}],"author":{"id":9,"web_url":"https://g.example/joe"},"merged_at":"2026-06-01","web_url":"https://g.example/p/-/merge_requests/1"}, {"iid":2,"state":"merged","target_branch":"dev","assignees":[{"id":1}],"author":{"id":9,"web_url":"https://g.example/joe"},"merged_at":"2026-06-02","web_url":"https://g.example/p/-/merge_requests/2"}]'
  run bash -c '. "$JIG_HOME/scripts/lib/common.sh"; printf "%s\n" "$1" | jig_glab_fields target_branch web_url@/merge_requests/ merged_at' _ "$json"
  assert_eq 0 "$RC"
  assert_eq "$(printf 'main\thttps://g.example/p/-/merge_requests/1\t2026-06-01\ndev\thttps://g.example/p/-/merge_requests/2\t2026-06-02')" "$OUT"
}

test_glab_fields_reads_a_single_object_and_an_array_across_lines() {
  run bash -c '. "$JIG_HOME/scripts/lib/common.sh"; printf "%s\n" "$1" | jig_glab_fields state web_url' _ '{"state":"merged","reviewers":[{"id":1},{"id":2}],"web_url":"https://g.example/p/-/merge_requests/5"}'
  assert_eq 0 "$RC"
  assert_eq "$(printf 'merged\thttps://g.example/p/-/merge_requests/5')" "$OUT"
  run bash -c '. "$JIG_HOME/scripts/lib/common.sh"; printf "%s\n" "$1" | jig_glab_fields state web_url' _ '[
{"state":"x",
"a":[{"q":1},{"q":2}],"web_url":"w1"},
{"state":"y","web_url":"w2"}
]'
  assert_eq 0 "$RC"
  assert_eq "$(printf 'x\tw1\ny\tw2')" "$OUT"
}
