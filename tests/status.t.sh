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

test_status_marks_review_stale_for_a_task_with_a_stale_receipt() {
  fixture_jig_repo
  mkdir -p .ai/workspace/tasks/TASK-1
  cat > .ai/workspace/tasks/TASK-1/state <<'EOF'
task_id: TASK-1
branch: feature/TASK-1
class: T2
status: active
knowledge_consolidated: false
created_at: 2026-09-08
updated_at: 2026-09-08
EOF
  # A receipt whose tree cannot match anything real: any working tree makes
  # this stale, without depending on hashing the fixture's own files.
  cat > .ai/workspace/tasks/TASK-1/receipt <<'EOF'
stage: review
reviewed_at: 2026-09-08
tree: 0000000000000000000000000000000000000000
base_commit: 0000000000000000000000000000000000000000
head: 0000000000000000000000000000000000000000
design: -
findings: -
EOF

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task TASK-1 class=T2 status=active review=stale"
}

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

# The project's own installed version, read from the real JIG_VERSION rather
# than hardcoded, so this test does not drift the day the source bumps it.
_status_project_version() {
  sed -n 's/^JIG_VERSION="\(.*\)"/\1/p' "$JIG_HOME/scripts/lib/version.sh" | head -n 1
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

# _st_upgrade_item <global-version> — `jig status --json` with a global jig
# of that version on PATH; OUT holds the JSON, ITEM the upgrade-available
# item or nothing (task status-json-upgrade-available).
_st_upgrade_item() {
  local stub_root stub_bin path_dir
  stub_root=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stub.XXXXXX")
  stub_bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stubbin.XXXXXX")
  path_dir=$(_status_make_stub_global "$stub_root" "$stub_bin" "JIG_VERSION=\"$1\"")
  OUT=$(env PATH="$(_status_path_without_jig "$path_dir")" "$JIG_BIN" status --json 2>/dev/null)
  ITEM=$(printf '%s' "$OUT" | grep -o '{"kind":"upgrade-available"[^}]*}[^}]*}' || true)
  rm -rf "$stub_root" "$stub_bin"
}

# A program listing many projects learns from the JSON which need `jig
# upgrade`: the item names both versions, and only for an older project.
test_status_json_names_a_project_behind_this_machines_jig() {
  fixture_jig_repo
  local version
  version=$(_status_project_version)
  _st_upgrade_item 9.0.0
  assert_contains "$ITEM" '"subject":{"type":"project"'
  assert_contains "$ITEM" "\"detail\":\"this project runs $version; this machine has 9.0.0\""
  assert_contains "$ITEM" '"todo":"jig upgrade"'
  assert_contains "$OUT" "\"versions\":{\"from\":\"$version\",\"to\":\"9.0.0\"}"

  _st_upgrade_item "$version"
  assert_eq "" "$ITEM" "an up-to-date project was told to upgrade"
  _st_upgrade_item 0.0.1
  assert_eq "" "$ITEM" "a project newer than this machine was told to upgrade"
  _st_upgrade_item dev
  assert_eq "" "$ITEM" "a non-release global named a direction"
}

# _status_unrelease_stub <root> — one commit past the stub's release tag: the
# global framework is now code no release contains (X.Y.Z+<sha>).
_status_unrelease_stub() {
  printf 'past the tag\n' > "$1/past-the-tag.txt"
  git -C "$1" add -A
  git -C "$1" -c user.name=jig-tests -c user.email=tests@jig.invalid \
    commit -q --no-verify -m "past the tag"
}

# A release the project could upgrade to is a release; unreleased code is not
# something to offer.
test_status_json_offers_no_upgrade_to_an_unreleased_global() {
  fixture_jig_repo
  local stub_root stub_bin path_dir
  stub_root=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stub.XXXXXX")
  stub_bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stubbin.XXXXXX")
  path_dir=$(_status_make_stub_global "$stub_root" "$stub_bin" 'JIG_VERSION="9.0.0"')
  _status_unrelease_stub "$stub_root"

  OUT=$(env PATH="$(_status_path_without_jig "$path_dir")" "$JIG_BIN" status --json 2>/dev/null)
  assert_not_contains "$OUT" '"kind":"upgrade-available"'

  rm -rf "$stub_root" "$stub_bin"
}

# The project took unreleased code built on its number; the release it can
# upgrade to is measured from that number.
test_status_json_measures_a_project_with_unreleased_code_by_its_release_number() {
  fixture_jig_repo
  local version
  version=$(_status_project_version)
  sed "s/^jig\\.version: .*/jig.version: $version+abc1234/" .ai/manifest > manifest.tmp
  mv manifest.tmp .ai/manifest

  _st_upgrade_item 9.0.0
  assert_contains "$OUT" "\"versions\":{\"from\":\"$version\",\"to\":\"9.0.0\"}"
  assert_contains "$ITEM" "this project runs $version; this machine has 9.0.0"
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

test_status_reports_tasks_needing_consolidation() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  printf '2026-09-10T00:00:00Z task=t1 status=active remote=merged via=ancestry action=preserve flags=needs-consolidation\n' \
    > .ai/runtime/housekeeping.log

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "needs consolidation: 1 task(s)"
}

test_status_silent_about_consolidation_when_nothing_is_flagged() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  printf '2026-09-10T00:00:00Z task=t1 status=consolidated remote=merged via=ancestry action=purge\n' \
    > .ai/runtime/housekeeping.log

  run jig status
  assert_not_contains "$OUT" "needs consolidation"
}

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

test_status_marks_autopilot_on_for_a_running_task() {
  fixture_jig_repo
  mkdir -p .ai/workspace/tasks/TASK-1
  cat > .ai/workspace/tasks/TASK-1/state <<'EOF'
task_id: TASK-1
branch: feature/TASK-1
class: T2
status: active
knowledge_consolidated: false
autopilot: on
autopilot_repairs: 0
created_at: 2026-09-08
updated_at: 2026-09-08
EOF

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task TASK-1 class=T2 status=active autopilot=on"
}

test_status_marks_autopilot_stopped_for_a_stopped_run() {
  fixture_jig_repo
  mkdir -p .ai/workspace/tasks/TASK-1
  cat > .ai/workspace/tasks/TASK-1/state <<'EOF'
task_id: TASK-1
branch: feature/TASK-1
class: T2
status: active
knowledge_consolidated: false
autopilot: stopped
autopilot_repairs: 2
created_at: 2026-09-08
updated_at: 2026-09-08
EOF

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task TASK-1 class=T2 status=active autopilot=stopped"
}

test_status_omits_autopilot_marker_when_the_run_is_done() {
  fixture_jig_repo
  mkdir -p .ai/workspace/tasks/TASK-1
  cat > .ai/workspace/tasks/TASK-1/state <<'EOF'
task_id: TASK-1
branch: feature/TASK-1
class: T2
status: active
knowledge_consolidated: false
autopilot: done
autopilot_repairs: 0
created_at: 2026-09-08
updated_at: 2026-09-08
EOF

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task TASK-1 class=T2 status=active"
  assert_not_contains "$OUT" "autopilot="
}

test_status_reflects_a_real_autopilot_run_through_start_and_stop() {
  fixture_jig_repo
  jig task new TASK-1 --class T2 >/dev/null
  jig task start TASK-1 >/dev/null
  jig task autopilot TASK-1 start >/dev/null

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "autopilot=on"

  jig task autopilot TASK-1 stop --reason "human gate" >/dev/null
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "autopilot=stopped"
}

# --- the status page: `jig status --html` (.ai/specs/autopilot/, Phase 5) ------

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

# --- the Base column: the Task Base, or nothing -------------------------------
#
# The base is recorded by `jig task start` (_task_start_base) and by nothing
# else, and it is not always `git.base_branch`: a task linked to a spec with an
# open epic is cut from the epic. The page used to substitute the project
# default for a task that had not started, which shows a guess as a fact and
# can be the wrong branch. The text page and `jig task list` never did.

test_status_html_summary_flags_what_needs_attention() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  printf '2026-09-10T00:00:00Z task=t1 status=active remote=merged via=ancestry action=preserve flags=needs-consolidation\n' \
    > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  local page
  page=$(cat .ai/runtime/status.html)
  assert_contains "$page" '<div class="item attention"><dt>Needs consolidation</dt><dd>1</dd></div>'
  assert_contains "$page" '<div class="item"><dt>Worktrees kept</dt><dd>none</dd></div>'
  assert_contains "$page" '<div class="item"><dt>Knowledge awaiting decision</dt><dd>none</dd></div>'
}

test_status_html_shows_the_autopilot_state_the_text_report_shows() {
  fixture_jig_repo
  jig task new TASK-1 --class T2 >/dev/null
  jig task start TASK-1 >/dev/null
  run jig status --html
  # The badge, not the autopilot.git line every page carries.
  assert_not_contains "$(cat .ai/runtime/status.html)" "badge\">autopilot"
  assert_not_contains "$(cat .ai/runtime/status.html)" "badge warn\">autopilot"

  jig task autopilot TASK-1 start >/dev/null
  run jig status --html
  assert_eq 0 "$RC"
  assert_contains "$(cat .ai/runtime/status.html)" '<span class="badge">autopilot</span>'

  jig task autopilot TASK-1 stop --reason "human gate" >/dev/null
  run jig status --html
  assert_contains "$(cat .ai/runtime/status.html)" '<span class="badge warn">autopilot stopped</span>'
}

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

test_status_page_shows_a_stopped_run_first_with_its_reason() {
  fixture_jig_repo
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task new other --class T2 >/dev/null
  jig task autopilot run-1 start >/dev/null
  jig task autopilot run-1 stop --reason "which <db> to use & why" >/dev/null
  run jig status --html
  assert_eq 0 "$RC"
  local page needs
  page=$(cat .ai/runtime/status.html)
  needs=$(status_page_section "$page" needs | status_stop_ages_masked)
  assert_contains "$needs" 'Autopilot stopped and is waiting for you <span class="badge warn">autopilot stopped</span>'
  # The age leads and the reason follows a colon: the reason is prose written
  # once, at the stop, and nothing rechecks it. Read with the age appended it
  # claims to be true now, and a card was still saying "no pull request" hours
  # after one existed.
  assert_contains "$needs" "<code>run-1</code> · stopped <age>: which &lt;db&gt; to use &amp; why"
  assert_not_contains "$needs" "which &lt;db&gt; to use &amp; why ("
  assert_contains "$needs" "Answer from any session: jig task autopilot run-1 answer --answer &lt;text&gt;; the run resumes when a session with a free slot runs jig task autopilot run-1 resume (jig queue next lists it under resume first)."
  # Shown once: a stopped run is a card, not also a row under "Running now".
  assert_not_contains "$(status_page_section "$page" tasks)" "<code>run-1</code>"
}

# A task of a phase run has no session of its own: the coordinator started
# it, and the answer goes back there
# (adr-20260922-a-phase-run-is-coordinated).
test_status_page_sends_a_phase_runs_question_to_the_coordinator() {
  fixture_jig_repo
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start --phase alpha/1 >/dev/null
  jig task autopilot run-1 stop --reason "which index to add" >/dev/null
  run jig status --html
  assert_eq 0 "$RC"
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" 'A phase run is waiting for you <span class="badge warn">autopilot stopped</span>'
  assert_contains "$needs" "Answer from any session: jig task autopilot &lt;id&gt; answer --answer &lt;text&gt;; the coordinator resumes it."
  assert_not_contains "$needs" "the run resumes when a session"
}

# Several stops of one phase are one card: in a phase run the person is asked
# once, about the whole wave.
test_status_page_gathers_a_phases_stops_into_one_card() {
  fixture_jig_repo
  local t
  for t in run-1 run-2; do
    jig task new "$t" --class T2 >/dev/null
    jig task start "$t" >/dev/null
    jig task autopilot "$t" start --phase alpha/1 >/dev/null
    jig task autopilot "$t" stop --reason "question from $t" >/dev/null
  done
  run jig status --html
  local needs n
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs | status_stop_ages_masked)
  n=$(printf '%s\n' "$needs" | grep -c "A phase run is waiting for you" || true)
  assert_eq 1 "$n" "expected one card for the whole phase, got $n"
  # Each line carries its own stop's age, because a wave's tasks stop at
  # different moments and each reason is prose from that moment.
  assert_contains "$needs" "run-1 — stopped <age>: question from run-1"
  assert_contains "$needs" "run-2 — stopped <age>: question from run-2"
  assert_contains "$needs" "Answer each from any session: jig task autopilot &lt;id&gt; answer --answer &lt;text&gt;; the coordinator resumes them."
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

# No phase run, no section: the page does not grow one for every project.
test_status_page_has_no_phase_run_section_without_one() {
  fixture_jig_repo
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start >/dev/null
  run jig status --html
  assert_eq 0 "$RC"
  assert_not_contains "$(cat .ai/runtime/status.html)" "<h2>Phase run</h2>"
}

test_status_page_puts_a_stopped_run_before_a_design_at_its_gate() {
  fixture_jig_repo
  # Filed first, so the workspaces list it first.
  fixture_task a-gate task/a-gate active "class:T3"
  printf '# Design\n' > .ai/workspace/tasks/a-gate/design.md
  jig task new z-run --class T2 >/dev/null
  jig task start z-run >/dev/null
  jig task autopilot z-run start >/dev/null
  jig task autopilot z-run stop --reason "a question" >/dev/null
  run jig status --html
  local needs order
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  order=$(printf '%s\n' "$needs" | sed -n 's/.*<p><code>\([^<]*\)<.*/\1/p' | tr '\n' ' ')
  assert_eq "z-run a-gate " "$order"
}

test_status_page_shows_the_stage_and_repairs_of_a_running_autopilot() {
  fixture_jig_repo
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start >/dev/null
  run jig status --html
  assert_contains "$(cat .ai/runtime/status.html)" '<span class="badge">autopilot</span> starting'
  jig task autopilot run-1 stage implement >/dev/null
  jig task autopilot run-1 repair --reason "flaky test" >/dev/null
  # A stage reached minutes ago reads as such.
  printf '2026-01-01T00:00:00Z\tstage\tverify\n' >> .ai/workspace/tasks/run-1/autopilot
  run jig status --html
  local tasks
  tasks=$(status_page_section "$(cat .ai/runtime/status.html)" tasks)
  assert_contains "$tasks" '<span class="badge">autopilot</span> verify <span class="muted">for '
  assert_contains "$tasks" '<span class="muted">repairs 1/2</span>'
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

test_status_page_shows_a_finished_task_waiting_for_the_readers_git_step() {
  fixture_jig_repo
  fixture_task done-1 task/done-1 ready "class:T2" "knowledge_consolidated:true"
  fixture_task early task/early ready "class:T2"
  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "Ready for your step in git</h3><p><code>done-1</code> · agent.git: none"
  assert_contains "$needs" "Review the changes and commit them"
  # `ready` before the knowledge decision is still the agent's to finish.
  assert_not_contains "$needs" "<code>early</code>"

  printf 'agent.git: push\n' > .ai/config.local.yaml
  run jig status --html
  assert_contains "$(cat .ai/runtime/status.html)" "Open a pull request for the task&#39;s branch"
}

test_status_page_links_a_pull_request_jig_opened_and_one_housekeeping_saw() {
  fixture_jig_repo
  fixture_task shipped task/shipped ready "class:T2" "knowledge_consolidated:true" \
    "pr_url:https://example.com/o/r/pull/7"
  fixture_task waiting task/waiting consolidated "class:T2"
  fixture_task landed task/landed ready "class:T2" "knowledge_consolidated:true" \
    "pr_url:https://example.com/o/r/pull/8"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-22T00:00:00Z task=waiting status=consolidated remote=open via=forge action=preserve\n'
    printf '2026-09-22T00:00:00Z task=landed status=ready remote=merged via=forge action=preserve flags=needs-consolidation\n'
  } > .ai/runtime/housekeeping.log
  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" '<code>shipped</code> · opened by jig task ship</p><p><a href="https://example.com/o/r/pull/7">https://example.com/o/r/pull/7</a></p>'
  assert_contains "$needs" "<code>waiting</code> · open as of housekeeping at "
  # The two cards differ in what they claim, because they know different
  # things. jig opened `shipped`'s pull request itself, so the present tense
  # and the imperative are earned. `waiting`'s state is borrowed from a
  # housekeeping run that may be a cadence old -- it is stated in the past, and
  # the first thing it asks for is a refresh, not a merge.
  assert_contains "$needs" "A pull request is waiting for review or merge</h3><p><code>shipped</code>"
  assert_contains "$needs" "A pull request was open at the last housekeeping run</h3><p><code>waiting</code>"
  assert_contains "$needs" "Run jig housekeeping to refresh, or see it now: jig task pr-status waiting --json; then, if it is still open: jig task merge-pr waiting --by human"
  # Merged by housekeeping's last word: a task to close, not a pull request.
  assert_not_contains "$needs" "pull/8"
  assert_contains "$needs" "Merged: the task can be closed</h3><p><code>landed</code>"
  # Not the git step either: jig already opened the pull request.
  assert_not_contains "$needs" "Ready for your step in git</h3><p><code>shipped</code>"
}

# A stopped autopilot run is exactly the task that has just been shipped, so
# it is the likeliest of all to have a pull request. The card was collected at
# the end of the loop that builds this section, after the branch for a stopped
# run ends the iteration, and the page showed no pull request at all while
# telling the reader to go and open one.
test_status_page_links_the_pull_request_of_a_task_whose_autopilot_stopped() {
  fixture_jig_repo
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start >/dev/null
  jig task autopilot run-1 stop --reason "say which base to land on" >/dev/null
  # `task set` refuses pr_url: only `task ship` writes it, from the forge.
  printf 'pr_url: https://example.com/o/r/pull/9\n' >> .ai/workspace/tasks/run-1/state

  run jig status --html
  assert_eq 0 "$RC"
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "Autopilot stopped and is waiting for you"
  assert_contains "$needs" "A pull request is waiting for review or merge</h3><p><code>run-1</code>"
  assert_contains "$needs" '<a href="https://example.com/o/r/pull/9">https://example.com/o/r/pull/9</a>'
}

# The same for a stop held back for a phase run: that branch ends the
# iteration too.
test_status_page_links_the_pull_request_of_a_phase_runs_stopped_task() {
  fixture_jig_repo
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start --phase alpha/1 >/dev/null
  jig task autopilot run-1 stop --reason "say which base to land on" >/dev/null
  printf 'pr_url: https://example.com/o/r/pull/10\n' >> .ai/workspace/tasks/run-1/state

  run jig status --html
  assert_eq 0 "$RC"
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "A phase run is waiting for you"
  assert_contains "$needs" "A pull request is waiting for review or merge</h3><p><code>run-1</code>"
  assert_contains "$needs" '<a href="https://example.com/o/r/pull/10">https://example.com/o/r/pull/10</a>'
}

test_status_page_shows_what_housekeeping_left_for_a_person() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  {
    printf -- '--- run 2026-09-01T00:00:00Z forge=github\n'
    printf '2026-09-01T00:00:00Z task=old status=ready remote=merged via=forge action=preserve flags=needs-consolidation\n'
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-22T00:00:00Z task=wb status=ready remote=unknown via=forge action=preserve flags=wrong-base\n'
    printf '2026-09-22T00:00:00Z task=wk status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
    printf '2026-09-22T00:00:00Z task=cl status=active remote=closed via=forge action=preserve flags=abandoned?\n'
  } > .ai/runtime/housekeeping.log
  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "The work landed on a different branch than planned</h3><p><code>wb</code>"
  assert_contains "$needs" "A worktree was kept because it still holds work</h3><p><code>wk</code>"
  assert_contains "$needs" "The pull request was closed without merging</h3><p><code>cl</code>"
  # Only the last run counts.
  assert_not_contains "$needs" "<code>old</code>"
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

test_status_forgets_a_consolidation_flag_the_task_state_disproves() {
  fixture_jig_repo
  # Both were flagged by the same run, by the same line. Only one of them has
  # been closed since.
  fixture_task closed-since task/closed-since consolidated "class:T2"
  fixture_task open-still task/open-still active "class:T2"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=closed-since status=active remote=merged via=forge action=preserve flags=needs-consolidation\n'
    printf '2026-09-25T12:00:00Z task=open-still status=active remote=merged via=forge action=preserve flags=needs-consolidation\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  local page needs
  page=$(cat .ai/runtime/status.html)
  needs=$(status_page_section "$page" needs)
  assert_not_contains "$needs" "Merged: the task can be closed</h3><p><code>closed-since</code>"
  assert_contains "$needs" "Merged: the task can be closed</h3><p><code>open-still</code>"
  # The counts name the same tasks as the cards, in both reports: a reader
  # sent to look for a second task would find nothing.
  assert_contains "$page" '<dt>Needs consolidation</dt><dd>1</dd>'
  run jig status
  assert_contains "$OUT" "needs consolidation: 1 task(s)"
}

test_status_card_for_an_archived_task_that_merged_says_to_unarchive_first() {
  fixture_jig_repo
  fixture_task shelved task/shelved archived "class:T2" "archived_from:active" "archived_reason:stale"
  fixture_task open-still task/open-still active "class:T2"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=shelved status=archived remote=merged via=forge action=preserve flags=needs-consolidation\n'
    printf '2026-09-25T12:00:00Z task=open-still status=active remote=merged via=forge action=preserve flags=needs-consolidation\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "<code>shelved</code>"
  assert_contains "$needs" "<code>open-still</code>"
  assert_contains "$needs" "It is archived: run jig task unarchive shelved, then tell the agent to close it (jig-consolidate)."
  assert_contains "$needs" "Tell the agent to close this task (jig-consolidate)."
  assert_not_contains "$needs" "unarchive open-still"
  run jig status
  assert_contains "$OUT" "needs consolidation: 2 task(s)"
}

test_status_forgets_a_worktree_flag_once_that_worktree_is_gone() {
  fixture_jig_repo
  local here
  here=$(pwd)
  mkdir -p .ai/runtime "$here/kept-tree"
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=still-there worktree=%s/kept-tree action=keep reason=uncommitted-changes\n' "$here"
    printf '2026-09-25T12:00:00Z task=still-there status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
    printf '2026-09-25T12:00:00Z task=deleted-by-hand worktree=%s/no-such-tree action=keep reason=uncommitted-changes\n' "$here"
    printf '2026-09-25T12:00:00Z task=deleted-by-hand status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  local page needs
  page=$(cat .ai/runtime/status.html)
  needs=$(status_page_section "$page" needs)
  assert_contains "$needs" "A worktree was kept because it still holds work</h3><p><code>still-there</code>"
  assert_not_contains "$needs" "<code>deleted-by-hand</code>"
  assert_contains "$page" '<dt>Worktrees kept</dt><dd>1</dd>'
  run jig status
  assert_contains "$OUT" "worktrees kept: 1 task(s)"
}

test_status_forgets_a_closed_pull_request_flag_once_the_task_is_abandoned() {
  fixture_jig_repo
  # housekeeping_decide drops this flag for a task already abandoned
  # (abandoned:closed) — it would ask a question that has been answered. The
  # page said it anyway until the next run.
  fixture_task answered task/answered abandoned "class:T2"
  fixture_task unanswered task/unanswered active "class:T2"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=answered status=active remote=closed via=forge action=preserve flags=abandoned?\n'
    printf '2026-09-25T12:00:00Z task=unanswered status=active remote=closed via=forge action=preserve flags=abandoned?\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_not_contains "$needs" "The pull request was closed without merging</h3><p><code>answered</code>"
  assert_contains "$needs" "The pull request was closed without merging</h3><p><code>unanswered</code>"
}

test_status_treats_an_archived_task_as_answered_for_a_closed_pull_request_but_not_for_consolidation() {
  fixture_jig_repo
  # An archived task is out of the work, so "abandoned?" is answered; its merged
  # work still needs closing (adr-20261027-a-task-nobody-finished-is-archived-not-purged).
  fixture_task shelved task/shelved archived "class:T2" "archived_at:2026-10-01" "archived_reason:stale" "archived_from:active"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=shelved status=active remote=closed via=forge action=preserve flags=abandoned?\n'
    printf '2026-09-25T12:00:00Z task=shelved status=active remote=merged via=forge action=preserve flags=needs-consolidation\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_not_contains "$needs" "The pull request was closed without merging</h3><p><code>shelved</code>"
  assert_contains "$needs" "Merged: the task can be closed</h3><p><code>shelved</code>"
}

test_status_forgets_a_consolidation_card_for_an_archived_abandoned_or_absorbed_task() {
  fixture_jig_repo
  # Housekeeping no longer flags these (housekeeping_decide), and a log line
  # from a run before must not keep their card.
  fixture_task let-go task/let-go archived "class:T2" "archived_reason:abandoned" "archived_from:abandoned"
  fixture_task taken-over task/taken-over archived "class:T2" "archived_reason:absorbed" "archived_from:active"
  fixture_task shelved task/shelved archived "class:T2" "archived_reason:stale" "archived_from:active"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=let-go status=archived remote=merged via=forge action=preserve flags=needs-consolidation\n'
    printf '2026-09-25T12:00:00Z task=taken-over status=archived remote=merged via=forge action=preserve flags=needs-consolidation\n'
    printf '2026-09-25T12:00:00Z task=shelved status=archived remote=merged via=forge action=preserve flags=needs-consolidation\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_not_contains "$needs" "<code>let-go</code>"
  assert_not_contains "$needs" "<code>taken-over</code>"
  assert_contains "$needs" "<code>shelved</code>"
  run jig status
  assert_contains "$OUT" "needs consolidation: 1 task(s)"
}

test_status_still_borrows_what_only_the_forge_knows() {
  fixture_jig_repo
  # Closed exactly like the task whose consolidation card disappears above,
  # and this card stays: where the work landed cannot be read off this disk.
  # The cut is the cost of the answer, not the kind of card.
  fixture_task landed-elsewhere task/landed-elsewhere consolidated "class:T2"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=landed-elsewhere status=ready remote=unknown via=forge action=preserve flags=wrong-base\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  local page needs
  page=$(cat .ai/runtime/status.html)
  needs=$(status_page_section "$page" needs)
  assert_contains "$needs" "The work landed on a different branch than planned</h3><p><code>landed-elsewhere</code>"
  # Still stamped with the run it was borrowed from.
  assert_contains "$needs" "<code>landed-elsewhere</code> · housekeeping at "
  assert_contains "$page" '<dt>Landed on the wrong base</dt><dd>1</dd>'
  run jig status
  assert_contains "$OUT" "wrong base: 1 task(s)"
}

test_status_keeps_a_flag_it_has_no_way_to_check() {
  fixture_jig_repo
  # A recheck may only contradict, never invent. No workspace for the first
  # task, and no `worktree=` line for the second: the page cannot tell, so it
  # goes on saying what the run said.
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=no-workspace status=ready remote=merged via=forge action=preserve flags=needs-consolidation\n'
    printf '2026-09-25T12:00:00Z task=no-path-logged status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "Merged: the task can be closed</h3><p><code>no-workspace</code>"
  assert_contains "$needs" "A worktree was kept because it still holds work</h3><p><code>no-path-logged</code>"
}

test_status_asks_you_to_close_the_pull_request_of_a_task_you_abandoned() {
  fixture_jig_repo
  # `task abandon` never touches the forge, so the pull request stays open and
  # the flag is right. The ask was not: it told the reader to merge work
  # nobody wants. `consolidated` beside it keeps the merge ask, which is the
  # half of this that must not move.
  fixture_task given-up task/given-up abandoned "class:T2"
  fixture_task closed-clean task/closed-clean consolidated "class:T2"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=given-up status=abandoned remote=open via=forge action=preserve\n'
    printf '2026-09-25T12:00:00Z task=closed-clean status=consolidated remote=open via=forge action=preserve\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  local needs abandoned_card
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "A pull request was open for a task you abandoned</h3><p><code>given-up</code>"
  assert_contains "$needs" "close on the forge what is still open, or reopen the task"
  # The card that replaced the wrong one must not carry the wrong ask -- and
  # must not claim in the present tense what it borrowed: the page knows the
  # task was abandoned, not that the pull request is open right now. It is as
  # borrowed as the card below it and says so the same way.
  abandoned_card=$(printf '%s\n' "$needs" | grep 'task you abandoned')
  assert_not_contains "$abandoned_card" "review and merge"
  assert_not_contains "$abandoned_card" "Review it and merge it"
  assert_not_contains "$abandoned_card" "is still open for a task"
  assert_contains "$abandoned_card" "It may have been closed or merged since"
  # Still borrowed: only the forge knows the pull request is open.
  assert_contains "$needs" "<code>given-up</code> · open as of housekeeping at "
  # A closed task with an open pull request is not the same thing, and keeps
  # the merge ask.
  assert_contains "$needs" "A pull request was open at the last housekeeping run</h3><p><code>closed-clean</code>"
}

test_status_drops_the_open_pull_request_of_a_task_closed_since_the_run() {
  fixture_jig_repo
  # Closing a task with a pr_url needs the forge to answer `merged`
  # (_task_close_refusal), so a task the run saw unclosed and that is closed
  # now had its pull request merged: the run's `open` is stale.
  fixture_task merged-since task/merged-since consolidated "class:T1" \
    "pr_url:https://example.com/o/r/pull/11"
  # The run already saw it closed: that close may predate the gate, and the
  # forge still called the pull request open after it. Kept.
  fixture_task closed-before task/closed-before consolidated "class:T1" \
    "pr_url:https://example.com/o/r/pull/12"
  # No pr_url: the close never asked the forge. Kept.
  fixture_task no-url task/no-url consolidated "class:T1"
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-11-10T19:53:53Z task=merged-since status=ready remote=open via=forge action=preserve\n'
    printf '2026-11-10T19:53:53Z task=closed-before status=consolidated remote=open via=forge action=preserve\n'
    printf '2026-11-10T19:53:53Z task=no-url status=ready remote=open via=forge action=preserve\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_not_contains "$needs" "<code>merged-since</code>"
  assert_not_contains "$needs" "pull/11"
  assert_contains "$needs" "A pull request was open at the last housekeeping run</h3><p><code>closed-before</code>"
  assert_contains "$needs" "A pull request was open at the last housekeeping run</h3><p><code>no-url</code>"

  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_not_contains "$OUT" '"id":"merged-since"'
  assert_contains "$OUT" '"kind":"pull-request-was-open","subject":{"type":"task","id":"closed-before"}'
  assert_contains "$OUT" '"kind":"pull-request-was-open","subject":{"type":"task","id":"no-url"}'
}

test_status_asks_nothing_about_a_bad_id_on_the_pull_request_path_either() {
  fixture_jig_repo
  # The sister of the guard in _hklog_recheck, and it needs its own stand:
  # that one is reached through `flags=`, this one through ` remote=open `,
  # and a test of the first says nothing about the second. Both readings here
  # -- pr_url and status -- run on ids that came out of the log.
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=../evil status=active remote=open via=forge action=preserve\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  assert_eq 0 "$RC"
  # run() folds stderr into OUT, so a refusal shows up here either way. An
  # unguarded read would take task_dir into jig_die, which redraws the page
  # in the middle of drawing it.
  assert_not_contains "$OUT" "invalid task id"
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "A pull request was open at the last housekeeping run"
}

test_status_asks_nothing_about_an_id_the_log_should_not_hold() {
  fixture_jig_repo
  # A report may not fail on a peer's data, and `task_dir` dies on an id like
  # this -- through jig_die, which redraws the page being drawn. The card is
  # kept and nothing is said on stderr.
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=../evil status=active remote=merged via=forge action=preserve flags=needs-consolidation\n'
  } > .ai/runtime/housekeeping.log

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "needs consolidation: 1 task(s)"
  # run() folds stderr into OUT, so this catches the refusal either way.
  assert_not_contains "$OUT" "invalid task id"
}

test_status_reads_a_kept_worktree_path_that_holds_spaces() {
  fixture_jig_repo
  # The log writes the path unquoted, so it cannot be read as a field. Read
  # that way this path comes back truncated, is not a directory, and the card
  # would vanish although the worktree is right there.
  local here
  here=$(pwd)
  mkdir -p .ai/runtime "$here/tree with spaces"
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=spaced worktree=%s/tree with spaces action=keep reason=uncommitted-changes\n' "$here"
    printf '2026-09-25T12:00:00Z task=spaced status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "A worktree was kept because it still holds work</h3><p><code>spaced</code>"
}

test_status_does_not_take_one_task_id_for_another_it_begins_with() {
  fixture_jig_repo
  # `task=wk` must not answer for `task=wk2`: the id is matched on the whole
  # field. Read as a substring, wk2 would borrow wk's live worktree and keep
  # a card its own deleted tree has disproved.
  local here
  here=$(pwd)
  mkdir -p .ai/runtime "$here/wk-tree"
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-25T12:00:00Z task=wk worktree=%s/wk-tree action=keep reason=uncommitted-changes\n' "$here"
    printf '2026-09-25T12:00:00Z task=wk status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
    printf '2026-09-25T12:00:00Z task=wk2 worktree=%s/wk2-tree action=keep reason=uncommitted-changes\n' "$here"
    printf '2026-09-25T12:00:00Z task=wk2 status=consolidated remote=merged via=forge action=preserve flags=worktree-kept\n'
  } > .ai/runtime/housekeeping.log

  run jig status --html
  local needs
  needs=$(status_page_section "$(cat .ai/runtime/status.html)" needs)
  assert_contains "$needs" "<code>wk</code>"
  assert_not_contains "$needs" "<code>wk2</code>"
}

test_status_page_says_when_pull_request_data_is_stale() {
  export TZ=UTC
  fixture_jig_repo
  mkdir -p .ai/runtime
  printf -- '--- run 2020-01-01T00:00:00Z forge=github\n' > .ai/runtime/housekeeping.log
  run jig status --html
  local page
  page=$(cat .ai/runtime/status.html)
  assert_contains "$page" 'Pull request data from housekeeping at 2020-01-01 00:00 UTC <span class="badge warn">stale</span>'
  assert_contains "$page" "Pull request data is stale, so a pull request waiting for you may be missing here."

  printf -- '--- run %s forge=failed\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > .ai/runtime/housekeeping.log
  run jig status --html
  assert_contains "$(cat .ai/runtime/status.html)" '<span class="badge warn">stale</span>'

  printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > .ai/runtime/housekeeping.log
  run jig status --html
  assert_not_contains "$(cat .ai/runtime/status.html)" "stale"

  printf -- '--- run %s forge=none\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > .ai/runtime/housekeeping.log
  run jig status --html
  assert_contains "$(cat .ai/runtime/status.html)" "with no GitHub or GitLab to ask"

  rm .ai/runtime/housekeeping.log
  run jig status --html
  assert_contains "$(cat .ai/runtime/status.html)" "Housekeeping has not run yet"
}

test_status_page_orders_running_tasks_and_folds_paused_ones() {
  fixture_jig_repo
  fixture_task a-ready task/a-ready ready "class:T2"
  fixture_task b-filed "" active "class:T2"
  fixture_task c-active task/c-active active "class:T2"
  fixture_task d-auto task/d-auto active "class:T2" "autopilot:on"
  fixture_task e-paused task/e-paused active "class:T2" "paused:true" "paused_reason:on hold"
  run jig status --html
  local tasks ids
  tasks=$(status_page_section "$(cat .ai/runtime/status.html)" tasks)
  ids=$(printf '%s\n' "$tasks" | sed -n 's/^<tr><td class="id"><code>\([^<]*\)<.*/\1/p' | tr '\n' ' ')
  assert_eq "d-auto c-active a-ready b-filed e-paused " "$ids"
  assert_contains "$tasks" '<details id="paused"><summary>Paused</summary>'
  assert_contains "$tasks" '<span class="muted">not tracked outside autopilot</span>'
  assert_contains "$tasks" '<span class="muted">filed, not started</span>'
}

test_status_page_escapes_the_new_values_people_wrote() {
  fixture_jig_repo
  fixture_task esc task/esc ready "class:T2" "knowledge_consolidated:true" \
    'pr_url:javascript:alert("x")<b>'
  run jig status --html
  local page
  page=$(cat .ai/runtime/status.html)
  assert_not_contains "$page" '<b>'
  assert_not_contains "$page" 'href="javascript'
  assert_contains "$page" '<p><code>javascript:alert(&quot;x&quot;)&lt;b&gt;</code></p>'
}

test_status_page_open_uses_the_systems_opener() {
  fixture_jig_repo
  local bin="$JIG_TEST_TMP.bin"
  mkdir -p "$bin"
  printf '#!/bin/sh\necho Darwin\n' > "$bin/uname"
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" > "%s.opened"\n' "$JIG_TEST_TMP" > "$bin/open"
  chmod +x "$bin/uname" "$bin/open"
  PATH="$bin:$PATH" run jig status --open
  assert_eq 0 "$RC"
  assert_eq "$(pwd -P)/.ai/runtime/status.html" "$OUT"
  assert_eq "$(pwd -P)/.ai/runtime/status.html" "$(cat "$JIG_TEST_TMP.opened")"
}

test_status_page_open_from_git_bash_goes_through_cmd_start() {
  fixture_jig_repo
  local bin="$JIG_TEST_TMP.bin"
  mkdir -p "$bin"
  printf '#!/bin/sh\necho MINGW64_NT-10.0\n' > "$bin/uname"
  printf '#!/bin/sh\necho "C:\\\\win\\\\status.html"\n' > "$bin/cygpath"
  # shellcheck disable=SC2016 # the stub expands these, not this shell
  printf '#!/bin/sh\nprintf "%%s|" "$@" > "%s.opened"; printf "%%s" "$MSYS2_ARG_CONV_EXCL" >> "%s.opened"\n' \
    "$JIG_TEST_TMP" "$JIG_TEST_TMP" > "$bin/cmd"
  chmod +x "$bin/uname" "$bin/cygpath" "$bin/cmd"
  PATH="$bin:$PATH" run jig status --open
  assert_eq 0 "$RC"
  assert_eq '/c|start||C:\win\status.html|*' "$(cat "$JIG_TEST_TMP.opened")"
}

test_status_page_open_without_a_browser_still_writes_the_page() {
  fixture_jig_repo
  local bin="$JIG_TEST_TMP.bin"
  mkdir -p "$bin"
  printf '#!/bin/sh\necho Linux\n' > "$bin/uname"
  printf '#!/bin/sh\nexit 3\n' > "$bin/xdg-open"
  chmod +x "$bin/uname" "$bin/xdg-open"
  PATH="$bin:$PATH" run jig status --open
  assert_eq 0 "$RC"
  assert_file .ai/runtime/status.html
  assert_contains "$OUT" "$(pwd -P)/.ai/runtime/status.html"
  assert_contains "$OUT" "open this file in your browser: $(pwd -P)/.ai/runtime/status.html"
}

# --- route depth (adr-20261002-route-depth-is-a-personal-choice) --------------

# --- the terminal form (adr-20261005-output-is-decorated-only-on-a-terminal) --

# _status_form_scenario <stub-root> <stub-bin> — a project whose report has a
# line of nearly every shape: a version mismatch and a newer release, local
# config in effect and ignored, drift, a task in flight, a paused one and a
# finished one. Prints the PATH to run it under; the caller removes the stubs.
_status_form_scenario() {
  local path_dir
  fixture_jig_repo
  path_dir=$(_status_make_stub_global "$1" "$2" 'JIG_VERSION="0.1.0"')
  mkdir -p .ai/runtime
  printf 'latest=0.2.0\nchecked_at=2026-09-30T00:00:00Z\n' > .ai/runtime/latest-release
  printf 'housekeeping.cadence: 3d\ngit.base_branch: other\n' > .ai/config.local.yaml
  printf 'edited\n' >> .claude/skills/jig-task/SKILL.md
  rm -f .codex/skills/jig-review/SKILL.md
  fixture_task t-a task/t-a active "class:T2"
  fixture_task t-b task/t-b active "class:T1" "paused:true" "paused_reason:waiting for a decision"
  fixture_task t-c task/t-c consolidated "class:T1"
  printf '2026-09-10T00:00:00Z task=t-n status=active remote=merged via=ancestry action=preserve flags=needs-consolidation\n' \
    > .ai/runtime/housekeeping.log
  _status_path_without_jig "$path_dir"
}

# The byte-for-byte proof: the expected text is the report as status printed
# it before the output layer, and the same test passes on the commit before it.
test_status_a_pipe_gets_the_report_byte_for_byte_as_before() {
  local stub_root stub_bin path v
  stub_root=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stub.XXXXXX")
  stub_bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stubbin.XXXXXX")
  path=$(_status_form_scenario "$stub_root" "$stub_bin")
  v=$(_status_project_version)
  {
    printf 'jig %s\n' "$v"
    printf 'initialised: yes\n'
    printf 'config.local: housekeeping.cadence=3d\n'
    printf 'config.local: ignored git.base_branch (not a local key)\n'
    printf 'agent.git: none (review queue: uncommitted files)\n'
    printf 'autopilot.git: none (from agent.git)\n'
    printf 'manifest: version=%s mode=copy source=%s\n' "$v" "$JIG_HOME"
    printf 'framework versions: project=%s global=0.1.0 mismatch\n' "$v"
    # shellcheck disable=SC2016
    printf 'hint: the project is newer than the global framework; run `jig self-update`\n'
    # shellcheck disable=SC2016
    printf 'hint: jig v0.2.0 is out; run `jig self-update`, then `jig upgrade`\n'
    printf 'drift: 1 modified, 1 missing, 1 pending\n'
    printf 'modified:\n'
    printf '  .claude/skills/jig-task/SKILL.md\n'
    printf 'missing:\n'
    printf '  .codex/skills/jig-review/SKILL.md\n'
    printf 'proposals: none\n'
    printf 'specs: none\n'
    printf 'task t-a class=T2 status=active\n'
    printf 'task t-b class=T1 status=active paused (waiting for a decision)\n'
    printf '(1 finished; jig task list --all)\n'
    printf 'current task: none\n'
    printf 'sessions: not observable (no active runtime names its sessions here)\n'
    printf 'housekeeping: never\n'
    printf 'needs consolidation: 1 task(s) (see .ai/runtime/housekeeping.log)\n'
    printf 'session hook (claude): not installed\n'
    printf 'instructions (claude): ok\n'
    printf 'instructions (codex): ok\n'
  } > "$TMPDIR/expected.txt"
  env PATH="$path" "$JIG_BIN" status > "$TMPDIR/actual.txt" 2>&1
  assert_eq 0 "$?"
  cmp "$TMPDIR/expected.txt" "$TMPDIR/actual.txt" || fail "piped report changed: $(diff "$TMPDIR/expected.txt" "$TMPDIR/actual.txt")"
  rm -rf "$stub_root" "$stub_bin"
}

# _status_heading <left> <verdict> — the heading line as out_heading draws it
# without colour: the verdict on the right edge of 80 columns.
_status_heading() {
  printf '%s%*s\n' "$1" $((80 - ${#1})) "$2"
}

test_status_a_terminal_reads_in_sections() {
  local stub_root stub_bin path v name
  stub_root=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stub.XXXXXX")
  stub_bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stubbin.XXXXXX")
  path=$(_status_form_scenario "$stub_root" "$stub_bin")
  v=$(_status_project_version)
  name=$(basename "$(pwd -P)")
  {
    _status_heading "jig $v | $name | copy mode" "7 items need you"
    printf '\n'
    printf -- '-- Needs you  (7) --------------------------------------------------------------\n'
    printf '  warn  config.local: ignored git.base_branch (not a local key)\n'
    printf '  warn  framework versions: project=%s global=0.1.0 mismatch\n' "$v"
    # shellcheck disable=SC2016
    printf '        hint: the project is newer than the global framework; run `jig self-update`\n'
    printf '  warn  jig v0.2.0 is out\n'
    # shellcheck disable=SC2016
    printf '        hint: run `jig self-update`, then `jig upgrade`\n'
    printf '  warn  drift: 1 modified, 1 missing, 1 pending\n'
    printf '        modified: .claude/skills/jig-task/SKILL.md\n'
    printf '        missing: .codex/skills/jig-review/SKILL.md\n'
    printf '  warn  task t-b class=T1 status=active paused (waiting for a decision)\n'
    printf '  warn  needs consolidation: 1 task(s)\n'
    printf '        see: .ai/runtime/housekeeping.log\n'
    printf '  warn  session hook (claude): not installed\n'
    printf '\n'
    printf -- '-- Install ---------------------------------------------------------------------\n'
    printf '  ok    hooks         instructions (claude, codex)\n'
    printf '  ok    housekeeping  never ran\n'
    printf '\n'
    printf -- '-- Settings  (config.local) ----------------------------------------------------\n'
    printf '  agent.git              none | review queue: uncommitted files\n'
    printf '  autopilot.git          none | from agent.git\n'
    printf '  housekeeping.cadence   3d\n'
    printf '\n'
    printf -- '-- Tasks  (2 active | 1 finished) ----------------------------------------------\n'
    printf '  T2  t-a\n'
    printf '  .   current task: none\n'
    printf '\n'
    printf -- '-- Knowledge & specs -----------------------------------------------------------\n'
    printf '  proposals   none\n'
    printf '  specs       none\n'
    printf '\n'
    printf -- '-- Recent activity here  (no records) ------------------------------------------\n'
    printf '  .     nothing here holds HEAD | sessions not observable\n'
  } > "$TMPDIR/expected.txt"
  env PATH="$path" LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status > "$TMPDIR/actual.txt" 2>&1
  assert_eq 0 "$?"
  cmp "$TMPDIR/expected.txt" "$TMPDIR/actual.txt" || fail "terminal report differs: $(diff "$TMPDIR/expected.txt" "$TMPDIR/actual.txt")"
  rm -rf "$stub_root" "$stub_bin"
}

test_status_a_terminal_says_nothing_needs_you_when_nothing_does() {
  fixture_jig_repo
  local v
  v=$(_status_project_version)
  mkdir -p .claude
  # shellcheck disable=SC2016  # $CLAUDE_PROJECT_DIR is literal settings.json text
  printf '%s\n' '{ "hooks": {' \
    '  "SessionStart": [ { "hooks": [ { "type": "command", "command": ".ai/scripts/jig-session-hook" } ] } ],' \
    '  "SessionEnd": [ { "hooks": [ { "type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.ai/scripts/jig-session-end-hook" } ] } ]' \
    '} }' > .claude/settings.json
  run env PATH="$(_status_path_without_jig)" LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_eq "$(_status_heading "jig $v | $(basename "$(pwd -P)") | copy mode" "nothing needs you")" \
    "$(printf '%s\n' "$OUT" | sed -n 1p)"
  assert_not_contains "$OUT" "Needs you"
  assert_not_contains "$OUT" "warn  "
  assert_contains "$OUT" "-- Tasks  (no active tasks) ---"
  assert_contains "$OUT" "  ok    framework     $v (global jig unavailable)"
  assert_contains "$OUT" "  ok    drift         0 modified | 0 missing | "
  assert_contains "$OUT" "  ok    hooks         session hook (claude) | instructions (claude, codex)"
}

test_status_a_terminal_on_an_uninitialised_project_says_what_to_run() {
  fixture_repo
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  # shellcheck disable=SC2016
  assert_eq "$(_status_heading "jig $(_status_project_version) | $(basename "$(pwd -P)") | not initialised" "1 item needs you")
$(printf '\n-- Needs you  (1) --------------------------------------------------------------\n  warn  initialised: no\n        hint: run `jig init` to bootstrap this project')" "$OUT"
}

test_status_a_terminal_colours_the_sections() {
  local stub_root stub_bin path e
  stub_root=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stub.XXXXXX")
  stub_bin=$(mktemp -d "${TMPDIR:-/tmp}/jig-status-stubbin.XXXXXX")
  path=$(_status_form_scenario "$stub_root" "$stub_bin")
  fixture_task t-d task/t-d active "class:T4"
  e=$(printf '\033')
  run env -u NO_COLOR PATH="$path" LC_ALL=C TERM=xterm JIG_TERMINAL=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "${e}[33m7 items need you${e}[0m"
  assert_contains "$OUT" "${e}[2m--${e}[0m ${e}[1;36mNeeds you${e}[0m  (7) ${e}[2m---"
  assert_contains "$OUT" "  ${e}[33mwarn${e}[0m  jig v0.2.0 is out"
  assert_contains "$OUT" "  ${e}[32mok${e}[0m    housekeeping  never ran"
  assert_contains "$OUT" "  T2  ${e}[1mt-a${e}[0m"
  assert_contains "$OUT" "  ${e}[33mT4${e}[0m  ${e}[1mt-d${e}[0m"
  rm -rf "$stub_root" "$stub_bin"
}

test_status_a_terminal_colours_a_lower_class_dim_and_a_deviation_yellow() {
  local e
  fixture_jig_repo
  fixture_task t-a task/t-a active "class:T1" "base_branch:epic/x"
  e=$(printf '\033')
  run env -u NO_COLOR LC_ALL=C TERM=xterm JIG_TERMINAL=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  ${e}[2mT1${e}[0m  ${e}[1mt-a${e}[0m"
  assert_contains "$OUT" "${e}[33mbase epic/x${e}[0m"
}

# A refusal comes before every warning, wherever the report printed it.
test_status_a_terminal_puts_an_invalid_agent_git_first() {
  fixture_jig_repo
  printf 'agent.git: sometimes\n' > .ai/config.local.yaml
  env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status > out.txt 2> err.txt
  RC=$?
  OUT=$(cat out.txt)
  ERR=$(cat err.txt)
  assert_eq 0 "$RC"
  assert_eq "  fail  agent.git: invalid value sometimes (expected none|commit|push|pr|merge)" \
    "$(printf '%s\n' "$OUT" | sed -n 4p)"
  # The refused key is all config.local holds: no Settings section, and the
  # report goes on to its end.
  assert_eq "" "$ERR"
  assert_not_contains "$OUT" "-- Settings"
  assert_contains "$OUT" "-- Recent activity here"
}

# The marks follow the locale as the C library reads it: LC_ALL, then
# LC_CTYPE, then LANG. Without a UTF-8 locale everything is ASCII.
# skip_unless_utf8_locale — skip when this machine cannot take en_US.UTF-8:
# out_init then rightly falls back to ASCII, and there is nothing to see.
skip_unless_utf8_locale() {
  local n
  n=$(LC_ALL=en_US.UTF-8 bash -c 'x=$(printf "\302\267"); printf %s "${#x}"' 2>/dev/null)
  [ "$n" = 1 ] || skip "en_US.UTF-8 is not available here"
}

test_status_a_terminal_draws_utf8_marks_only_in_a_utf8_locale() {
  local rule dot
  skip_unless_utf8_locale
  fixture_jig_repo
  rule=$(printf '\342\224\200')
  dot=$(printf '\302\267')
  run env -u LC_ALL -u LC_CTYPE LANG=en_US.UTF-8 JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "$rule$rule Install $rule$rule"
  assert_contains "$OUT" "0 modified $dot 0 missing"
  assert_contains "$OUT" "  $dot   current task: none"
  run env -u LC_ALL LC_CTYPE=C LANG=en_US.UTF-8 JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "-- Install --"
  assert_not_contains "$OUT" "$rule"
  assert_not_contains "$OUT" "$dot"
  run env LC_ALL=C LANG=en_US.UTF-8 JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_contains "$OUT" "0 modified | 0 missing"
  # A pipe never gets anything but the plain report, whatever the locale.
  run env LC_ALL=en_US.UTF-8 JIG_TERMINAL=0 "$JIG_BIN" status
  assert_not_contains "$OUT" "$rule"
  assert_contains "$OUT" "drift: 0 modified, 0 missing"
}

# Related keys are one row; agent.git says the queue it leaves.
test_status_a_terminal_folds_related_settings_into_one_row() {
  fixture_jig_repo
  printf 'agent.git: pr\nhousekeeping.cadence: 1d\nhousekeeping.fetch: true\nclaude.implement_model: sonnet\nclaude.review_model: opus\nautopilot.parallel: 2\n' \
    > .ai/config.local.yaml
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "-- Settings  (config.local) --"
  assert_contains "$OUT" "  agent.git            pr | review queue: open pull requests"
  assert_contains "$OUT" "  housekeeping         cadence 1d | fetch true"
  assert_contains "$OUT" "  claude               implement_model sonnet | review_model opus"
  assert_contains "$OUT" "  autopilot.parallel   2"
  assert_not_contains "$OUT" "agent.git=pr"
}

# A row of several keys too long for the section goes on under itself.
test_status_a_terminal_wraps_a_long_settings_row() {
  fixture_jig_repo
  printf 'housekeeping.cadence: 1d\nhousekeeping.fetch: true\nhousekeeping.trash_ttl: 0d\nhousekeeping.abandoned_ttl: 7d\nhousekeeping.stale_after: 30d\n' \
    > .ai/config.local.yaml
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  # The column is as wide as the longest label, autopilot.git.
  assert_contains "$OUT" "$(printf '  housekeeping    cadence 1d | fetch true | trash_ttl 0d | abandoned_ttl 7d\n                  stale_after 30d')"
}

# What the folded records look like in the report.
test_status_a_terminal_shows_the_activity_folded() {
  fixture_jig_repo
  fixture_task t-1 task/t-1 active "class:T1"
  fixture_task t-2 task/t-2 active "class:T1"
  fixture_task t-3 task/t-3 active "class:T1"
  mkdir -p .ai/runtime/working
  printf 'command: task show\n' > .ai/runtime/working/t-1
  printf 'command: task show\n' > .ai/runtime/working/t-2
  printf 'command: task show\n' > .ai/runtime/working/t-3
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "-- Recent activity here  (3 records, last "
  assert_contains "$OUT" "task show   2 tasks: t-"
  assert_contains "$OUT" "  .     nothing here holds HEAD | sessions not observable"
  assert_not_contains "$OUT" "working here"
}

# Who holds HEAD is the rule a refusal uses (jig_checkout_occupants).
test_status_a_terminal_says_who_holds_head() {
  fixture_jig_repo
  git add -A >/dev/null
  git commit -q -m "jig init snapshot"
  jig task new T-1 >/dev/null
  jig task start T-1 >/dev/null 2>&1
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  .     task T-1 holds HEAD here | sessions not observable"
  assert_contains "$OUT" "-- Recent activity here  (no records) --"
}

# The readers inside jig: the status page carries the whole plain report, and
# it is drawn by `jig status --html`, by every command's redraw
# (jig_status_page_touch) and from a worktree. None of them may get the
# terminal form, whatever the person's JIG_TERMINAL says.
_status_assert_page_is_plain() {
  local page esc
  esc=$(printf '\033')
  page=$(cat "$1")
  assert_contains "$page" "task t-a class=T2 status=active"
  assert_contains "$page" "drift: 0 modified, 0 missing"
  assert_not_contains "$page" "Tasks  ("
  assert_not_contains "$page" "nothing needs you"
  assert_not_contains "$page" "$esc"
}

# At a terminal the report is still taken in cmd_status' own shell, so the
# counts it took are the ones saved for the page's next redraw.
test_status_a_terminal_still_refreshes_the_pages_counts() {
  fixture_jig_repo
  jig status --html >/dev/null
  printf 'at: 2000-01-01T00:00:00Z\nproposals: 9\nsources_changed: 0\npending: 0\n' > .ai/runtime/status-counts
  run env JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_file_contains .ai/runtime/status-counts "proposals: 0"
  assert_not_contains "$(cat .ai/runtime/status-counts)" "2000-01-01"
}

# A section someone edited is kept by every upgrade: nothing for them to do.
test_status_a_terminal_counts_a_changed_section_as_fine() {
  fixture_jig_repo
  sed 's/^## Read first$/## Read first (our version)/' AGENTS.md > AGENTS.md.new
  mv AGENTS.md.new AGENTS.md
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "instructions changed here (claude, codex)"
  assert_not_contains "$OUT" "warn  instructions"
}

test_status_a_terminal_keeps_a_pause_reason_whole() {
  fixture_jig_repo
  fixture_task t-p task/t-p active "class:T1" "paused:true" "paused_reason:waiting (fix: CI)"
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  warn  task t-p class=T1 status=active paused (waiting (fix: CI))"
  assert_not_contains "$OUT" "      fix: "
}


# --- tasks grouped by epic and spec ---------------------------------------------

# _status_groups_fixture — an epic whose progress is made on its branch, a spec
# without an epic, tasks of each, a task with no spec and one linked to a spec
# that is not here.
_status_groups_fixture() {
  fixture_jig_repo
  mkdir -p .ai/specs/rel .ai/specs/term
  printf '# Release 0.20.0\n' > .ai/specs/rel/spec.md
  printf '%s\n' '# Roadmap' '' 'Epic: epic/rel' '' '## Phase 1 — All' '' \
    '- [ ] one' '- [ ] two' '- [ ] three' '- [ ] four' '- [ ] five' > .ai/specs/rel/roadmap.md
  printf '# Terminal output people can read\n' > .ai/specs/term/spec.md
  printf '%s\n' '## Phase 1 — One' '' '- [x] a' '- [ ] b' '- [ ] c' '- [ ] d' '- [ ] e' \
    > .ai/specs/term/roadmap.md
  git add -A
  git commit -q -m "specs"
  git checkout -q -b epic/rel
  printf '%s\n' '# Roadmap' '' 'Epic: epic/rel' '' '## Phase 1 — All' '' \
    '- [x] one' '- [x] two' '- [x] three' '- [ ] four' '- [ ] five' > .ai/specs/rel/roadmap.md
  git commit -q -am "progress on the epic"
  git checkout -q main
  fixture_task a-loose task/a-loose active "class:T2"
  fixture_task b-rel task/b-rel active "class:T3"
  fixture_task c-term task/c-term active "class:T2"
  fixture_task d-rel task/d-rel active "class:T2"
  fixture_task e-gone task/e-gone active "class:T0"
  printf '\nSpec: .ai/specs/rel/ — Phase 1\n' >> .ai/workspace/tasks/b-rel/task.md
  printf '\nSpec: .ai/specs/term/\n' >> .ai/workspace/tasks/c-term/task.md
  printf '\nSpec: .ai/specs/rel/ — Phase 1\n' >> .ai/workspace/tasks/d-rel/task.md
  printf '\nSpec: .ai/specs/gone/\n' >> .ai/workspace/tasks/e-gone/task.md
}

# _status_tasks_section <report> — the Tasks section of a terminal report.
_status_tasks_section() {
  printf '%s\n' "$1" | awk '/^-- Tasks|^── Tasks/ { on = 1 } on && $0 == "" { on = 0; done = 1 } on && !done { print }'
}

test_status_a_terminal_groups_tasks_by_epic_and_spec() {
  _status_groups_fixture
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_eq "$(printf '%s\n' \
    '-- Tasks  (5 active) -----------------------------------------------------------' \
    '  Release 0.20.0  (epic | 3/5 done)' \
    '  |- T3  b-rel' \
    '  `- T2  d-rel' \
    '  Terminal output people can read  (spec | 1/5 done)' \
    '  `- T2  c-term' \
    '  Other tasks' \
    '  |- T2  a-loose' \
    '  `- T0  e-gone' \
    '  .   current task: none')" "$(_status_tasks_section "$OUT")"
}

test_status_a_terminal_draws_the_groups_tree_in_utf8_and_colour() {
  local e mid end dot
  skip_unless_utf8_locale
  _status_groups_fixture
  e=$(printf '\033')
  mid=$(printf '\342\224\234\342\224\200')
  end=$(printf '\342\224\224\342\224\200')
  dot=$(printf '\302\267')
  run env -u LC_ALL -u LC_CTYPE LANG=en_US.UTF-8 JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  Release 0.20.0  (epic $dot 3/5 done)"
  assert_contains "$OUT" "  $mid T3  b-rel"
  assert_contains "$OUT" "  $end T2  d-rel"
  run env -u NO_COLOR LC_ALL=C TERM=xterm JIG_TERMINAL=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  ${e}[1mRelease 0.20.0${e}[0m  ${e}[2m(epic | 3/5 done)${e}[0m"
  assert_contains "$OUT" "  ${e}[2m|-${e}[0m ${e}[33mT3${e}[0m  ${e}[1mb-rel${e}[0m"
  assert_contains "$OUT" "  ${e}[1mOther tasks${e}[0m"
}

# A task that needs the reader is under "Needs you", and a group left with
# none of its tasks is not drawn; with no task of a spec left, no group is.
test_status_a_terminal_draws_only_groups_that_have_rows() {
  _status_groups_fixture
  fixture_task c-term task/c-term active "class:T2" "paused:true"
  printf '\nSpec: .ai/specs/term/\n' >> .ai/workspace/tasks/c-term/task.md
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_not_contains "$(_status_tasks_section "$OUT")" "Terminal output"
  assert_contains "$OUT" "  warn  task c-term class=T2 status=active paused"
  rm .ai/workspace/tasks/b-rel/task.md .ai/workspace/tasks/d-rel/task.md
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_not_contains "$OUT" "Other tasks"
  assert_contains "$(_status_tasks_section "$OUT")" "$(printf '%s\n' '  T2  a-loose' '  T3  b-rel')"
}

# An epic whose branch is not here has no progress to show, only its kind; a
# task linked to two specs belongs to neither.
test_status_a_terminal_groups_without_a_count_or_a_guess() {
  _status_groups_fixture
  git branch -q -D epic/rel
  printf '\nSpec: .ai/specs/rel/\n' >> .ai/workspace/tasks/c-term/task.md
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "$(printf '%s\n' '  Release 0.20.0  (epic)' '  |- T3  b-rel' '  `- T2  d-rel' \
    '  Other tasks' '  |- T2  a-loose' '  |- T2  c-term' '  `- T0  e-gone')"
  assert_not_contains "$OUT" "Terminal output people can read"
}

# --- tracker issue (adr-20261010-a-task-carries-its-tracker-issue) -------------

# --- status --json: what needs the reader, as data ---------------------------
#
# The contract: schemas/json.md describes the shape these tests pin, and the
# page's "Needs you" is built from the same items (_status_attention), which
# the agreement test below proves.

# _st_json [args] — `jig status --json <args>` with stdout in OUT, stderr in
# ERR, generated_at replaced by T once its form is checked and revision by R
# (pinned by tests/json.t.sh, not here).
_st_json() {
  local out err at
  out=$(_run_out)
  err=$(_run_out .err)
  ( jig status --json "$@" ) >"$out" 2>"$err"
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

test_status_json_says_when_nothing_needs_you() {
  fixture_jig_repo
  # No global jig: one newer than this checkout would be something to do.
  PATH=$(_status_path_without_jig)
  mkdir -p .ai/runtime
  printf 'at: 2026-10-15T08:00:00Z\nproposals: 0\nsources_changed: 0\npending: 0\n' > .ai/runtime/status-counts
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_eq '{"schema":1,"revision":R,"generated_at":"T","data":{"attention":[],"housekeeping":null,"knowledge_counts_at":"2026-10-15T08:00:00Z","origin":{"base":"main","fetched_at":null,"behind":null,"ahead":null}}}' "$OUT"
}

# Every field of an item, and of the data around it, pinned whole.
test_status_json_pins_an_item_with_every_field() {
  export TZ=UTC
  fixture_jig_repo
  fixture_task shipped task/shipped ready "class:T2" "knowledge_consolidated:true" \
    "pr_url:https://example.com/o/r/pull/7"
  fixture_task given-up task/given-up abandoned "class:T2"
  mkdir -p .ai/runtime
  printf 'at: 2026-10-15T08:00:00Z\nproposals: 2\nsources_changed: 0\npending: 0\n' > .ai/runtime/status-counts
  {
    printf -- '--- run 2026-10-01T09:30:00Z forge=github\n'
    printf '2026-10-01T09:30:00Z task=given-up status=abandoned remote=open via=forge action=preserve\n'
  } > .ai/runtime/housekeeping.log
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_eq '{"schema":1,"revision":R,"generated_at":"T","data":{"attention":[{"kind":"pull-request-waiting","subject":{"type":"task","id":"shipped"},"tasks":["shipped"],"title":"A pull request is waiting for review or merge","detail":"opened by jig task ship","todo":"Merge it: jig task merge-pr shipped --by human; see why it waits: jig task pr-status shipped --json","url":"https://example.com/o/r/pull/7","pull_request":null,"actions":[{"id":"merge","command":"jig task merge-pr shipped --by human","offered":true,"reason":null},{"id":"pr-status","command":"jig task pr-status shipped --json","offered":true,"reason":null}]},{"kind":"pull-request-of-abandoned-task","subject":{"type":"task","id":"given-up"},"tasks":["given-up"],"title":"A pull request was open for a task you abandoned","detail":"open as of housekeeping at 2026-10-01 09:30 UTC","todo":"It may have been closed or merged since: jig last asked the forge then. Run jig housekeeping to refresh, then close on the forge what is still open, or reopen the task. Nothing here will merge it.","url":null},{"kind":"knowledge-proposed","subject":{"type":"project","id":null},"tasks":[],"title":"Knowledge is waiting for your decision","detail":"2 document(s) proposed","todo":"Ask the agent: what'"'"'s proposed? (jig-accept)","url":null}],"housekeeping":{"ran_at":"2026-10-01T09:30:00Z","forge":"github","stale":true},"knowledge_counts_at":"2026-10-15T08:00:00Z","origin":{"base":"main","fetched_at":null,"behind":null,"ahead":null}}}' "$OUT"
}

# A task started against the queue's answer is shown wherever the task is: its
# text line and the reason under it, the page's row, and an item in `--json`.
_st_out_of_order_fixture() {
  fixture_jig_repo
  fixture_task ooo task/ooo active "class:T1" "out_of_order_over:task:first" \
    "out_of_order_reason:the person asked for it <now> & here"
  fixture_task plain task/plain active "class:T1"
}

test_status_text_shows_a_task_started_ahead_of_the_queue() {
  _st_out_of_order_fixture
  run env LC_ALL=C "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "task ooo class=T1 status=active out_of_order=task:first"
  assert_contains "$OUT" "  started ahead of task:first: the person asked for it <now> & here"
  assert_not_contains "$OUT" "task plain class=T1 status=active out_of_order"
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "warn  task ooo class=T1 status=active out_of_order=task:first"
  assert_contains "$OUT" "started ahead of task:first: the person asked for it <now> & here"
}

test_status_json_names_a_task_started_ahead_of_the_queue() {
  _st_out_of_order_fixture
  PATH=$(_status_path_without_jig)
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '{"kind":"started-out-of-order","subject":{"type":"task","id":"ooo"},"tasks":["ooo"],"title":"ooo was started ahead of the queue","detail":"ahead of task:first: the person asked for it <now> & here"'
  assert_contains "$OUT" '"todo":"Check the reason; if it does not hold, pause ooo and take task:first."'
  assert_not_contains "$OUT" '"id":"plain"'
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

test_status_json_origin_in_step_says_so_and_raises_no_item() {
  _st_origin_repo
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '"origin":{"base":"main","fetched_at":"'
  assert_contains "$OUT" '"behind":0,"ahead":0}}}'
  assert_not_contains "$OUT" 'base-behind-origin'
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

test_status_json_origin_is_as_of_the_last_fetch_and_reads_offline() {
  _st_origin_repo
  _st_origin_advance
  # Not fetched: origin moved, the clone does not know.
  _st_json
  assert_not_contains "$OUT" 'base-behind-origin'
  assert_contains "$OUT" '"behind":0,"ahead":0}}}'
}

test_status_json_origin_counts_what_the_base_has_that_origin_lacks() {
  _st_origin_repo
  printf 'l\n' > l.txt
  git add l.txt
  git commit -q -m local
  _st_json
  assert_contains "$OUT" '"behind":0,"ahead":1}}}'
  assert_not_contains "$OUT" 'base-behind-origin'
}

test_status_json_origin_without_an_origin_has_no_counts() {
  fixture_jig_repo
  PATH=$(_status_path_without_jig)
  _st_json
  assert_contains "$OUT" '"origin":{"base":"main","fetched_at":null,"behind":null,"ahead":null}}}'
  assert_not_contains "$OUT" 'base-behind-origin'
}

test_status_json_origin_fetched_at_ignores_an_empty_fetch_head() {
  _st_origin_repo
  : > .git/FETCH_HEAD
  _st_json
  assert_contains "$OUT" '"origin":{"base":"main","fetched_at":null,'
  printf 'abc\t\tbranch main of origin\n' > .git/FETCH_HEAD
  touch -t 202601020304.05 .git/FETCH_HEAD
  _st_json
  assert_contains "$OUT" '"origin":{"base":"main","fetched_at":"2026-'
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

# A task worktree borrows the owner's workspaces (ADR-0029), and reads the
# owner's housekeeping log and counts as the page does: an agent working in a
# worktree is told what the person's page says.
test_status_json_in_a_worktree_reads_the_main_checkout() {
  fixture_jig_repo
  jig task new T-1 --class T2 >/dev/null
  local wt
  wt=$(jig task start T-1 --worktree 2>/dev/null)
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-09-22T00:00:00Z task=T-1 status=active remote=closed via=forge action=preserve flags=abandoned?\n'
  } > .ai/runtime/housekeeping.log
  printf 'at: 2026-10-15T08:00:00Z\nproposals: 3\nsources_changed: 0\npending: 0\n' > .ai/runtime/status-counts
  local main
  main=$(jig status --json 2>/dev/null | sed 's/"generated_at":"[^"]*"//')
  OUT=$(cd "$wt" && jig status --json 2>/dev/null | sed 's/"generated_at":"[^"]*"//')
  assert_contains "$OUT" '"kind":"closed-unmerged","subject":{"type":"task","id":"T-1"}'
  assert_contains "$OUT" '"detail":"3 document(s) proposed"'
  assert_contains "$OUT" '"housekeeping":{"ran_at":"'
  assert_eq "$main" "$OUT"
  assert_no_file "$wt/.ai/runtime/status-counts"
}

test_status_json_reports_a_refusal_as_an_envelope() {
  fixture_jig_repo
  _st_json --nope
  assert_eq 1 "$RC"
  assert_eq '{"schema":1,"revision":R,"generated_at":"T","error":{"code":"usage","message":"status --json: unknown argument: --nope (usage: jig status --json)"}}' "$OUT"
  assert_contains "$ERR" "jig: error: status --json: unknown argument: --nope"
  # --json may stand anywhere; beside a page mode it is refused, and the
  # refusal writes no page.
  _st_json --html
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"usage","message":"status --json: unknown argument: --html'
  assert_no_file .ai/runtime/status.html
}

test_status_json_in_an_uninitialised_project_is_an_envelope() {
  fixture_repo
  _st_json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"error":{"code":"not-initialised","message":"status --json: project is not initialised; run: jig init"}}'
  assert_no_file .ai
}

test_status_json_outside_git_is_an_envelope() {
  mkdir plain
  cd plain || return 1
  _st_json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"error":{"code":"not-a-repository","message":"not inside a git repository"}}'
  assert_not_contains "$OUT" '"data"'
}

# A read never asks the forge and writes nothing: no page, no counts.
test_status_json_never_reaches_the_network_and_writes_nothing() {
  fixture_jig_repo
  fixture_task shipped task/shipped ready "class:T2" "knowledge_consolidated:true" \
    "pr_url:https://github.com/example/example/pull/7"
  git remote add origin https://example.invalid/repo.git
  mkdir bin
  printf '#!/bin/sh\necho called >> "%s/gh.called"\nexit 1\n' "$PWD" > bin/gh
  chmod +x bin/gh
  local before
  # The dispatcher's own record of who is working here is the one write a
  # read may cause (convention json-output): it is not this command's.
  before=$(find .ai -type f ! -path .ai/runtime/checkout ! -path '.ai/runtime/working/*' | sort)
  PATH="$PWD/bin:$PATH" GIT_TRACE="$PWD/git.trace" _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '"kind":"pull-request-waiting"'
  assert_no_file gh.called
  assert_no_file .ai/runtime/status.html
  assert_no_file .ai/runtime/status-counts
  assert_eq "$before" "$(find .ai -type f ! -path .ai/runtime/checkout ! -path '.ai/runtime/working/*' | sort)"
  assert_not_contains "$(cat git.trace)" "fetch"
  assert_not_contains "$(cat git.trace)" "ls-remote"
}

# The text report is not touched by --json existing: the same bytes as the
# plain report the page embeds.
test_status_json_leaves_the_text_report_unchanged() {
  fixture_jig_repo
  fixture_task done-1 task/done-1 ready "class:T2" "knowledge_consolidated:true"
  local before
  before=$(jig status 2>&1)
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_eq "$before" "$(jig status 2>&1)"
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

# _stq_epic <spec> <task>... — a spec whose roadmap declares an open epic, and
# tasks linked to it by their Spec: line.
_stq_epic() {
  local spec="$1" id
  shift
  mkdir -p ".ai/specs/$spec"
  printf '# %s\n' "$spec" > ".ai/specs/$spec/spec.md"
  printf '# Roadmap\n\nEpic: epic/%s\n\n## Phase 1 — One\n' "$spec" > ".ai/specs/$spec/roadmap.md"
  for id in "$@"; do
    fixture_task "$id" "task/$id" active
    printf '# %s\n\nSpec: .ai/specs/%s/ — Phase 1\n' "$id" "$spec" > ".ai/workspace/tasks/$id/task.md"
  done
}


# _stq_age_request <id> — make the pause request of <id> years old, so its age is
# counted in days and no test meets a minute boundary.
_stq_age_request() {
  awk -F '\t' -v r="task:$1" 'BEGIN { OFS = "\t" } $1 == "request" && $2 == r { $4 = "2020-01-01T00:00:00Z" } { print }' \
    .ai/runtime/queue > queue.tmp && mv queue.tmp .ai/runtime/queue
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

test_status_queue_terminal_shows_the_place_as_notes() {
  _stq_setup a b c
  jig queue set a --priority 2 >/dev/null
  jig queue depend b --on a --reason "after a" >/dev/null
  jig queue request b pause >/dev/null
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  local row
  row=$(printf '%s\n' "$OUT" | grep ' a  ' | head -1)
  assert_contains "$row" "queue 1/2"
  assert_contains "$row" "priority 2"
  row=$(printf '%s\n' "$OUT" | grep ' b  ' | head -1)
  assert_contains "$row" "queue 2/2"
  assert_contains "$row" "waits for task:a: after a"
  assert_contains "$row" "pause requested"
  # A task that needs the reader carries what it waits for as a detail.
  jig task pause c >/dev/null
  jig queue depend c --on b --reason "after b" >/dev/null
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  printf '%s\n' "$OUT" | grep -Eq '^ +queue: waits for task:b: after b$' || fail "no detail: $OUT"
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

test_status_has_no_advice_line_without_a_queue_file() {
  fixture_jig_repo
  fixture_task a task/a active "class:T1"
  [ ! -f .ai/runtime/queue ] || fail "the fixture has a queue"
  run jig status
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "next:"
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "next:"
}

test_status_terminal_shows_the_advice_among_the_tasks_and_not_under_needs() {
  _status_next_queue
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "next: task:a — "
  # Whatever else needs the reader (the fixture has no session hook), not this.
  assert_not_contains "$OUT" "warn  next:"
  assert_eq "" "$(printf '%s\n' "$OUT" | awk '/^-- /{s=$2} /next: task:a/ && s=="Needs"{print "needs"}')"
  # The row sits in the tasks section.
  assert_eq "Tasks" "$(printf '%s\n' "$OUT" | awk '/^-- /{s=$2} /next: task:a/{print s}')"
  # `next: none` is an answer too, never an item that needs the reader.
  jig task pause a >/dev/null
  jig task pause b >/dev/null
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "next: none — every queued task is paused"
  assert_eq "Tasks" "$(printf '%s\n' "$OUT" | awk '/^-- /{s=$2} /next: none/{print s}')"
  assert_not_contains "$OUT" "warn  next:"
}

test_status_json_is_unchanged_by_the_queue() {
  _status_next_queue
  run jig status --json
  assert_not_contains "$OUT" "next:"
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

# An upgrade waiting for its merge is something a program keeps showing after
# a restart: read from the forge cache, never from the program's memory.
test_status_names_an_upgrade_pull_request_waiting_for_its_merge() {
  local t
  t=$(printf '\t')
  _st_upgrade_pr_repo "jig/upgrade-9.9.9${t}main${t}open${t}pending${t}2026-10-20T10:00:00Z${t}abc123${t}https://github.com/o/r/pull/12" \
    "task/other${t}main${t}open${t}green${t}2026-10-20T10:00:00Z${t}def456${t}https://github.com/o/r/pull/11"
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '"attention":[{"kind":"upgrade-pull-request-waiting","subject":{"type":"project","id":null},"tasks":[],"title":"An upgrade of Jig waits for its pull request to be merged","detail":"jig/upgrade-9.9.9 into main, open as of 2026-10-20T10:00:00Z","todo":"Review and merge the pull request, then run jig upgrade --land to bring it here.","url":"https://github.com/o/r/pull/12","pull_request":{"branch":"jig/upgrade-9.9.9","base":"main","state":"open","fetched_at":"2026-10-20T10:00:00Z"},"versions":{"to":"9.9.9"}}]'

  run jig status
  assert_eq 0 "$RC"
  # shellcheck disable=SC2016
  assert_contains "$OUT" 'upgrade pull request: jig/upgrade-9.9.9 into main open as of 2026-10-20T10:00:00Z (https://github.com/o/r/pull/12); merge it, then run `jig upgrade --land`'
}

# Merged on the forge, but main here still records the old Jig: the item asks
# for `jig upgrade --land`. A cache line written before the head and url
# columns existed still reads, with no url.
test_status_names_a_merged_upgrade_not_brought_here() {
  local t version
  t=$(printf '\t')
  _st_upgrade_pr_repo "jig/upgrade-9.9.9-2${t}main${t}merged${t}-${t}2026-10-20T10:00:00Z"
  version=$(_status_project_version)
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '{"kind":"upgrade-pull-request-merged","subject":{"type":"project","id":null},"tasks":[],"title":"An upgrade of Jig was merged but is not here yet","detail":"jig/upgrade-9.9.9-2 merged into main as of 2026-10-20T10:00:00Z; main here is still at '"$version"'","todo":"jig upgrade --land","url":null,"pull_request":{"branch":"jig/upgrade-9.9.9-2","base":"main","state":"merged","fetched_at":"2026-10-20T10:00:00Z"},"versions":{"to":"9.9.9"}}'

  run jig status
  # shellcheck disable=SC2016
  assert_contains "$OUT" "upgrade pull request: jig/upgrade-9.9.9-2 merged into main as of 2026-10-20T10:00:00Z, main here is still at $version; run \`jig upgrade --land\`"

  # Once main here carries the version, the merged upgrade is history.
  sed 's/^jig\.version: .*/jig.version: 9.9.9/' .ai/manifest > manifest.tmp
  mv manifest.tmp .ai/manifest
  git commit -q -am "landed"
  _st_json
  assert_not_contains "$OUT" "upgrade-pull-request"
  run jig status
  assert_not_contains "$OUT" "upgrade pull request:"
}

# A return to a release: main records unreleased code (9.9.9+abc1234) and the
# upgrade branch, named for 9.9.9 alone, records 9.9.9. Open, it waits; merged
# and not here, it is to be landed (task dev-channel-stays-out-of-projects, F8).
test_status_names_an_upgrade_pull_request_that_returns_to_the_release() {
  local t
  t=$(printf '\t')
  _st_upgrade_pr_repo "jig/upgrade-9.9.9${t}main${t}open${t}pending${t}2026-10-20T10:00:00Z${t}abc123${t}https://github.com/o/r/pull/12"
  sed 's/^jig\.version: .*/jig.version: 9.9.9+abc1234/' .ai/manifest > manifest.tmp
  mv manifest.tmp .ai/manifest
  git commit -q -am "took unreleased 9.9.9+abc1234"
  git checkout -q -b jig/upgrade-9.9.9
  sed 's/^jig\.version: .*/jig.version: 9.9.9/' .ai/manifest > manifest.tmp
  mv manifest.tmp .ai/manifest
  git commit -q -am "Upgrade Jig to 9.9.9"
  git checkout -q main

  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_contains "$OUT" '"kind":"upgrade-pull-request-waiting"'

  printf 'jig/upgrade-9.9.9%smain%smerged%s-%s2026-10-21T10:00:00Z\n' "$t" "$t" "$t" "$t" > .ai/runtime/forge-cache
  _st_json
  assert_contains "$OUT" '"kind":"upgrade-pull-request-merged"'
  assert_contains "$OUT" 'main here is still at 9.9.9+abc1234'

  # Landed: main records what the branch records, and the item is history.
  git merge -q --ff-only jig/upgrade-9.9.9
  _st_json
  assert_not_contains "$OUT" "upgrade-pull-request"
}

# Only Jig's own upgrade branches into the base, and only their newest pull
# request: a closed one, one into another base and a branch of somebody
# else's make no item.
test_status_upgrade_pull_request_items_read_only_the_newest_into_the_base() {
  local t
  t=$(printf '\t')
  _st_upgrade_pr_repo "jig/upgrade-9.9.9${t}main${t}closed${t}-${t}2026-10-21T10:00:00Z${t}-${t}-" \
    "jig/upgrade-9.9.9${t}main${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}-" \
    "jig/upgrade-8.8.8${t}develop${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}-" \
    "my/upgrade-7.7.7${t}main${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}-"
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_not_contains "$OUT" "upgrade-pull-request"
}

# While an upgrade waits on its pull request, `upgrade-available` is not said:
# a second `jig upgrade` would only cut a second branch for it (fapost-core
# #322 and #323).
test_status_json_holds_upgrade_available_back_while_an_upgrade_waits() {
  local t
  t=$(printf '\t')
  _st_upgrade_pr_repo "jig/upgrade-9.0.0${t}main${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}https://github.com/o/r/pull/12"
  _st_upgrade_item 9.0.0
  assert_eq "" "$ITEM" "upgrade-available was offered beside the waiting upgrade"
  assert_contains "$OUT" '"kind":"upgrade-pull-request-waiting"'
  rm -f .ai/runtime/forge-cache
  _st_upgrade_item 9.0.0
  assert_contains "$ITEM" '"kind":"upgrade-available"'
}

# A checkout on a task's branch whose Jig is older than this machine's, while the
# base branch here already records it (an upgrade merged and the base moved): the
# way forward is to merge the base, not `jig upgrade`, which would answer
# "nothing changed" there. `upgrade-on-base` replaces `upgrade-available`; on the
# base itself, or while the base is behind too, nothing changes.
test_status_json_says_upgrade_on_base_for_a_branch_behind_its_base() {
  fixture_jig_repo
  git add -A
  git commit -q -m "jig init"
  git checkout -q -b task/behind
  git checkout -q main
  sed 's/^jig\.version: .*/jig.version: 9.0.0/' .ai/manifest > manifest.tmp
  mv manifest.tmp .ai/manifest
  git commit -q -am "the base took the upgrade"
  git checkout -q task/behind
  local version
  version=$(_status_project_version)

  _st_upgrade_item 9.0.0
  assert_eq "" "$ITEM" "upgrade-available was offered although the base has the upgrade"
  assert_contains "$OUT" '"kind":"upgrade-on-base"'
  assert_contains "$OUT" '"todo":"git merge main"'
  assert_contains "$OUT" "\"versions\":{\"from\":\"$version\",\"to\":\"9.0.0\"}"

  # The machine is newer than the base too: an upgrade is still what is missing.
  _st_upgrade_item 9.1.0
  assert_contains "$ITEM" '"kind":"upgrade-available"'
  assert_not_contains "$OUT" '"kind":"upgrade-on-base"'

  # On the base, behind the machine: `jig upgrade` it is.
  git checkout -q main
  _st_upgrade_item 9.1.0
  assert_contains "$ITEM" '"kind":"upgrade-available"'
  assert_not_contains "$OUT" '"kind":"upgrade-on-base"'
}

# Right after `jig upgrade --land` the cache may still say open: a base here
# that already records the version makes no item. A branch name with no
# version reads as `"to": null`.
test_status_upgrade_waiting_is_quiet_once_the_base_has_its_version() {
  local t
  t=$(printf '\t')
  _st_upgrade_pr_repo "jig/upgrade-9.9.9${t}main${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}-" \
    "jig/upgrade-later${t}main${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}-"
  sed 's/^jig\.version: .*/jig.version: 9.9.9/' .ai/manifest > manifest.tmp
  mv manifest.tmp .ai/manifest
  git commit -q -am "landed"
  _st_json
  assert_eq 0 "$RC" "$ERR"
  assert_not_contains "$OUT" '"branch":"jig/upgrade-9.9.9"'
  assert_contains "$OUT" '"pull_request":{"branch":"jig/upgrade-later","base":"main","state":"open","fetched_at":"2026-10-20T10:00:00Z"},"versions":{"to":null}}'
}

# An upgrade pull request for an older version than this machine's Jig — one
# nobody merged or closed — does not hide the newer upgrade; one for this
# machine's version, or a newer one, still does (task upgrade-land-followups,
# F6).
test_status_json_offers_a_newer_upgrade_beside_an_old_waiting_one() {
  local t
  t=$(printf '\t')
  _st_upgrade_pr_repo "jig/upgrade-8.0.0${t}main${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}https://github.com/o/r/pull/12"
  _st_upgrade_item 9.0.0
  assert_contains "$OUT" '"kind":"upgrade-pull-request-waiting"'
  assert_contains "$ITEM" '"kind":"upgrade-available"'
  assert_contains "$OUT" '"versions":{"from":"'"$(_status_project_version)"'","to":"9.0.0"}'

  printf '%s\n' "jig/upgrade-9.1.0${t}main${t}open${t}-${t}2026-10-20T10:00:00Z${t}-${t}-" > .ai/runtime/forge-cache
  _st_upgrade_item 9.0.0
  assert_eq "" "$ITEM" "upgrade-available was offered beside an upgrade to a newer version"
}

# --- the staging flow ------------------------------------------------------------

# A project on the staging flow says so, with how many live tasks are on the
# staging branch and behind it, and each task line says which; a project on
# `direct` prints neither.
test_status_names_the_staging_flow_and_where_each_task_stands() {
  fixture_staging_repo
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "flow: staging via staging; on staging: 2, behind staging: 1"
  assert_contains "$OUT" "task on class=T2 status=active staging=on"
  assert_contains "$OUT" "task behind class=T2 status=active staging=behind"
  assert_contains "$OUT" "task promoted class=T2 status=active staging=on"
  assert_contains "$OUT" "task never class=T2 status=active"$'\n'
  assert_contains "$OUT" "task fresh class=T2 status=active"$'\n'
  sed 's|^git.flow:.*|git.flow: direct|' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "flow:"
  assert_not_contains "$OUT" "staging="
}

# With `git.staging_land: external` CI merges a task into the staging branch
# with no pull request; what it merged reads as for any landed task, from git
# alone, once fetched.
test_status_reads_what_ci_landed_on_staging() {
  fixture_staging_repo
  printf 'git.staging_land: external\n' >> .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "flow: staging via staging; on staging: 2, behind staging: 1"
  assert_contains "$OUT" "task never class=T2 status=active"$'\n'
  fixture_staging_ci_lands never
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "flow: staging via staging; on staging: 3, behind staging: 1"
  assert_contains "$OUT" "task never class=T2 status=active staging=on"
  assert_contains "$OUT" "task behind class=T2 status=active staging=behind"
}

# A staging flow that cannot work, or whose branch origin does not have, is
# named instead of counted.
test_status_says_when_the_staging_flow_cannot_be_read() {
  fixture_staging_repo
  sed '/^git.staging_branch:/d' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "flow: staging, not usable: git.staging_branch: the staging flow needs the name of the staging branch (jig doctor)"
  assert_not_contains "$OUT" "staging="
  printf 'git.staging_branch: qa\n' >> .ai/config.yaml
  run jig status
  assert_contains "$OUT" "flow: staging via qa, which origin does not have (git fetch, or push it)"
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_contains "$OUT" "warn  flow: staging via qa, which origin does not have"
}

test_status_a_terminal_shows_the_staging_flow_with_the_tasks() {
  fixture_staging_repo
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  T2  behind              behind staging"
  assert_contains "$OUT" "  T2  on                  on staging"
  assert_contains "$OUT" "  .   flow: staging via staging; on staging: 2, behind staging: 1"
}

# --- the staging drift report (adr-20261112-the-staging-drift-report-is-read-from-git-by-branch-name)

# st_backdate_staging <days> — origin's staging branch rebuilt with the commits
# of its first-parent line <days> old: the same trees and other parents.
st_backdate_staging() {
  local when root new c rest p
  when="$(( $(date +%s) - $1 * 86400 )) +0000"
  root=$(git merge-base origin/staging main)
  new=$root
  for c in $(git rev-list --first-parent --reverse origin/staging "^$root"); do
    rest=$(git rev-list --parents -n 1 "$c")
    set -- -p "$new"
    for p in $(printf '%s\n' "$rest" | cut -d ' ' -f 3-); do
      set -- "$@" -p "$p"
    done
    new=$(GIT_COMMITTER_DATE="$when" git commit-tree "$c^{tree}" "$@" -m "$(git log -1 --format=%s "$c")")
  done
  git push -q -f origin "$new:refs/heads/staging"
  git fetch -q origin
}

# A task whose work has waited on staging longer than git.staging_stale_after
# with no promotion open is named, with how long; a fresh one is not, and
# neither is one this checkout promoted.
test_status_names_a_task_waiting_on_staging_with_no_promotion() {
  fixture_staging_repo
  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "with no promotion"
  st_backdate_staging 20
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "staging: on has waited on staging 20 day(s) with no promotion (jig task promote on)"
  assert_contains "$OUT" "staging: behind has waited on staging 20 day(s) with no promotion (jig task promote behind)"
  assert_not_contains "$OUT" "staging: never "
  # A promotion this checkout opened, which no forge cache contradicts.
  printf 'promote_url: https://example.test/pull/9\n' >> .ai/workspace/tasks/on/state
  run jig status
  assert_not_contains "$OUT" "staging: on has waited"
  # The threshold is the project's; a number with a leading zero is still decimal.
  printf 'git.staging_stale_after: 30d\n' >> .ai/config.yaml
  run jig status
  assert_not_contains "$OUT" "with no promotion"
  sed 's|^git.staging_stale_after:.*|git.staging_stale_after: 08d|' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "staging: behind has waited on staging 20 day(s) with no promotion"
  sed 's|^git.staging_stale_after:.*|git.staging_stale_after: 30d|' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  sed 's|^git.staging_stale_after:.*|git.staging_stale_after: soon|' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  run jig status
  assert_contains "$OUT" "staging: git.staging_stale_after: 'soon' is not a duration (e.g. 14d); tasks waiting on staging are not named"
}

# A promotion the forge merged is not one the task waits for, even when a
# squash left the task's own commits on staging outside the base.
test_status_a_merged_promotion_is_not_waiting_on_staging() {
  local t
  t=$(printf '\t')
  fixture_staging_repo
  st_backdate_staging 20
  mkdir -p .ai/runtime
  printf '%s\n' "task/on${t}main${t}merged${t}-${t}2026-11-12T09:00:00Z${t}-${t}-${t}-" \
    "task/behind${t}main${t}closed${t}-${t}2026-11-12T09:00:00Z${t}-${t}-${t}-" > .ai/runtime/forge-cache
  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "staging: on has waited"
  # One closed unmerged is no promotion.
  assert_contains "$OUT" "staging: behind has waited on staging 20 day(s) with no promotion (jig task promote behind)"
}

# Read from git by branch name: a task branch on origin that no workspace here
# knows is named as well: a colleague's work is not orphaned.
test_status_names_a_colleagues_task_waiting_on_staging() {
  fixture_staging_repo
  git checkout -q -b task/theirs main
  printf 'theirs\n' > theirs.txt
  git add theirs.txt
  git commit -q -m theirs
  git push -q origin task/theirs
  git checkout -q -B staging origin/staging
  git merge -q --no-ff -m "ship theirs" task/theirs
  git push -q origin staging
  git checkout -q main
  git branch -D -q staging task/theirs
  git fetch -q origin
  printf 'git.staging_stale_after: 0d\n' >> .ai/config.yaml
  run jig status
  assert_eq 0 "$RC"
  # Known here only by its branch: promoted by id from any checkout, or by its owner.
  assert_contains "$OUT" "staging: theirs has waited on staging 0 day(s) with no promotion (jig task promote theirs, from any checkout, or ask its owner)"
  run jig status --json
  assert_contains "$OUT" "run jig task promote theirs from any checkout, or ask its owner"
}

# Commits on staging that the base lacks and no live task branch holds are
# counted; a promoted task whose branch is gone is not, since its work is in
# the base.
test_status_counts_staging_work_no_live_task_owns() {
  fixture_staging_repo
  run jig status
  assert_not_contains "$OUT" "no live task branch holds"
  git checkout -q -B staging origin/staging
  printf 'direct\n' > direct.txt
  git add direct.txt
  git commit -q -m "straight onto staging"
  git push -q origin staging
  git checkout -q main
  git branch -D -q staging
  git fetch -q origin
  run jig status
  assert_contains "$OUT" "staging: 1 commit(s) of yours on staging that the base does not have and no live task branch holds (list them: jig staging ack --dry-run; mark them as known: jig staging ack)"
  # A task branch deleted while its work is not in the base: orphaned.
  git branch -D -q task/on
  run jig status
  assert_contains "$OUT" "staging: 2 commit(s) of yours on staging that the base does not have"
  # A promoted task's branch deleted once its work reached the base: its
  # commits are in the base, so they count for nobody.
  git push -q origin "$(git rev-parse task/promoted):refs/heads/main"
  git branch -D -q task/promoted
  git fetch -q origin
  run jig status
  assert_contains "$OUT" "staging: 2 commit(s) of yours on staging"
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_contains "$OUT" "staging: 2 commit(s) of yours on staging that the base does not have"
  # A task branch the template does not name holds its commits too, and the
  # command named lists exactly what was counted.
  git checkout -q -b feature/odd main
  printf 'odd\n' > odd.txt
  git add odd.txt
  git commit -q -m odd
  git checkout -q -B staging origin/staging
  git merge -q --no-ff -m "ship odd" feature/odd
  git push -q origin staging
  git checkout -q main
  git branch -D -q staging
  git fetch -q origin
  fixture_task odd feature/odd active "class:T2"
  run jig status
  assert_contains "$OUT" "staging: 2 commit(s) of yours on staging that the base does not have and no live task branch holds (list them: jig staging ack --dry-run; mark them as known: jig staging ack)"
  run jig staging ack --dry-run
  assert_eq 0 "$RC"
  assert_contains "$OUT" "staging: 2 commit(s) of yours on staging would be acknowledged (jig staging ack)"
  assert_not_contains "$OUT" " odd"
}

# Somebody else's commits on staging are named nowhere: not in the text, the
# page, `--json` or the dry run
# (adr-20261113-staging-work-is-reported-to-its-own-author-until-acknowledged).
test_status_names_no_one_elses_staging_work() {
  fixture_staging_repo
  git checkout -q -B staging origin/staging
  printf 'theirs\n' > theirs.txt
  git add theirs.txt
  GIT_AUTHOR_NAME=colleague GIT_AUTHOR_EMAIL=colleague@test git commit -q -m "a colleague's fix"
  git push -q origin staging
  git checkout -q main
  git branch -D -q staging
  git fetch -q origin
  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "no live task branch holds"
  run jig status --json
  assert_not_contains "$OUT" "staging-unowned"
  assert_not_contains "$OUT" "a colleague's fix"
  run jig status --html
  assert_not_contains "$(cat .ai/runtime/status.html)" "no live task branch holds"
  run jig staging ack --dry-run
  assert_contains "$OUT" "staging: nothing of yours on staging to acknowledge"
  # The same person under another address is still the person; the name is enough.
  git checkout -q -B staging origin/staging
  printf 'mine\n' > mine.txt
  git add mine.txt
  GIT_AUTHOR_EMAIL=old-address@test git commit -q -m "mine, from the old address"
  git push -q origin staging
  git checkout -q main
  git branch -D -q staging
  git fetch -q origin
  run jig status
  assert_contains "$OUT" "staging: 1 commit(s) of yours on staging"
}

# This checkout's open promotion that the forge cache calls conflicting with
# the base is named, with the command that refreshes it.
test_status_names_a_promotion_that_conflicts_with_the_base() {
  local t
  t=$(printf '\t')
  fixture_staging_repo
  printf 'promote_url: https://example.test/pull/7\n' >> .ai/workspace/tasks/on/state
  mkdir -p .ai/runtime
  printf '%s\n' "task/on${t}main${t}open${t}-${t}2026-11-12T09:00:00Z${t}-${t}https://example.test/pull/7${t}conflicting" > .ai/runtime/forge-cache
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "staging: the promotion of on conflicts with main as of 2026-11-12T09:00:00Z (run jig task promote on again)"
  run jig status --json
  assert_contains "$OUT" '"kind":"promotion-conflicting","subject":{"type":"task","id":"on"}'
  assert_contains "$OUT" '"url":"https://example.test/pull/7"'
  # One the forge calls mergeable, or a cache that predates the column, says nothing.
  printf '%s\n' "task/on${t}main${t}open${t}-${t}2026-11-12T09:00:00Z${t}-${t}https://example.test/pull/7" > .ai/runtime/forge-cache
  run jig status
  assert_not_contains "$OUT" "conflicts with"
  # Off the staging flow: nothing.
  printf '%s\n' "task/on${t}main${t}open${t}-${t}2026-11-12T09:00:00Z${t}-${t}-${t}conflicting" > .ai/runtime/forge-cache
  sed 's|^git.flow:.*|git.flow: direct|' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  run jig status
  assert_not_contains "$OUT" "staging:"
}

# The page and `jig status --json` carry the drift as items.
test_status_json_carries_the_staging_drift() {
  fixture_staging_repo
  printf 'git.staging_stale_after: 0d\n' >> .ai/config.yaml
  git checkout -q -B staging origin/staging
  printf 'direct\n' > direct.txt
  git add direct.txt
  git commit -q -m "straight onto staging"
  git push -q origin staging
  git checkout -q main
  git branch -D -q staging
  git fetch -q origin
  run jig status --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"kind":"staging-unpromoted","subject":{"type":"task","id":"on"},"tasks":["on"]'
  assert_contains "$OUT" '"staging":{"branch":"task/on","days":0}'
  assert_contains "$OUT" '"kind":"staging-unowned","subject":{"type":"project","id":null},"tasks":[]'
  assert_contains "$OUT" '"staging":{"commits":1,"list":[{"sha":"'"$(git rev-parse origin/staging)"'","subject":"straight onto staging","date":"'
  assert_contains "$OUT" '"ack":"jig staging ack --expect 1"}'
  run jig status --html
  assert_file_contains .ai/runtime/status.html "Your work on staging that no live task branch holds"
  # Acknowledged, it leaves every form.
  run jig staging ack
  assert_eq 0 "$RC"
  run jig status --json
  assert_not_contains "$OUT" "staging-unowned"
}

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

# A parked task leaves the lines of the work going on and is named, with its
# reason, on a line of its own; a resumed one is back among them.
test_status_lists_parked_tasks_on_their_own_line() {
  _st_park on promoted never
  printf 'pr_url: https://forge.test/pr/3\n' >> .ai/workspace/tasks/never/state
  # Landing waits for the approval the cache holds.
  mkdir -p .ai/runtime
  printf 'task/never\tstaging\topen\t-\t2026-11-14T09:00:00Z\t-\thttps://forge.test/pr/3\tmergeable\tapproved\t-\n' > .ai/runtime/forge-cache
  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "parked: never (review, landing), on (signal), promoted (signal)"
  assert_not_contains "$OUT" "task on class"
  assert_not_contains "$OUT" "task promoted class"
  assert_contains "$OUT" "task behind class=T2 status=active staging=behind"
  assert_contains "$OUT" "flow: staging via staging; on staging: 2, behind staging: 1"
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  .   parked: never (review, landing), on (signal), promoted (signal)"
  run jig status --html
  assert_eq 0 "$RC"
  assert_contains "$(cat .ai/runtime/status.html)" '<details id="parked"><summary>Parked at the staging branch</summary>'
  assert_contains "$(cat .ai/runtime/status.html)" '<span class="badge">parked: signal</span>'
  jig task resume on >/dev/null
  run jig status
  assert_contains "$OUT" "parked: never (review, landing), promoted (signal)"
  assert_contains "$OUT" "task on class=T2 status=active staging=on"
}

# With every live task parked, the report does not also say there is none.
test_status_with_only_parked_tasks_does_not_say_there_are_none() {
  _st_park on promoted
  rm -rf .ai/workspace/tasks/behind .ai/workspace/tasks/never .ai/workspace/tasks/fresh
  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "no active tasks"
  assert_contains "$OUT" "parked: on (signal), promoted (signal)"
}

# What needs the reader: a task waiting for the signal asks nothing of them —
# not a git step, not its staging pull request — and one whose staging pull
# request they land says so.
test_status_json_asks_nothing_of_a_task_parked_for_the_signal() {
  _st_park on never
  sed 's/^knowledge_consolidated: false$/knowledge_consolidated: true/' .ai/workspace/tasks/on/state > s.tmp
  mv s.tmp .ai/workspace/tasks/on/state
  # `external`: CI landed it, so it has no pull request, and agent.git below
  # `pr` would otherwise make "open a pull request" the reader's step.
  printf 'agent.git: push\n' > .ai/config.local.yaml
  printf 'git.staging_land: external\n' >> .ai/config.yaml
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" '"kind":"git-step","subject":{"type":"task","id":"on"}'
  rm -f .ai/config.local.yaml
  sed '/^git.staging_land:/d' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  printf 'pr_url: https://forge.test/pr/4\n' >> .ai/workspace/tasks/on/state
  printf 'pr_url: https://forge.test/pr/5\n' >> .ai/workspace/tasks/never/state
  mkdir -p .ai/runtime
  printf 'task/never\tstaging\topen\t-\t2026-11-14T09:00:00Z\t-\thttps://forge.test/pr/5\tmergeable\tapproved\t-\n' > .ai/runtime/forge-cache
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" '"subject":{"type":"task","id":"on"},"tasks":["on"],"title":"A pull request'
  assert_contains "$OUT" '"kind":"pull-request-waiting","subject":{"type":"task","id":"never"},"tasks":["never"],"title":"A pull request is waiting for review and for you to land it"'
}

# An item about a task's open pull request says what the forge cache last said
# and carries the task's own action rows (adr-20261114-a-persons-pull-request-
# action-does-not-read-agent-git).
test_status_json_pull_request_items_carry_the_cache_and_the_actions() {
  local t
  t=$(printf '\t')
  _st_park never
  printf 'pr_url: https://forge.test/pr/5\n' >> .ai/workspace/tasks/never/state
  printf 'pr_url: https://forge.test/pr/6\n' >> .ai/workspace/tasks/behind/state
  mkdir -p .ai/runtime
  printf '%s\n' \
    "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}approved${t}-" \
    "task/behind${t}main${t}open${t}red${t}2026-11-14T09:05:00Z${t}-${t}https://forge.test/pr/6${t}-" > .ai/runtime/forge-cache
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  # Parked for review and landing: the person's land, and the cache's words.
  assert_contains "$OUT" '"title":"A pull request is waiting for review and for you to land it","detail":"CI is green and it merges cleanly, as of 2026-11-14T09:00:00Z","todo":"Land it: jig task land never --by human; see why it waits: jig task pr-status never --json","url":"https://forge.test/pr/5","pull_request":{"branch":"task/never","base":"staging","state":"open","fetched_at":"2026-11-14T09:00:00Z","url":"https://forge.test/pr/5","ci":"green","mergeable":"mergeable","review":{"state":"approved","waiting_for":[]}},"actions":[{"id":"land","command":"jig task land never --by human","offered":'
  assert_contains "$OUT" '{"id":"pr-status","command":"jig task pr-status never --json","offered":true,"reason":null}]'
  assert_not_contains "$OUT" '"id":"merge","command":"jig task merge-pr never'
  # The plain one: the direct flow's merge. Its row is withheld on red checks,
  # so the words are the person's, with no command for an agent to take.
  assert_contains "$OUT" '"detail":"CI is red, as of 2026-11-14T09:05:00Z","todo":"Not yet: its checks are not green. A person merges it once that is settled; see why it waits: jig task pr-status behind --json"'
  assert_contains "$OUT" '"mergeable":null,"review":null},"actions":[{"id":"merge","command":"jig task merge-pr behind --by human","offered":'
  assert_not_contains "$OUT" "jig merges one itself"
  assert_not_contains "$OUT" "jig lands it itself"
  # The page renders the same words.
  run jig status --html
  assert_eq 0 "$RC"
  assert_contains "$(cat .ai/runtime/status.html)" "CI is green and it merges cleanly, as of 2026-11-14T09:00:00Z"
  assert_contains "$(cat .ai/runtime/status.html)" "Land it: jig task land never --by human"
  # No entry in the cache: the words fall back, and the object is null, never
  # one whose `state` is null -- a consumer that reads `state` as a string
  # (Jig UI 0.7.0) would refuse the whole read. The url and actions stay.
  : > .ai/runtime/forge-cache
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"detail":"parked at the staging branch"'
  assert_contains "$OUT" '"url":"https://forge.test/pr/5","pull_request":null,"actions":[{"id":"land",'
  assert_not_contains "$OUT" '"state":null'
  # A conflict, and a running check, in their own words.
  printf '%s\n' \
    "task/never${t}staging${t}open${t}pending${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}-" \
    "task/behind${t}main${t}open${t}green${t}2026-11-14T09:05:00Z${t}-${t}https://forge.test/pr/6${t}conflicting" > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"detail":"CI is running, as of 2026-11-14T09:00:00Z"'
  assert_contains "$OUT" '"detail":"it conflicts with main, as of 2026-11-14T09:05:00Z"'
}

# A task parked for review that is not a landing yet is still the reader's
# business: the pull request waits for a reviewer, or was sent back. Each says
# so in its title, names who is waited for, and carries the review in the item's
# pull request (the cache's review column, never the forge).
test_status_json_names_the_review_a_parked_pull_request_waits_for() {
  local t
  t=$(printf '\t')
  _st_park never
  printf 'pr_url: https://forge.test/pr/5\n' >> .ai/workspace/tasks/never/state
  mkdir -p .ai/runtime
  printf '%s\n' \
    "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}waiting${t}ann,bo" \
    > .ai/runtime/forge-cache
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"title":"A pull request is waiting for review","detail":"waiting for review from ann, bo; CI is green and it merges cleanly, as of 2026-11-14T09:00:00Z"'
  assert_contains "$OUT" '"review":{"state":"waiting","waiting_for":["ann","bo"]}},"actions":[{"id":"land",'
  assert_not_contains "$OUT" "waiting for review and for you to land it"
  # The text report names it on the parked line, without the landing hint.
  run jig status
  assert_contains "$OUT" "parked: never (review)"
  assert_not_contains "$OUT" "(review, landing)"

  printf '%s\n' \
    "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}changes${t}-" \
    > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"title":"Changes were requested on a pull request"'
  assert_contains "$OUT" '"todo":"Take it back for a fix: jig task resume never; see the review: jig task pr-status never --json"'
  assert_contains "$OUT" '"review":{"state":"changes","waiting_for":[]}},"actions":[{"id":"resume","command":"jig task resume never","offered":true,"reason":null},{"id":"pr-status",'
  assert_not_contains "$OUT" '{"id":"land","command":"jig task land never --by human"'
  # A promotion opened by hand and closed is not the pull request the review
  # was read from: the item names the one into staging.
  printf '%s\n' \
    "task/never${t}main${t}closed${t}-${t}2026-11-14T09:10:00Z${t}-${t}https://forge.test/pr/9${t}-" \
    "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}changes${t}-" \
    > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"pull_request":{"branch":"task/never","base":"staging","state":"open","fetched_at":"2026-11-14T09:00:00Z","url":"https://forge.test/pr/5","ci":"green","mergeable":"mergeable","review":{"state":"changes","waiting_for":[]}}'

  # Nobody has looked yet, or the cache cannot say: it still waits for review.
  printf '%s\n' \
    "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}none${t}-" \
    > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"title":"A pull request is waiting for review"'
  assert_contains "$OUT" '"review":{"state":"none","waiting_for":[]}}'
  : > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"title":"A pull request is waiting for review"'
  assert_contains "$OUT" '"pull_request":null,"actions"'

  # Approved is the landing, and when the project asks for no review, so is
  # every other state.
  printf '%s\n' \
    "task/never${t}staging${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/5${t}mergeable${t}approved${t}-" \
    > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"title":"A pull request is waiting for review and for you to land it"'
  printf 'git.staging_review: none\n' >> .ai/config.yaml
  : > .ai/runtime/forge-cache
  run jig status --json
  assert_contains "$OUT" '"title":"A pull request is waiting for review and for you to land it"'
}

# --- drafts: jig-idea conversations kept before there is a spec ---------------

test_status_a_terminal_lists_drafts_beside_the_specs_not_as_something_to_do() {
  fixture_jig_repo
  printf 'a conversation\n' > in.md
  jig spec draft write idea-a --from in.md >/dev/null

  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "  drafts      1"
  assert_contains "$OUT" "jig spec draft list"
  assert_not_contains "$OUT" "drafts:"
}

# --- the per-user pr-review skill ---------------------------------------------
# (adr-20261112-the-pr-review-skill-is-installed-per-user)

# A hook path a gate would refuse is named before anyone reaches the gate, and
# status never runs a hook (adr-20261113-a-project-script-can-refuse-a-completion-gate).
test_status_names_a_gate_hook_path_that_does_not_exist() {
  fixture_jig_repo
  mkdir -p .ai/hooks
  printf '#!/usr/bin/env bash\ntouch ran.txt\n' > .ai/hooks/ok.sh
  chmod +x .ai/hooks/ok.sh
  printf 'hooks.ship: [.ai/hooks/ok.sh, .ai/hooks/gone.sh]\n' >> .ai/config.yaml

  run jig status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "gate hook: hooks.ship names .ai/hooks/gone.sh, which does not exist; every ship gate refuses until it is fixed"
  assert_not_contains "$OUT" "names .ai/hooks/ok.sh"
  [ ! -e ran.txt ] || fail "jig status ran a hook"
}

# --- hook waivers (adr-20261114-a-person-waives-a-gate-hooks-refusal-for-one-task)

# _status_waived_fixture — a task with one waived hook, and a blocking finding.
_status_waived_fixture() {
  fixture_jig_repo
  fixture_task t-w task/t-w active "class:T2"
  printf 'ready\t.ai/hooks/check.sh\t2026-11-14\tdocs land next\n' > .ai/workspace/tasks/t-w/waivers
}

test_status_a_terminal_lists_a_waived_hook_as_a_detail_of_its_task() {
  _status_waived_fixture
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task t-w class=T2 status=active waived=1"
  assert_contains "$OUT" "waived: hooks.ready .ai/hooks/check.sh: docs land next"
  assert_not_contains "$OUT" "queue: hook waived"
}

# --- waiting for you: autopilot runs stopped for a person ----------------------

# _status_stop_run <id> <question> [<stop time>] — a started task whose
# autopilot run stopped with <question>; the journal's stop time is rewritten
# to <stop time> when given, so the order of the block is not a matter of the
# clock.
_status_stop_run() {
  jig task new "$1" --class T2 >/dev/null
  jig task start "$1" >/dev/null
  jig task autopilot "$1" start >/dev/null
  jig task autopilot "$1" stop --reason "$2" >/dev/null
  [ -z "${3:-}" ] || sed "s/^[^	]*	stop	/$3	stop	/" ".ai/workspace/tasks/$1/autopilot" > .ai/runtime/ap.tmp \
    && mv .ai/runtime/ap.tmp ".ai/workspace/tasks/$1/autopilot"
}

test_status_waiting_block_lists_stopped_runs_with_their_question_oldest_first() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-b "which <db> to use & why?" 2026-01-02T00:00:00Z
  _status_stop_run run-a "say which base to land on" 2026-01-03T00:00:00Z
  _status_stop_run run-c "no" 2026-01-01T00:00:00Z
  run env JIG_TERMINAL=0 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "$(printf '%s\n' \
    'waiting for you: 3 autopilot runs (answer: jig task autopilot <id> answer --answer <text>)' \
    '  run-c: no' \
    '  run-b: which <db> to use & why?' \
    '  run-a: say which base to land on')"
  # Each run is named in the block and on its own task line, nowhere else.
  assert_contains "$OUT" "task run-a class=T2 status=active autopilot=stopped"
}

test_status_waiting_block_says_run_for_one_and_leaves_out_an_answered_run() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "first question"
  _status_stop_run run-2 "second question"
  jig task autopilot run-2 answer --answer "use sqlite" >/dev/null
  run env JIG_TERMINAL=0 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "waiting for you: 1 autopilot run (answer: jig task autopilot <id> answer --answer <text>)"
  assert_contains "$OUT" "  run-1: first question"
  assert_not_contains "$OUT" "run-2: second question"
  assert_contains "$OUT" "task run-2 class=T2 status=active autopilot=answered"
}

# The todo names `--by human` only when its row is offered: an agent reading
# `jig status` is not invited to take the person's way while its own run is on
# the pull request, or the checks are red.
test_status_todo_names_no_by_human_command_for_a_hidden_row() {
  local t
  t=$(printf '\t')
  fixture_jig_repo
  jig task new shipped --class T1 >/dev/null
  printf 'pr_url: https://forge.test/pr/7\n' >> .ai/workspace/tasks/shipped/state
  mkdir -p .ai/runtime
  printf '%s\n' "task/shipped${t}main${t}open${t}green${t}2026-11-14T09:00:00Z${t}-${t}https://forge.test/pr/7${t}mergeable${t}-${t}-" > .ai/runtime/forge-cache
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"todo":"Merge it: jig task merge-pr shipped --by human; see why it waits'
  # A run of autopilot is on it: the row is hidden, and so is the command.
  printf 'autopilot: on\n' >> .ai/workspace/tasks/shipped/state
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" '"todo":"Merge it: jig task merge-pr shipped --by human'
  assert_contains "$OUT" '"todo":"Not yet: the agent is on it. A person merges it once that is settled'
  run env JIG_TERMINAL=0 "$JIG_BIN" status
  assert_not_contains "$OUT" "merge-pr shipped --by human"
}

# The was-open todo splices the move in its own words when the row is hidden:
# "if it is still open: not yet, ...", not the command and not a fragment.
test_status_was_open_todo_names_no_by_human_command_while_the_agent_is_on_it() {
  fixture_jig_repo
  jig task new reopened --class T1 >/dev/null
  printf 'pr_url: https://forge.test/pr/8\nautopilot: on\n' >> .ai/workspace/tasks/reopened/state
  mkdir -p .ai/runtime
  {
    printf -- '--- run %s forge=github\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '2026-11-10T19:53:53Z task=reopened status=ready remote=open via=forge action=preserve\n'
  } > .ai/runtime/housekeeping.log
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" 'then, if it is still open: not yet: the agent is on it; a person takes it once that is settled'
  assert_not_contains "$OUT" 'still open: jig task merge-pr'
  assert_not_contains "$OUT" 'leave it to the person'
}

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

# A phase's answer form names `--by human` for the unattended runs only: a run
# with a person at it refuses the flag.
test_status_phase_stop_names_the_unattended_runs_for_by_human() {
  fixture_jig_repo
  local t
  for t in run-1 run-2; do
    jig task new "$t" --class T2 >/dev/null
    jig task start "$t" >/dev/null
    [ "$t" != run-2 ] || printf 'autopilot.unattended: true\n' >> .ai/config.local.yaml
    jig task autopilot "$t" start --phase alpha/1 >/dev/null
    jig task autopilot "$t" stop --reason "question from $t" >/dev/null
  done
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" 'answer --answer <text>; add --by human for the unattended: run-2; the coordinator resumes them.'
  assert_not_contains "$OUT" '<text> --by human'
  assert_not_contains "$OUT" '--by human for the unattended: run-1'
}

test_status_has_no_waiting_block_when_no_run_waits() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "a question"
  jig task autopilot run-1 answer --answer "go" >/dev/null
  jig task new other --class T1 >/dev/null
  run env JIG_TERMINAL=0 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "waiting for you"
}

test_status_waiting_block_marks_a_phase_task_and_a_run_at_its_repair_limit() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start --phase alpha/1 >/dev/null
  jig task autopilot run-1 stop --reason "which index" >/dev/null
  printf 'autopilot.unattended: true\n' >> .ai/config.local.yaml
  jig task new run-2 --class T2 >/dev/null
  jig task start run-2 >/dev/null
  jig task autopilot run-2 start >/dev/null
  jig task autopilot run-2 repair --reason r1 >/dev/null
  jig task autopilot run-2 repair --reason r2 >/dev/null
  jig task autopilot run-2 stop --reason "out of repairs" >/dev/null
  jig task new run-3 --class T2 >/dev/null
  jig task start run-3 >/dev/null
  jig task autopilot run-3 start >/dev/null
  jig task autopilot run-3 stop --reason "which colour" >/dev/null
  run env JIG_TERMINAL=0 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  # Each run is answered in the form of its recorded mode: run-1 started
  # attended, run-3 unattended; run-2 at its limit takes no answer at all.
  assert_contains "$OUT" "waiting for you: 3 autopilot runs (answer: jig task autopilot <id> answer --answer <text>; add --by human for a run marked unattended)"
  assert_contains "$OUT" "  run-1 (phase alpha/1): which index"
  assert_contains "$OUT" "  run-2 (repairs used up: its draft, or a handover): out of repairs"
  assert_contains "$OUT" "  run-3 (unattended): which colour"
}

test_status_waiting_block_header_has_no_by_human_when_no_run_is_unattended() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start >/dev/null
  jig task autopilot run-1 stop --reason "which index" >/dev/null
  # The clone turns unattended after the run started: the run keeps its mode.
  printf 'autopilot.unattended: true\n' >> .ai/config.local.yaml
  run env JIG_TERMINAL=0 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "waiting for you: 1 autopilot run (answer: jig task autopilot <id> answer --answer <text>)"
  assert_contains "$OUT" "  run-1: which index"
}

test_status_a_terminal_shows_the_waiting_runs_as_one_item_with_details() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "which db: sqlite or pg?" 2026-01-01T00:00:00Z
  _status_stop_run run-2 "second" 2026-01-02T00:00:00Z
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "  warn  waiting for you: 2 autopilot runs (answer: jig task autopilot <id> answer --answer <text>)"
  assert_contains "$OUT" "        run-1: which db: sqlite or pg?"
  assert_contains "$OUT" "        run-2: second"
  assert_not_contains "$OUT" "warn  task run-1"
  assert_not_contains "$OUT" "Other"
  # The tasks themselves are in the Tasks section, not named again as needs.
  assert_contains "$OUT" "  T2  run-1               autopilot=stopped"
}

test_status_a_terminal_labels_a_marked_run_by_its_id_and_marker() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  jig task new run-1 --class T2 >/dev/null
  jig task start run-1 >/dev/null
  jig task autopilot run-1 start --phase alpha/1 >/dev/null
  jig task autopilot run-1 stop --reason "which index: a or b" >/dev/null
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "run-1 (phase alpha/1): which index: a or b"
}

test_status_an_answered_run_with_blocking_findings_is_still_a_need() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "a question"
  jig task autopilot run-1 answer --answer "go" >/dev/null
  printf 'F1\tP1\topen\ta.sh:1\tsomething wrong\t2026-09-08\t\n' \
    > .ai/workspace/tasks/run-1/findings
  run env LC_ALL=C JIG_TERMINAL=1 NO_COLOR=1 "$JIG_BIN" status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "warn  task run-1 class=T2 status=active blocking="
  assert_contains "$OUT" "autopilot=answered"
}

test_status_json_autopilot_stopped_carries_the_question_and_the_stop_time() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "which <db> to use & why?" 2026-01-01T00:00:00Z
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"kind":"autopilot-stopped"'
  assert_contains "$OUT" '"question":"which <db> to use & why?"'
  assert_contains "$OUT" '"stopped_at":"2026-01-01T00:00:00Z"'
  assert_contains "$OUT" 'Answer from any session: jig task autopilot run-1 answer --answer <text>; the run resumes when a session with a free slot runs jig task autopilot run-1 resume (jig queue next lists it under resume first).'
}

test_status_json_has_no_item_for_an_answered_run() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "a question"
  jig task autopilot run-1 answer --answer "go" >/dev/null
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "autopilot-stopped"
  assert_not_contains "$OUT" "phase-stopped"
}

test_status_page_still_renders_a_stopped_run_with_its_item_data() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "a question"
  run jig status --html
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$(cat .ai/runtime/status.html)" 'Autopilot stopped and is waiting for you'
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

test_status_json_an_attended_stop_after_a_resume_past_the_gate_keeps_its_own_card() {
  fixture_jig_repo
  _status_gate_task g-1
  jig task autopilot g-1 start >/dev/null
  jig task autopilot g-1 stage implement >/dev/null
  jig task autopilot g-1 stop --reason "first stop" >/dev/null
  run jig task autopilot g-1 resume --answer x
  assert_eq 0 "$RC" "$OUT"
  jig task autopilot g-1 stop --reason "second stop, no new stage" >/dev/null
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"kind":"autopilot-stopped"'
  assert_not_contains "$OUT" "gate-waiting"
}

test_status_json_an_attended_stop_after_a_resume_in_the_design_stage_is_the_gate_item() {
  fixture_jig_repo
  _status_gate_task g-1
  jig task autopilot g-1 start >/dev/null
  jig task autopilot g-1 stage design >/dev/null
  jig task autopilot g-1 stop --reason "first stop" >/dev/null
  run jig task autopilot g-1 resume --answer x
  assert_eq 0 "$RC" "$OUT"
  jig task autopilot g-1 stop --reason "second stop, no new stage" >/dev/null
  run jig status --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"kind":"gate-waiting"'
  assert_not_contains "$OUT" "autopilot-stopped"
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

test_status_json_a_stop_at_the_gate_in_an_unattended_run_or_a_phase_is_unchanged() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_gate_task u-1
  printf 'autopilot.unattended: true\n' >> .ai/config.local.yaml
  jig task autopilot u-1 start >/dev/null
  jig task autopilot u-1 stop --reason "q" >/dev/null
  run jig status --json
  assert_contains "$OUT" '"kind":"autopilot-stopped"'
  assert_not_contains "$OUT" "gate-waiting"
  _status_gate_task p-1
  jig task autopilot p-1 start --phase alpha/1 >/dev/null
  jig task autopilot p-1 stop --reason "q" >/dev/null
  run jig status --json
  assert_contains "$OUT" '"kind":"phase-stopped"'
}

test_status_json_a_stopped_run_of_a_task_without_a_gate_keeps_its_stop_item() {
  fixture_jig_repo
  mkdir -p .ai/runtime
  _status_stop_run run-1 "a question"
  run jig status --json
  assert_contains "$OUT" '"kind":"autopilot-stopped"'
  assert_not_contains "$OUT" "gate-waiting"
}

# --- kept for the other ports' parity tests -------------------------------------
#
# tests/parity-status-ts.t.sh replays these too; they stay because the parity tests of `jig context`, `jig queue`,
# `jig spec` and `jig knowledge` record them from this file (_PST_KEPT_FOR_OTHERS).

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
