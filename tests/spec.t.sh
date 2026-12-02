# Tests for `jig spec` (specifications under .ai/specs/, the jig-idea skill).
#
# The tests of `new`, `resume`, `list`, `read`, `draft` and of the dispatcher's own words left this file with
# their TypeScript port (task port-spec), and those of `plan`, `stop`, `done`, `link` and `close` with theirs (task
# port-spec-rest), and those of `item`, `drop` and `remove` with theirs (task port-owntree-users):
# tests/parity-spec-ts.t.sh replays their calls from this file as it is at v0.51.2. What stays here are the
# subcommands still bash's alone, and the tests of a ported one that call a flag the port refuses by name
# (`spec item file --new`, `spec remove --abandon-unstarted`: each starts a `jig task` of bash's).
# shellcheck shell=bash
# shellcheck disable=SC2016 # single-quoted fixture text deliberately keeps its backticks literal

# --- specs are not knowledge --------------------------------------------------
# A spec is a plan outside .ai/knowledge/ (spec.sh header comment); it must
# never surface through the knowledge machinery an agent's context is built
# from.

test_spec_is_not_knowledge() {
  fixture_jig_repo
  mkdir -p .ai/specs/idea-a
  printf '%s\n' '# Idea A' > .ai/specs/idea-a/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/idea-a/roadmap.md

  run jig knowledge check
  assert_eq 0 "$RC"

  run jig context resolve --no-task --catalog --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" ".ai/specs"
}

# --- tests of ported subcommands the parity check cannot replay ------------------
# tests/parity-spec-ts.t.sh names them (_PSP_UNREPLAYABLE, _PSP_UNREPLAYABLE_OWNTREE): their calls stay held by bash here.

# When neither the installed copy nor a resolvable framework checkout has the
# template, spec new dies naming the missing file and points at `jig upgrade`
# rather than silently falling through (jig_installed runs from a copy with
# no source checkout to fall back to, mirroring
# test_upgrade_missing_from_falls_back_to_manifest_source's setup).
test_spec_new_dies_when_no_template_is_resolvable() {
  fixture_jig_repo
  rm -rf .ai/templates/spec
  run jig_installed spec new idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec new: no template spec.md; run: jig upgrade"
  assert_no_file .ai/specs/idea-x
}

# A failed template copy (e.g. an unreadable template) must not leave a
# half-created spec directory behind, and a retry after the fix must work.
# Runs through the installed dispatcher (as test_spec_new_dies_when_no_template_is_resolvable
# does) so no framework-checkout fallback can mask the forced failure.
test_spec_new_rolls_back_and_dies_when_a_template_copy_fails() {
  # The copy this test forces to fail succeeds wherever chmod 000 does not
  # block reads: as root, and in Git Bash on NTFS.
  skip_unless_unreadable_files
  fixture_jig_repo
  chmod 000 .ai/templates/spec/roadmap.md

  run jig_installed spec new partial
  chmod 644 .ai/templates/spec/roadmap.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec new: could not copy the templates into .ai/specs/partial"
  assert_no_file .ai/specs/partial

  run jig_installed spec new partial
  assert_eq 0 "$RC"
  assert_file .ai/specs/partial/spec.md
  assert_file .ai/specs/partial/roadmap.md
}

# A file that exists and cannot be read is a refusal, not cat's own error and a
# success; it holds in the text form as in the envelope. chmod 000 blocks no
# read as root or in Git Bash on NTFS.
# _sr_json [args] — `jig spec read <args> --json`: stdout in OUT with the
# envelope's revision and time normalised (the revision kept in REV), stderr in
# ERR, status in RC.
_sr_json() {
  local out err
  out=$(_run_out)
  err=$(_run_out .err)
  ( jig spec read "$@" --json ) >"$out" 2>"$err"
  RC=$?
  OUT=$(cat "$out")
  ERR=$(cat "$err")
  rm -f "$out" "$err"
  REV=$(printf '%s\n' "$OUT" | sed -n 's/^{"schema":1,"revision":\([0-9]*\),.*/\1/p')
  [ -n "$REV" ] || fail "revision is not an integer in $OUT"
  OUT=$(printf '%s\n' "$OUT" | sed 's/"generated_at":"[^"]*"/"generated_at":"T"/; s/^{"schema":1,"revision":[0-9]*,/{"schema":1,"revision":"R",/')
}

test_spec_read_refuses_a_file_it_cannot_read() {
  skip_unless_unreadable_files
  fixture_repo
  mkdir -p .ai/specs/r-nr
  printf '# NR\n' > .ai/specs/r-nr/spec.md
  : > .ai/specs/r-nr/roadmap.md
  chmod 000 .ai/specs/r-nr/spec.md
  run jig spec read r-nr spec
  local rc=$RC out=$OUT
  _sr_json r-nr spec
  local jrc=$RC jout=$OUT jerr=$ERR
  chmod 644 .ai/specs/r-nr/spec.md
  assert_eq 1 "$rc" "$out"
  assert_contains "$out" "spec read: cannot read .ai/specs/r-nr/spec.md"
  assert_eq 1 "$jrc" "$jout"
  assert_contains "$jout" "spec read: cannot read .ai/specs/r-nr/spec.md"
  assert_contains "$jerr" "jig: error: spec read: cannot read .ai/specs/r-nr/spec.md"
}

# --- spec drop: an abandoned task's item says why ---------------------------
# (adr-20261029-an-abandoned-task-says-why-and-its-roadmap-item-follows)

spec_drop_fixture() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf 'Spec: .ai/specs/alpha/ — Phase 1\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
## Phase 1 — First

- [ ] `T-1` — Sentry reporting (after: `T-0`)
  wired to the error handler
- [ ] `T-2` — other thing

## Waves

1. Sentry reporting; T-2
EOF
}

# A spec with no roadmap yet is an ordinary state: the abandon, and the
# `spec remove --abandon-unstarted` that runs it, go through.
test_spec_drop_of_a_spec_with_no_roadmap_is_not_an_error() {
  spec_drop_fixture
  rm .ai/specs/alpha/roadmap.md
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: .ai/specs/alpha/ has no roadmap.md here; nothing to rewrite"

  jig task new T-2 >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-2/task.md
  run jig spec remove alpha --abandon-unstarted
  assert_eq 0 "$RC"
  assert_contains "$OUT" "abandoned      T-2 (not started)"
  assert_file_contains .ai/workspace/tasks/T-2/state "abandoned_reason: spec alpha removed"
}

# `spec remove --abandon-unstarted` takes the roadmap away with the spec: its
# abandons rewrite nothing and switch no branch under it.
test_spec_remove_abandons_without_switching_branches() {
  spec_drop_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  sship_cfg_local agent.git commit
  run jig spec remove alpha --abandon-unstarted
  assert_eq 0 "$RC"
  assert_contains "$OUT" "abandoned      T-1 (not started)"
  assert_eq main "$(git symbolic-ref --short HEAD)"
  [ ! -d .ai/specs/alpha ] || fail "the spec was not moved"
  assert_eq "" "$(git branch --list 'spec/*')"
}

# --- spec remove: unlinking open tasks ------------------------------------------

test_spec_remove_abandon_unstarted_abandons_a_filed_only_task() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md

  run jig spec remove alpha --abandon-unstarted
  assert_eq 0 "$RC"
  assert_contains "$OUT" "unlinked       T-1"
  assert_contains "$OUT" "abandoned      T-1 (not started)"
  # Abandon is reported before unlink: the `Spec:` line is what finds the
  # task, so abandoning first (and unlinking only after it succeeds) is what
  # keeps a failed abandon retryable.
  assert_contains "$OUT" "abandoned      T-1 (not started)
unlinked       T-1"
  assert_eq "abandoned" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-1/state)"
}

test_spec_remove_abandon_unstarted_never_abandons_a_started_task() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  jig task start T-1 >/dev/null
  git checkout -q main
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md

  run jig spec remove alpha --abandon-unstarted
  assert_eq 0 "$RC"
  assert_contains "$OUT" "unlinked       T-1"
  assert_not_contains "$OUT" "abandoned"
  assert_eq "active" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-1/state)"
}

# --- spec remove: --dry-run changes nothing -------------------------------------

test_spec_remove_dry_run_reports_the_plan_and_changes_nothing() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `T-kept` — item
- [ ] `T-unlink` — item
- [ ] `T-abandon` — item
- [ ] `ghost` — item
EOF

  jig task new T-kept >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-kept/task.md
  task_route_done T-kept
  jig task set T-kept knowledge_consolidated true >/dev/null
  jig task set T-kept status consolidated >/dev/null

  jig task new T-unlink >/dev/null
  jig task start T-unlink >/dev/null
  git checkout -q main
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-unlink/task.md

  jig task new T-abandon >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-abandon/task.md

  cp -R .ai snapshot-ai

  run jig spec remove alpha --dry-run --abandon-unstarted
  assert_eq 0 "$RC"
  assert_contains "$OUT" "kept           T-kept (consolidated)"
  assert_contains "$OUT" "would-unlink   T-unlink"
  assert_contains "$OUT" "would-unlink   T-abandon"
  assert_contains "$OUT" "would-abandon  T-abandon (not started)"
  assert_not_contains "$OUT" "would-abandon  T-unlink"
  # would-abandon is reported before would-unlink for the same task, matching
  # the real (non-dry-run) order.
  assert_contains "$OUT" "would-abandon  T-abandon (not started)
would-unlink   T-abandon"
  assert_contains "$OUT" "not-here       ghost (named in the roadmap, no workspace in this checkout)"
  assert_contains "$OUT" "would-move     .ai/specs/alpha -> .ai/runtime/trash/$(date +%Y-%m-%d)/spec-alpha"

  # `.ai/runtime/` is where a command writes while changing nothing about the
  # project: `jig status` keeps the page's cached counts there, and every jig
  # run records that a session is working in this checkout
  # (adr-20260924-a-checkout-records-what-is-happening-in-it). Those two paths
  # are dropped from both sides; everything the dry run actually promises —
  # the spec, the workspaces, and the trash it must not move anything into —
  # is still compared.
  rm -rf .ai/runtime/checkout .ai/runtime/working \
    snapshot-ai/runtime/checkout snapshot-ai/runtime/working
  diff -r .ai snapshot-ai >/dev/null || fail "--dry-run changed something under .ai"
  assert_dir .ai/specs/alpha
}

# --- spec remove: happy path, several task states in one call -------------------

test_spec_remove_happy_path_reports_and_applies_every_task_state() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `T-kept` — item
- [ ] `T-unlink-only` — item
- [ ] `T-abandon` — item
- [ ] `ghost` — item
EOF

  jig task new T-kept >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-kept/task.md
  task_route_done T-kept
  jig task set T-kept knowledge_consolidated true >/dev/null
  jig task set T-kept status consolidated >/dev/null
  cp .ai/workspace/tasks/T-kept/task.md kept.before

  jig task new T-unlink-only >/dev/null
  jig task start T-unlink-only >/dev/null
  git checkout -q main
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-unlink-only/task.md

  jig task new T-abandon >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-abandon/task.md

  run jig spec remove alpha --abandon-unstarted
  assert_eq 0 "$RC"
  assert_contains "$OUT" "kept           T-kept (consolidated)"
  assert_contains "$OUT" "unlinked       T-unlink-only"
  assert_contains "$OUT" "unlinked       T-abandon"
  assert_contains "$OUT" "abandoned      T-abandon (not started)"
  assert_not_contains "$OUT" "abandoned      T-unlink-only"
  # abandoned is reported before unlinked for the same task.
  assert_contains "$OUT" "abandoned      T-abandon (not started)
unlinked       T-abandon"
  assert_contains "$OUT" "not-here       ghost (named in the roadmap, no workspace in this checkout)"
  assert_contains "$OUT" "moved          .ai/specs/alpha -> .ai/runtime/trash/$(date +%Y-%m-%d)/spec-alpha"

  cmp -s .ai/workspace/tasks/T-kept/task.md kept.before \
    || fail "kept task's task.md was modified"
  assert_not_contains "$(cat .ai/workspace/tasks/T-unlink-only/task.md)" "Spec:"
  assert_not_contains "$(cat .ai/workspace/tasks/T-abandon/task.md)" "Spec:"
  assert_eq "consolidated" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-kept/state)"
  assert_eq "active" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-unlink-only/state)"
  assert_eq "abandoned" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-abandon/state)"
  assert_no_file .ai/specs/alpha
  assert_dir ".ai/runtime/trash/$(date +%Y-%m-%d)/spec-alpha"
}

# --- spec remove: a failed abandon is retryable, never becomes a silent unlink --
# When `task abandon` itself fails, spec remove must die before the Spec:
# line is dropped: abandon runs before unlink so a failed abandon can never
# turn into an unlink nothing can find again. Forced here with a read-only
# workspace directory, which makes `_task_rewrite_state`'s own temp-file
# write fail (chmod 000 on the state file would not: root aside, the
# permission that blocks *creating* state.tmp.$$ belongs to the directory).

test_spec_remove_abandon_failure_leaves_the_spec_line_and_is_retryable() {
  # The abandon this test forces to fail succeeds wherever a read-only
  # directory does not block writes: as root, and in Git Bash on NTFS.
  skip_unless_readonly_dirs
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md

  chmod 555 .ai/workspace/tasks/T-1
  run jig spec remove alpha --abandon-unstarted
  chmod 755 .ai/workspace/tasks/T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec remove: could not abandon T-1; the spec was not moved"
  assert_file_contains .ai/workspace/tasks/T-1/task.md "Spec: .ai/specs/alpha/"
  assert_eq "active" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-1/state)"
  assert_dir .ai/specs/alpha

  # Retried once the directory is writable again: the Spec: line still finds
  # the task, and this time it goes through.
  run jig spec remove alpha --abandon-unstarted
  assert_eq 0 "$RC"
  assert_contains "$OUT" "abandoned      T-1 (not started)"
  assert_eq "abandoned" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-1/state)"
  assert_no_file .ai/specs/alpha
}

# --- spec epic (ADR-0040) ------------------------------------------------------
# The epic branch a spec released once, at the end, is released from. Every
# scenario needs a clean tree (git checkout/branch refuse a dirty one), so the
# setup mirrors task.t.sh's task_setup_clean: commit everything `jig init`
# left untracked before doing any git plumbing of our own.

epic_setup() {
  fixture_jig_repo
  # EPIC_BASE_VERSION: the project declares this version on main, so a later
  # change of it is a raise (a VERSION file new in a branch is not one).
  [ -z "${EPIC_BASE_VERSION:-}" ] || printf '%s\n' "$EPIC_BASE_VERSION" > VERSION
  git add -A
  git commit -q -m "jig init snapshot"
}

# epic_ready_to_finish <id> — a spec with an open epic, created and checked
# out, ready for `--finish`: the roadmap's Epic: line has reached main and the
# branch exists locally, exactly what `spec epic <id>` twice in a row builds.
epic_ready_to_finish() {
  local id="$1"
  epic_setup
  jig spec new "$id" >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec $id"
  jig spec epic "$id" >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic "$id" >/dev/null
  git checkout -q "epic/$id"
}

# --- spec epic: argument handling ----------------------------------------------

test_spec_epic_missing_id_fails() {
  fixture_jig_repo
  run jig spec epic
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: missing spec id"
}

test_spec_epic_invalid_id_fails() {
  fixture_jig_repo
  run jig spec epic "-bad"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: invalid spec id: -bad"
}

test_spec_epic_invalid_id_checked_before_init() {
  fixture_repo
  run jig spec epic "-bad"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "invalid spec id"
  assert_not_contains "$OUT" "not initialised"
}

test_spec_epic_requires_initialised_project() {
  fixture_repo
  run jig spec epic idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not initialised"
}

test_spec_epic_unknown_spec_fails() {
  fixture_jig_repo
  run jig spec epic no-such-spec
  assert_eq 1 "$RC"
  assert_contains "$OUT" "no such spec, or it has no roadmap: .ai/specs/no-such-spec/roadmap.md"
}

test_spec_epic_rejects_unexpected_argument() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x --wat
  assert_eq 1 "$RC"
  assert_contains "$OUT" "unexpected argument: --wat"
}

test_spec_epic_finish_and_reopen_exclude_each_other() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x --finish --reopen
  assert_eq 1 "$RC"
  assert_contains "$OUT" "--finish and --reopen exclude each other"

  run jig spec epic idea-x --reopen --finish
  assert_eq 1 "$RC"
  assert_contains "$OUT" "--finish and --reopen exclude each other"
}

test_spec_epic_two_conflicting_epic_lines_fails() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  printf 'Epic: epic/a\nEpic: epic/b\n' >> .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "declares more than one epic; keep one Epic: line"
}

# --- spec epic: declare --------------------------------------------------------

test_spec_epic_declares_the_line_and_stops() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_contains "$OUT" ".ai/specs/idea-x/roadmap.md: Epic: epic/idea-x"
  assert_contains "$OUT" "commit .ai/specs/idea-x/roadmap.md and merge it into main"
  assert_contains "$OUT" 'run `jig spec epic idea-x` again to cut epic/idea-x'
  grep -qx 'Epic: epic/idea-x' .ai/specs/idea-x/roadmap.md \
    || fail "Epic: line missing from the roadmap"
  # Right after Destination:, with a blank line between them.
  awk '/^Destination:/{getline a; getline b; if (a == "" && b == "Epic: epic/idea-x") found=1} END{exit !found}' \
    .ai/specs/idea-x/roadmap.md || fail "Epic: line not placed after Destination: with a blank line"
  # The branch is not cut yet: the line has to reach main first.
  if git rev-parse --verify --quiet epic/idea-x >/dev/null; then
    fail "branch created before the Epic: line reached main"
  fi
}

test_spec_epic_declare_puts_the_line_after_a_wrapped_destination() {
  # A destination sentence wraps over several lines; the Epic: line must not
  # land inside it (found declaring knowledge-adoption's epic, 2026-09-16).
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  printf '# Roadmap\n\nDestination: one sentence\nthat wraps\nover three lines.\n\n## Phase 1\n' \
    > .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_eq "$(printf '# Roadmap\n\nDestination: one sentence\nthat wraps\nover three lines.\n\nEpic: epic/idea-x\n\n## Phase 1')" \
    "$(cat .ai/specs/idea-x/roadmap.md)"
}

test_spec_epic_declare_after_a_destination_that_ends_the_file() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  printf '# Roadmap\n\nDestination: the last\nparagraph.\n' > .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_eq "$(printf '# Roadmap\n\nDestination: the last\nparagraph.\n\nEpic: epic/idea-x')" \
    "$(cat .ai/specs/idea-x/roadmap.md)"
}

test_spec_epic_roadmap_without_destination_dies() {
  epic_setup
  mkdir -p .ai/specs/bare
  printf '# Bare\n' > .ai/specs/bare/spec.md
  printf 'Nothing here.\n' > .ai/specs/bare/roadmap.md
  git add -A
  git commit -q -m "add bare spec"

  run jig spec epic bare
  assert_eq 1 "$RC"
  assert_contains "$OUT" "has no Destination: line to put the Epic: line after"
  assert_not_contains "$(cat .ai/specs/bare/roadmap.md)" "Epic:"
}

test_spec_epic_refuses_before_the_line_reaches_main() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  # Declares the line in the working copy only — deliberately left uncommitted.
  jig spec epic idea-x >/dev/null

  run jig spec epic idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "the Epic: line of .ai/specs/idea-x/roadmap.md is not on main yet; merge it into main first"
}

test_spec_epic_creates_branch_on_freshest_main_without_checkout() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  local sha
  sha=$(git rev-parse main)

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_contains "$OUT" "created: epic/idea-x at $sha"
  assert_contains "$OUT" 'push it with `git push -u origin epic/idea-x`'
  assert_eq "$sha" "$(git rev-parse epic/idea-x)"
  # No checkout: still on main.
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
}

test_spec_epic_repeat_after_creation_says_exists() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic idea-x >/dev/null

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_eq "exists: epic/idea-x" "$OUT"
}

test_spec_epic_exists_only_on_origin_is_found_via_fetch() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic idea-x >/dev/null

  git clone -q --bare . origin.git
  git remote add origin "$PWD/origin.git"
  git push -q origin main epic/idea-x
  git branch -D epic/idea-x

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_eq "exists: epic/idea-x" "$OUT"
}

# `--finish` removes the spec now; there is no command left that writes a
# legacy "— finished" line. Simulated by editing the roadmap directly, the
# way an older jig (or a hand edit) would have left it.
epic_legacy_finish_line() {
  local id="$1" branch="$2"
  sed "s|^Epic: $branch\$|Epic: $branch — finished|" ".ai/specs/$id/roadmap.md" > roadmap.tmp
  mv roadmap.tmp ".ai/specs/$id/roadmap.md"
}

test_spec_epic_declare_on_finished_epic_suggests_reopen() {
  epic_ready_to_finish idea-x
  epic_legacy_finish_line idea-x epic/idea-x
  git checkout -q main

  run jig spec epic idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: .ai/specs/idea-x/roadmap.md marks epic epic/idea-x finished, as an older jig did; a finished epic's spec is removed now — delete the spec, or drop \"— finished\" to reopen it"
}

# --- spec epic --finish --------------------------------------------------------

test_spec_epic_finish_no_epic_declared_dies() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x --finish
  assert_eq 1 "$RC"
  assert_contains "$OUT" "declares no epic"
}

test_spec_epic_finish_requires_being_on_the_epic_branch() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic idea-x >/dev/null

  run jig spec epic idea-x --finish
  assert_eq 1 "$RC"
  assert_contains "$OUT" "--finish runs on epic/idea-x or on a branch cut from it; switch to one first"
}

test_spec_epic_finish_requires_main_merged_in() {
  epic_ready_to_finish idea-x
  git checkout -q main
  printf 'new\n' > new.txt
  git add new.txt
  git commit -q -m "new work on main"
  git checkout -q epic/idea-x

  run jig spec epic idea-x --finish
  assert_eq 1 "$RC"
  assert_contains "$OUT" "epic/idea-x does not contain the latest main; merge main into it first"
}

# The template roadmap ships with unfinished items in both phases (leftovers,
# section 2 of the design); --finish now refuses instead of only warning,
# exactly like `spec close`.
test_spec_epic_finish_refuses_leftovers_without_flag() {
  epic_ready_to_finish idea-x

  run jig spec epic idea-x --finish
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: .ai/specs/idea-x still holds what knowledge does not (above); move each one to another spec or task, or drop it, then run again with --leftovers-handled"
  assert_contains "$OUT" "  item: \`<task-id>\`"
  assert_contains "$OUT" "  item: fog:"
  assert_dir .ai/specs/idea-x
}

test_spec_epic_finish_with_leftovers_handled_removes_the_spec_directory() {
  epic_ready_to_finish idea-x
  local today dest
  today=$(date +%Y-%m-%d)
  dest=".ai/runtime/trash/$today/spec-idea-x"

  run jig spec epic idea-x --finish --leftovers-handled
  assert_eq 0 "$RC"
  assert_contains "$OUT" "removed: .ai/specs/idea-x -> $dest"
  assert_contains "$OUT" "commit the removal, then open the pull request from epic/idea-x into main"
  assert_no_file .ai/specs/idea-x
  assert_dir "$dest"
  assert_file "$dest/roadmap.md"
}

# A legacy "— finished" line (section 4 of the design): --finish still
# refuses it, pointing at dropping the line rather than at --reopen (which
# only restores a spec that this jig's own --finish removed).
test_spec_epic_finish_legacy_finished_line_dies() {
  epic_ready_to_finish idea-x
  epic_legacy_finish_line idea-x epic/idea-x

  run jig spec epic idea-x --finish
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'spec epic: .ai/specs/idea-x/roadmap.md marks epic epic/idea-x finished, as an older jig did; drop "— finished" from the line, then run --finish again'
  assert_dir .ai/specs/idea-x
}

test_spec_epic_finish_leftovers_handled_without_finish_dies() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"

  run jig spec epic idea-x --leftovers-handled
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: --leftovers-handled goes with --finish"
  assert_no_file .ai/runtime/trash
}

# --- spec epic --reopen --------------------------------------------------------

# --reopen restores from git, never rewrites a line in place: the spec is
# gone from the working tree after --finish, so it has to be re-created.

test_spec_epic_reopen_restores_from_head_when_removal_is_uncommitted() {
  epic_ready_to_finish idea-x
  jig spec epic idea-x --finish --leftovers-handled >/dev/null 2>&1
  local sha
  sha=$(git rev-parse --short HEAD)

  run jig spec epic idea-x --reopen
  assert_eq 0 "$RC"
  assert_contains "$OUT" "restored: .ai/specs/idea-x from $sha"
  assert_contains "$OUT" "fix it with ordinary tasks, then run \`jig spec epic idea-x --finish\` again"
  assert_file .ai/specs/idea-x/roadmap.md
  assert_file .ai/specs/idea-x/spec.md
  grep -qx 'Epic: epic/idea-x' .ai/specs/idea-x/roadmap.md \
    || fail "restored roadmap lost its open Epic: line"
  git diff --cached --quiet || fail "reopen staged something; the index must stay untouched"
}

# A committed removal, with an unrelated commit landing on the epic
# afterwards: the deletion commit found by --diff-filter=D must still be the
# one that removed the spec, not the later unrelated one.
test_spec_epic_reopen_restores_from_history_after_a_later_unrelated_commit() {
  epic_ready_to_finish idea-x
  jig spec epic idea-x --finish --leftovers-handled >/dev/null 2>&1
  git add -A
  git commit -q -m "finish epic idea-x"
  local del_sha
  del_sha=$(git rev-parse HEAD)
  printf 'unrelated\n' > unrelated.txt
  git add unrelated.txt
  git commit -q -m "unrelated work on the epic"

  run jig spec epic idea-x --reopen
  assert_eq 0 "$RC"
  assert_contains "$OUT" "restored: .ai/specs/idea-x from $(git rev-parse --short "$del_sha^")"
  assert_file .ai/specs/idea-x/roadmap.md
  grep -qx 'Epic: epic/idea-x' .ai/specs/idea-x/roadmap.md \
    || fail "restored roadmap lost its open Epic: line"
  git diff --cached --quiet || fail "reopen staged something; the index must stay untouched"
}

test_spec_epic_reopen_refuses_when_the_spec_is_present() {
  epic_ready_to_finish idea-x

  run jig spec epic idea-x --reopen
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: .ai/specs/idea-x is here; --reopen restores a spec that --finish removed"
}

test_spec_epic_reopen_requires_being_on_the_epic() {
  epic_ready_to_finish idea-x
  jig spec epic idea-x --finish --leftovers-handled >/dev/null 2>&1
  git add -A
  git commit -q -m "finish epic idea-x"
  git checkout -q main
  git rm -rq .ai/specs/idea-x
  git commit -q -m "drop the spec from main"
  git checkout -q -b other-branch

  run jig spec epic idea-x --reopen
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: --reopen runs on epic/idea-x or on a branch cut from it; switch to one first"
}

test_spec_epic_reopen_no_removed_spec_in_history_dies() {
  epic_setup

  run jig spec epic never-existed --reopen
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec epic: no removed spec never-existed in the history of this branch"
}

# --- spec_phase_counts / spec_phase_rows (schemas/spec.md) --------------------
#
# The roadmap counted by section: a `## Phase <n> — <title>` heading opens a
# phase, listed even with no items; every other `##` section, and anything
# before the first heading, is counted under `-` and listed only when it has
# items. `spec_progress` is their sum, so `jig spec list`'s total cannot
# disagree with the per-phase breakdown the status page shows.

# spec_phase_counts_of <roadmap.md> — call spec_phase_counts directly, the
# same way housekeeping.t.sh's hk_decide calls a pure function: source the
# libraries in a subshell and let its own stdout/exit code answer.
spec_phase_counts_of() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/spec.sh"
    spec_phase_counts "$1"
  ' _ "$1"
}

# spec_mixed_roadmap <file> — a roadmap with a preamble item, a non-phase
# "## Waves" section (plus a numbered list, never counted) and two phases.
spec_mixed_roadmap() {
  {
    printf -- '- [ ] `T-0` - preamble filed item\n'
    printf -- '- [ ] plain preamble item\n'
    printf '\n'
    printf '## Waves\n'
    printf '1. Wave one\n'
    printf '2. Wave two\n'
    printf '\n'
    printf -- '- [ ] `T-9` - waves section filed item\n'
    printf -- '- [x] waves done item\n'
    printf '\n'
    printf '## Phase 1 — Design\n'
    printf -- '- [x] `T-1` - phase1 done task\n'
    printf -- '- [ ] fog: uncertain direction\n'
    printf '\n'
    printf '## Phase 2 — Build\n'
    printf -- '- [ ] `T-2` - phase2 filed task\n'
    printf -- '- [x] plain phase2 done item\n'
  } > "$1"
}

test_spec_phase_counts_mixed_preamble_waves_and_phases() {
  mkdir -p roadmap-fixture
  spec_mixed_roadmap roadmap-fixture/roadmap.md

  local tab out expected
  tab=$(printf '\t')
  out=$(spec_phase_counts_of roadmap-fixture/roadmap.md)
  expected="-${tab}-${tab}0${tab}2${tab}1${tab}0
-${tab}Waves${tab}1${tab}2${tab}1${tab}0
1${tab}Design${tab}1${tab}2${tab}0${tab}1
2${tab}Build${tab}1${tab}2${tab}1${tab}0"

  assert_eq "$expected" "$out"
}

# --- spec ship (adr-20260922-spec-work-ships-by-the-agent-git-level) -----------

# sship_cfg_local <key> <value> — set a key in .ai/config.local.yaml, where
# agent.git is read from (ADR-0038). Mirrors task.t.sh's ship_cfg_local;
# duplicated because each test file sources only itself.
sship_cfg_local() {
  local file=".ai/config.local.yaml"
  touch "$file"
  if grep -q "^$1:" "$file"; then
    sed "s|^$1:.*|$1: $2|" "$file" > "$file.tmp"
    mv "$file.tmp" "$file"
  else
    printf '%s: %s\n' "$1" "$2" >> "$file"
  fi
}

# sship_cfg <key> <value> — rewrite one line of the project's config.yaml.
sship_cfg() {
  sed "s|^$1:.*|$1: $2|" .ai/config.yaml > .ai/config.yaml.tmp
  mv .ai/config.yaml.tmp .ai/config.yaml
}

# sship_origin — a bare `origin` holding every branch this repository has now.
sship_origin() {
  git clone -q --bare . origin.git
  git remote add origin "$PWD/origin.git"
  git fetch -q origin
}

# sship_stub_gh <existing-url-or-empty> — a fake, authenticated `gh`: `pr list`
# prints <existing-url> or `null`, `pr create` records its arguments, one per
# line, in gh-create.argv and prints a made-up URL. As task.t.sh's ship_stub_gh.
sship_stub_gh() {
  local existing="${1:-}"
  mkdir -p stub-bin
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
case "\$1" in
  auth) exit 0 ;;
  pr)
    shift
    case "\$1" in
      list) if [ -n "$existing" ]; then printf '%s\n' "$existing"; else printf 'null\n'; fi ;;
      create) shift; printf '%s\n' "\$@" > gh-create.argv; printf 'https://github.com/example/example/pull/42\n' ;;
    esac
    ;;
esac
STUB
  chmod +x stub-bin/gh
  sship_cfg forge github
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# sship_declared <id> — a spec with its Epic: line written, not committed, and
# staged, on main: what `spec ship` finds when a spec was put there directly
# (an older jig, or a hand-made one) and never branched — deliberately
# bypassing `spec new`'s own branch cut, so this still exercises
# `spec_ship_declare`'s "cut spec/<id> when here is main" path
# (idea-leaves-a-tree-task-start-refuses).
sship_declared() {
  epic_setup
  mkdir -p ".ai/specs/$1"
  cp .ai/templates/spec/spec.md ".ai/specs/$1/spec.md"
  cp .ai/templates/spec/roadmap.md ".ai/specs/$1/roadmap.md"
  jig spec epic "$1" >/dev/null
  git add ".ai/specs/$1"
  printf 'Declare %s\n\nThe spec and its epic.\n' "$1" > msg.txt
}

# sship_cut <id> — the Epic: line on main and on origin, the epic cut here and
# not pushed yet; checkout on main. Bypasses `spec new` as sship_declared does.
sship_cut() {
  epic_setup
  mkdir -p ".ai/specs/$1"
  cp .ai/templates/spec/spec.md ".ai/specs/$1/spec.md"
  cp .ai/templates/spec/roadmap.md ".ai/specs/$1/roadmap.md"
  jig spec epic "$1" >/dev/null
  git add -A
  git commit -q -m "declare epic"
  sship_origin
  jig spec epic "$1" >/dev/null 2>&1
}

# sship_finished <id> — on the epic, pushed, with the spec removed by
# `--finish`, the removal and a version bump staged.
sship_finished() {
  epic_ready_to_finish "$1"
  sship_origin
  jig spec epic "$1" --finish --leftovers-handled >/dev/null 2>&1
  git add -A ".ai/specs/$1"
  printf 'Finish %s\n\nThe epic, finished.\n' "$1" > msg.txt
}

# sship_closed <id> — a spec without an epic, closed on main: its directory is
# gone from disk and the removal is staged.
sship_closed() {
  epic_setup
  mkdir -p ".ai/specs/$1"
  cp .ai/templates/spec/spec.md ".ai/specs/$1/spec.md"
  cp .ai/templates/spec/roadmap.md ".ai/specs/$1/roadmap.md"
  git add -A
  git commit -q -m "add spec $1"
  git rm -rq ".ai/specs/$1"
  printf 'Close %s\n\nThe spec, done.\n' "$1" > msg.txt
}

test_spec_ship_none_level_exits_3_and_changes_nothing() {
  sship_declared idea-x

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 3 "$RC"
  assert_contains "$OUT" "spec ship: agent.git is none in this clone"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
  assert_contains "$(git status --porcelain -- .ai/specs/idea-x)" "A  .ai/specs/idea-x/roadmap.md"
}

test_spec_ship_ignores_agent_git_in_the_project_config() {
  sship_declared idea-x
  printf 'agent.git: pr\n' >> .ai/config.yaml

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 3 "$RC"
}

test_spec_ship_invalid_agent_git_dies() {
  sship_declared idea-x
  sship_cfg_local agent.git yolo

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec ship: invalid agent.git: yolo (expected none|commit|push|pr|merge)"
}

test_spec_ship_unknown_spec_dies() {
  epic_setup
  sship_cfg_local agent.git pr
  run jig spec ship nope
  assert_eq 1 "$RC"
  assert_contains "$OUT" "no spec nope here, and none removed in the history of this branch"
}

test_spec_ship_remove_at_commit_cuts_close_branch_and_commits_only_the_spec() {
  sship_closed idea-x
  sship_cfg_local agent.git commit
  printf 'stray\n' > stray.txt

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: remove"
  assert_contains "$OUT" "switched to close/idea-x"
  assert_contains "$OUT" "stopped at commit"
  assert_eq "close/idea-x" "$(git symbolic-ref --short HEAD)"
  assert_eq ".ai/specs/idea-x/roadmap.md
.ai/specs/idea-x/spec.md" "$(git show --name-only --format= HEAD)"
  assert_contains "$(git status --porcelain)" "?? stray.txt"
}

# jig_ship_commit is shared with task ship and upgrade: what a spec ship's
# commit leaves out is named in a warning, not only left in the tree.
test_spec_ship_names_what_its_commit_leaves_out() {
  sship_closed idea-x
  sship_cfg_local agent.git commit
  printf 'stray\n' > stray.txt

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "spec ship: these changes are not part of this commit; stage them and ship again if they belong to it:"
  assert_contains "$OUT" "stray.txt"
  assert_not_contains "$OUT" "msg.txt"
}

test_spec_ship_remove_already_committed_on_the_default_branch_cuts_no_branch() {
  sship_closed idea-x
  sship_cfg_local agent.git commit
  git commit -q -m "remove idea-x by hand"

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "nothing of .ai/specs/idea-x/ is left to commit"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
  git rev-parse --verify --quiet refs/heads/close/idea-x >/dev/null \
    && fail "a branch was cut for a removal with nothing to commit"
  return 0
}

test_spec_ship_remove_with_two_epic_lines_is_refused() {
  sship_closed idea-x
  sship_cfg_local agent.git commit
  git reset -q --hard HEAD
  printf '\nEpic: epic/a\nEpic: epic/b\n' >> .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "two epics"
  git rm -rq .ai/specs/idea-x

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "declares more than one epic"
}

test_spec_ship_remove_stages_the_unstaged_removal_itself() {
  epic_setup
  mkdir -p .ai/specs/idea-x
  cp .ai/templates/spec/spec.md .ai/specs/idea-x/spec.md
  cp .ai/templates/spec/roadmap.md .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "add spec"
  rm -rf .ai/specs/idea-x
  printf 'Close\n\nDone.\n' > msg.txt
  sship_cfg_local agent.git commit

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: remove"
  assert_eq "" "$(git ls-files -- .ai/specs/idea-x)"
}

test_spec_ship_remove_at_push_pushes_the_close_branch() {
  sship_closed idea-x
  sship_origin
  sship_cfg_local agent.git push

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "pushed close/idea-x"
  assert_contains "$OUT" "stopped at push"
  assert_contains "$(git ls-remote origin refs/heads/close/idea-x)" "refs/heads/close/idea-x"
}

test_spec_ship_remove_at_pr_opens_the_pr_into_main() {
  sship_closed idea-x
  sship_origin
  sship_stub_gh ""
  sship_cfg_local agent.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: remove"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  local argv
  argv=$(cat gh-create.argv)
  assert_contains "$argv" "$(printf -- '--base\nmain')"
  assert_contains "$argv" "$(printf -- '--head\nclose/idea-x')"
  assert_contains "$argv" "$(printf -- '--title\nClose idea-x')"
}

test_spec_ship_remove_none_level_exits_3() {
  sship_closed idea-x

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 3 "$RC"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
}

test_spec_ship_remove_requires_a_message_file() {
  sship_closed idea-x
  sship_cfg_local agent.git commit

  run jig spec ship idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "removing commits; --message-file is required"
}

test_spec_ship_remove_refuses_staged_paths_outside_the_spec() {
  sship_closed idea-x
  sship_cfg_local agent.git commit
  printf 'x\n' > other.txt
  git add other.txt
  local before
  before=$(git rev-parse HEAD)

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "a removal commits only .ai/specs/idea-x/; staged outside it:"
  assert_contains "$OUT" "other.txt"
  assert_eq "$before" "$(git rev-parse HEAD)"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
}

test_spec_ship_remove_refuses_an_epic_branch() {
  sship_closed idea-x
  sship_cfg_local agent.git commit
  git checkout -q -b epic/other
  local before
  before=$(git rev-parse HEAD)

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "epic/other is an epic branch; the removal goes into main from a branch of its own"
  assert_eq "$before" "$(git rev-parse HEAD)"
}

test_spec_ship_removed_spec_with_an_open_epic_is_still_final() {
  sship_finished idea-x
  sship_cfg_local agent.git commit

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: final"
  assert_not_contains "$OUT" "mode: remove"
}

test_spec_ship_declare_at_commit_switches_off_main_and_commits() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  local main_sha
  main_sha=$(git rev-parse main)

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: declare"
  assert_contains "$OUT" "switched to spec/idea-x"
  assert_contains "$OUT" "committed "
  assert_contains "$OUT" "stopped at commit: push is the human's"
  assert_eq "spec/idea-x" "$(git symbolic-ref --short HEAD)"
  assert_eq "$main_sha" "$(git rev-parse main)" "nothing may be committed to main"
  assert_eq "Declare idea-x" "$(git log -1 --format=%s)"
}

test_spec_ship_declare_requires_a_message_file() {
  sship_declared idea-x
  sship_cfg_local agent.git commit

  run jig spec ship idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "declaring commits; --message-file is required"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
}

test_spec_ship_declare_refuses_staged_paths_outside_the_spec() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  printf 'other\n' > other.txt
  git add other.txt

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "a declaration commits only .ai/specs/idea-x/; staged outside it:"
  assert_contains "$OUT" "other.txt"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
}

test_spec_ship_refuses_staged_workspace_paths() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  mkdir -p .ai/workspace/tasks/T-1
  printf 'x\n' > .ai/workspace/tasks/T-1/notes.md
  git add -f .ai/workspace/tasks/T-1/notes.md

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "staged changes under .ai/workspace/ or .ai/runtime/ are not shippable"
}

test_spec_ship_declare_refuses_when_its_branch_exists() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  git branch spec/idea-x

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec/idea-x exists already; switch to it and run again"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
}

test_spec_ship_declare_at_pr_pushes_and_opens_the_pr_into_main() {
  sship_declared idea-x
  sship_origin
  sship_stub_gh ""
  sship_cfg_local agent.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: declare"
  assert_contains "$OUT" "pushed spec/idea-x"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  assert_contains "$OUT" 'once spec/idea-x is merged into main, run `jig spec epic idea-x` to cut epic/idea-x'
  git --git-dir=origin.git rev-parse --verify --quiet refs/heads/spec/idea-x >/dev/null \
    || fail "spec/idea-x was not pushed"
  local argv
  argv=$(cat gh-create.argv)
  assert_contains "$argv" "$(printf -- '--base\nmain')"
  assert_contains "$argv" "$(printf -- '--head\nspec/idea-x')"
  assert_contains "$argv" "$(printf -- '--title\nDeclare idea-x')"
}

# A clone whose github.account gh does not hold: a ship that would open a pull
# request refuses before its first commit (jig_ship_account).
test_spec_ship_declare_at_pr_refuses_before_pushing_when_the_account_is_not_held() {
  local head_before
  sship_declared idea-x
  sship_origin
  sship_stub_gh ""
  git remote set-url origin https://github.com/example/example.git
  git remote set-url --push origin "$PWD/origin.git"
  sship_cfg_local agent.git pr
  sship_cfg_local github.account dave
  head_before=$(git rev-parse HEAD)

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "github.account is dave"
  assert_contains "$OUT" "Nothing was sent; the commit is on this machine"
  assert_eq "$head_before" "$(git rev-parse HEAD~1)" "the refusal left more or less than the one local commit"
  if git --git-dir=origin.git rev-parse --verify --quiet refs/heads/spec/idea-x >/dev/null; then
    fail "spec/idea-x was pushed"
  fi
  assert_no_file gh-create.argv
}

# sship_move_main <file> <content> — origin's main gains <file> with <content>,
# committed from a second clone, so the checkout under test is behind it until
# the ship fetches.
sship_move_main() {
  git clone -q origin.git other
  mkdir -p "other/$(dirname "$1")"
  printf '%s\n' "$2" > "other/$1"
  git -C other add -A
  git -C other -c user.name=jig-tests -c user.email=tests@jig.invalid commit -q -m "main moves"
  git -C other push -q origin main
  rm -rf other
}

# The declaration adds the same file main gained meanwhile: GitHub would run no
# CI on that pull request, so the ship refuses before pushing anything.
test_spec_ship_declare_at_pr_refuses_a_branch_that_conflicts_with_main() {
  local main_sha status_before
  sship_declared idea-x
  sship_origin
  main_sha=$(git rev-parse main)
  sship_move_main .ai/specs/idea-x/roadmap.md "a different roadmap"
  sship_stub_gh ""
  sship_cfg_local agent.git pr
  status_before=$(git status --porcelain --untracked-files=no)

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "does not merge into origin/main without conflicts"
  assert_contains "$OUT" ".ai/specs/idea-x/roadmap.md"
  assert_contains "$OUT" "Nothing was pushed"
  if git --git-dir=origin.git rev-parse --verify --quiet refs/heads/spec/idea-x >/dev/null; then
    fail "spec/idea-x was pushed"
  fi
  assert_no_file gh-create.argv
  # The commit took the staged spec; what else was modified stays as it was.
  assert_eq "$(printf '%s\n' "$status_before" | grep -v '^A  .ai/specs/idea-x/')" \
    "$(git status --porcelain --untracked-files=no)" "the check changed the tree or the index"
  assert_eq "spec/idea-x" "$(git symbolic-ref --short HEAD)"
  assert_eq "$main_sha" "$(git rev-parse HEAD~1)" "the refusal left more or less than the one local commit"
}

# Main moved, but not under the declaration: the branch still merges cleanly.
test_spec_ship_declare_at_pr_ships_when_main_moved_elsewhere() {
  sship_declared idea-x
  sship_origin
  sship_move_main other.txt "unrelated"
  sship_stub_gh ""
  sship_cfg_local agent.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "pushed spec/idea-x"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  [ -f gh-create.argv ] || fail "no pull request was opened"
}

# A git without `merge-tree --write-tree` (before 2.38) cannot answer: the ship
# warns and goes on, the pull request is the check then.
test_spec_ship_declare_warns_and_ships_when_git_cannot_check() {
  local real_git
  sship_declared idea-x
  sship_origin
  sship_move_main .ai/specs/idea-x/roadmap.md "a different roadmap"
  sship_stub_gh ""
  real_git=$(command -v git)
  cat > stub-bin/git <<STUB
#!/usr/bin/env bash
for a in "\$@"; do
  if [ "\$a" = merge-tree ]; then
    printf 'usage: git merge-tree <base-tree> <branch1> <branch2>\n' >&2
    exit 129
  fi
done
exec "$real_git" "\$@"
STUB
  chmod +x stub-bin/git
  sship_cfg_local agent.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "could not check whether spec/idea-x merges into main without conflicts"
  assert_contains "$OUT" "pushed spec/idea-x"
}

test_spec_ship_epic_at_push_pushes_the_cut_epic() {
  sship_cut idea-x
  sship_cfg_local agent.git push

  run jig spec ship idea-x
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: epic"
  assert_contains "$OUT" "pushed epic/idea-x"
  assert_eq "$(git rev-parse epic/idea-x)" "$(git --git-dir=origin.git rev-parse refs/heads/epic/idea-x)"
  assert_eq "main" "$(git symbolic-ref --short HEAD)"
}

test_spec_ship_epic_at_commit_leaves_the_push_to_the_human() {
  sship_cut idea-x
  sship_cfg_local agent.git commit

  run jig spec ship idea-x
  assert_eq 0 "$RC"
  assert_contains "$OUT" "stopped at commit: pushing epic/idea-x is the human's"
  if git --git-dir=origin.git rev-parse --verify --quiet refs/heads/epic/idea-x >/dev/null; then
    fail "epic/idea-x was pushed at agent.git: commit"
  fi
}

test_spec_ship_epic_refuses_what_is_staged() {
  sship_cut idea-x
  sship_cfg_local agent.git push
  printf 'x\n' > x.txt
  git add x.txt

  run jig spec ship idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "pushing epic/idea-x commits nothing, and something is staged"
}

test_spec_ship_epic_never_forces_a_push_origin_moved_past() {
  sship_cut idea-x
  sship_cfg_local agent.git push
  jig spec ship idea-x >/dev/null
  git clone -q origin.git other
  (cd other && git checkout -q epic/idea-x && printf 'theirs\n' > t.txt && git add t.txt \
    && git commit -q -m theirs && git push -q origin epic/idea-x)
  git checkout -q epic/idea-x
  printf 'ours\n' > o.txt
  git add o.txt
  git commit -q -m ours

  run jig spec ship idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec ship: git push failed"
}

test_spec_ship_final_at_pr_commits_pushes_and_opens_the_pr_into_main() {
  sship_finished idea-x
  sship_stub_gh ""
  sship_cfg_local agent.git pr
  local before
  before=$(git ls-remote origin refs/heads/epic/idea-x)

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: final"
  assert_contains "$OUT" "committed "
  assert_contains "$OUT" "switched to finish/idea-x"
  assert_contains "$OUT" "pushed finish/idea-x"
  assert_not_contains "$OUT" "pushed epic/idea-x"
  assert_eq "finish/idea-x" "$(git symbolic-ref --short HEAD)"
  assert_eq "$before" "$(git ls-remote origin refs/heads/epic/idea-x)"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  assert_eq "" "$(git ls-files -- .ai/specs/idea-x)"
  local argv
  argv=$(cat gh-create.argv)
  assert_contains "$argv" "$(printf -- '--base\nmain')"
  assert_contains "$argv" "$(printf -- '--head\nfinish/idea-x')"
  assert_contains "$argv" "$(printf -- '--title\nFinish idea-x')"
}

# A release branch the person cut from the epic still ships on finish/<id>,
# the name the epic-pr check of CI watches; neither branch is the epic.
test_spec_ship_final_from_a_branch_cut_from_the_epic_ships_on_finish() {
  epic_ready_to_finish idea-x
  sship_origin
  git checkout -q -b release/1.0.0
  jig spec epic idea-x --finish --leftovers-handled >/dev/null 2>&1
  git add -A .ai/specs/idea-x
  printf 'Finish idea-x\n\nThe epic, finished.\n' > msg.txt
  sship_stub_gh ""
  sship_cfg_local agent.git pr
  local before
  before=$(git ls-remote origin refs/heads/epic/idea-x)

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "switched to finish/idea-x"
  assert_contains "$OUT" "pushed finish/idea-x"
  assert_eq "$before" "$(git ls-remote origin refs/heads/epic/idea-x)"
  assert_contains "$(cat gh-create.argv)" "$(printf -- '--head\nfinish/idea-x')"
}

test_spec_epic_finish_runs_on_a_branch_cut_from_the_epic() {
  epic_ready_to_finish idea-x
  git checkout -q -b release/1.0.0

  run jig spec epic idea-x --finish --leftovers-handled
  assert_eq 0 "$RC"
  assert_no_file .ai/specs/idea-x/roadmap.md
}

test_spec_ship_final_reports_an_open_pr_instead_of_a_second() {
  sship_finished idea-x
  sship_stub_gh "https://github.com/example/example/pull/7"
  sship_cfg_local agent.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/7 (already open)"
  assert_no_file gh-create.argv
}

test_spec_ship_final_refuses_an_unstaged_removal() {
  sship_finished idea-x
  sship_cfg_local agent.git commit
  git reset -q -- .ai/specs/idea-x

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "the removal of .ai/specs/idea-x/ is not staged"
}

test_spec_ship_final_refuses_an_epic_without_the_latest_main() {
  sship_finished idea-x
  sship_cfg_local agent.git commit
  git stash -q
  git checkout -q main
  printf 'new\n' > new.txt
  git add new.txt
  git commit -q -m "new work on main"
  git checkout -q epic/idea-x
  git stash pop -q

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "epic/idea-x does not contain the latest main; merge main into it first"
}

test_spec_ship_final_runs_only_on_the_epic() {
  sship_finished idea-x
  sship_cfg_local agent.git commit
  git commit -q -m "finish"
  git checkout -q main
  git merge -q --no-ff -m "release" epic/idea-x

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "an epic's final pull request runs on epic/idea-x or on a branch cut from it; switch to one first"
}

# --- spec ship: the epic's final merge (adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci)

# mfin_stub_gh — a fake, authenticated `gh` that can merge, answering from
# files in the test directory (as task.t.sh's mship_stub_gh; duplicated
# because each test file sources only itself): gh-checks (default: pass),
# gh-draft (false), gh-repo (true true true), gh-merge.rc (0). Every call is
# logged to gh.log; `pr create` records its arguments in gh-create.argv and
# the body it was given in gh-create.body, `pr merge` its arguments in
# gh-merge.argv.
mfin_stub_gh() {
  local dir="$PWD"
  mkdir -p stub-bin
  cat > stub-bin/gh <<STUB
#!/usr/bin/env bash
d="$dir"
printf '%s\n' "\$*" >> "\$d/gh.log"
val() { if [ -f "\$d/\$1" ]; then cat "\$d/\$1"; else printf '%s\n' "\$2"; fi; }
case "\$1 \$2" in
  "auth status") exit 0 ;;
  "pr list") printf 'null\n' ;;
  "pr create")
    shift 2
    printf '%s\n' "\$@" > "\$d/gh-create.argv"
    while [ \$# -gt 0 ]; do
      if [ "\$1" = --body-file ]; then cat "\$2" > "\$d/gh-create.body"; fi
      shift
    done
    printf 'https://github.com/example/example/pull/42\n' ;;
  "pr view") printf '%s %s\n' "\$(val gh-draft false)" "\$(git -C "\$d" rev-parse HEAD)" ;;
  "repo view") val gh-repo "true true true" ;;
  "pr checks") val gh-checks pass ;;
  "pr merge")
    shift 2
    printf '%s\n' "\$@" > "\$d/gh-merge.argv"
    exit "\$(val gh-merge.rc 0)" ;;
esac
STUB
  chmod +x stub-bin/gh
  sship_cfg forge github
  PATH="$PWD/stub-bin:$PATH"
  export PATH
}

# mfin_finished <id> [<release>] [<roadmap-item>] — sship_finished with a
# roadmap whose only work item is checked (or <roadmap-item> added unchecked)
# and one unchecked fog item, declared with <release> when given (a release
# epic: it stages the version bump, and carries a notes commit naming main's
# tip in its Release-Notes-Through: trailer, unless MFIN_NO_NOTES is set;
# MFIN_MAIN_AFTER_NOTES puts one more commit on main after it and merges main
# into the epic); agent.git merge, the unattended opt-in, CI given no time to
# wait, gh stubbed.
mfin_finished() {
  local id="$1" release="${2:-}" extra="${3:-}"
  epic_setup
  jig spec new "$id" >/dev/null
  git checkout -q main
  {
    printf '# Roadmap — %s\n\nDestination: done.\n\n## Phase 1 — One\n\n' "$id"
    printf -- '- [x] `t-1` — the one item\n'
    [ -z "$extra" ] || printf -- '- [ ] %s\n' "$extra"
    printf -- '- [ ] fog: later — cannot be stated yet\n'
  } > ".ai/specs/$id/roadmap.md"
  git add -A
  git commit -q -m "add spec $id"
  if [ -n "$release" ]; then
    jig spec epic "$id" --release "$release" >/dev/null 2>&1
  else
    jig spec epic "$id" >/dev/null 2>&1
  fi
  git add -A
  git commit -q -m "declare epic"
  jig spec epic "$id" >/dev/null 2>&1
  git checkout -q "epic/$id"
  if [ -n "$release" ] && [ -z "${MFIN_NO_NOTES:-}" ]; then
    git commit --allow-empty -q -m "Release notes" -m "Release-Notes-Through: $(git rev-parse main)"
    if [ -n "${MFIN_MAIN_AFTER_NOTES:-}" ]; then
      git checkout -q main
      printf 'later\n' > later.txt
      git add later.txt
      git commit -q -m "work merged after the notes"
      git checkout -q "epic/$id"
      git merge -q --no-edit main
    fi
  fi
  sship_origin
  jig spec epic "$id" --finish --leftovers-handled >/dev/null 2>&1
  if [ -n "$release" ]; then
    printf '1.1.0\n' > VERSION
    git add -A ".ai/specs/$id" VERSION
  else
    git add -A ".ai/specs/$id"
  fi
  printf 'Release %s\n\nThe epic, finished.\n' "$id" > msg.txt
  mfin_stub_gh
  sship_cfg_local agent.git merge
  sship_cfg_local agent.ci_timeout 0
  sship_cfg_local autopilot.unattended true
}

test_spec_ship_final_merges_in_an_unattended_run_with_a_merge_commit_only() {
  mfin_finished idea-x

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: final"
  assert_not_contains "$OUT" "release: "
  assert_contains "$OUT" "merged https://github.com/example/example/pull/42"
  local argv
  argv=$(cat gh-merge.argv)
  # The shipped commit from HEAD's reflog: after the merge this checkout is
  # back on main and the finish branch is gone.
  assert_contains "$argv" "$(printf -- '--match-head-commit\n%s' "$(git log -g -1 --format=%H --grep='^Release idea-x' HEAD)")"
  assert_contains "$argv" "--merge"
  # The finish branch leaves with the release; the epic is never Jig's to
  # delete (adr-20261007-a-merged-branch-leaves-with-its-work).
  assert_contains "$OUT" "spec ship: back on main"
  assert_contains "$OUT" "spec ship: deleted branch finish/idea-x"
  assert_eq main "$(git symbolic-ref --short HEAD)"
  if git show-ref --verify --quiet refs/heads/finish/idea-x; then fail "the finish branch is still here"; fi
  git show-ref --verify --quiet refs/heads/epic/idea-x || fail "the epic branch was deleted"
  assert_not_contains "$(cat gh.log)" "--admin"
  assert_not_contains "$(cat gh.log)" "--auto"
  assert_not_contains "$(cat gh-create.argv)" "--draft"
}

test_spec_ship_final_prints_the_recorded_release_level() {
  mfin_finished idea-x patch

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "release: patch"
  assert_contains "$OUT" "merged "
}

# A feature epic raises no version: release.merge is about releases, so it does
# not hold the merge of one.
test_spec_ship_final_feature_epic_merge_ignores_release_merge() {
  mfin_finished idea-x
  sship_cfg_local release.merge human

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "merged https://github.com/example/example/pull/42"
  assert_not_contains "$OUT" "release.merge"
}

test_spec_ship_final_release_epic_ships_when_the_notes_name_the_tip_of_main() {
  mfin_finished idea-x minor

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "release: minor"
  assert_contains "$OUT" "pushed finish/idea-x"
  assert_contains "$OUT" "merged https://github.com/example/example/pull/42"
}

test_spec_ship_final_release_epic_without_a_notes_trailer_is_not_sent() {
  MFIN_NO_NOTES=1 mfin_finished idea-x minor

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec ship: not sent: the epic raises the version, and none of its commits names the commit its release notes describe"
  # Where the trailer goes: the check reads only the epic's commits, so a
  # trailer in this ship's own --message-file would never count.
  assert_contains "$OUT" "the trailer counts only on a commit the epic already has, never in spec ship's own --message-file"
  assert_contains "$OUT" "jig task set <task> notes_through <sha>, ship that task into the epic, then run spec ship again"
  assert_eq "" "$(git --git-dir=origin.git for-each-ref refs/heads/finish)"
  assert_eq "epic/idea-x" "$(git symbolic-ref --short HEAD)"
  assert_no_file gh-create.argv
  assert_no_file gh-merge.argv
}

test_spec_ship_final_release_epic_is_not_sent_when_main_moved_past_the_notes() {
  MFIN_MAIN_AFTER_NOTES=1 mfin_finished idea-x minor

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec ship: not sent: the epic raises the version, and 1 commit(s) reached the base after the commit the release notes describe"
  assert_contains "$OUT" "work merged after the notes"
  assert_contains "$OUT" "ship that task into the epic, then run spec ship again"
  assert_eq "" "$(git --git-dir=origin.git for-each-ref refs/heads/finish)"
  assert_no_file gh-create.argv
}

# A feature epic that raises the version is refused before anything is sent.
test_spec_ship_final_refuses_a_feature_epic_that_raises_the_version() {
  EPIC_BASE_VERSION=1.0.0 sship_finished idea-x
  sship_stub_gh ""
  sship_cfg_local agent.git pr
  printf '1.1.0\n' > VERSION
  git add VERSION

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec ship: a feature epic does not raise the version; the release is made apart from it (jig-release). Take the version raise out of epic/idea-x, or declare the epic a release with a Release: line"
  assert_eq "" "$(git --git-dir=origin.git for-each-ref refs/heads/finish)"
  assert_eq "epic/idea-x" "$(git symbolic-ref --short HEAD)"
  assert_no_file gh-create.argv
}

test_spec_ship_final_refuses_a_feature_epic_whose_commits_already_raise_the_version() {
  EPIC_BASE_VERSION=1.0.0 epic_ready_to_finish idea-x
  printf '1.0.1\n' > VERSION
  git commit -q -am "bump on the epic"
  sship_origin
  jig spec epic idea-x --finish --leftovers-handled >/dev/null 2>&1
  git add -A .ai/specs/idea-x
  printf 'Finish idea-x\n\nThe epic, finished.\n' > msg.txt
  sship_stub_gh ""
  sship_cfg_local agent.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "a feature epic does not raise the version"
  assert_no_file gh-create.argv
}

test_spec_ship_final_ships_a_feature_epic_that_leaves_the_version_alone() {
  EPIC_BASE_VERSION=1.0.0 sship_finished idea-x
  sship_stub_gh ""
  sship_cfg_local agent.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
}

test_spec_ship_final_at_merge_is_the_humans_outside_an_unattended_run() {
  mfin_finished idea-x
  sship_cfg_local autopilot.unattended false

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  assert_contains "$OUT" "not merged: the epic's final merge is the human's outside an unattended run"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_release_epic_merge_is_the_humans_outside_an_unattended_run() {
  mfin_finished idea-x patch
  sship_cfg_local autopilot.unattended false

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not merged: the epic's final merge is the release, and outside an unattended run it is the human's"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_unattended_leaves_the_merge_to_the_person_when_release_merge_is_human() {
  mfin_finished idea-x patch
  sship_cfg_local release.merge human

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  assert_contains "$OUT" "not merged: release.merge is human in this clone; the release's merge is the person's"
  assert_no_file gh-merge.argv
}

# autopilot.git (adr-20260921-agent-git-rights-are-a-local-setting, amended
# 2026-10-08): in an unattended clone `spec ship` goes by the run's level, so
# a person who held their runs to `pr` is not merged past by `agent.git: merge`.
test_spec_ship_final_unattended_stops_at_the_pr_when_autopilot_git_is_pr() {
  mfin_finished idea-x
  sship_cfg_local autopilot.git pr

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec ship: git level pr (autopilot.git)"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  assert_not_contains "$OUT" "merged "
  assert_no_file gh-merge.argv
}

test_spec_ship_final_unattended_merges_at_autopilot_git_merge_over_agent_git_pr() {
  mfin_finished idea-x
  sship_cfg_local agent.git pr
  sship_cfg_local autopilot.git merge

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec ship: git level merge (autopilot.git)"
  assert_contains "$OUT" "merged https://github.com/example/example/pull/42"
}

test_spec_ship_outside_an_unattended_clone_goes_by_agent_git() {
  mfin_finished idea-x
  sship_cfg_local autopilot.unattended false
  sship_cfg_local agent.git pr
  sship_cfg_local autopilot.git none

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec ship: git level pr (agent.git)"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
}

test_spec_ship_final_unattended_in_the_project_config_does_not_merge() {
  mfin_finished idea-x
  sed '/^autopilot.unattended:/d' .ai/config.local.yaml > .ai/config.local.yaml.tmp
  mv .ai/config.local.yaml.tmp .ai/config.local.yaml
  printf 'autopilot.unattended: true\n' >> .ai/config.yaml

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not merged: the epic's final merge is the human's outside an unattended run"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_does_not_merge_where_merge_commits_are_not_allowed() {
  mfin_finished idea-x
  printf 'false true true\n' > gh-repo

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not merged: the repository does not allow merge commits, and this merge keeps its ancestry only with one"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_major_release_opens_a_draft_that_needs_a_human() {
  mfin_finished idea-x major

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "release: major"
  assert_contains "$(cat gh-create.argv)" "--draft"
  assert_contains "$(cat gh-create.body)" "Needs a human: major release?"
  assert_contains "$(cat gh-create.body)" "The epic, finished."
  assert_contains "$OUT" "not merged: a major release needs a human; the pull request is a draft"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_does_not_merge_an_epic_with_unchecked_roadmap_items() {
  mfin_finished idea-x "" '`t-2` — the item nobody finished'

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not merged: the epic is not finished: 1 roadmap item(s) unchecked, first: \`t-2\` — the item nobody finished"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_does_not_merge_while_a_task_of_the_epic_is_not_in_it() {
  mfin_finished idea-x
  local c
  c=$(git commit-tree -p HEAD -m "unmerged work" "HEAD^{tree}")
  git branch task/t-9 "$c"
  mkdir -p .ai/workspace/tasks/t-9
  printf 'task_id: t-9\nstatus: ready\nbranch: task/t-9\nbase_branch: epic/idea-x\n' > .ai/workspace/tasks/t-9/state

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not merged: task(s) cut from epic/idea-x not merged into it: t-9"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_ignores_an_abandoned_task_of_the_epic() {
  mfin_finished idea-x
  local c
  c=$(git commit-tree -p HEAD -m "dropped work" "HEAD^{tree}")
  git branch task/t-9 "$c"
  mkdir -p .ai/workspace/tasks/t-9
  printf 'task_id: t-9\nstatus: abandoned\nbranch: task/t-9\nbase_branch: epic/idea-x\n' > .ai/workspace/tasks/t-9/state

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "merged https://github.com/example/example/pull/42"
}

test_spec_ship_final_ignores_an_archived_task_of_the_epic() {
  mfin_finished idea-x
  local c
  c=$(git commit-tree -p HEAD -m "shelved work" "HEAD^{tree}")
  git branch task/t-9 "$c"
  mkdir -p .ai/workspace/tasks/t-9
  printf 'task_id: t-9\nstatus: archived\nbranch: task/t-9\nbase_branch: epic/idea-x\n' > .ai/workspace/tasks/t-9/state

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "merged https://github.com/example/example/pull/42"
}

test_spec_ship_final_does_not_merge_on_a_red_check() {
  mfin_finished idea-x
  printf 'fail\n' > gh-checks

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not merged: a check failed"
  assert_no_file gh-merge.argv
}

test_spec_ship_final_at_merge_refuses_an_epic_without_the_latest_main() {
  mfin_finished idea-x
  git stash -q
  git checkout -q main
  printf 'new\n' > new.txt
  git add new.txt
  git commit -q -m "new work on main"
  git checkout -q epic/idea-x
  git stash pop -q

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "epic/idea-x does not contain the latest main"
  assert_no_file gh-merge.argv
}

test_spec_ship_declare_at_merge_opens_the_pr_and_never_merges_it() {
  sship_declared idea-x
  sship_origin
  mfin_stub_gh
  sship_cfg_local agent.git merge
  sship_cfg_local autopilot.unattended true

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: declare"
  assert_contains "$OUT" "pr https://github.com/example/example/pull/42"
  assert_not_contains "$OUT" "merged https"
  assert_no_file gh-merge.argv
}

# --- spec epic: the next step by agent.git -------------------------------------

test_spec_epic_declare_names_spec_ship_when_the_agent_commits() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  sship_cfg_local agent.git pr

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'stage .ai/specs/idea-x/ and run `jig spec ship idea-x` (agent.git: pr — it commits, pushes and opens the pull request into main)'
  assert_not_contains "$OUT" "commit .ai/specs/idea-x/roadmap.md and merge it"
}

test_spec_epic_cut_names_spec_ship_when_the_agent_pushes() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  sship_cfg_local agent.git push

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'push it with `jig spec ship idea-x`'
}

test_spec_epic_cut_at_commit_leaves_the_push_to_the_human() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  sship_cfg_local agent.git commit

  run jig spec epic idea-x
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'push it with `git push -u origin epic/idea-x` — yours at agent.git: commit'
}

test_spec_epic_finish_at_merge_says_the_merge_is_an_unattended_runs_only() {
  epic_ready_to_finish idea-x
  sship_cfg_local agent.git merge

  run jig spec epic idea-x --finish --leftovers-handled
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'and merges it once CI passed only in an unattended run)'
}

test_spec_epic_finish_names_spec_ship_and_what_stays_the_humans() {
  epic_ready_to_finish idea-x
  sship_cfg_local agent.git push

  run jig spec epic idea-x --finish --leftovers-handled
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'run `jig spec ship idea-x` (agent.git: push — it commits and pushes epic/idea-x; the pull request into main is yours)'
}

# --- the Release: line -----------------------------------------------------------

test_spec_epic_release_is_written_under_the_epic_line() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main

  run jig spec epic idea-x --release minor
  assert_eq 0 "$RC"
  assert_contains "$OUT" ".ai/specs/idea-x/roadmap.md: Release: minor"
  awk '/^Epic: epic\/idea-x$/{getline r; if (r == "Release: minor") found=1} END{exit !found}' \
    .ai/specs/idea-x/roadmap.md || fail "Release: line not right under the Epic: line"
}

test_spec_epic_release_rejects_an_unknown_level() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main

  run jig spec epic idea-x --release huge
  assert_eq 1 "$RC"
  assert_contains "$OUT" "invalid release level: huge (expected patch|minor|major)"
  assert_not_contains "$(cat .ai/specs/idea-x/roadmap.md)" "Epic:"
}

test_spec_epic_release_only_when_declaring() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  jig spec epic idea-x >/dev/null

  run jig spec epic idea-x --release major
  assert_eq 1 "$RC"
  assert_contains "$OUT" "declares epic/idea-x already; the release level is recorded when the epic is declared"

  run jig spec epic idea-x --finish --release major
  assert_eq 1 "$RC"
  assert_contains "$OUT" "--release goes with declaring the epic"
}

test_spec_epic_refuses_an_invalid_release_line() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  jig spec epic idea-x >/dev/null
  printf 'Release: minor, probably\n' >> .ai/specs/idea-x/roadmap.md

  run jig spec epic idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "records an invalid release level: minor, probably (expected Release: patch|minor|major)"
}

test_spec_epic_refuses_two_release_levels() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  jig spec epic idea-x --release minor >/dev/null
  printf 'Release: major\n' >> .ai/specs/idea-x/roadmap.md

  run jig spec epic idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "records more than one release level; keep one Release: line"
}

test_spec_epic_finish_reports_the_recorded_release() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  jig spec epic idea-x --release minor >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic idea-x >/dev/null 2>&1
  git checkout -q epic/idea-x

  run jig spec epic idea-x --finish --leftovers-handled
  assert_eq 0 "$RC"
  assert_contains "$OUT" "release: minor"
}

test_spec_epic_finish_without_a_release_line_says_so() {
  epic_ready_to_finish idea-x

  run jig spec epic idea-x --finish --leftovers-handled
  assert_eq 0 "$RC"
  assert_contains "$OUT" "release: none — a feature epic; the release is made apart by jig-release"
  assert_not_contains "$OUT" "version bump"
  assert_contains "$OUT" "commit the removal, then open the pull request"
}

test_spec_epic_finish_of_a_release_epic_names_the_version_bump() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  jig spec epic idea-x --release minor >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic idea-x >/dev/null 2>&1
  git checkout -q epic/idea-x
  sship_cfg_local agent.git pr

  run jig spec epic idea-x --finish --leftovers-handled
  assert_eq 0 "$RC"
  assert_contains "$OUT" "stage the removal with the version bump and run"
}

test_spec_ship_refuses_an_invalid_release_line() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  printf 'Release: soon\n' >> .ai/specs/idea-x/roadmap.md

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC"
  assert_contains "$OUT" "records an invalid release level: soon"
}

# --- spec item: roadmap writes in Jig's own tree (lib/owntree.sh) ------------------
#
# What the mechanism does for every write is in writes.t.sh; here, the roadmap.

# _si_roadmap [<branch>] — the roadmap as committed on the write branch.
_si_roadmap() {
  own_tree_show "${1:-spec/idea-x}" .ai/specs/idea-x/roadmap.md
}

# _si_id <text> — the handle of the item with that text, on the write branch when
# one waits and on main otherwise, read from `spec list --json` as a program would:
# `waiting.phases` come last in the line, so the last match is the branch's.
_si_id() {
  jig spec list --json | awk '{ gsub(/\{"id":"i-/, "\n&"); print }' | awk -v t="\"text\":\"$1\"" 'index($0, t) { l = $0 } END { print l }' \
    | sed -E 's/^\{"id":"(i-[0-9a-f-]+)".*/\1/'
}

test_spec_item_file_new_files_the_task_with_the_revision_of_the_read() {
  own_tree_repo commit
  local alpha rev
  alpha=$(_si_id 'Alpha item continued here')
  rev=$(own_tree_rev)
  run jig spec item file idea-x "$alpha" --new t-new --goal "Make the thing" --revision "$rev" --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"task":"t-new"'
  assert_contains "$OUT" '"committed":true'
  assert_contains "$(_si_roadmap)" '- [ ] `t-new` — Alpha item'
  assert_file .ai/workspace/tasks/t-new/state
  assert_file_contains .ai/workspace/tasks/t-new/task.md 'Make the thing'
  assert_file_contains .ai/workspace/tasks/t-new/task.md 'Spec: .ai/specs/idea-x/ — Phase 1'
  run jig spec link idea-x t-new
  assert_eq 0 "$RC"
  assert_contains "$OUT" "already linked"
  # With no goal the task has the template's.
  local gamma
  gamma=$(_si_id 'fog: gamma area — why')
  run jig spec item file idea-x "$gamma" --new t-bare --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"fog":false'
  assert_file .ai/workspace/tasks/t-bare/task.md
}

test_spec_item_file_new_a_stale_revision_files_nothing() {
  own_tree_repo commit
  local alpha rev
  alpha=$(_si_id 'Alpha item continued here')
  rev=$(own_tree_rev)
  run jig spec item file idea-x "$alpha" --new t-new --revision "$((rev + 1))" --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"stale-revision"'
  assert_no_file .ai/workspace/tasks/t-new
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
}

test_spec_item_file_new_refuses_before_it_files_anything() {
  own_tree_repo commit
  local alpha beta
  alpha=$(_si_id 'Alpha item continued here')
  beta=$(_si_id 'Beta item')
  run jig spec item file idea-x "$alpha" --new t-new --task t-old --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --goal "x" --task t-old --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --new ../x --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --new t-new --goal "" --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --task "" --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --task "" --new t-new --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --new t-new --goal "# heading" --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --new t-new --bogus --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item add idea-x --phase 1 --text x --new t-new --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x i-000000000000 --new t-new --json
  assert_contains "$OUT" '"code":"not-found"'
  run jig spec item file idea-x "$beta" --new t-new --json
  assert_contains "$OUT" '"code":"not-linkable"'
  assert_contains "$OUT" "is checked"
  run jig spec item file nope "$alpha" --new t-new --json
  assert_contains "$OUT" '"code":"not-found"'
  fixture_task t-taken "" active
  run jig spec item file idea-x "$alpha" --new t-taken --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"already-exists"'
  assert_contains "$OUT" "task already exists: t-taken"
  assert_no_file .ai/workspace/tasks/t-new
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
  assert_contains "$(_si_roadmap)" '- [ ] Alpha item'
}

test_spec_item_file_new_an_item_that_names_a_task_files_nothing() {
  own_tree_repo commit
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  run jig spec item file idea-x "$alpha" --new t-1 --json
  assert_eq 0 "$RC"
  run jig spec item file idea-x "$alpha" --new t-2 --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"already-filed"'
  # The item is checked first: named and taken at once reads as the item's case,
  # since another id would not help.
  run jig spec item file idea-x "$alpha" --new t-1 --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"already-filed"'
  assert_no_file .ai/workspace/tasks/t-2
}

test_spec_item_file_new_at_none_refuses_and_files_nothing() {
  own_tree_repo none
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  run jig spec item file idea-x "$alpha" --new t-new --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"git-not-allowed"'
  assert_no_file .ai/workspace/tasks/t-new
}

test_spec_item_file_new_a_branch_checked_out_files_nothing() {
  own_tree_repo commit
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  git checkout -q -b spec/idea-x
  run jig spec item file idea-x "$alpha" --new t-new --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"branch-checked-out"'
  assert_no_file .ai/workspace/tasks/t-new
}

test_spec_item_file_new_a_task_that_cannot_be_filed_is_an_answer_and_the_commit_stands() {
  skip_unless_readonly_dirs
  own_tree_repo commit
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  mkdir -p .ai/workspace/tasks
  chmod 555 .ai/workspace/tasks
  run jig spec item file idea-x "$alpha" --new t-new --json
  chmod 755 .ai/workspace/tasks
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"committed":true'
  assert_contains "$OUT" "could not file the task t-new"
  assert_contains "$OUT" "jig spec link idea-x t-new"
  assert_no_file .ai/workspace/tasks/t-new
}

test_spec_item_file_new_a_checkout_that_borrows_its_tasks_files_nothing() {
  own_tree_repo commit
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  mkdir -p .ai/workspace elsewhere-tasks
  rm -rf .ai/workspace/tasks
  plant_dir_link "$PWD/elsewhere-tasks" "$PWD/.ai/workspace/tasks"
  run jig spec item file idea-x "$alpha" --new t-new --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"not-linkable"'
  assert_contains "$OUT" "borrows its task workspaces"
  assert_no_file elsewhere-tasks/t-new
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
}

test_spec_item_file_new_a_worktree_that_is_not_the_clone_files_nothing() {
  own_tree_repo commit
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  git worktree add -q -b side ../side-wt >/dev/null 2>&1 || fail "could not add a worktree"
  cd ../side-wt || fail "no worktree"
  run jig spec item file idea-x "$alpha" --new t-new --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"not-linkable"'
  assert_contains "$OUT" "keeps no task workspaces of the clone"
  assert_no_file .ai/workspace/tasks/t-new
}

# --- spec draft: a jig-idea conversation kept before there is a spec ----------
# (.ai/workspace/ideas/<id>/draft.md in the clone's main checkout)

# sdraft <id> [text] — a draft <id>, written through the command.
sdraft() {
  printf '%s\n' "${2:-# Draft of $1}" > draft-in.md
  jig spec draft write "$1" --from draft-in.md >/dev/null
}

# --- spec ship consumes the draft its commit made redundant ------------------

test_spec_ship_declare_consumes_the_draft_once_it_committed() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  sdraft idea-x "the conversation"
  sdraft idea-other "another idea"

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "committed "
  assert_contains "$OUT" "draft consumed: idea-x -> .ai/runtime/trash/$(date +%Y-%m-%d)/idea-idea-x"
  assert_no_file .ai/workspace/ideas/idea-x
  assert_eq "the conversation" "$(cat ".ai/runtime/trash/$(date +%Y-%m-%d)/idea-idea-x/draft.md")"
  assert_file .ai/workspace/ideas/idea-other/draft.md "a draft of another id is not this spec's"
}

test_spec_ship_declare_without_a_draft_says_nothing_of_one() {
  sship_declared idea-x
  sship_cfg_local agent.git commit

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "committed "
  assert_not_contains "$OUT" "draft"
}

test_spec_ship_at_none_leaves_the_draft() {
  sship_declared idea-x
  sdraft idea-x "the conversation"

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 3 "$RC"
  assert_not_contains "$OUT" "draft consumed"
  assert_eq "the conversation" "$(cat .ai/workspace/ideas/idea-x/draft.md)"
}

test_spec_ship_that_commits_nothing_leaves_the_draft() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  jig spec ship idea-x --message-file msg.txt >/dev/null 2>&1
  # A draft written after the commit: what a later session decided is not in git.
  sdraft idea-x "decided since"

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "nothing staged; no commit"
  assert_not_contains "$OUT" "draft consumed"
  assert_eq "decided since" "$(cat .ai/workspace/ideas/idea-x/draft.md)"
}

test_spec_ship_refused_before_the_commit_leaves_the_draft() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  sdraft idea-x "the conversation"

  run jig spec ship idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "--message-file is required"
  assert_file .ai/workspace/ideas/idea-x/draft.md
}

# The push comes after the commit, and the commit is what holds the content:
# a ship that dies on the way out has consumed the draft already, because the
# next run commits nothing and would never come back for it.
test_spec_ship_consumes_the_draft_before_a_push_that_fails() {
  sship_declared idea-x
  sship_cfg_local agent.git push
  sdraft idea-x "the conversation"

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 1 "$RC" "there is no origin to push to"
  assert_contains "$OUT" "committed "
  assert_contains "$OUT" "draft consumed: idea-x"
  assert_no_file .ai/workspace/ideas/idea-x
}

test_spec_ship_remove_leaves_a_draft_of_the_same_id() {
  sship_closed idea-x
  sship_cfg_local agent.git commit
  sdraft idea-x "not in git: the commit is a removal"

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "mode: remove"
  assert_contains "$OUT" "committed "
  assert_not_contains "$OUT" "draft consumed"
  assert_file .ai/workspace/ideas/idea-x/draft.md
}

test_spec_ship_warns_and_succeeds_when_the_draft_cannot_be_moved() {
  sship_declared idea-x
  sship_cfg_local agent.git commit
  sdraft idea-x "the conversation"
  # Trash cannot be made: a file stands where its directory goes.
  rm -rf .ai/runtime/trash
  mkdir -p .ai/runtime
  : > .ai/runtime/trash

  run jig spec ship idea-x --message-file msg.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" "committed "
  assert_contains "$OUT" "warning: spec ship: could not move the draft idea-x to trash"
  assert_not_contains "$OUT" "draft consumed"
  assert_eq "the conversation" "$(cat .ai/workspace/ideas/idea-x/draft.md)"
}
