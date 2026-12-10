# Tests for `jig status` (ARCHITECTURE.md, Scripts layout).
# shellcheck shell=bash

# --- a directory worktree.share should name ----------------------------------

# status_share_repo <dir> — a separate repository at <dir>, as a package under
# edit is.
status_share_repo() {
  mkdir -p "$1"
  git -C "$1" init -q
}

# --- config.local (ADR-0038) --------------------------------------------------

# --- agent.git (design.md, .ai/specs/autopilot/) ------------------------------

# --- proposals: knowledge awaiting a decision --------------------------------
# (ADR-0016) A `proposed` document is invisible to every agent until a human
# accepts it, so `jig status` is the only place its existence surfaces. The
# line sits between drift and the task lines (ARCHITECTURE.md, Scripts layout).

# --- sources changed: a linked source edited after acceptance (linked-sources-
# reach-agents, amending ADR-0036) --------------------------------------------
# An accepted stub hands agents whatever its source says now; a source edited
# since acceptance is still read, but nobody has approved that text for
# agents yet. Without this line `proposals: none` would be the only signal
# `jig status` gives that something in .ai/knowledge/ needs a human.

# review receipt (design.md, review-receipt) ---------------------------------

test_status_omits_review_stale_when_the_receipt_is_current() {
  fixture_jig_repo
  jig task new TASK-1 --class T2 >/dev/null
  jig task start TASK-1 >/dev/null
  jig task receipt TASK-1 --stage review >/dev/null

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task TASK-1 class=T2 status=active"
  assert_not_contains "$OUT" "review=stale"
}

# A copy of the framework's scripts whose `jig context` only leaves a mark, so
# a test can tell whether a command resolved knowledge at all.
# It lives outside the project, so it is not part of the change under review;
# the mark is $TRIPWIRE/context-ran.
_status_context_tripwire() {
  TRIPWIRE=$(mktemp -d "${TMPDIR:-/tmp}/jig-tripwire.XXXXXX")
  cp -R "$JIG_HOME/scripts" "$TRIPWIRE/scripts"
  printf 'touch "%s/context-ran"\n' "$TRIPWIRE" > "$TRIPWIRE/scripts/lib/context.sh"
}

# --- pending: framework-owned items an upgrade would install/link now ------
# (stale-install-check task) A skill (or profile/adapter file) added to the
# source is invisible to drift above, since drift only walks paths already
# recorded in .ai/manifest — and in link mode the manifest has no path lines
# at all. `jig status` must surface this instead of reporting a clean
# "drift: 0 modified, 0 missing" while a real gap sits unreported.
#
# jig_installed (not jig) is used throughout so the pending count reflects
# a controlled, disposable source copy ($src) via .ai/manifest's recorded
# `source:` header, rather than whatever this checkout's own working tree
# happens to look like right now (jig_source_root would auto-detect the
# live $JIG_HOME checkout when run as `jig`, sidestepping $src entirely).

test_status_reports_pending_after_skill_added_to_source() {
  fixture_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src2.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null

  run jig_installed status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drift: 0 modified, 0 missing, 0 pending"

  mkdir -p "$src/skills/jig-newthing"
  cat > "$src/skills/jig-newthing/SKILL.md" <<'EOF'
---
name: jig-newthing
description: fixture skill added to the source after init
---
# jig-newthing
Run `/jig-newthing` to do the thing.
EOF
  # Released again: a source with local changes is no release.
  fixture_release_source "$src"

  # Two pending items: one per default adapter (claude, codex), each with
  # its own installed copy of the skill.
  run jig_installed status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drift: 0 modified, 0 missing, 2 pending"

  jig_installed upgrade >/dev/null

  run jig_installed status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drift: 0 modified, 0 missing, 0 pending"

  rm -rf "$src"
}

# Same reproduction in link mode: this is the exact bug report (a new skill
# under skills/ invisible until `jig upgrade` links it, with drift staying
# "0 modified, 0 missing" throughout since link mode's manifest carries no
# path lines to drift against at all).
test_status_link_mode_reports_pending_after_skill_added_to_source() {
  skip_unless_symlinks
  fixture_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src2.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" --link >/dev/null

  run jig_installed status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drift: 0 modified, 0 missing, 0 pending"

  mkdir -p "$src/skills/jig-newthing"
  cat > "$src/skills/jig-newthing/SKILL.md" <<'EOF'
---
name: jig-newthing
description: fixture skill added to the source after init (link mode)
---
# jig-newthing
Run `/jig-newthing` to do the thing.
EOF

  run jig_installed status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drift: 0 modified, 0 missing, 2 pending"

  jig_installed upgrade >/dev/null

  run jig_installed status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drift: 0 modified, 0 missing, 0 pending"

  rm -rf "$src"
}

# A copy-mode install whose source checkout no longer exists on this
# machine is a normal state (domains/install), not an error: the pending count is
# unknown, so it is omitted from the line entirely rather than misreported
# as "0 pending" (which would read as "checked, nothing pending").
test_status_omits_pending_when_source_root_unknown() {
  fixture_repo
  local src
  src=$(mktemp -d "${TMPDIR:-/tmp}/jig-src-del.XXXXXX")
  cp -R "$JIG_HOME"/. "$src"/
  fixture_release_source "$src"
  jig init --from "$src" >/dev/null
  rm -rf "$src"

  # No global jig either: with one, upgrade_source reads from it.
  run jig_installed_without_global status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drift: 0 modified, 0 missing"
  assert_not_contains "$OUT" "pending"
}

# --- framework versions: project vs global (design.md §3-4) ----------------
#
# `jig status`'s "framework versions" line depends on `command -v jig`, so
# every test here must build its own PATH (domains/verify: "a test decides
# its own environment; it never inherits one") — otherwise it would see a
# maintainer's real ~/.local/bin/jig on a dev machine, or find none at all on
# a CI runner, and the same assertion would pass or fail depending on who ran
# it. `jig()` here calls "$JIG_BIN" directly, bypassing PATH entirely, so the
# fixture PATH only has to fool the *inner* `command -v jig` these tests
# exercise, via `run env PATH=... "$JIG_BIN" status`.

# _status_path_without_jig [prepend-dir] — the current PATH with every
# directory that contains an executable named `jig` removed (so neither a
# maintainer's real global install nor a stray unrelated `jig` reaches the
# command under test), optionally with <prepend-dir> placed first.
_status_path_without_jig() {
  local prepend="${1:-}" dir out="" IFS=:
  for dir in $PATH; do
    [ -n "$dir" ] || continue
    [ -x "$dir/jig" ] && continue
    out="$out:$dir"
  done
  out="${out#:}"
  if [ -n "$prepend" ]; then
    printf '%s:%s\n' "$prepend" "$out"
  else
    printf '%s\n' "$out"
  fi
}

# _status_make_stub_global <root-dir> <bin-dir> <version-file> — a fixture
# "global framework": a directory shaped like a source checkout (skills/,
# templates/, scripts/jig — jig_is_source_root's test). Prints the directory
# a caller must put on PATH to reach it: <bin-dir>, symlinked to
# <root-dir>/scripts/jig the way the installer places it (design.md §1), when
# `ln -s` makes a real link here; <root-dir>/scripts directly when it does
# not (Windows Git Bash copies instead of linking, and jig_global_executable
# only ever recognises a path ending in /scripts/jig — install.sh's own PATH
# fallback exists for the same reason). <version-file> is written verbatim to
# scripts/lib/version.sh, so a caller can declare a well-formed
# `JIG_VERSION="X.Y.Z"` or a deliberately broken file.
#
# `status` reads that file and must never run the executable (design.md §3):
# the stub's scripts/jig leaves an `executed` marker and prints a version that
# disagrees with the file, so running it would show up either way.
_status_make_stub_global() {
  local root="$1" bin="$2" version_file="$3"
  mkdir -p "$root/skills" "$root/templates" "$root/scripts/lib" "$bin"
  printf '%s\n' "$version_file" > "$root/scripts/lib/version.sh"
  cat > "$root/scripts/jig" <<EOF
#!/bin/sh
: > "$root/executed"
printf 'jig 0.0.0-from-running\n'
EOF
  chmod +x "$root/scripts/jig"
  # A global framework is a release unless the test says otherwise: `status`
  # names a checkout off its tag X.Y.Z+<sha>
  # (adr-20261106-copy-mode-projects-take-released-code-only). A deliberately
  # broken version file has nothing to tag, which is the point of those tests.
  fixture_release_source "$root" || true
  if ln -s "$root/scripts/jig" "$bin/jig" 2>/dev/null && [ -L "$bin/jig" ]; then
    printf '%s\n' "$bin"
  else
    rm -f "$bin/jig"
    printf '%s\n' "$root/scripts"
  fi
}

# git status --porcelain plus the content hash of every file under .ai,
# batched through one `git hash-object --stdin-paths` (shell conventions: no
# per-file loop). Used by AC-06 to prove `jig status` changed nothing.
_status_project_hash() {
  { git status --porcelain
    # Everything but the two records a checkout keeps about itself: every
    # jig run rewrites them and they say nothing about the project
    # (adr-20260924-a-checkout-records-what-is-happening-in-it).
    find .ai -type f ! -path '.ai/runtime/checkout' ! -path '.ai/runtime/working/*' \
      2>/dev/null | LC_ALL=C sort | git hash-object --stdin-paths
  }
}

# _status_unrelease_stub <root> — one commit past the stub's release tag: the
# global framework is now code no release contains (X.Y.Z+<sha>).
_status_unrelease_stub() {
  printf 'past the tag\n' > "$1/past-the-tag.txt"
  git -C "$1" add -A
  git -C "$1" -c user.name=jig-tests -c user.email=tests@jig.invalid \
    commit -q --no-verify -m "past the tag"
}

# --- a new jig release (task status-says-a-newer-jig-exists) ----------------
#
# housekeeping's own daily check (_hk_check_latest_release, housekeeping.sh)
# writes .ai/runtime/latest-release; `jig status` only reads it and compares
# it to the global framework version, exactly like the framework-versions
# tests above — so these reuse the same stub-global fixtures, and write the
# file by hand rather than running housekeeping (its own wiring is proven in
# tests/housekeeping.t.sh).

# --- session hook and housekeeping flags (domains/housekeeping; ARCHITECTURE.md, Scripts layout) ---------------------

# --- specs: specifications outside knowledge (jig-idea) ----------------------

# --- status: open epics (ADR-0040) ---------------------------------------------
# One line per spec with an open epic, right after the specs: line: how far
# behind the default branch it has fallen. A clean tree is needed throughout,
# for the same reason as spec.t.sh's epic_setup: `jig spec epic` checks out
# and branches.

status_epic_setup() {
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init snapshot"
}

# An open epic's roadmap is read from the epic's ref when the checkout is elsewhere:
# progress is made there, and the copy on main is stale by design.
_status_epic_roadmap() {
  fixture_jig_repo
  mkdir -p .ai/specs/idea-a
  printf '# Idea A\n' > .ai/specs/idea-a/spec.md
  # shellcheck disable=SC2016 # backticked task ids, literal
  printf '%s\n' '# Roadmap' '' 'Epic: epic/idea-a' '' '## Phase 1 — One' '' '- [ ] `t-2` — merged' \
    > .ai/specs/idea-a/roadmap.md
  git add -A .ai/specs
  git commit -q -m "spec with an epic"
  git branch epic/idea-a
  fixture_task t-2 task/t-2 consolidated
}

# --- task worktrees (ADR-0029) -------------------------------------------------

# --- instruction files (adapter_<a>_instructions_hint) ------------------------

# --- autopilot (design.md under .ai/workspace/tasks/autopilot-run) -------------

# --- the status page: `jig status --html` (.ai/specs/autopilot/, Phase 5) ------

# --- the Base column: the Task Base, or nothing -------------------------------
#
# The base is recorded by `jig task start` (_task_start_base) and by nothing
# else, and it is not always `git.base_branch`: a task linked to a spec with an
# open epic is cut from the epic. The page used to substitute the project
# default for a task that had not started, which shows a guess as a fact and
# can be the wrong branch. The text page and `jig task list` never did.

# --- the live status page (adr-20260924-the-status-page-keeps-the-readers-place)

# status_page_section <page> <id> — one <section> of the page, by its id.
status_page_section() {
  printf '%s\n' "$1" | awk -v id="$2" '
    index($0, "<section id=\"" id "\">") == 1 { on = 1 }
    on { print }
    on && $0 == "</section>" { exit }
  '
}

# status_stop_ages_masked — stdin with each stop's age replaced by "<age>".
# A test stops a run and then draws the page; a loaded runner can take over a
# minute between the two, and "just now" then reads "1 min ago". The age is
# derived from the clock, so the tests check where it stands, not its value.
status_stop_ages_masked() {
  sed -E 's/stopped (just now|[0-9]+ min ago):/stopped <age>:/g'
}

# --- a flag this disk disproves (hklog_flagged_ids) ------------------------
#
# The cut is the cost of asking again. A task's own status and a worktree's
# existence are read for nothing while the page is drawn, so a card they
# contradict is not built; what the forge saw costs a request the page never
# makes on the write path, and stays borrowed. Each test below carries both
# halves — what the recheck must drop, beside what it must leave alone — so a
# recheck taken out shows up as red rather than as a green that means nothing
# (conventions/detectors.md).

# --- route depth (adr-20261002-route-depth-is-a-personal-choice) --------------

# --- the terminal form (adr-20261005-output-is-decorated-only-on-a-terminal) --

# --- tasks grouped by epic and spec ---------------------------------------------

# --- tracker issue (adr-20261010-a-task-carries-its-tracker-issue) -------------

# --- status --json: what needs the reader, as data ---------------------------
#
# The contract: schemas/json.md describes the shape these tests pin, and the
# page's "Needs you" is built from the same items (_status_attention), which
# the agreement test below proves.

# _st_json — `jig status --json` with stdout in OUT, stderr in
# ERR, generated_at replaced by T once its form is checked and revision by R
# (pinned by tests/json.t.sh, not here).
_st_json() {
  local out err at
  out=$(_run_out)
  err=$(_run_out .err)
  ( jig status --json ) >"$out" 2>"$err"
  RC=$?
  OUT=$(cat "$out")
  ERR=$(cat "$err")
  rm -f "$out" "$err"
  at=$(printf '%s\n' "$OUT" | sed -n 's/.*"generated_at":"\([^"]*\)".*/\1/p')
  case "$at" in
    [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z) ;;
    *) fail "generated_at is not a UTC timestamp: [$at] in $OUT" ;;
  esac
  case "$OUT" in
    '{"schema":1,"revision":'[0-9]*) ;;
    *) fail "revision is not an integer in $OUT" ;;
  esac
  OUT=$(printf '%s\n' "$OUT" | sed 's/"generated_at":"[^"]*"/"generated_at":"T"/; s/"revision":[^,]*,/"revision":R,/')
}

# _st_origin_repo — an installed project with a bare `origin.git` holding main, fetched, and
# a second clone `other/` to move origin from. Both are excluded from git's view.
_st_origin_repo() {
  fixture_jig_repo
  printf 'origin.git/\nother/\n' >> .git/info/exclude
  git clone -q --bare . origin.git
  git remote add origin "$PWD/origin.git"
  git fetch -q origin
  git clone -q origin.git other
  PATH=$(_status_path_without_jig)
  mkdir -p .ai/runtime
  printf 'at: 2026-10-15T08:00:00Z\nproposals: 0\nsources_changed: 0\npending: 0\n' > .ai/runtime/status-counts
}

# _st_origin_advance — origin's main gains a commit.
_st_origin_advance() {
  (
    cd other || exit 1
    printf 'more\n' > more.txt
    git add more.txt
    git -c user.name=t -c user.email=t@t commit -q -m "origin moves"
    git push -q origin HEAD:main
  )
}

# _st_json_cards <envelope> — each item of `jig status --json` drawn as the
# page draws a card (_status_card), one per line: the label is the task id,
# `phase <id>` for a phase and nothing for the project; the url is a link when
# it is https. Values are compared unescaped, so the fixture keeps them free
# of `"`, `<` and `>`.
_st_json_cards() {
  local item kind stype sid title detail todo url label line
  printf '%s\n' "$1" | sed 's/^.*"attention":\[{//; s/}\],"housekeeping".*$//; s/},{"kind"/\
"kind"/g' | while IFS= read -r item; do
    [ -n "$item" ] || continue
    kind=$(printf '%s\n' "$item" | sed -n 's/^"kind":"\([^"]*\)".*/\1/p')
    stype=$(printf '%s\n' "$item" | sed -n 's/.*"subject":{"type":"\([^"]*\)".*/\1/p')
    sid=$(printf '%s\n' "$item" | sed -n 's/.*"subject":{"type":"[^"]*","id":"\([^"]*\)"}.*/\1/p')
    title=$(printf '%s\n' "$item" | sed -n 's/.*"title":"\([^"]*\)".*/\1/p')
    detail=$(printf '%s\n' "$item" | sed -n 's/.*"detail":"\([^"]*\)".*/\1/p')
    todo=$(printf '%s\n' "$item" | sed -n 's/.*"todo":"\([^"]*\)".*/\1/p')
    url=$(printf '%s\n' "$item" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
    label=$sid
    [ "$stype" != phase ] || label="phase $sid"
    line="<div class=\"card\"><h3>$title</h3>"
    if [ -n "$label" ] || [ -n "$detail" ]; then
      line="$line<p>"
      [ -z "$label" ] || line="$line<code>$label</code>"
      [ -z "$label" ] || [ -z "$detail" ] || line="$line · "
      line="$line$detail</p>"
    fi
    case "$url" in
      https://*) line="$line<p><a href=\"$url\">$url</a></p>" ;;
      ?*) line="$line<p><code>$url</code></p>" ;;
    esac
    printf '%s<p class="todo">%s</p></div>\n' "$line" "$todo"
    printf '%s\n' "$kind" >> "$2"
  done
}

# The page and the data read one source: every kind of item, and the page's
# cards say exactly what the items say — title, subject, detail, what to do,
# link — in the same order, with the badge on the two stopped kinds.
test_status_json_and_the_page_name_the_same_items() {
  fixture_jig_repo
  local t stub_root stub_bin path_dir p
  for t in ph-1 ph-2; do
    jig task new "$t" --class T2 >/dev/null
    jig task start "$t" >/dev/null 2>&1 || true
    jig task autopilot "$t" start --phase alpha/1 >/dev/null
    jig task autopilot "$t" stop --reason "question from $t" >/dev/null
  done
  jig task new solo --class T2 >/dev/null
  jig task autopilot solo start >/dev/null
  jig task autopilot solo stop --reason "a question & an answer" >/dev/null
  fixture_task gate-w task/gate-w active "class:T3"
  printf '# Design\n' > .ai/workspace/tasks/gate-w/design.md
  fixture_task gate-c task/gate-c active "class:T3"
  printf '# Design\n' > .ai/workspace/tasks/gate-c/design.md
  jig task gate gate-c approved >/dev/null
  printf 'changed\n' >> .ai/workspace/tasks/gate-c/design.md
  fixture_task done-1 task/done-1 ready "class:T2" "knowledge_consolidated:true"
  fixture_task shipped task/shipped ready "class:T2" "knowledge_consolidated:true" \
    "pr_url:https://example.com/o/r/pull/7"
  fixture_task waiting task/waiting consolidated "class:T2" "pr_url:https://example.com/o/r/pull/9"
  fixture_task given-up task/given-up abandoned "class:T2"
  fixture_task landed task/landed ready "class:T2"
  fixture_task elsewhere task/elsewhere active "class:T2"
  fixture_task unmerged task/unmerged active "class:T2"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-22T00:00:00Z task=waiting status=consolidated remote=open via=forge action=preserve\n'
    printf '2026-09-22T00:00:00Z task=given-up status=abandoned remote=open via=forge action=preserve\n'
    printf '2026-09-22T00:00:00Z task=landed status=ready remote=merged via=forge action=preserve flags=needs-consolidation\n'
    printf '2026-09-22T00:00:00Z task=elsewhere status=active remote=unknown via=forge action=preserve flags=wrong-base\n'
    printf '2026-09-22T00:00:00Z task=unmerged status=active remote=closed via=forge action=preserve flags=abandoned?\n'
    printf '2026-09-22T00:00:00Z task=no-path-logged status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
  } > .ai/runtime/housekeeping.log
  # A newer jig is out than the one on PATH (test_status_html_shows_a_card_for_a_new_release).
  stub_root=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stub.XXXXXX")
  stub_bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stubbin.XXXXXX")
  # It is newer than this project's too, so the project is also behind it.
  path_dir=$(_status_make_stub_global "$stub_root" "$stub_bin" 'JIG_VERSION="9.0.0"')
  p=$(_status_path_without_jig "$path_dir")
  printf 'latest=9.1.0\nchecked_at=2026-09-30T00:00:00Z\n' > .ai/runtime/latest-release
  env PATH="$p" "$JIG_BIN" status --html >/dev/null
  printf 'at: 2026-10-15T08:00:00Z\nproposals: 2\nsources_changed: 1\npending: 0\n' > .ai/runtime/status-counts
  env PATH="$p" "$JIG_BIN" status --refresh
  OUT=$(env PATH="$p" "$JIG_BIN" status --json 2>/dev/null)
  rm -rf "$stub_root" "$stub_bin"

  local needs page_cards json_cards kinds
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  page_cards=$(printf '%s\n' "$needs" | grep '^<div class="card">' \
    | sed 's/ <span class="badge warn">autopilot stopped<\/span>//' \
    | sed "s/&#39;/'/g; s/&lt;/</g; s/&gt;/>/g; s/&quot;/\"/g; s/&amp;/\\&/g" \
    | status_stop_ages_masked)
  : > kinds.txt
  # The page and the JSON are drawn moments apart, and a stop's age can cross
  # a minute between them.
  json_cards=$(_st_json_cards "$OUT" kinds.txt | status_stop_ages_masked)
  kinds=$(tr '\n' ' ' < kinds.txt)
  assert_eq "release-available upgrade-available phase-stopped autopilot-stopped gate-changed gate-waiting git-step pull-request-waiting pull-request-was-open pull-request-of-abandoned-task needs-consolidation wrong-base closed-unmerged worktree-kept knowledge-proposed sources-changed " "$kinds"
  assert_eq "$page_cards" "$json_cards"
  # The badge is the stopped kinds' and only theirs.
  assert_eq 2 "$(printf '%s\n' "$needs" | grep -c '<span class="badge warn">autopilot stopped</span>')"
  assert_contains "$needs" 'A phase run is waiting for you <span class="badge warn">autopilot stopped</span>'
  assert_contains "$needs" 'Autopilot stopped and is waiting for you <span class="badge warn">autopilot stopped</span>'
  assert_contains "$OUT" '"subject":{"type":"phase","id":"alpha/1"},"tasks":["ph-1","ph-2"]'
  assert_contains "$OUT" '"subject":{"type":"project","id":null},"tasks":[]'
}

# --- the queue in the report (jig_queue_place, jig_pause_request) ------------------

# _stq_setup [ids...] — an installed project with a filed task for each id.
_stq_setup() {
  local id
  fixture_jig_repo
  for id in "$@"; do
    fixture_task "$id" "task/$id" active
  done
}

# _stq_task_block <id> — the `task <id>` line of the plain status report in OUT,
# with the indented lines under it.
_stq_task_block() {
  printf '%s\n' "$OUT" | awk -v t="task $1 " '
    index($0, t) == 1 { on = 1; print; next }
    on && /^  / { print; next }
    { on = 0 }
  '
}

# --- the queue's advice (next-advice-readers; adr-20261022-the-next-task-is-advised-from-the-queue) ---

# _status_next_queue — an installed project with two filed tasks and a queue.
_status_next_queue() {
  fixture_jig_repo
  fixture_task a task/a active "class:T1"
  fixture_task b task/b active "class:T1"
  jig queue set a --priority 1 >/dev/null
  jig queue set b --priority 2 >/dev/null
}

# --- an upgrade's pull request (task upgrade-land) ----------------------------

# _st_upgrade_pr_repo — an installed project committed on main, no global jig
# on PATH, saved counts with nothing to decide, and a forge cache holding the
# lines given as arguments.
_st_upgrade_pr_repo() {
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init"
  PATH=$(_status_path_without_jig)
  mkdir -p .ai/runtime
  printf 'at: 2026-10-15T08:00:00Z\nproposals: 0\nsources_changed: 0\npending: 0\n' > .ai/runtime/status-counts
  printf '%s\n' "$@" > .ai/runtime/forge-cache
}

# --- the staging flow ------------------------------------------------------------

# --- the staging drift report (adr-20261112-the-staging-drift-report-is-read-from-git-by-branch-name)

# --- parked at the staging branch
# (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status)

# _st_park <id>... — fixture_staging_repo with the given tasks `ready`, as a
# ship leaves them.
_st_park() {
  local id
  fixture_staging_repo
  for id in "$@"; do
    sed 's/^status: active$/status: ready/' ".ai/workspace/tasks/$id/state" > s.tmp
    mv s.tmp ".ai/workspace/tasks/$id/state"
  done
}

# --- drafts: jig-idea conversations kept before there is a spec ---------------

# --- the per-user pr-review skill ---------------------------------------------
# (adr-20261112-the-pr-review-skill-is-installed-per-user)

# --- hook waivers (adr-20261114-a-person-waives-a-gate-hooks-refusal-for-one-task)

# --- waiting for you: autopilot runs stopped for a person ----------------------

# The land todo of a parked task, in both forms (approved, and "once it is
# approved"), prints no `--by human` command while the agent is on the task:
# its autopilot run is on, or a `jig task ship` waits for CI.
test_status_land_todo_names_no_by_human_command_while_the_agent_is_on_it() {
  local t
  t=$(printf '\t')
  _st_park never
  printf 'pr_url: https://forge.test/pr/5\n' >> .ai/workspace/tasks/never/state
  mkdir -p .ai/runtime
  printf '%s\n' "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}approved${t}-" > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"todo":"Land it: jig task land never --by human'
  printf 'autopilot: on\n' >> .ai/workspace/tasks/never/state
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" 'jig task land never --by human","url"'
  assert_contains "$OUT" '"todo":"Not yet: the agent is on it. A person lands it once that is settled'
  # A ship waiting for CI, on a pull request not yet approved.
  sed '/^autopilot:/d' .ai/workspace/tasks/never/state > s.tmp
  mv s.tmp .ai/workspace/tasks/never/state
  printf '%s\n' "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}waiting${t}bob" > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"todo":"Land it once it is approved: jig task land never --by human'
  mkdir -p .ai/runtime/shipping
  printf 'pid: %s\nsince: %s\ndeadline: %s\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(( $(date +%s) + 3600 ))" > .ai/runtime/shipping/never
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" '"todo":"Land it once it is approved: jig task land never --by human'
  assert_contains "$OUT" '"todo":"Not yet: the agent is on it. A person lands it once it is approved and that is settled'
  run env JIG_TERMINAL=0 "$JIG_BIN" status
  assert_not_contains "$OUT" "land never --by human"
}

# --- an answer at the human gate (adr-20261119-a-gate-takes-an-answer) --------

# _status_gate_task <id> — a started T3 task with a design that asks one question.
_status_gate_task() {
  jig task new "$1" --class T3 --goal "The goal." >/dev/null
  jig task start "$1" >/dev/null
  cat > ".ai/workspace/tasks/$1/design.md" <<'DESIGN'
# Design

## Gate questions

### Which card?
- the gate card
- the stop card
Recommended: the first.
DESIGN
}

test_status_json_gate_items_carry_the_questions_and_the_last_answer() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_gate_task g-1
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"kind":"gate-waiting"'
  assert_contains "$OUT" '"stopped_at":null,"questions":[{"question":"Which card?","context":null,"options":["the gate card","the stop card"],"recommendation":"the first."}],"answer":null'
  # Approved and the design moves: `changed` carries the same fields.
  jig task gate g-1 approved >/dev/null
  printf '\nmore\n' >> .ai/workspace/tasks/g-1/design.md
  run jig status --json
  assert_contains "$OUT" '"kind":"gate-changed"'
  assert_contains "$OUT" '"stopped_at":null,"questions":[{"question":"Which card?"'
}

test_status_json_has_no_gate_item_for_an_answered_gate_and_asks_again_after_a_rewrite() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_gate_task g-1
  jig task gate g-1 answered --answer "the stop card" >/dev/null
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "gate-waiting"
  assert_not_contains "$OUT" "gate-changed"
  # The agent rewrites the design: the item is back, with the old answer.
  printf '\nrewritten\n' >> .ai/workspace/tasks/g-1/design.md
  run jig status --json
  assert_contains "$OUT" '"kind":"gate-waiting"'
  assert_contains "$OUT" '"answer":{"text":"the stop card","at":"'
}

# An attended run stopped at the gate is shown as the gate: the card the
# decision (approve or answer) closes, with the time the run stopped.
test_status_json_an_attended_stop_at_the_gate_is_the_gate_item() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_gate_task g-1
  jig task autopilot g-1 start >/dev/null
  jig task autopilot g-1 stop --reason "design waits at the gate" >/dev/null
  sed "s/^[^	]*	stop	/2026-01-01T00:00:00Z	stop	/" .ai/workspace/tasks/g-1/autopilot > .ai/runtime/ap.tmp
  mv .ai/runtime/ap.tmp .ai/workspace/tasks/g-1/autopilot
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "autopilot-stopped"
  assert_contains "$OUT" '"kind":"gate-waiting"'
  assert_contains "$OUT" '"detail":"stopped '
  assert_contains "$OUT" '"stopped_at":"2026-01-01T00:00:00Z","questions":[{"question":"Which card?"'
  # Answering at the gate answers the stop: neither card is left.
  jig task gate g-1 answered --answer "the stop card" >/dev/null
  run jig status --json
  assert_not_contains "$OUT" "autopilot-stopped"
  assert_not_contains "$OUT" "gate-waiting"
  # Approving after the answer closes the gate; the run waits for a free slot.
  jig task gate g-1 approved >/dev/null
  run jig status --json
  assert_not_contains "$OUT" '"kind":"gate-'
  assert_not_contains "$OUT" "autopilot-stopped"
}

test_status_json_an_attended_stop_after_the_gate_keeps_its_own_card() {
  fixture_jig_repo
  _status_gate_task g-1
  jig task gate g-1 approved >/dev/null
  printf 'The design moved.\n' >> .ai/workspace/tasks/g-1/design.md
  jig task autopilot g-1 start >/dev/null
  jig task autopilot g-1 stage review >/dev/null
  jig task autopilot g-1 stop --reason "review wants a change" >/dev/null
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"kind":"autopilot-stopped"'
  assert_not_contains "$OUT" "gate-changed"
  assert_not_contains "$OUT" "gate-waiting"
}

test_status_json_an_attended_stop_in_the_design_stage_is_the_gate_item_after_a_change() {
  fixture_jig_repo
  _status_gate_task g-1
  jig task gate g-1 approved >/dev/null
  printf 'The design moved.\n' >> .ai/workspace/tasks/g-1/design.md
  jig task autopilot g-1 start >/dev/null
  jig task autopilot g-1 stage design >/dev/null
  jig task autopilot g-1 stop --reason "design changed" >/dev/null
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"kind":"gate-changed"'
  assert_not_contains "$OUT" "autopilot-stopped"
}

# --- kept for the other ports' parity tests, now retired ----------------------
#
# They stayed because the parity tests of `jig context`, `jig queue`, `jig spec` and `jig knowledge` recorded them from
# this file; they still hold the bash Jig (adr-20261210-parity-is-retired-after-its-last-run).

test_status_a_dropped_draft_is_no_longer_counted() {
  fixture_jig_repo
  printf 'a conversation\n' > in.md
  jig spec draft write idea-a --from in.md >/dev/null
  jig spec draft drop idea-a >/dev/null

  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "drafts:"
}

# A worktree cut before a task of the spec merged still reads that task's item as
# unchecked, while the base holds the checkmark: the command status would advise
# reads the base and finds nothing to check there. Only an item unchecked in both is
# named, in `jig status` and `jig spec list` alike.
test_status_does_not_name_a_checkmark_the_base_already_holds() {
  fixture_jig_repo
  mkdir -p .ai/specs/idea-a
  printf '# Idea A\n' > .ai/specs/idea-a/spec.md
  # shellcheck disable=SC2016 # backticked task ids, literal
  printf '%s\n' '## Phase 1 — One' '' '- [ ] `t-a` — first' '- [ ] `t-b` — second' \
    > .ai/specs/idea-a/roadmap.md
  # The worktree reads a project that is installed: the whole snapshot is committed.
  git add -A
  git commit -q -m "spec"
  git worktree add -q ../wt-base-holds -b wt
  # shellcheck disable=SC2016 # backticked task ids, literal
  printf '%s\n' '## Phase 1 — One' '' '- [x] `t-a` — first' '- [ ] `t-b` — second' \
    > .ai/specs/idea-a/roadmap.md
  git add -A .ai/specs
  git commit -q -m "check t-a"
  mkdir -p .ai/runtime
  {
    printf -- '--- run 2026-11-18T14:00:00Z forge=github\n'
    printf '2026-11-18T14:40:30Z task=t-a status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true\n'
    printf '2026-11-18T14:40:31Z task=t-b status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true\n'
    printf -- '--- run 2026-11-19T09:00:00Z forge=github\n'
  } > .ai/runtime/housekeeping.log
  cd ../wt-base-holds || return 1
  run jig status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "roadmap behind: idea-a — 1 merged but unchecked (jig spec item check idea-a --merged)"
  run jig spec list
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "roadmap 2/2 done, 0 filed, fog 0, 1 merged but unchecked"
  # The base has no more to check once t-b is checked there too.
  cd - >/dev/null || return 1
  # shellcheck disable=SC2016 # backticked task ids, literal
  printf '%s\n' '## Phase 1 — One' '' '- [x] `t-a` — first' '- [x] `t-b` — second' \
    > .ai/specs/idea-a/roadmap.md
  git add -A .ai/specs
  git commit -q -m "check t-b"
  cd ../wt-base-holds || return 1
  run jig status
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "roadmap behind"
  run jig spec list
  assert_not_contains "$OUT" "merged but unchecked"
}

test_status_in_a_worktree_counts_the_main_checkouts_drafts() {
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init snapshot"
  printf 'a conversation\n' > in.md
  jig spec draft write idea-a --from in.md >/dev/null
  local wt="$JIG_TEST_TMP.wt"
  git worktree add -q -b side "$wt" >/dev/null 2>&1 || fail "could not add a worktree"
  cd "$wt" || fail "no worktree"

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "drafts: 1 (jig spec draft list)"
}

test_status_omits_sources_changed_line_when_nothing_changed() {
  fixture_jig_repo
  mkdir -p docs
  printf 'line one\n' > docs/x.md
  git add docs/x.md
  git commit -q -m "add docs/x.md"
  jig knowledge new convention stub --source docs/x.md --proposed --domains a >/dev/null
  jig knowledge accept convention-stub >/dev/null

  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "sources changed:"
}

test_status_page_reads_the_phases_of_an_open_epic_from_its_branch() {
  status_epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic idea-x >/dev/null
  git checkout -q epic/idea-x
  printf '%s\n' '' '## Phase 9 — On the epic' '' '- [x] done there' >> .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "progress on the epic"
  git checkout -q main

  run jig status --html
  assert_eq 0 "$RC"
  local specs
  specs=$(status_page_section "$(cat .ai/runtime/status.html)" specs)
  assert_contains "$specs" '<p class="muted">From epic/idea-x.</p>'
  assert_contains "$specs" '<tr><td>9</td><td>On the epic</td>'
}

test_status_prints_the_queue_advice_when_a_queue_exists() {
  local want
  _status_next_queue
  run jig queue next
  assert_eq 0 "$RC" "$OUT"
  want=$(printf '%s\n' "$OUT" | sed -n 1p)
  assert_contains "$want" "next: task:a — "
  run jig status
  assert_eq 0 "$RC" "$OUT"
  assert_eq 1 "$(printf '%s\n' "$OUT" | grep -c '^next: ')"
  assert_eq "$want" "$(printf '%s\n' "$OUT" | grep '^next: ')"
  # After the task lines, before the current task.
  assert_eq "next: " "$(printf '%s\n' "$OUT" | grep -A1 '^task b ' | sed -n 2p | cut -c1-6)"
}

# The count printed by `jig status` and the listing printed by `jig knowledge
# proposed` are backed by the same km_is_proposed helper (see knowledge.sh);
# this pins that they never disagree about how many documents are proposed.
test_status_proposal_count_matches_knowledge_proposed_listing() {
  fixture_jig_repo
  jig knowledge new feature one >/dev/null
  jig knowledge new feature two >/dev/null
  jig knowledge new feature three >/dev/null
  sed 's/^status: active/status: proposed/' .ai/knowledge/features/one.md \
    > .ai/knowledge/features/one.md.new
  mv .ai/knowledge/features/one.md.new .ai/knowledge/features/one.md
  sed 's/^status: active/status: proposed/' .ai/knowledge/features/two.md \
    > .ai/knowledge/features/two.md.new
  mv .ai/knowledge/features/two.md.new .ai/knowledge/features/two.md
  # "three" stays active on purpose, so the count has to actually filter by
  # status rather than counting every document under .ai/knowledge/features.

  run jig status
  assert_eq 0 "$RC"
  local status_count
  status_count=$(printf '%s\n' "$OUT" | sed -n 's/^proposals: \([0-9]\{1,\}\) awaiting decision.*/\1/p')
  assert_eq "2" "$status_count" "status proposal count"

  run jig knowledge proposed
  assert_eq 0 "$RC"
  local listed_count
  listed_count=$(printf '%s\n' "$OUT" | grep -c '^proposed:  ')
  assert_eq "$status_count" "$listed_count" "status count vs knowledge proposed listing"
}

test_status_queue_without_a_queue_shows_no_place() {
  _stq_setup a
  run jig status
  assert_eq 0 "$RC" "$OUT"
  assert_eq "task a class= status=active" "$(_stq_task_block a)"
  run jig context --task a --files x
  assert_not_contains "$OUT" "queue:"
}

test_status_reports_proposal_count() {
  fixture_jig_repo
  jig knowledge new feature one >/dev/null
  jig knowledge new feature two >/dev/null
  sed 's/^status: active/status: proposed/' .ai/knowledge/features/one.md \
    > .ai/knowledge/features/one.md.new
  mv .ai/knowledge/features/one.md.new .ai/knowledge/features/one.md
  sed 's/^status: active/status: proposed/' .ai/knowledge/features/two.md \
    > .ai/knowledge/features/two.md.new
  mv .ai/knowledge/features/two.md.new .ai/knowledge/features/two.md

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "proposals: 2 awaiting decision (jig knowledge proposed)"
  assert_not_contains "$OUT" "proposals: none"
}

test_status_reports_sources_changed_count() {
  fixture_jig_repo
  mkdir -p docs
  printf 'line one\n' > docs/x.md
  git add docs/x.md
  git commit -q -m "add docs/x.md"
  jig knowledge new convention stub --source docs/x.md --proposed --domains a >/dev/null
  jig knowledge accept convention-stub >/dev/null
  printf 'line two\n' >> docs/x.md

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "sources changed: 1 (jig knowledge sources)"
}

test_status_shows_epic_branch_missing() {
  status_epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  # The Epic: line reached main, but the branch itself was never cut.

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "epic: idea-x on epic/idea-x, branch missing"
}

# An unattended run at its repair limit is resumed by nothing; once a person
# takes it over the card goes, the task is a row again, and a design that
# changed still waits at its gate (adr-20261108-a-person-takes-over-a-stopped-run).
test_status_page_a_handed_over_run_stops_waiting_and_its_gate_does_not() {
  fixture_jig_repo
  printf 'autopilot.unattended: true\n' >> .ai/config.local.yaml
  jig task new run-1 --class T3 --goal "The goal." >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start >/dev/null
  printf '# design\n' > .ai/workspace/tasks/run-1/design.md
  jig task gate run-1 approved --by agent >/dev/null
  jig task autopilot run-1 repair --reason r1 >/dev/null
  jig task autopilot run-1 repair --reason r2 >/dev/null
  jig task autopilot run-1 repair --reason r3 >/dev/null 2>&1 || true
  printf '# design\n\nrevised\n' > .ai/workspace/tasks/run-1/design.md
  jig status --html >/dev/null
  local page needs
  page=$(cat .ai/runtime/status.html)
  needs=$(status_page_section "$page" needs)
  assert_contains "$needs" "Autopilot stopped and is waiting for you"
  assert_contains "$needs" "Nothing resumes this run: it ships a draft. To finish the task yourself, tell the agent in this task&#39;s session; it hands the run over to you."

  jig task autopilot run-1 handover --by human --answer "mine now" >/dev/null
  jig status --html >/dev/null
  page=$(cat .ai/runtime/status.html)
  needs=$(status_page_section "$page" needs)
  assert_not_contains "$needs" "Autopilot stopped and is waiting for you"
  assert_contains "$needs" "A design changed after you approved it"
  assert_contains "$(status_page_section "$page" tasks)" '<span class="badge">taken over by a person</span> <span class="badge warn">design changed after approval</span>'
}

test_status_does_not_resolve_knowledge_for_the_receipt() {
  fixture_jig_repo
  jig task new TASK-1 --class T2 >/dev/null
  jig task start TASK-1 >/dev/null
  jig task receipt TASK-1 --stage review >/dev/null
  _status_context_tripwire

  run "$TRIPWIRE/scripts/jig" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task TASK-1 class=T2 status=active"
  assert_not_contains "$OUT" "review=stale"
  assert_eq "no" "$([ -e "$TRIPWIRE/context-ran" ] && echo yes || echo no)"

  # The full check, the one the gates use, does resolve it and still says current.
  run "$TRIPWIRE/scripts/jig" task receipt TASK-1 --check
  assert_eq "yes" "$([ -e "$TRIPWIRE/context-ran" ] && echo yes || echo no)"
  rm -rf "$TRIPWIRE"
}

test_status_json_origin_behind_raises_an_item_that_names_the_command() {
  _st_origin_repo
  _st_origin_advance
  git fetch -q origin
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '"behind":1,"ahead":0}}}'
  assert_contains "$OUT" '{"kind":"base-behind-origin","subject":{"type":"project","id":null},"tasks":[],"title":"This checkout is behind origin","detail":"main is 1 commit(s) behind origin/main, as of the fetch at '
  assert_contains "$OUT" '"todo":"jig refresh","url":null}'
  # What the command does clears it.
  run jig refresh
  assert_eq 0 "$RC"
  _st_json
  assert_not_contains "$OUT" 'base-behind-origin'
  assert_contains "$OUT" '"behind":0,"ahead":0}}}'
}

test_status_page_shows_a_design_waiting_at_its_gate_until_it_is_approved() {
  fixture_jig_repo
  jig task new big --class T3 --goal "The goal." >/dev/null
  jig task start big >/dev/null
  run jig status --html
  assert_not_contains "$(cat .ai/runtime/status.html)" "A design is waiting" "no design yet, nothing to decide"

  printf '# Design\n' > .ai/workspace/tasks/big/design.md
  run jig status --html
  assert_contains "$(status_page_section "$(cat .ai/runtime/status.html)" needs)" \
    "A design is waiting for your decision</h3><p><code>big</code>"

  jig task gate big approved >/dev/null
  local page
  page=$(cat .ai/runtime/status.html)
  assert_not_contains "$page" "A design is waiting"
  assert_contains "$page" '<span class="badge ok">design approved</span>'

  printf 'changed\n' >> .ai/workspace/tasks/big/design.md
  run jig status --html
  assert_contains "$(cat .ai/runtime/status.html)" "A design changed after you approved it"
}

test_status_page_and_text_say_a_gate_is_answered() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_gate_task g-1
  jig task gate g-1 answered --answer "the stop card" >/dev/null
  run jig status --html
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$(cat .ai/runtime/status.html)" "answer at the gate, waiting for the agent"
  assert_not_contains "$(cat .ai/runtime/status.html)" "A design is waiting for your decision"
}

test_status_page_says_not_checked_where_it_did_not_look_at_the_knowledge() {
  fixture_jig_repo
  jig task new TASK-1 --class T2 >/dev/null
  jig task start TASK-1 >/dev/null
  jig task receipt TASK-1 --stage review >/dev/null

  run jig status --html
  assert_eq 0 "$RC"
  assert_contains "$(cat .ai/runtime/status.html)" "not checked"
  assert_not_contains "$(cat .ai/runtime/status.html)" ">current<"
}

test_status_html_shows_findings_lines_and_every_receipt_state() {
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init snapshot"
  jig task new blocked --class T2 >/dev/null
  jig task new reviewed --class T2 >/dev/null
  jig task start reviewed >/dev/null
  jig task receipt reviewed --stage review >/dev/null
  jig task new t4-unreviewed --class T4 >/dev/null
  jig task new t2-unreviewed --class T2 >/dev/null
  printf 'F1\tP1\topen\ta.sh:1\tsomething wrong\t2026-09-08\t\nF2\tP2\topen\tb.sh:2\tminor\t2026-09-08\t\nF3\tP0\tfixed\t-\tworse\t2026-09-08\t\n' \
    > .ai/workspace/tasks/blocked/findings
  cat > .ai/workspace/tasks/blocked/receipt <<'EOF2'
stage: review
reviewed_at: 2026-09-08
tree: 0000000000000000000000000000000000000000
base_commit: 0000000000000000000000000000000000000000
head: 0000000000000000000000000000000000000000
design: -
findings: -
EOF2

  run jig status --html
  assert_eq 0 "$RC"
  local page
  page=$(cat .ai/runtime/status.html)
  # The blocking lines exactly as _task_blocking_findings prints them; a P2
  # does not block and is not listed.
  assert_contains "$page" "<li><code>F1 P1 open a.sh:1</code></li>"
  assert_contains "$page" "<li><code>F3 P0 fixed -</code></li>"
  assert_not_contains "$page" "F2 P2"
  assert_contains "$page" "jig task findings blocked"
  # Receipt states as `jig task receipt --check` answers them.
  assert_contains "$page" '<span class="badge bad">stale (tree, findings, reviewed 2026-09-08)</span>'
  assert_contains "$page" '<span class="badge">not checked (knowledge not resolved; jig task receipt reviewed --check)</span>'
  assert_contains "$page" '<span class="badge bad">none (required for T4)</span>'
  assert_contains "$page" '<span class="badge">none</span>'
  assert_contains "$page" '<td class="id"><code>t2-unreviewed</code></td><td>T2</td><td>active</td><td><span class="muted">filed, not started</span></td><td class="muted">-</td>'
}

# The "Phase run" section: the waves and free slots are `spec plan`'s answer,
# the tasks are the page's own records.
test_status_page_shows_a_phase_run_with_its_waves_and_slots() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  cat > .ai/specs/alpha/roadmap.md <<'RM'
## Phase 1 — First

- [ ] `run-1` — Alpha — goal
- [ ] `run-2` — Bravo — goal

## Waves

1. Alpha; Bravo
RM
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task new run-2 --class T2 >/dev/null
  jig task start run-2 >/dev/null
  jig task autopilot run-1 start --phase alpha/1 >/dev/null

  run jig status --html
  assert_eq 0 "$RC"
  local phase
  phase=$(status_page_section "$(cat .ai/runtime/status.html)" phase-run)
  assert_contains "$phase" "<h2>Phase run</h2>"
  assert_contains "$phase" "<code>alpha</code> · phase 1"
  assert_contains "$phase" "wave 1 open"
  assert_contains "$phase" "1 of 2 slots free"
  assert_contains "$phase" "<code>run-1</code>"
  # run-2 has no phase run of its own: it is not in this section.
  assert_not_contains "$phase" "<code>run-2</code>"

  # Consolidated work gives its slot back and joins the ship queue.
  jig task receipt run-1 --stage review >/dev/null
  task_route_done run-1
  jig task set run-1 knowledge_consolidated true >/dev/null
  run jig status --html
  phase=$(status_page_section "$(cat .ai/runtime/status.html)" phase-run)
  assert_contains "$phase" "2 of 2 slots free"
  assert_contains "$phase" "waiting to ship"
}
