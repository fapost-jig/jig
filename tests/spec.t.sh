# Tests for `jig spec` (specifications under .ai/specs/, the jig-idea skill).
#
# The tests of `new`, `resume`, `list`, `read`, `draft` and of the dispatcher's own words left this file with
# their TypeScript port (task port-spec): tests/parity-spec-ts.t.sh replays their calls from this file as it
# is at v0.51.2. What stays here are the subcommands still bash's alone.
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
# tests/parity-spec-ts.t.sh names them (_PSP_UNREPLAYABLE): their calls stay held by bash here.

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

# --- spec done: argument handling and preconditions ---------------------------

test_spec_done_requires_initialised_project() {
  fixture_repo
  run jig spec "done" T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not initialised"
}

test_spec_done_missing_task_id_fails() {
  fixture_jig_repo
  run jig spec "done"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec done: missing task id"
}

test_spec_done_rejects_extra_argument() {
  fixture_jig_repo
  run jig spec "done" T-1 extra
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec done: unexpected argument: extra"
}

test_spec_done_invalid_task_id_fails() {
  fixture_jig_repo
  run jig spec "done" -bad
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec done: invalid task id: -bad"
}

test_spec_done_unknown_task_fails() {
  fixture_jig_repo
  run jig spec "done" ghost
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec done: unknown task: ghost (no .ai/workspace/tasks/ghost/task.md)"
}

# --- spec done: the Spec: line ------------------------------------------------

test_spec_done_task_without_spec_line_is_a_noop() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_eq "spec done: T-1 is not linked to a spec" "$OUT"
}

test_spec_done_spec_line_with_dot_leading_id_does_not_link() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  printf 'Spec: .ai/specs/.bad/\n' >> .ai/workspace/tasks/T-1/task.md
  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_eq "spec done: T-1 is not linked to a spec" "$OUT"
}

test_spec_done_spec_line_with_dash_leading_id_does_not_link() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  printf 'Spec: .ai/specs/-bad/\n' >> .ai/workspace/tasks/T-1/task.md
  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_eq "spec done: T-1 is not linked to a spec" "$OUT"
}

test_spec_done_malformed_spec_line_does_not_link() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  printf 'Spec: .ai/specs/alpha/ something else\n' >> .ai/workspace/tasks/T-1/task.md
  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_eq "spec done: T-1 is not linked to a spec" "$OUT"
}

test_spec_done_recognizes_all_dash_variants_before_phase() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '%s\n' '- [ ] `T-em` — item' '- [ ] `T-hyphen` — item' '- [ ] `T-dbl` — item' \
    > .ai/specs/alpha/roadmap.md

  jig task new T-em >/dev/null
  printf 'Spec: .ai/specs/alpha/ — Phase 1\n' >> .ai/workspace/tasks/T-em/task.md
  jig task new T-hyphen >/dev/null
  printf 'Spec: .ai/specs/alpha/ - Phase 1\n' >> .ai/workspace/tasks/T-hyphen/task.md
  jig task new T-dbl >/dev/null
  printf 'Spec: .ai/specs/alpha/ -- Phase 1\n' >> .ai/workspace/tasks/T-dbl/task.md

  local id
  for id in T-em T-hyphen T-dbl; do
    run jig spec "done" "$id"
    assert_eq 0 "$RC" "dash variant failed for $id"
    assert_contains "$OUT" "spec done: $id checked in .ai/specs/alpha/roadmap.md" "dash variant not recognized for $id"
  done
}

test_spec_done_two_conflicting_spec_lines_fails() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha .ai/specs/beta
  {
    printf 'Spec: .ai/specs/alpha/\n'
    printf 'Spec: .ai/specs/beta/\n'
  } >> .ai/workspace/tasks/T-1/task.md

  run jig spec "done" T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec done: T-1 links to more than one spec in its task.md"
}

# --- spec done: the linked spec must exist and have a roadmap -----------------

test_spec_done_missing_spec_directory_fails() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  printf 'Spec: .ai/specs/ghost-spec/\n' >> .ai/workspace/tasks/T-1/task.md

  run jig spec "done" T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec done: T-1 links to .ai/specs/ghost-spec/, which does not exist"
}

test_spec_done_missing_roadmap_fails() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md

  run jig spec "done" T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec done: no roadmap.md in .ai/specs/alpha/"
}

# --- spec done: marking roadmap items ------------------------------------------

test_spec_done_checks_matching_item_and_prints_it_indented() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/ — Phase 1\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
1. Wave one
- [ ] `T-1` — implement thing
- [ ] `T-2` — other thing
EOF

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec done: T-1 checked in .ai/specs/alpha/roadmap.md"
  # The marked line is echoed back indented by two spaces (sed 's/^/  /').
  assert_contains "$OUT" "  - [x] \`T-1\` — implement thing"
  assert_not_contains "$OUT" "[x] \`T-2\`"

  grep -q '^- \[x\] `T-1` — implement thing$' .ai/specs/alpha/roadmap.md \
    || fail "T-1's item was not checked"
  grep -q '^- \[ \] `T-2` — other thing$' .ai/specs/alpha/roadmap.md \
    || fail "T-2's unrelated item was changed"

  [ -z "$(find .ai/specs/alpha -maxdepth 1 -name 'roadmap.md.tmp.*')" ] \
    || fail "leftover tmp file after a successful spec done"
}

# In a phase run the coordinator checks items in the epic checkout after the
# merge; an agent checking one from inside its own branch is how a wave's
# branches conflict over neighbouring roadmap lines
# (adr-20260922-a-phase-run-is-coordinated). The refusal is narrow: only in
# the task's own branch, and only for a run started with --phase.
test_spec_done_refuses_in_a_phase_runs_task_branch() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/ — Phase 1\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
1. Wave one
- [ ] `T-1` — implement thing
EOF
  jig task start T-1 >/dev/null
  jig task autopilot T-1 start --phase alpha/1 >/dev/null

  run jig spec "done" T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "T-1 runs in phase alpha/1"
  assert_contains "$OUT" "the coordinator checks items after the merge"
  grep -q '^- \[ \] `T-1` — implement thing$' .ai/specs/alpha/roadmap.md \
    || fail "the roadmap was changed although spec done refused"

  # The coordinator's own checkout is not the task's branch: it works there.
  git checkout -q main
  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec done: T-1 checked in .ai/specs/alpha/roadmap.md"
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

test_spec_drop_refuses_a_live_task() {
  spec_drop_fixture
  run jig spec drop T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec drop: T-1 is active; abandon it first: jig task abandon T-1 --reason <text>"
  grep -q '^- \[ \] `T-1`' .ai/specs/alpha/roadmap.md || fail "a live task's item was changed"
}

# The suffix ends the item — after its continuation line — and starts with a
# dash between spaces, so the wave that names the item by title still does.
test_spec_drop_closes_the_item_after_its_last_line_and_the_wave_still_names_it() {
  spec_drop_fixture
  run jig task abandon T-1 --reason "lives in monitoring"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"
  # The edit is jig's, so it is made on the spec's own branch, never on the
  # default one; at agent.git none committing it is the person's.
  assert_contains "$OUT" "spec drop: switched to spec/alpha"
  assert_contains "$OUT" "spec drop: agent.git is none in this clone; commit .ai/specs/alpha/roadmap.md on spec/alpha and open its pull request yourself"
  local today
  today=$(date +%Y-%m-%d)
  grep -q '^- \[x\] `T-1` — Sentry reporting (after: `T-0`)$' .ai/specs/alpha/roadmap.md \
    || fail "T-1's item was not checked, or its first line changed"
  grep -q "^  wired to the error handler — dropped ($today): lives in monitoring\$" .ai/specs/alpha/roadmap.md \
    || fail "the suffix does not end T-1's item: $(cat .ai/specs/alpha/roadmap.md)"
  grep -q '^- \[ \] `T-2` — other thing$' .ai/specs/alpha/roadmap.md || fail "T-2's item was changed"

  local tab
  tab=$(printf '\t')
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "problem"
  assert_contains "$OUT" "item${tab}1${tab}T-1${tab}abandoned${tab}roadmap${tab}"
  # A closed item counts as done: the why is in its text.
  run jig spec list
  assert_contains "$OUT" "roadmap 1/2 done, 1 filed"

  # Run again: nothing left to rewrite.
  run jig spec drop T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: T-1 already closed in .ai/specs/alpha/roadmap.md"
}

# Until the item is closed it is not done: an abandoned task never counts as
# merged, so the plan holds the wave and the spec cannot close over it.
test_spec_drop_an_unclosed_abandoned_item_holds_the_wave_and_the_close() {
  spec_drop_fixture
  # Abandoned in a phase run's task branch: the item stays for the coordinator.
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  jig task start T-1 >/dev/null
  jig task autopilot T-1 start --phase alpha/1 >/dev/null
  run jig task abandon T-1 --reason "moved" --moved-to "../mon#T-9"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "the coordinator rewrites its roadmap item after the merge, in the epic checkout: jig spec drop T-1"
  grep -q '^- \[ \] `T-1`' .ai/specs/alpha/roadmap.md || fail "the roadmap was changed in a phase run's task branch"
  run jig spec drop T-1
  assert_eq 3 "$RC"

  local tab
  tab=$(printf '\t')
  run jig spec plan alpha --phase 1 --format tsv
  assert_contains "$OUT" "item${tab}1${tab}T-1${tab}abandoned${tab}no${tab}"
  assert_contains "$OUT" "${tab}abandoned${tab}Sentry reporting"
  run jig spec close alpha
  assert_eq 1 "$RC"
  assert_contains "$OUT" "item: \`T-1\` — Sentry reporting"

  # The coordinator, in its own checkout, closes it.
  git checkout -q main
  run jig spec drop T-1
  assert_eq 0 "$RC"
  grep -q "wired to the error handler — moved to ../mon#T-9 ($(date +%Y-%m-%d)): moved\$" .ai/specs/alpha/roadmap.md \
    || fail "the coordinator's drop did not close T-1's item: $(cat .ai/specs/alpha/roadmap.md)"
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

# On the task's own branch — here or in its worktree — the edit would never
# reach the base: the item waits for a checkout of the base.
test_spec_drop_refuses_on_the_tasks_own_branch() {
  spec_drop_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  jig task start T-1 >/dev/null
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: T-1 is checked out here on its own branch, which never ships; run jig spec drop T-1 in a checkout of main"
  grep -q '^- \[ \] `T-1`' .ai/specs/alpha/roadmap.md || fail "the roadmap was changed on the task's own branch"
  git checkout -q main
  run jig spec drop T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"
}

# Only a checkout of the task's base holds the roadmap the change lands on;
# anywhere else the item waits for one.
test_spec_drop_refuses_off_the_tasks_base() {
  spec_drop_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  git checkout -q -b elsewhere
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: T-1 lands on main through spec/alpha, and neither is checked out here; run jig spec drop T-1 on main or on spec/alpha"
  grep -q '^- \[ \] `T-1`' .ai/specs/alpha/roadmap.md || fail "the roadmap was changed off the task's base"
  assert_eq elsewhere "$(git symbolic-ref --short HEAD)"
}

# On an epic the change is made the way a phase run's checkmarks are: a
# commit on the epic, by whoever runs it there.
test_spec_drop_on_an_epic_names_a_commit_there() {
  spec_drop_fixture
  printf 'Destination: done.\n\nEpic: epic/alpha\n' | cat - .ai/specs/alpha/roadmap.md > r.tmp && mv r.tmp .ai/specs/alpha/roadmap.md
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  git checkout -q -b epic/alpha
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: commit .ai/specs/alpha/roadmap.md on epic/alpha now, as the checkmarks of a phase run are"
  assert_eq epic/alpha "$(git symbolic-ref --short HEAD)"
}

test_spec_drop_with_no_item_naming_the_task_is_not_an_error() {
  spec_drop_fixture
  printf '%s\n' '- [ ] `T-2` — other thing' > .ai/specs/alpha/roadmap.md
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: no item in .ai/specs/alpha/roadmap.md names T-1; nothing to rewrite"
  # Nothing to close: the branch is not changed for nothing.
  assert_eq main "$(git symbolic-ref --short HEAD)"
}

# F6 of task-move-updates-roadmap: abandoned on the default branch, a spec
# without an epic gets its roadmap edit on `spec/<sid>`, committed there, so
# the default branch and the tree stay clean and the next task starts
# (adr-20260930-a-spec-lives-on-its-own-branch-from-the-first-minute).
test_spec_drop_on_the_default_branch_commits_on_the_spec_branch() {
  spec_drop_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  sship_cfg_local agent.git commit
  run jig task abandon T-1 --reason "lives in monitoring"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: switched to spec/alpha"
  assert_contains "$OUT" "spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"
  assert_contains "$OUT" "on spec/alpha; land it with jig spec ship alpha --message-file <file>"
  assert_eq spec/alpha "$(git symbolic-ref --short HEAD)"
  assert_eq "" "$(git status --porcelain --untracked-files=no)"
  git show main:.ai/specs/alpha/roadmap.md | grep -q '^- \[ \] `T-1`' \
    || fail "the default branch's roadmap was changed"
  git show HEAD:.ai/specs/alpha/roadmap.md | grep -q '^- \[x\] `T-1`' \
    || fail "the edit was not committed on spec/alpha"
  assert_eq "Close T-1 in the roadmap of alpha" "$(git log -1 --format=%s)"
  assert_eq 1 "$(git diff --name-only main HEAD | grep -c .)"

  # The next task is not refused by what the abandon left behind.
  jig task new T-3 >/dev/null
  run jig task start T-3
  assert_eq 0 "$RC"
  assert_contains "$OUT" "task/T-3"
}

# F7 of task-move-updates-roadmap: `spec/<sid>` is where a spec is edited, so
# the drop is accepted there and made in place.
test_spec_drop_on_the_spec_branch_is_accepted() {
  spec_drop_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  git checkout -q -b spec/alpha
  sship_cfg_local agent.git commit
  run jig spec drop T-1
  assert_eq 1 "$RC"
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "switched to"
  assert_contains "$OUT" "spec drop: T-1 closed in .ai/specs/alpha/roadmap.md"
  assert_contains "$OUT" "on spec/alpha; land it with jig spec ship alpha --message-file <file>"
  assert_eq spec/alpha "$(git symbolic-ref --short HEAD)"
  assert_eq "" "$(git status --porcelain --untracked-files=no)"
}

# A `spec/<sid>` left by an earlier session is reused, as `spec resume` does,
# and a roadmap that already holds that session's edits is not committed by
# jig: they leave together with that session's `spec ship`.
test_spec_drop_reuses_the_spec_branch_and_leaves_its_own_edits() {
  spec_drop_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  git checkout -q -b spec/alpha
  printf -- '- [ ] `T-4` — more\n' >> .ai/specs/alpha/roadmap.md
  git commit -qam "more" >/dev/null
  git checkout -q main
  sship_cfg_local agent.git commit
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: switched to spec/alpha"
  assert_eq "Close T-1 in the roadmap of alpha" "$(git log -1 --format=%s)"
  grep -q '^- \[ \] `T-4`' .ai/specs/alpha/roadmap.md || fail "the existing spec/alpha was not reused"

  jig task new T-5 >/dev/null
  printf 'Spec: .ai/specs/alpha/ — Phase 1\n' >> .ai/workspace/tasks/T-5/task.md
  printf -- '- [ ] `T-5` — five\n' >> .ai/specs/alpha/roadmap.md
  run jig task abandon T-5 --reason "gone too"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: .ai/specs/alpha/roadmap.md holds changes not committed on spec/alpha yet; land them together with jig spec ship alpha --message-file <file>"
  assert_eq "Close T-1 in the roadmap of alpha" "$(git log -1 --format=%s)"
  grep -q '^- \[x\] `T-5`' .ai/specs/alpha/roadmap.md || fail "T-5's item was not closed"
}

# A project on one branch records the base itself as the task's branch: that
# is not the task's own branch, and the drop goes ahead on spec/<sid>.
test_spec_drop_in_a_project_on_one_branch_is_not_refused() {
  spec_drop_fixture
  sed 's|^git.branch_per_task:.*|git.branch_per_task: false|' .ai/config.yaml > c.tmp && mv c.tmp .ai/config.yaml
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  jig task start T-1 >/dev/null
  assert_file_contains .ai/workspace/tasks/T-1/state "branch: main"
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "on its own branch"
  assert_contains "$OUT" "spec drop: switched to spec/alpha"
  grep -q '^- \[x\] `T-1`' .ai/specs/alpha/roadmap.md || fail "T-1's item was not closed"
}

# A `spec/<sid>` older than the item on the default branch, and all in it
# already, is moved to the default branch first: the item is there, and closes.
test_spec_drop_moves_a_merged_spec_branch_to_main_first() {
  spec_drop_fixture
  printf -- '- [ ] `T-2` — other thing\n' > .ai/specs/alpha/roadmap.md
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  git branch spec/alpha
  printf -- '- [ ] `T-1` — Sentry reporting\n' >> .ai/specs/alpha/roadmap.md
  git commit -qam "file T-1" >/dev/null
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: spec/alpha is all in main already; moved it there"
  assert_contains "$OUT" "spec drop: switched to spec/alpha"
  assert_eq spec/alpha "$(git symbolic-ref --short HEAD)"
  grep -q '^- \[x\] `T-1`' .ai/specs/alpha/roadmap.md || fail "T-1's item was not closed"
}

# A `spec/<sid>` with work of its own and older than the item closes nothing
# where jig may not take main in (agent.git none): HEAD goes back, and the
# command says what to bring in first.
test_spec_drop_with_a_stale_spec_branch_switches_back() {
  spec_drop_fixture
  printf -- '- [ ] `T-2` — other thing\n' > .ai/specs/alpha/roadmap.md
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  git switch --quiet -c spec/alpha
  printf 'own\n' >> .ai/specs/alpha/spec.md
  git commit -qam "own work" >/dev/null
  git switch --quiet main
  printf -- '- [ ] `T-1` — Sentry reporting\n' >> .ai/specs/alpha/roadmap.md
  git commit -qam "file T-1" >/dev/null
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: main changed .ai/specs/alpha/ after spec/alpha was cut"
  assert_contains "$OUT" "spec drop: spec/alpha does not name T-1, main does; switched back to main. Merge main into spec/alpha, then run jig spec drop T-1 again"
  assert_eq main "$(git symbolic-ref --short HEAD)"
  assert_eq "" "$(git status --porcelain --untracked-files=no)"
}

# The same branch, where jig may commit: main is taken in, and the item closes.
test_spec_drop_takes_main_into_a_spec_branch_with_work_of_its_own() {
  spec_drop_fixture
  printf -- '- [ ] `T-2` — other thing\n' > .ai/specs/alpha/roadmap.md
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  git switch --quiet -c spec/alpha
  printf 'own\n' >> .ai/specs/alpha/spec.md
  git commit -qam "own work" >/dev/null
  git switch --quiet main
  printf -- '- [ ] `T-1` — Sentry reporting\n' >> .ai/specs/alpha/roadmap.md
  git commit -qam "file T-1" >/dev/null
  sship_cfg_local agent.git commit
  run jig task abandon T-1 --reason "gone"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec drop: took main into spec/alpha"
  assert_eq spec/alpha "$(git symbolic-ref --short HEAD)"
  assert_eq "Close T-1 in the roadmap of alpha" "$(git log -1 --format=%s)"
  assert_eq "Take main into spec/alpha" "$(git log -1 --skip=1 --format=%s)"
  grep -q '^- \[x\] `T-1`' .ai/specs/alpha/roadmap.md || fail "T-1's item was not closed"
}

# The switch is `spec resume`'s: a dirty tree on the default branch is
# refused, and nothing moves.
test_spec_drop_refuses_a_dirty_tree_on_the_default_branch() {
  spec_drop_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  printf 'more\n' >> .ai/specs/alpha/spec.md
  run jig task abandon T-1 --reason "gone"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec drop: uncommitted changes in the working tree"
  assert_contains "$OUT" "task abandon: T-1 is abandoned, but its roadmap item was not rewritten"
  assert_eq main "$(git symbolic-ref --short HEAD)"
  grep -q '^- \[ \] `T-1`' .ai/specs/alpha/roadmap.md || fail "the roadmap was changed on a dirty default branch"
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

# A run that is not part of a phase run is untouched: the agent still checks
# the item during consolidation, as ADR-0035 has it.
test_spec_done_works_in_a_task_branch_outside_a_phase_run() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/ — Phase 1\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
1. Wave one
- [ ] `T-1` — implement thing
EOF
  jig task start T-1 >/dev/null
  jig task autopilot T-1 start >/dev/null

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec done: T-1 checked in .ai/specs/alpha/roadmap.md"
}

# The id is compared as an exact string, not a glob/regex: a "." in an id
# must not act as "any character" and accidentally match a decoy item whose
# backticked head differs only in that position.
test_spec_done_dot_in_task_id_matches_literally() {
  fixture_jig_repo
  jig task new t.one >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/t.one/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `tXone` — decoy that would match if "." were a wildcard
- [ ] `t.one` — the real item
EOF

  run jig spec "done" t.one
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec done: t.one checked in .ai/specs/alpha/roadmap.md"

  grep -q '^- \[ \] `tXone` — decoy that would match if "\." were a wildcard$' .ai/specs/alpha/roadmap.md \
    || fail "decoy item was checked: '.' was treated as a wildcard"
  grep -q '^- \[x\] `t\.one` — the real item$' .ai/specs/alpha/roadmap.md \
    || fail "the real item was not checked"
}

test_spec_done_checks_every_item_naming_the_task_in_one_call() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `T-1` — first item
- [ ] `T-1` — second item
- [ ] `T-2` — other
EOF

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_eq "2" "$(grep -c '^- \[x\] `T-1`' .ai/specs/alpha/roadmap.md)" "expected both T-1 items checked"
  grep -q '^- \[ \] `T-2` — other$' .ai/specs/alpha/roadmap.md \
    || fail "unrelated item was changed"
}

# Only the matched lines change; the write is atomic (temp file, then rename).
test_spec_done_only_matched_lines_change_and_write_is_atomic() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
# Roadmap

1. Wave one

- [ ] `T-1` — target item
- [ ] `T-2` — untouched item
- [x] `T-3` — already done
EOF

  run jig spec "done" T-1
  assert_eq 0 "$RC"

  cat > roadmap.expected <<'EOF'
# Roadmap

1. Wave one

- [x] `T-1` — target item
- [ ] `T-2` — untouched item
- [x] `T-3` — already done
EOF
  cmp -s .ai/specs/alpha/roadmap.md roadmap.expected \
    || fail "roadmap.md differs from expected after spec done"
  [ -z "$(find .ai/specs/alpha -maxdepth 1 -name 'roadmap.md.tmp.*')" ] \
    || fail "leftover tmp file after a successful spec done"
}

test_spec_done_already_checked_item_is_a_noop() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  printf -- '- [x] `T-1` — done already\n' > .ai/specs/alpha/roadmap.md
  cp .ai/specs/alpha/roadmap.md roadmap.before

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_eq "spec done: T-1 already done in .ai/specs/alpha/roadmap.md" "$OUT"
  cmp -s .ai/specs/alpha/roadmap.md roadmap.before \
    || fail "roadmap.md was changed although every matching item was already checked"
  [ -z "$(find .ai/specs/alpha -maxdepth 1 -name 'roadmap.md.tmp.*')" ] \
    || fail "leftover tmp file when every matching item was already checked"
}

test_spec_done_no_matching_item_fails_and_leaves_roadmap_unchanged() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `T-2` — unrelated item
EOF
  cp .ai/specs/alpha/roadmap.md roadmap.before

  run jig spec "done" T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "no item in .ai/specs/alpha/roadmap.md names T-1"
  assert_contains "$OUT" "the roadmap and the task disagree"
  cmp -s .ai/specs/alpha/roadmap.md roadmap.before \
    || fail "roadmap.md was changed although no item named the task"
  [ -z "$(find .ai/specs/alpha -maxdepth 1 -name 'roadmap.md.tmp.*')" ] \
    || fail "leftover tmp file when no item named the task"
}

# --- spec done: the "roadmap complete" hint (ADR-0035 as amended) -------------
# Printed once no planned (non-fog) item is left unchecked, pointing at
# `spec close` for a spec with no epic and at `spec epic --finish` for one
# with an open Epic: line. Fog alone never keeps a roadmap "incomplete".

test_spec_done_complete_hint_without_epic_when_only_fog_is_left() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `T-1` — last item
- [ ] fog: leftover direction
EOF

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec done: alpha roadmap complete; close it with \`jig spec close alpha\`"
}

test_spec_done_complete_hint_names_epic_finish_when_an_epic_is_declared() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
Destination: ship it.

Epic: epic/alpha

- [ ] `T-1` — last item
EOF

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec done: alpha roadmap complete; close it with \`jig spec epic alpha --finish\` on epic/alpha"
}

test_spec_done_complete_hint_absent_while_a_planned_item_is_unchecked() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `T-1` — first item
- [ ] `T-2` — still open item
EOF

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "roadmap complete"
}

test_spec_done_complete_hint_absent_when_already_done() {
  fixture_jig_repo
  jig task new T-1 >/dev/null
  mkdir -p .ai/specs/alpha
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md
  printf -- '- [ ] `T-1` — only item\n' > .ai/specs/alpha/roadmap.md
  jig spec "done" T-1 >/dev/null

  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_eq "spec done: T-1 already done in .ai/specs/alpha/roadmap.md" "$OUT"
  assert_not_contains "$OUT" "roadmap complete"
}

# --- spec link: a filed task joins a spec (a release) --------------------------

# spec_link_fixture — a spec `rel` whose Phase 1 names T-1, and T-1 filed with
# a brief of its own.
spec_link_fixture() {
  fixture_jig_repo
  mkdir -p .ai/specs/rel
  printf '# Release\n' > .ai/specs/rel/spec.md
  cat > .ai/specs/rel/roadmap.md <<'EOF'
# Roadmap — Release

Destination: the release is out.

## Phase 1 — Release

- [ ] `T-1` — fix the thing
- [ ] `notes` — release notes
EOF
  jig task new T-1 --from - >/dev/null <<'EOF'
# Fix the thing

## Goal

The thing works.
EOF
}

test_spec_link_writes_the_phase_line_under_the_heading() {
  spec_link_fixture
  run jig spec link rel T-1
  assert_eq 0 "$RC"
  assert_eq "spec link: T-1 linked: Spec: .ai/specs/rel/ — Phase 1" "$OUT"
  assert_eq "# Fix the thing" "$(sed -n 1p .ai/workspace/tasks/T-1/task.md)"
  assert_eq "" "$(sed -n 2p .ai/workspace/tasks/T-1/task.md)"
  assert_eq "Spec: .ai/specs/rel/ — Phase 1" "$(sed -n 3p .ai/workspace/tasks/T-1/task.md)"
  assert_file_contains .ai/workspace/tasks/T-1/task.md "The thing works."

  # The line is the one `spec done` reads.
  run jig spec "done" T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "spec done: T-1 checked in .ai/specs/rel/roadmap.md"
}

test_spec_link_twice_is_already_linked() {
  spec_link_fixture
  jig spec link rel T-1 >/dev/null
  cp .ai/workspace/tasks/T-1/task.md before.md
  run jig spec link rel T-1
  assert_eq 0 "$RC"
  assert_eq "spec link: T-1 already linked to rel" "$OUT"
  assert_eq "$(cat before.md)" "$(cat .ai/workspace/tasks/T-1/task.md)"
}

test_spec_link_without_a_heading_puts_the_line_on_top() {
  spec_link_fixture
  printf 'no heading here\n' > .ai/workspace/tasks/T-1/task.md
  run jig spec link rel T-1
  assert_eq 0 "$RC"
  assert_eq "Spec: .ai/specs/rel/ — Phase 1" "$(sed -n 1p .ai/workspace/tasks/T-1/task.md)"
  assert_eq "no heading here" "$(sed -n 3p .ai/workspace/tasks/T-1/task.md)"
}

test_spec_link_item_outside_a_phase_links_without_one() {
  spec_link_fixture
  printf -- '- [ ] `T-1` — fix the thing\n' > .ai/specs/rel/roadmap.md
  run jig spec link rel T-1
  assert_eq 0 "$RC"
  assert_file_contains .ai/workspace/tasks/T-1/task.md "Spec: .ai/specs/rel/"
  assert_not_contains "$(cat .ai/workspace/tasks/T-1/task.md)" "Phase"
}

test_spec_link_refuses_a_task_the_roadmap_does_not_name() {
  spec_link_fixture
  jig task new T-2 >/dev/null
  run jig spec link rel T-2
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: no item in .ai/specs/rel/roadmap.md names T-2"
  assert_not_contains "$(cat .ai/workspace/tasks/T-2/task.md)" "Spec:"
}

test_spec_link_refuses_items_in_two_phases() {
  spec_link_fixture
  printf '\n## Phase 2 — Later\n\n- [ ] `T-1` — the rest of it\n' >> .ai/specs/rel/roadmap.md
  run jig spec link rel T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "items naming T-1 sit in more than one phase"
}

test_spec_link_refuses_a_started_task() {
  spec_link_fixture
  git add -A >/dev/null && git commit -qm "spec" >/dev/null
  jig task start T-1 >/dev/null 2>&1
  run jig spec link rel T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: T-1 is started on task/T-1; a started task is not moved"
  assert_not_contains "$(cat .ai/workspace/tasks/T-1/task.md)" "Spec:"
}

test_spec_link_refuses_a_closed_task() {
  spec_link_fixture
  jig task abandon T-1 --reason "not needed" >/dev/null 2>&1
  run jig spec link rel T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: T-1 is abandoned; only a live task is linked"
}

test_spec_link_refuses_a_task_linked_elsewhere() {
  spec_link_fixture
  printf 'Spec: .ai/specs/other/\n' >> .ai/workspace/tasks/T-1/task.md
  run jig spec link rel T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: T-1 is linked to spec other; unlink it there first"
}

test_spec_link_refuses_unknown_spec_and_task() {
  spec_link_fixture
  run jig spec link nope T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: no such spec in this checkout: .ai/specs/nope"
  run jig spec link rel ghost
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: unknown task: ghost"
  run jig spec link rel -bad
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: invalid task id: -bad"
  run jig spec link rel
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: missing argument"
}

test_spec_link_refuses_a_borrowed_task_directory() {
  spec_link_fixture
  mv .ai/workspace/tasks "$TMPDIR/owner-tasks"
  plant_dir_link "$(cd "$TMPDIR" && pwd -P)/owner-tasks" .ai/workspace/tasks
  run jig spec link rel T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: this checkout borrows its task workspaces"
  assert_not_contains "$(cat "$TMPDIR/owner-tasks/T-1/task.md")" "Spec:"
}

# A link one level above the tasks directory is not seen by the checks on the
# directory and on the task, and carried the write into task.md outside.
test_spec_link_refuses_a_workspace_link_that_leads_outside() {
  mkdir repo || return 1
  cd repo || return 1
  spec_link_fixture
  mkdir ../outside
  cp -R .ai/workspace/. ../outside/
  rm -rf .ai/workspace
  plant_dir_link "$(cd .. && pwd -P)/outside" .ai/workspace
  run jig spec link rel T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: the workspace of T-1 is not inside this checkout"
  assert_not_contains "$(cat ../outside/tasks/T-1/task.md)" "Spec:"
}

# `spec remove` rewrites every linked task's task.md; through a link at
# `.ai/workspace` that was a write outside the checkout.
test_spec_remove_refuses_a_workspace_link_that_leads_outside() {
  mkdir repo || return 1
  cd repo || return 1
  spec_link_fixture
  jig spec link rel T-1 >/dev/null
  mkdir ../outside
  cp -R .ai/workspace/. ../outside/
  rm -rf .ai/workspace
  plant_dir_link "$(cd .. && pwd -P)/outside" .ai/workspace
  run jig spec remove rel
  assert_contains "$OUT" "is not inside this checkout"
  assert_contains "$(cat ../outside/tasks/T-1/task.md)" "Spec: .ai/specs/rel/"
}

# --- spec remove: argument handling and preconditions --------------------------

test_spec_remove_missing_id_fails() {
  fixture_jig_repo
  run jig spec remove
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec remove: missing spec id"
}

test_spec_remove_invalid_id_fails() {
  fixture_jig_repo
  run jig spec remove ".bad"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec remove: invalid spec id: .bad"
}

test_spec_remove_unknown_flag_fails() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  run jig spec remove alpha --bogus
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec remove: unknown argument: --bogus"
  assert_dir .ai/specs/alpha
}

test_spec_remove_rejects_extra_positional_argument() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  run jig spec remove alpha beta
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec remove: unexpected argument: beta"
  assert_dir .ai/specs/alpha
}

test_spec_remove_requires_initialised_project() {
  fixture_repo
  run jig spec remove alpha
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not initialised"
}

test_spec_remove_missing_spec_directory_fails() {
  fixture_jig_repo
  run jig spec remove ghost
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec remove: no such spec: .ai/specs/ghost"
}

# A symlink at .ai/specs/<id> that resolves outside .ai/specs must never be
# handed to `mv`: refuse it instead of trashing a path elsewhere.
test_spec_remove_refuses_a_symlink_resolving_outside_specs() {
  fixture_jig_repo
  mkdir -p outside/evil-target .ai/specs
  plant_dir_link "$(cd outside/evil-target && pwd -P)" .ai/specs/evil

  run jig spec remove evil
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec remove: refusing to move a path outside .ai/specs:"
  assert_symlink .ai/specs/evil
  assert_dir outside/evil-target
}

# --- spec remove: closed tasks are left alone -----------------------------------

test_spec_remove_keeps_consolidated_task_untouched() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  cat >> .ai/workspace/tasks/T-1/task.md <<'EOF'
Spec: .ai/specs/alpha/ — Phase 1
EOF
  task_route_done T-1
  jig task set T-1 knowledge_consolidated true >/dev/null
  jig task set T-1 status consolidated >/dev/null
  cp .ai/workspace/tasks/T-1/task.md task.before

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "kept           T-1 (consolidated)"
  cmp -s .ai/workspace/tasks/T-1/task.md task.before \
    || fail "a consolidated task's task.md was modified"
  assert_eq "consolidated" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-1/state)"
}

test_spec_link_refuses_an_archived_task() {
  spec_link_fixture
  jig task archive T-1 >/dev/null 2>&1
  run jig spec link rel T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec link: T-1 is archived; only a live task is linked"
}

test_spec_remove_keeps_an_archived_task_untouched() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  cat >> .ai/workspace/tasks/T-1/task.md <<'EOF'
Spec: .ai/specs/alpha/
EOF
  jig task archive T-1 >/dev/null
  cp .ai/workspace/tasks/T-1/task.md task.before

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "kept           T-1 (archived)"
  cmp -s .ai/workspace/tasks/T-1/task.md task.before \
    || fail "an archived task's task.md was modified"
}

test_spec_remove_keeps_abandoned_task_untouched() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  cat >> .ai/workspace/tasks/T-1/task.md <<'EOF'
Spec: .ai/specs/alpha/
EOF
  jig task abandon T-1 --reason "not needed" >/dev/null
  cp .ai/workspace/tasks/T-1/task.md task.before

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "kept           T-1 (abandoned)"
  cmp -s .ai/workspace/tasks/T-1/task.md task.before \
    || fail "an abandoned task's task.md was modified"
}

test_spec_remove_conflicting_spec_line_is_kept_and_untouched() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha .ai/specs/beta
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  printf '# Beta\n' > .ai/specs/beta/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/beta/roadmap.md
  jig task new T-1 >/dev/null
  cat >> .ai/workspace/tasks/T-1/task.md <<'EOF'
Spec: .ai/specs/alpha/
Spec: .ai/specs/beta/
EOF
  cp .ai/workspace/tasks/T-1/task.md task.before

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "kept           T-1 (links to more than one spec)"
  cmp -s .ai/workspace/tasks/T-1/task.md task.before \
    || fail "a task with a conflicting Spec: line was modified"
}

# --- spec remove: unlinking open tasks ------------------------------------------

test_spec_remove_unlinks_open_task_and_leaves_other_lines_untouched() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  cat > .ai/workspace/tasks/T-1/task.md <<'EOF'
# T-1

## Goal

Spec: .ai/specs/alpha/ — Phase 1

## Scope
EOF

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "unlinked       T-1"

  cat > task.expected <<'EOF'
# T-1

## Goal


## Scope
EOF
  cmp -s .ai/workspace/tasks/T-1/task.md task.expected \
    || fail "unlink changed more than the Spec: line"
  assert_eq "active" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-1/state)"
}

test_spec_remove_without_abandon_flag_only_unlinks_unstarted_task() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  printf 'Spec: .ai/specs/alpha/\n' >> .ai/workspace/tasks/T-1/task.md

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "unlinked       T-1"
  assert_not_contains "$OUT" "abandoned"
  assert_eq "active" "$(sed -n 's/^status:[[:space:]]*//p' .ai/workspace/tasks/T-1/state)"
}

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

# --- spec remove: roadmap ids with no local workspace ---------------------------

test_spec_remove_reports_roadmap_id_with_no_local_workspace() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `ghost-task` — item' > .ai/specs/alpha/roadmap.md

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not-here       ghost-task (named in the roadmap, no workspace in this checkout)"
}

# spec_setup_nested_jig_repo — the borrowed task directory below has to live
# beside the project, not inside it, so the project goes one level down: the
# same reason hk_worktree_setup and task_setup_nested nest under `repo`. Every
# test's own temporary directory is unique, but `..` from its top level is
# `$TMPDIR` itself, shared by every test and every concurrent run on the
# machine — `../elsewhere-tasks` would then be one path for all of them.
spec_setup_nested_jig_repo() {
  mkdir repo || return 1
  cd repo || return 1
  fixture_jig_repo
}

# A symlinked workspace belongs to a different checkout (ADR-0029) and must
# be skipped entirely: not reported as kept/unlinked, its task.md never
# touched. Because it is skipped, its roadmap item is reported the same way
# as a task with no local workspace at all.
test_spec_remove_skips_symlinked_workspace() {
  spec_setup_nested_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md

  mkdir -p ../elsewhere-tasks/T-1
  cat > ../elsewhere-tasks/T-1/task.md <<'EOF'
# T-1

Spec: .ai/specs/alpha/
EOF
  mkdir -p .ai/workspace/tasks
  # The per-task link: what a task worktree got before 2026-09-25 and what
  # `task start` still falls back to where a directory link would not be
  # ignored (ADR-0029 as amended). A symbolic link, or a junction where
  # symbolic links cannot be made.
  plant_dir_link "$(cd ../elsewhere-tasks/T-1 && pwd -P)" .ai/workspace/tasks/T-1
  cp ../elsewhere-tasks/T-1/task.md linked.before

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not-here       T-1 (named in the roadmap, no workspace in this checkout)"
  assert_not_contains "$OUT" "unlinked       T-1"
  assert_not_contains "$OUT" "kept           T-1"
  cmp -s ../elsewhere-tasks/T-1/task.md linked.before \
    || fail "a symlinked workspace's task.md was modified"
}

test_spec_remove_skips_every_task_when_the_whole_directory_is_borrowed() {
  spec_setup_nested_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] `T-1` — item' > .ai/specs/alpha/roadmap.md

  # What a task worktree gets now: the owner's whole task directory, one link
  # (ADR-0029 as amended). Every task under it is then a real directory, so the
  # per-task skip below would no longer fire, and `spec remove` would rewrite
  # another checkout's task.md from a branch that knows nothing about it.
  mkdir -p ../elsewhere-tasks/T-1
  cat > ../elsewhere-tasks/T-1/task.md <<'EOF'
# T-1

Spec: .ai/specs/alpha/
EOF
  rm -rf .ai/workspace/tasks
  plant_dir_link "$(cd ../elsewhere-tasks && pwd -P)" .ai/workspace/tasks
  cp ../elsewhere-tasks/T-1/task.md linked.before

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "this checkout borrows its task workspaces"
  assert_not_contains "$OUT" "unlinked       T-1"
  cmp -s ../elsewhere-tasks/T-1/task.md linked.before \
    || fail "a borrowed workspace's task.md was modified"
}

# --- spec remove: moving the spec directory to trash ----------------------------

test_spec_remove_moves_spec_to_trash_and_a_second_removal_appends_a_suffix() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\nmarker-one\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/alpha/roadmap.md
  local today dest
  today=$(date +%Y-%m-%d)
  dest=".ai/runtime/trash/$today/spec-alpha"

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "moved          .ai/specs/alpha -> $dest"
  assert_no_file .ai/specs/alpha
  assert_dir "$dest"
  assert_file "$dest/spec.md"
  assert_contains "$(cat "$dest/spec.md")" "marker-one"

  # Recreate a spec by the same id, same day: the second removal must not
  # collide with the first entry already in trash.
  mkdir -p .ai/specs/alpha
  printf '# Alpha again\n' > .ai/specs/alpha/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/alpha/roadmap.md

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_contains "$OUT" "moved          .ai/specs/alpha -> $dest-2"
  assert_dir "$dest-2"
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

# --- spec remove: conflict detection compares spec ids literally --------------
# spec_links_to compares a spec id as an exact string. A grep pattern would
# have let "." in an id like "a.b" match any character, so a task linking to
# two entirely unrelated specs such as "axb" and "ayb" would have been
# wrongly reported as conflicting over "a.b".

test_spec_remove_conflict_detection_does_not_pattern_match_a_dot_in_the_id() {
  fixture_jig_repo
  mkdir -p .ai/specs/a.b .ai/specs/axb .ai/specs/ayb
  printf '# A.B\n' > .ai/specs/a.b/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/a.b/roadmap.md
  printf '# AXB\n' > .ai/specs/axb/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/axb/roadmap.md
  printf '# AYB\n' > .ai/specs/ayb/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/ayb/roadmap.md
  jig task new T-decoy >/dev/null
  cat >> .ai/workspace/tasks/T-decoy/task.md <<'EOF'
Spec: .ai/specs/axb/
Spec: .ai/specs/ayb/
EOF

  run jig spec remove a.b
  assert_eq 0 "$RC"
  # Neither of T-decoy's two links names a.b, so it is not part of this
  # removal at all: not kept, not unlinked, not mentioned.
  assert_not_contains "$OUT" "T-decoy"
}

test_spec_remove_conflict_detection_still_matches_a_real_conflicting_link() {
  fixture_jig_repo
  mkdir -p .ai/specs/a.b .ai/specs/other
  printf '# A.B\n' > .ai/specs/a.b/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/a.b/roadmap.md
  printf '# Other\n' > .ai/specs/other/spec.md
  printf '%s\n' '- [ ] item' > .ai/specs/other/roadmap.md
  jig task new T-conflict >/dev/null
  cat >> .ai/workspace/tasks/T-conflict/task.md <<'EOF'
Spec: .ai/specs/a.b/
Spec: .ai/specs/other/
EOF
  cp .ai/workspace/tasks/T-conflict/task.md task.before

  run jig spec remove a.b
  assert_eq 0 "$RC"
  assert_contains "$OUT" "kept           T-conflict (links to more than one spec)"
  cmp -s .ai/workspace/tasks/T-conflict/task.md task.before \
    || fail "a task with a conflicting Spec: line was modified"
}

# --- spec remove: roadmap ids with an invalid leading character are skipped ----
# jig_roadmap_open_ids applies the same grammar as jig_valid_id: an id starting
# with "." or "-" is not addressable by anything and must not be reported at
# all, not even as "not-here".

test_spec_remove_roadmap_ids_skip_leading_dot_or_dash() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
- [ ] `-bad` — x
- [ ] `.bad` — x
- [ ] `T-9` — x
EOF

  run jig spec remove alpha
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "-bad"
  assert_not_contains "$OUT" ".bad"
  assert_contains "$OUT" "not-here       T-9 (named in the roadmap, no workspace in this checkout)"
}

# Housekeeping must not purge a never-started closed task while its roadmap
# item is unchecked: `spec plan` reads the closed state as merged.
test_spec_plan_still_merged_after_housekeeping_for_an_unchecked_never_started_task() {
  fixture_jig_repo
  sed 's|^forge:.*|forge: none|' .ai/config.yaml > .ai/config.yaml.tmp && mv .ai/config.yaml.tmp .ai/config.yaml
  sed 's|^housekeeping.fetch:.*|housekeeping.fetch: false|' .ai/config.yaml > .ai/config.yaml.tmp && mv .ai/config.yaml.tmp .ai/config.yaml
  plan_spec s <<'RM'
## Phase 1 — First

- [ ] `T-a` — Alpha — goal

## Waves

1. Alpha
RM
  jig task new T-a >/dev/null
  task_route_class T-a
  jig task set T-a status ready >/dev/null
  task_route_done T-a
  jig task set T-a knowledge_consolidated true >/dev/null
  jig task set T-a status consolidated >/dev/null

  run jig housekeeping
  assert_eq 0 "$RC"
  assert_dir .ai/workspace/tasks/T-a

  local tab
  tab=$(printf '\t')
  run jig spec plan s --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "item${tab}1${tab}T-a${tab}consolidated${tab}closed${tab}false${tab}-${tab}done${tab}Alpha"
}

# --- spec close (ADR-0035 as amended) ------------------------------------------
# Removes a spec whose work is done, in the change that finished it. Its
# leftover gate (spec_leftovers) is exercised here too, since `spec close`
# and `spec epic --finish` share the same underlying spec_close_dir.

test_spec_close_missing_id_fails() {
  fixture_jig_repo
  run jig spec close
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec close: missing spec id"
}

test_spec_close_invalid_id_fails() {
  fixture_jig_repo
  run jig spec close ".bad"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec close: invalid spec id: .bad"
}

test_spec_close_invalid_id_checked_before_init() {
  fixture_repo
  run jig spec close "-bad"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "invalid spec id"
  assert_not_contains "$OUT" "not initialised"
}

test_spec_close_rejects_unexpected_argument() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  run jig spec close alpha extra
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec close: unexpected argument: extra"
  assert_dir .ai/specs/alpha
}

test_spec_close_requires_initialised_project() {
  fixture_repo
  run jig spec close alpha
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not initialised"
}

test_spec_close_missing_spec_directory_fails() {
  fixture_jig_repo
  run jig spec close ghost
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec close: no such spec: .ai/specs/ghost"
}

test_spec_close_refuses_a_spec_built_on_an_open_epic() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf 'Destination: ship it.\n\nEpic: epic/alpha\n' > .ai/specs/alpha/roadmap.md

  run jig spec close alpha
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec close: alpha is built on an epic; close it with \`jig spec epic alpha --finish\` on the epic"
  assert_dir .ai/specs/alpha
}

# Two conflicting Epic: lines (jig_spec_epic exits 2): still refused as
# "built on an epic" rather than a separate conflict message — spec close
# only needs to know whether an epic is involved, not which one.
test_spec_close_refuses_a_spec_with_conflicting_epic_lines() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf 'Epic: epic/a\nEpic: epic/b\n' > .ai/specs/alpha/roadmap.md

  run jig spec close alpha
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec close: alpha is built on an epic; close it with \`jig spec epic alpha --finish\` on the epic"
  assert_dir .ai/specs/alpha
}

# spec_leftovers (AC-01): unchecked roadmap items, fog included, and the
# spec's own Open questions / Set aside / Assumptions left untested bullets; the
# template's `<placeholder>` bullets are never leftovers, and bullets under
# any other heading (e.g. Decisions) are never counted.
test_spec_close_lists_leftovers_including_fog_and_skips_placeholders() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  cat > .ai/specs/alpha/roadmap.md <<'EOF'
# Roadmap

Destination: ship it.

## Phase 1

- [ ] `T-1` — do the thing
- [ ] plain item not filed
- [ ] fog: something uncertain
- [x] `T-0` — already done
- [ ] <placeholder item>
EOF
  cat > .ai/specs/alpha/spec.md <<'EOF'
# Alpha

## Decisions

- Not a leftover — decided already.

## Open questions

- Real open question — what depends on it.
- <placeholder question> — what depends on it.

## Set aside

- Real parked idea — set aside because later.
- unexplored: a direction nobody opened.
- <placeholder aside> — set aside because <reason>.
- <unexplored: placeholder direction.>

## Assumptions left untested

- Real assumption — untested.
- <placeholder assumption>
EOF

  run jig spec close alpha
  assert_eq 1 "$RC"
  assert_contains "$OUT" "  aside: Real parked idea — set aside because later."
  assert_contains "$OUT" "  aside: unexplored: a direction nobody opened."
  assert_not_contains "$OUT" "placeholder aside"
  assert_not_contains "$OUT" "placeholder direction"
  assert_contains "$OUT" "  item: \`T-1\` — do the thing"
  assert_contains "$OUT" "  item: plain item not filed"
  assert_contains "$OUT" "  item: fog: something uncertain"
  assert_contains "$OUT" "  question: Real open question — what depends on it."
  assert_contains "$OUT" "  assumption: Real assumption — untested."
  assert_not_contains "$OUT" "placeholder item"
  assert_not_contains "$OUT" "placeholder question"
  assert_not_contains "$OUT" "placeholder assumption"
  assert_not_contains "$OUT" "Not a leftover"
  assert_not_contains "$OUT" "T-0"
  assert_contains "$OUT" "spec close: .ai/specs/alpha still holds what knowledge does not (above); move each one to another spec or task, or drop it, then run again with --leftovers-handled"
  assert_dir .ai/specs/alpha
}

test_spec_close_leftovers_handled_removes_the_spec_and_leaves_task_spec_lines_untouched() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf -- '- [ ] `T-1` — item\n' > .ai/specs/alpha/roadmap.md
  jig task new T-1 >/dev/null
  cat >> .ai/workspace/tasks/T-1/task.md <<'EOF'
Spec: .ai/specs/alpha/ — Phase 1
EOF
  cp .ai/workspace/tasks/T-1/task.md task.before
  local today dest
  today=$(date +%Y-%m-%d)
  dest=".ai/runtime/trash/$today/spec-alpha"

  run jig spec close alpha --leftovers-handled
  assert_eq 0 "$RC"
  assert_contains "$OUT" "removed: .ai/specs/alpha -> $dest"
  assert_contains "$OUT" "commit the removal together with the change that finished the spec"
  assert_no_file .ai/specs/alpha
  assert_dir "$dest"
  assert_file "$dest/roadmap.md"
  cmp -s .ai/workspace/tasks/T-1/task.md task.before \
    || fail "spec close touched the task's Spec: line"
}

test_spec_close_without_leftovers_succeeds_without_the_flag() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha
  printf '# Alpha\n' > .ai/specs/alpha/spec.md
  printf -- '- [x] `T-1` — done already\n' > .ai/specs/alpha/roadmap.md

  run jig spec close alpha
  assert_eq 0 "$RC"
  assert_no_file .ai/specs/alpha
}

# An empty spec directory (neither file present) has nothing to lose either:
# spec_leftovers tolerates both files missing, and there is no roadmap to
# read an Epic: line from.
test_spec_close_succeeds_on_an_empty_spec_directory() {
  fixture_jig_repo
  mkdir -p .ai/specs/alpha

  run jig spec close alpha
  assert_eq 0 "$RC"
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

# --- done from task state (spec_merged_task_ids) -------------------------------
#
# An unchecked item counts done once its task is known to have merged — closed,
# or seen merged by the newest housekeeping run — the rule `spec plan` reads, so
# a phase run's progress shows before the coordinator's checkmarks reach the
# epic's remote. Ids are compared as strings: `a.b` closed says nothing of `axb`.

# _merged_roadmap_spec — a spec with one item of every kind the rule tells
# apart, and the task state behind them.
_merged_roadmap_spec() {
  mkdir -p .ai/specs/merged
  printf '# Merged\n' > .ai/specs/merged/spec.md
  # shellcheck disable=SC2016 # backticked task ids, literal
  printf '%s\n' '## Phase 1 — One' '' '- [x] `t-1` — checked' '- [ ] `t-2` — closed, unchecked' \
    '- [ ] `t-3` — merged by housekeeping, unchecked' '- [ ] `t-4` — filed, still active' \
    '- [ ] `axb` — filed, a dotted id closed elsewhere' > .ai/specs/merged/roadmap.md
  fixture_task t-2 task/t-2 consolidated
  fixture_task t-4 task/t-4 active
  fixture_task a.b task/a.b consolidated
  mkdir -p .ai/runtime
  {
    printf -- '--- run 2026-09-21T10:00:00Z forge=none\n'
    printf '2026-09-21T10:00:01Z task=t-3 status=ready remote=merged via=ancestry action=preserve\n'
  } > .ai/runtime/housekeeping.log
}

# housekeeping purges a merged task's workspace at once, so a later run no longer
# lists it: the purge line, kept for the whole history of the log, is what still
# says it merged — unless a workspace of that name exists again (a reused id).
_purged_roadmap_spec() {
  mkdir -p .ai/specs/purged
  printf '# Purged\n' > .ai/specs/purged/spec.md
  # shellcheck disable=SC2016 # backticked task ids, literal
  printf '%s\n' '## Phase 1 — One' '' '- [ ] `t-1` — purged after its merge' \
    '- [ ] `t-2` — purged unmerged' '- [ ] `t-3` — merged, id reused by a live task' > .ai/specs/purged/roadmap.md
  fixture_task t-3 task/t-3 active
  mkdir -p .ai/runtime
  {
    printf -- '--- run 2026-11-18T14:00:00Z forge=github\n'
    printf '2026-11-18T14:40:30Z task=t-1 status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true\n'
    printf '2026-11-18T14:40:31Z task=t-2 status=active remote=open via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=false\n'
    printf '2026-11-18T14:40:32Z task=t-3 status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true\n'
    printf -- '--- run 2026-11-19T09:00:00Z forge=github\n'
  } > .ai/runtime/housekeeping.log
}

test_spec_plan_labels_a_purged_merged_task_housekeeping() {
  fixture_jig_repo
  _purged_roadmap_spec
  printf '\n## Waves\n\n1. `t-1`\n' >> .ai/specs/purged/roadmap.md
  local tab
  tab=$(printf '\t')
  run jig spec plan purged --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "item${tab}1${tab}t-1${tab}"
  assert_contains "$OUT" "${tab}housekeeping${tab}"
}

# The lifecycle still reads the checkboxes: a spec whose last items merged but
# are unchecked is not complete, and closing it still names them as leftovers.
test_spec_close_still_reads_checkboxes_when_items_merged() {
  fixture_jig_repo
  _merged_roadmap_spec
  run jig spec close merged
  assert_contains "$OUT" "t-2"
  assert_dir .ai/specs/merged
}

# --- spec plan (a phase run's waves) --------------------------------------------
# Which tasks of a phase may start: the waves are one numbered list over the
# whole roadmap, and wave N opens only once every item of every earlier wave
# has merged. Merged comes from what is already answered — a checked item, a
# closed task, the newest housekeeping run — never from a network call.

# plan_spec <id> — a spec whose roadmap is read from stdin.
plan_spec() {
  mkdir -p ".ai/specs/$1"
  printf '# %s\n' "$1" > ".ai/specs/$1/spec.md"
  cat > ".ai/specs/$1/roadmap.md"
}

# plan_roadmap — two phases, four waves: a checked item, a filed task, an
# unfiled item, fog, an item a later phase shares a wave with, and one item in
# no wave at all.
plan_roadmap() {
  cat <<'RM'
# Roadmap — Plan

Destination: things happen.

## Phase 1 — First

- [x] `T-done` — Shipped thing — already merged
- [ ] `T-a` — Alpha work — goal
- [ ] Beta work — not filed yet (after: `T-a` — needs it)
- [ ] fog: Gamma area — unclear

## Phase 2 — Second

- [ ] `T-c` — Charlie — goal
- [ ] Delta — goal
- [ ] Echo — goal, in no wave

## Waves

1. Shipped thing; `T-a`; beta WORK
2. Gamma area; Charlie
3. Delta
RM
}

test_spec_plan_argument_errors() {
  fixture_jig_repo
  plan_roadmap | plan_spec alpha

  run jig spec plan
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: missing spec id"
  run jig spec plan alpha
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: missing --phase <n>"
  run jig spec plan alpha --phase
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: --phase requires a value"
  run jig spec plan alpha --phase one
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: --phase takes a phase number: one"
  run jig spec plan alpha --phase 1 --format json
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: --format is text or tsv: json"
  run jig spec plan alpha --phase 1 --bogus
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: unknown argument: --bogus"
  run jig spec plan alpha beta --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: unexpected argument: beta"
  run jig spec plan -- --phase 1
  assert_eq 1 "$RC"
  run jig spec plan .bad --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: invalid spec id: .bad"
  run jig spec plan nope --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: no such spec, or it has no roadmap: .ai/specs/nope/roadmap.md"
  run jig spec plan alpha --phase 7
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: .ai/specs/alpha/roadmap.md has no Phase 7"
}

# `jig spec stop`'s refusals; what it sends is tests/notify.t.sh's.
test_spec_stop_argument_errors() {
  fixture_jig_repo
  plan_roadmap | plan_spec alpha

  run jig spec stop
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: missing spec id"
  run jig spec stop alpha --reason 'x'
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: missing --phase <n>"
  run jig spec stop alpha --phase
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: --phase requires a value"
  run jig spec stop alpha --phase one --reason 'x'
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: --phase takes a phase number: one"
  run jig spec stop alpha --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: --reason is required"
  run jig spec stop alpha --phase 1 --reason
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: --reason requires a value"
  run jig spec stop alpha --phase 1 --reason ''
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: --reason must not be empty"
  run jig spec stop alpha --phase 1 --reason "$(printf 'a\tb')"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: --reason must be a single line with no tab"
  run jig spec stop alpha --phase 1 --bogus
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: unknown argument: --bogus"
  run jig spec stop alpha beta --phase 1 --reason 'x'
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: unexpected argument: beta"
  run jig spec stop .bad --phase 1 --reason 'x'
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: invalid spec id: .bad"
  run jig spec stop nope --phase 1 --reason 'x'
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: no such spec in this checkout: .ai/specs/nope"
  run jig spec stop alpha --phase 7 --reason 'x'
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec stop: .ai/specs/alpha/roadmap.md has no Phase 7"
  # Without Telegram set up the stop is still taken, and says so.
  run jig spec stop alpha --phase 01 --reason 'Wave 1 waits for you'
  assert_eq 0 "$RC"
  assert_eq "spec stop: alpha phase 1" "$OUT"
}

test_spec_plan_refuses_a_roadmap_without_waves() {
  fixture_jig_repo
  printf '%s\n' '## Phase 1 — Only' '' '- [ ] `T-a` — Alpha — goal' | plan_spec alpha
  run jig spec plan alpha --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'spec plan: .ai/specs/alpha/roadmap.md has no `## Waves` list'
}

test_spec_plan_first_wave_open_later_phase_waits_on_it() {
  fixture_jig_repo
  plan_roadmap | plan_spec alpha
  jig task new T-a >/dev/null

  local tab
  tab=$(printf '\t')
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  # Wave 1: the checked item is done, the filed task with a workspace that
  # was never started may start, the unfiled item has to be filed first. Fog
  # sits in wave 2, which waits on wave 1.
  assert_eq "parallel${tab}2${tab}0
wave${tab}1${tab}open
item${tab}1${tab}T-done${tab}done${tab}roadmap${tab}false${tab}-${tab}done${tab}Shipped thing
item${tab}1${tab}T-a${tab}not-started${tab}no${tab}false${tab}-${tab}start${tab}Alpha work
item${tab}1${tab}-${tab}not-filed${tab}no${tab}false${tab}-${tab}file${tab}Beta work
wave${tab}2${tab}waiting
item${tab}2${tab}-${tab}fog${tab}no${tab}false${tab}-${tab}wait${tab}Gamma area
blocker${tab}1${tab}T-a${tab}not-started${tab}Alpha work
blocker${tab}1${tab}-${tab}not-filed${tab}Beta work" "$OUT"

  # Phase 2 is spread over waves 2 and 3, and one of its items is in no wave:
  # it is listed, and it never starts.
  run jig spec plan alpha --phase 2 --format tsv
  assert_eq 0 "$RC"
  assert_eq "parallel${tab}2${tab}0
wave${tab}2${tab}waiting
item${tab}2${tab}T-c${tab}no-workspace${tab}no${tab}false${tab}-${tab}wait${tab}Charlie
wave${tab}3${tab}waiting
item${tab}3${tab}-${tab}not-filed${tab}no${tab}false${tab}-${tab}wait${tab}Delta
item${tab}-${tab}-${tab}not-filed${tab}no${tab}false${tab}-${tab}unscheduled${tab}Echo
blocker${tab}1${tab}T-a${tab}not-started${tab}Alpha work
blocker${tab}1${tab}-${tab}not-filed${tab}Beta work" "$OUT"
}

# `parallel <limit> <building>` is plan's answer to "how many more may I
# start": only an agent still building one of the open wave's tasks holds a
# slot, so a task whose knowledge decision is recorded — its work done, its
# turn to ship not come — gives its slot back
# (adr-20260922-a-phase-run-is-coordinated).
test_spec_plan_parallel_counts_only_the_agents_still_building() {
  fixture_jig_repo
  plan_spec alpha <<'RM'
## Phase 1 — First

- [ ] `T-a` — Alpha — goal
- [ ] `T-b` — Bravo — goal

## Waves

1. Alpha; Bravo
RM
  local tab
  tab=$(printf '\t')
  jig task new T-a >/dev/null
  jig task new T-b >/dev/null

  # Nobody started a run yet: every slot is free.
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "parallel${tab}2${tab}0"

  jig task autopilot T-a start --phase alpha/1 >/dev/null
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "parallel${tab}2${tab}1"
  run jig spec plan alpha --phase 1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "may start now: T-a, T-b (1 of 2 slots free)"

  # T-a's agent finished: the work waits to ship, the slot is free again.
  task_route_done T-a
  jig task set T-a knowledge_consolidated true >/dev/null
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "parallel${tab}2${tab}0"

  # Both building at the limit: no slot left, and the text says so.
  jig task autopilot T-b start --phase alpha/1 >/dev/null
  jig config set autopilot.parallel 1 --local >/dev/null
  run jig spec plan alpha --phase 1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "(0 of 1 slots free)"
}

test_spec_plan_text_form_names_what_may_start_and_what_to_file() {
  fixture_jig_repo
  plan_roadmap | plan_spec alpha
  jig task new T-a >/dev/null

  run jig spec plan alpha --phase 1
  assert_eq 0 "$RC"
  assert_eq "Phase 1 — First
roadmap: .ai/specs/alpha/roadmap.md
wave 1 — open
  T-done  done         done   Shipped thing
  T-a     not started  start  Alpha work
  -       not filed    file   Beta work
wave 2 — waiting
  -       fog          wait   Gamma area
waiting on earlier waves:
  wave 1  T-a  not started  Alpha work
  wave 1  -    not filed    Beta work
may start now: T-a (2 of 2 slots free)
to file first: Beta work" "$OUT"
}

# Every way this checkout already knows a task merged opens the next wave:
# its item checked, its task closed (ADR-0030 closes only after landing), or
# the newest housekeeping run reporting remote=merged — an older run is not
# read.
test_spec_plan_merged_from_roadmap_closed_task_and_newest_housekeeping_run() {
  fixture_jig_repo
  plan_spec alpha <<'RM'
## Phase 1 — First

- [ ] `T-a` — Alpha — goal
- [ ] `T-b` — Bravo — goal
- [ ] `T-c` — Charlie — goal
- [ ] `T-d` — Delta — goal

## Waves

1. Alpha; Bravo; Charlie
2. Delta
RM
  local t
  for t in T-a T-b T-c T-d; do jig task new "$t" >/dev/null; done
  task_route_class T-a
  jig task set T-a status ready >/dev/null
  task_route_done T-a
  jig task set T-a knowledge_consolidated true >/dev/null
  jig task set T-a status consolidated >/dev/null
  task_route_class T-b
  jig task set T-b status ready >/dev/null
  mkdir -p .ai/runtime
  {
    printf -- '--- run 2026-09-20T10:00:00Z forge=none\n'
    printf '2026-09-20T10:00:01Z task=T-c status=active remote=merged via=ancestry action=preserve\n'
    printf -- '--- run 2026-09-21T10:00:00Z forge=none\n'
    printf '2026-09-21T10:00:01Z task=T-b status=ready remote=merged via=ancestry action=preserve flags=needs-consolidation\n'
    printf '2026-09-21T10:00:01Z task=T-c status=active remote=unknown via=ancestry action=preserve\n'
  } > .ai/runtime/housekeeping.log

  local tab
  tab=$(printf '\t')
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "item${tab}1${tab}T-a${tab}consolidated${tab}closed${tab}false${tab}-${tab}done${tab}Alpha"
  assert_contains "$OUT" "item${tab}1${tab}T-b${tab}ready${tab}housekeeping${tab}false${tab}-${tab}done${tab}Bravo"
  # T-c merged only in an older run: not merged, so wave 2 waits on it.
  assert_contains "$OUT" "item${tab}1${tab}T-c${tab}not-started${tab}no${tab}false${tab}-${tab}start${tab}Charlie"
  assert_contains "$OUT" "wave${tab}2${tab}waiting"
  assert_contains "$OUT" "blocker${tab}1${tab}T-c${tab}not-started${tab}Charlie"

  # Once T-c's item is checked, wave 2 opens.
  sed 's/^- \[ \] `T-c`/- [x] `T-c`/' .ai/specs/alpha/roadmap.md > roadmap.tmp
  mv roadmap.tmp .ai/specs/alpha/roadmap.md
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "wave${tab}1${tab}merged"
  assert_contains "$OUT" "wave${tab}2${tab}open"
  assert_contains "$OUT" "item${tab}2${tab}T-d${tab}not-started${tab}no${tab}false${tab}-${tab}start${tab}Delta"
  assert_not_contains "$OUT" "blocker"
}

# --- what reading "merged" costs per spec ------------------------------------
#
# 0.38.1 asked which tasks merged once per spec: a pass over every task's state
# and over the whole housekeeping log for each, 6.8 s for 20 specs and a 9 MB
# log where 0.37.0 took 0.76. These tests hold the shape that fixed it, by
# counting reads, not seconds — a time threshold is noise in CI.

test_spec_plan_hints_unarchive_for_an_archived_task() {
  epic_setup
  plan_spec alpha <<'RM'
## Phase 1 — First

- [ ] `T-a` — Alpha — goal

## Waves

1. Alpha
RM
  git add -A
  git commit -q -m "spec"
  jig task new T-a >/dev/null
  jig task archive T-a >/dev/null

  local tab
  tab=$(printf '\t')
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "item${tab}1${tab}T-a${tab}archived${tab}no${tab}false${tab}-${tab}unarchive${tab}Alpha"
}

test_spec_plan_reports_running_paused_autopilot_and_abandoned_tasks() {
  epic_setup
  plan_spec alpha <<'RM'
## Phase 1 — First

- [ ] `T-a` — Alpha — goal
- [ ] `T-b` — Bravo — goal
- [ ] `T-c` — Charlie — goal

## Waves

1. Alpha; Bravo; Charlie
RM
  git add -A
  git commit -q -m "spec"
  jig task new T-a >/dev/null
  jig task start T-a >/dev/null
  git checkout -q main
  jig task new T-b >/dev/null
  jig task start T-b >/dev/null
  git checkout -q main
  jig task pause T-b >/dev/null
  jig task autopilot T-b start >/dev/null
  jig task new T-c >/dev/null
  jig task abandon T-c >/dev/null

  local tab
  tab=$(printf '\t')
  run jig spec plan alpha --phase 1 --format tsv
  assert_eq 0 "$RC"
  assert_contains "$OUT" "item${tab}1${tab}T-a${tab}active${tab}no${tab}false${tab}-${tab}running${tab}Alpha"
  assert_contains "$OUT" "item${tab}1${tab}T-b${tab}active${tab}no${tab}true${tab}on${tab}running${tab}Bravo"
  assert_contains "$OUT" "item${tab}1${tab}T-c${tab}abandoned${tab}no${tab}false${tab}-${tab}abandoned${tab}Charlie"

  run jig spec plan alpha --phase 1
  assert_contains "$OUT" "active, paused, autopilot on"
}

# A wave entry names an item by its title — ignoring case, backticks and
# runs of spaces — or by its task id. What names nothing, several items, or an
# item another entry names too is reported, never guessed; a wave with such
# an entry is never merged, so it holds every wave after it.
test_spec_plan_reports_unmatched_ambiguous_and_repeated_entries() {
  fixture_jig_repo
  plan_spec alpha <<'RM'
## Phase 1 — First

- [x] Twin — one
- [x] Twin — two
- [x] `T-r` — Repeated — goal
- [ ] `T-z` — Zulu — wrapped
  onto a second line

## Phase 2 — Second

- [ ] `T-l` — Later — goal

## Waves

1. twin; Nothing like it; Repeated
2. `T-r`; T-z
3. Later
RM
  local tab
  tab=$(printf '\t')
  run jig spec plan alpha --phase 2 --format tsv
  assert_eq 0 "$RC"
  assert_eq "parallel${tab}2${tab}0
wave${tab}3${tab}waiting
item${tab}3${tab}T-l${tab}no-workspace${tab}no${tab}false${tab}-${tab}wait${tab}Later
blocker${tab}2${tab}T-z${tab}no-workspace${tab}Zulu
problem${tab}1${tab}ambiguous${tab}twin
problem${tab}1${tab}unmatched${tab}Nothing like it
problem${tab}1${tab}repeated${tab}Repeated
problem${tab}2${tab}repeated${tab}\`T-r\`" "$OUT"

  run jig spec plan alpha --phase 1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "not in any wave:"
  assert_contains "$OUT" 'problem: wave 1 entry "twin" names more than one roadmap item'
  assert_contains "$OUT" 'problem: wave 1 entry "Nothing like it" names no roadmap item'
  assert_contains "$OUT" 'problem: wave 2 entry "`T-r`" names an item another wave entry names too'
}

# Off the epic, the roadmap is the epic's — progress is made there
# (ADR-0040) — read from its ref without a fetch, and the output names it.
test_spec_plan_reads_an_open_epic_roadmap_from_its_branch() {
  epic_setup
  jig spec new idea-x >/dev/null
  git checkout -q main
  git add -A
  git commit -q -m "add spec idea-x"
  jig spec epic idea-x >/dev/null
  git add -A
  git commit -q -m "declare epic"
  jig spec epic idea-x >/dev/null
  git checkout -q epic/idea-x
  printf '%s\n' '## Phase 1 — On the epic' '' '- [ ] `T-e` — Epic item — goal' '' '## Waves' '' '1. Epic item' \
    >> .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "progress on the epic"
  git checkout -q main

  run jig spec plan idea-x --phase 1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "roadmap: epic/idea-x"
  assert_contains "$OUT" "Epic item"

  # On the epic, its own copy is read.
  git checkout -q epic/idea-x
  run jig spec plan idea-x --phase 1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "roadmap: .ai/specs/idea-x/roadmap.md"
}

test_spec_plan_epic_without_a_branch_here_fails() {
  fixture_jig_repo
  printf '%s\n' 'Destination: x.' '' 'Epic: epic/gone' '' '## Phase 1 — A' '' '## Waves' | plan_spec alpha
  run jig spec plan alpha --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: alpha is built on epic/gone, which this checkout has no branch of; fetch it first"
}

test_spec_plan_epic_with_a_name_git_rejects_fails_naming_it() {
  fixture_jig_repo
  printf '%s\n' 'Destination: x.' '' 'Epic: bad..branch' '' '## Phase 1 — A' '' '## Waves' | plan_spec alpha
  run jig spec plan alpha --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec plan: git rejects the epic branch name bad..branch in .ai/specs/alpha/roadmap.md"
}

test_spec_plan_is_read_only() {
  fixture_jig_repo
  plan_roadmap | plan_spec alpha
  jig task new T-a >/dev/null
  local before after
  before=$(cat .ai/specs/alpha/roadmap.md .ai/workspace/tasks/T-a/state)
  jig spec plan alpha --phase 1 >/dev/null
  jig spec plan alpha --phase 1 --format tsv >/dev/null
  after=$(cat .ai/specs/alpha/roadmap.md .ai/workspace/tasks/T-a/state)
  assert_eq "$before" "$after"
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

test_spec_item_handle_survives_what_happens_to_an_item_but_its_rewording() {
  fixture_repo
  mkdir -p .ai/specs/h
  printf '# H\n' > .ai/specs/h/spec.md
  local one two three four
  printf -- '- [ ] Некий пункт\n' > .ai/specs/h/roadmap.md
  one=$(spec_handle_of .ai/specs/h/roadmap.md 1)
  printf -- '## Phase 3 — Moved\n\n* [x]   Некий   пункт\n' > .ai/specs/h/roadmap.md
  two=$(spec_handle_of .ai/specs/h/roadmap.md 1)
  printf -- '- [ ] `some-task` — Некий пункт\n' > .ai/specs/h/roadmap.md
  three=$(spec_handle_of .ai/specs/h/roadmap.md 1)
  printf -- '- [ ] fog: Некий пункт\n' > .ai/specs/h/roadmap.md
  four=$(spec_handle_of .ai/specs/h/roadmap.md 1)
  assert_eq "$one" "$two"
  assert_eq "$one" "$three"
  assert_eq "$one" "$four"
  printf -- '- [ ] Некий пункт!\n' > .ai/specs/h/roadmap.md
  if [ "$one" = "$(spec_handle_of .ai/specs/h/roadmap.md 1)" ]; then
    fail "a reworded item kept its handle"
  fi
}

# spec_handle_of <roadmap> <n> — the handle of the n-th item, read from the list.
spec_handle_of() {
  jig spec list --json | awk '{ gsub(/\{"id":"i-/, "\n&"); print }' | sed -n "$(($2 + 1))p" | sed -E 's/^\{"id":"(i-[0-9a-f-]+)".*/\1/'
}

test_spec_item_handle_of_a_repeated_text_is_numbered() {
  fixture_repo
  mkdir -p .ai/specs/h
  printf '# H\n' > .ai/specs/h/spec.md
  printf -- '- [ ] Same\n- [ ] Other\n- [ ] Same\n' > .ai/specs/h/roadmap.md
  local one three
  one=$(spec_handle_of x 1)
  three=$(spec_handle_of x 3)
  assert_eq "$one-2" "$three"
}

test_spec_item_add_places_it_where_it_was_asked() {
  own_tree_repo commit
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  run jig spec item add idea-x --phase 1 --text "Bottom by default"
  assert_eq 0 "$RC"
  assert_contains "$OUT" "branch: spec/idea-x (into main)"
  assert_contains "$OUT" "commit: $(git rev-parse spec/idea-x)"
  assert_contains "$OUT" "pushed: no"
  assert_contains "$OUT" "pull request: none"
  assert_contains "$OUT" "merged: no"
  run jig spec item add idea-x --phase 1 --text "On top" --top
  assert_eq 0 "$RC"
  run jig spec item add idea-x --phase 1 --text "After alpha" --after "$alpha"
  assert_eq 0 "$RC"
  assert_eq '- [ ] On top
- [ ] Alpha item
  continued here
- [ ] After alpha
- [x] Beta item
- [ ] fog: gamma area — why
- [ ] Bottom by default' "$(_si_roadmap | grep -E '^(- \[|  continued)')"
  assert_contains "$(_si_roadmap)" 'Why this phase.

- [ ] On top'
}

test_spec_item_add_to_a_phase_with_no_items_keeps_the_section_readable() {
  own_tree_repo commit
  run jig spec item add idea-x --phase 2 --text "First of two" --json
  assert_eq 0 "$RC"
  assert_contains "$(_si_roadmap)" '## Phase 2 — Two

- [ ] First of two

## Waves'
  run jig spec item add idea-x --phase 2 --text "Second of two" --json
  assert_contains "$(_si_roadmap)" '- [ ] First of two
- [ ] Second of two

## Waves'
}

test_spec_item_add_answers_with_the_item_and_where_it_went() {
  own_tree_repo commit
  run jig spec item add idea-x --phase 2 --text 'Says "quoted"	and tabbed' --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"data":{"spec":"idea-x","item":{"id":"i-'
  assert_contains "$OUT" '"text":"Says \"quoted\" and tabbed","checked":false,"task":null,"fog":false,"phase":2},"write":{"target":"spec:idea-x","branch":"spec/idea-x","base":"main"'
}

test_spec_item_add_refuses_with_codes_and_writes_nothing() {
  own_tree_repo commit
  run jig spec item add idea-x --text x --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item add idea-x --phase x --text x --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item add idea-x --phase 1 --text "  " --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item add ../up --phase 1 --text x --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item add idea-x --phase 1 --text x --revision abc --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item add idea-x --phase 1 --text x --bogus --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item bogus idea-x --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item add idea-x --phase 9 --text x --json
  assert_contains "$OUT" '"code":"not-found"'
  assert_contains "$OUT" "no phase 9"
  run jig spec item add nope --phase 1 --text x --json
  assert_contains "$OUT" '"code":"not-found"'
  run jig spec item add idea-x --phase 1 --text "Beta item" --json
  assert_contains "$OUT" '"code":"already-exists"'
  run jig spec item add idea-x --phase 1 --text x --after i-000000000000 --json
  assert_contains "$OUT" '"code":"not-found"'
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
  own_tree_gone
}

# _ic_repo — own_tree_repo whose roadmap names tasks: t-1 closed (merged), t-2 active, t-3
# merged and purged by housekeeping, one item with no task, and one checked.
_ic_repo() {
  own_tree_repo "${1:-commit}"
  # shellcheck disable=SC2016 # backticked task ids, literal
  printf '%s\n' '# Roadmap: Idea X' '' '## Phase 1 — One' '' \
    '- [ ] `t-1` — Closed item' '  continued here' '- [ ] `t-2` — Active item' \
    '- [ ] `t-3` — Purged item' '- [ ] Plain item' '- [x] `t-4` — Checked item' > .ai/specs/idea-x/roadmap.md
  git add -A >/dev/null
  git commit -q -m "tasks"
  git push -q origin HEAD:main
  fixture_task t-1 task/t-1 consolidated
  fixture_task t-2 task/t-2 active
  mkdir -p .ai/runtime
  printf '2026-11-18T14:40:30Z task=t-3 status=consolidated remote=merged via=forge action=purge dest=x class=T3 created=2026-11-17 consolidated=true\n' \
    > .ai/runtime/housekeeping.log
}

test_spec_item_check_checks_one_item_by_its_handle() {
  _ic_repo
  local h
  h=$(_si_id '`t-2` — Active item')
  run jig spec item check idea-x "$h"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "spec item: check $h in idea-x"
  assert_contains "$OUT" "branch: spec/idea-x (into main)"
  assert_contains "$OUT" "commit: $(git rev-parse spec/idea-x)"
  assert_contains "$OUT" "merged: no"
  assert_eq '- [ ] `t-1` — Closed item
  continued here
- [x] `t-2` — Active item
- [ ] `t-3` — Purged item
- [ ] Plain item
- [x] `t-4` — Checked item' "$(_si_roadmap | grep -E '^(- \[|  continued)')"
  assert_eq 'Check a roadmap item of idea-x

`t-2` — Active item' "$(git log -1 --format=%B spec/idea-x)"
  # The handle survives the check: the item can be found by it again.
  run jig spec item check idea-x "$h" --json
  assert_contains "$OUT" '"code":"already-closed"'
  own_tree_gone
}

test_spec_item_check_merged_checks_only_the_items_whose_task_merged() {
  _ic_repo
  run jig spec item check idea-x --merged --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"data":{"spec":"idea-x","items":[{"id":"i-'
  assert_contains "$OUT" '"text":"`t-1` — Closed item continued here","checked":true,"task":"t-1","fog":false,"phase":1},{"id":"i-'
  assert_contains "$OUT" '"text":"`t-3` — Purged item","checked":true,"task":"t-3","fog":false,"phase":1}],"write":{"target":"spec:idea-x","branch":"spec/idea-x","base":"main"'
  assert_eq '- [x] `t-1` — Closed item
  continued here
- [ ] `t-2` — Active item
- [x] `t-3` — Purged item
- [ ] Plain item
- [x] `t-4` — Checked item' "$(_si_roadmap | grep -E '^(- \[|  continued)')"
  assert_eq 'Check roadmap items of idea-x' "$(git log -1 --format=%s spec/idea-x)"
  assert_contains "$(git log -1 --format=%B spec/idea-x)" '`t-1` — Closed item continued here
`t-3` — Purged item'
  # Nothing is left to check now.
  run jig spec item check idea-x --merged --json
  assert_contains "$OUT" '"code":"not-found"'
  assert_contains "$OUT" "no unchecked item of the roadmap of idea-x names a task known to have merged"
  own_tree_gone
}

test_spec_item_check_text_answer_names_every_item() {
  _ic_repo
  run jig spec item check idea-x --merged
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "spec item: check $(_si_id '`t-1` — Closed item continued here') in idea-x"
  assert_contains "$OUT" "spec item: check $(_si_id '`t-3` — Purged item') in idea-x"
  assert_contains "$OUT" "branch: spec/idea-x (into main)"
}

test_spec_item_check_refuses_with_codes_and_writes_nothing() {
  _ic_repo
  local h
  run jig spec item check idea-x --json
  assert_contains "$OUT" '"code":"usage"'
  h=$(_si_id '`t-2` — Active item')
  run jig spec item check idea-x "$h" --merged --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item check idea-x "$h" --phase 1 --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item check idea-x --merged --text x --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item check idea-x "$h" --revision abc --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item check idea-x i-000000000000 --json
  assert_contains "$OUT" '"code":"not-found"'
  run jig spec item check idea-x "$(_si_id '`t-4` — Checked item')" --json
  assert_contains "$OUT" '"code":"already-closed"'
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
  own_tree_gone
}

# The refusals of the usage kind say what to change, not only that something is wrong.
test_spec_item_check_usage_refusals_say_what_to_change() {
  _ic_repo
  local h
  h=$(_si_id '`t-2` — Active item')
  run jig spec item check idea-x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec item check: give an item or --merged"
  run jig spec item check idea-x "$h" --merged
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec item check: give one of an item and --merged"
  run jig spec item check idea-x "$h" --phase 1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec item check: unexpected argument: --phase"
  run jig spec item check idea-x "$h" --text x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec item check: unexpected argument: --text"
  own_tree_gone
}

# `--merged` belongs to `check` alone.
test_spec_item_merged_is_refused_outside_check() {
  _ic_repo
  local h
  h=$(_si_id '`t-2` — Active item')
  run jig spec item add idea-x --phase 1 --text x --merged
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec item add: unexpected argument: --merged"
  run jig spec item move idea-x "$h" --top --merged
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec item move: unexpected argument: --merged"
  run jig spec item file idea-x "$h" --task t-2 --merged
  assert_eq 1 "$RC"
  assert_contains "$OUT" "spec item file: unexpected argument: --merged"
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
  own_tree_gone
}

# After `--merged` wrote its checks, they wait on spec/<id>: a second run finds nothing
# to check and says where the checks are. Status stays quiet about the roadmap, for the
# command it would advise has nothing left to do.
test_spec_item_check_merged_names_the_write_that_already_holds_the_checks() {
  _ic_repo
  run jig status
  assert_contains "$OUT" "roadmap behind: idea-x — 2 merged but unchecked (jig spec item check idea-x --merged)"
  run jig spec item check idea-x --merged
  assert_eq 0 "$RC" "$OUT"
  run jig spec item check idea-x --merged
  assert_eq 1 "$RC"
  assert_contains "$OUT" "names a task known to have merged; spec/idea-x still waits to reach main: checks made there land with it"
  run jig status
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "roadmap behind"
  run jig spec list
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "merged but unchecked"
  own_tree_gone
}

test_spec_item_check_is_refused_at_agent_git_none() {
  _ic_repo
  own_tree_level none
  run jig spec item check idea-x --merged --json
  assert_contains "$OUT" '"code":"git-not-allowed"'
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
}

# The workspace of a merged task is gone (housekeeping purged it): `spec done` cannot read
# its task.md, and says which pull request-bound command checks the item instead. It never
# writes the working tree.
test_spec_done_without_a_workspace_names_the_item_check() {
  _ic_repo
  local h before
  h=$(_si_id '`t-3` — Purged item')
  before=$(cat .ai/specs/idea-x/roadmap.md)
  run jig spec "done" t-3
  assert_eq 1 "$RC"
  assert_contains "$OUT" "t-3 has no workspace here"
  assert_contains "$OUT" "jig spec item check idea-x $h"
  assert_eq "$before" "$(cat .ai/specs/idea-x/roadmap.md)"
  run jig spec "done" nobody
  assert_eq 1 "$RC"
  assert_contains "$OUT" "unknown task: nobody"
}

test_spec_item_add_finds_no_spec_that_is_only_in_a_working_tree() {
  own_tree_repo commit
  mkdir -p .ai/specs/loose
  printf '# Loose\n' > .ai/specs/loose/spec.md
  printf '## Phase 1 — One\n' > .ai/specs/loose/roadmap.md
  run jig spec item add loose --phase 1 --text x --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"not-found"'
  assert_contains "$OUT" "until it is committed"
}

test_spec_item_add_keeps_a_crlf_roadmap_crlf() {
  own_tree_repo commit
  printf '# R\r\n\r\n## Phase 1 — One\r\n\r\n- [ ] One\r\n' > .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m crlf
  git push -q origin main
  run jig spec item add idea-x --phase 1 --text "Two" --json
  assert_eq 0 "$RC"
  local lines crs
  lines=$(_si_roadmap | wc -l | tr -d ' ')
  crs=$(_si_roadmap | tr -cd '\r' | wc -c | tr -d ' ')
  assert_eq 6 "$lines"
  assert_eq "$lines" "$crs"
}

test_spec_item_move_within_a_phase_and_to_another_carrying_its_lines() {
  own_tree_repo commit
  local alpha beta
  alpha=$(_si_id 'Alpha item continued here')
  beta=$(_si_id 'Beta item')
  run jig spec item move idea-x "$beta" --top --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" "\"id\":\"$beta\""
  assert_contains "$OUT" '"checked":true'
  assert_contains "$OUT" '"phase":1'
  assert_contains "$(_si_roadmap)" 'Why this phase.

- [x] Beta item
- [ ] Alpha item'
  run jig spec item move idea-x "$alpha" --phase 2 --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" "\"id\":\"$alpha\""
  assert_contains "$OUT" '"phase":2'
  assert_contains "$(_si_roadmap)" '## Phase 2 — Two

- [ ] Alpha item
  continued here

## Waves'
  run jig spec item move idea-x "$alpha" --after "$beta" --json
  assert_eq 0 "$RC"
  assert_contains "$(_si_roadmap)" '- [x] Beta item
- [ ] Alpha item
  continued here
- [ ] fog: gamma'
}

test_spec_item_move_refuses_with_codes() {
  own_tree_repo commit
  local alpha beta
  alpha=$(_si_id 'Alpha item continued here')
  beta=$(_si_id 'Beta item')
  run jig spec item move idea-x "$alpha" --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item move idea-x "$alpha" --after "$beta" --phase 2 --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item move idea-x "$alpha" --after "$beta" --top --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item move idea-x "$alpha" --after "$alpha" --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item move idea-x i-000000000000 --top --json
  assert_contains "$OUT" '"code":"not-found"'
  run jig spec item move idea-x "$alpha" --phase 9 --json
  assert_contains "$OUT" '"code":"not-found"'
}

test_spec_item_a_reworded_item_is_refused_and_not_guessed() {
  own_tree_repo commit
  local beta
  beta=$(_si_id 'Beta item')
  sed 's/Beta item/Beta reworded/' .ai/specs/idea-x/roadmap.md > r.tmp
  mv r.tmp .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m reword
  git push -q origin main
  run jig spec item move idea-x "$beta" --top --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"not-found"'
}

test_spec_item_a_move_that_changes_nothing_commits_nothing() {
  own_tree_repo commit
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  run jig spec item move idea-x "$alpha" --top --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"committed":false'
  assert_contains "$OUT" '"commits":0'
  run jig writes --json
  assert_contains "$OUT" '"writes":[]'
}

test_spec_item_moving_the_only_item_of_a_section_within_it_commits_nothing() {
  own_tree_repo commit
  run jig spec item add idea-x --phase 2 --text "Only one" --json
  assert_eq 0 "$RC"
  local only before
  only=$(_si_id 'Only one')
  before=$(git rev-parse spec/idea-x)
  run jig spec item move idea-x "$only" --top --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"committed":false'
  run jig spec item move idea-x "$only" --bottom --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"committed":false'
  run jig spec item move idea-x "$only" --phase 2 --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"committed":false'
  assert_eq "$before" "$(git rev-parse spec/idea-x)"
  assert_contains "$(_si_roadmap)" '## Phase 2 — Two

- [ ] Only one

## Waves'
}

test_spec_item_edits_in_a_row_reach_what_the_last_one_added() {
  own_tree_repo commit
  run jig spec item add idea-x --phase 2 --text "Made a moment ago" --json
  assert_eq 0 "$RC"
  local made
  made=$(_si_id 'Made a moment ago')
  run jig spec item move idea-x "$made" --phase 1 --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"commits":2'
  assert_contains "$OUT" '"phase":1'
}

test_spec_item_file_names_the_task_and_links_it() {
  own_tree_repo commit
  fixture_task t-1 "" active
  printf '# t-1\n' > .ai/workspace/tasks/t-1/task.md
  sed '/^branch:/d' .ai/workspace/tasks/t-1/state > s.tmp
  mv s.tmp .ai/workspace/tasks/t-1/state
  local alpha gamma
  alpha=$(_si_id 'Alpha item continued here')
  gamma=$(_si_id 'fog: gamma area — why')
  run jig spec item file idea-x "$alpha" --task t-1 --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" "\"id\":\"$alpha\""
  assert_contains "$OUT" '"task":"t-1"'
  assert_contains "$(_si_roadmap)" '- [ ] `t-1` — Alpha item
  continued here'
  assert_file_contains .ai/workspace/tasks/t-1/task.md 'Spec: .ai/specs/idea-x/ — Phase 1'
  # What #362 would run next says it is done, and what the roadmap on main says
  # did not stop it.
  run jig spec link idea-x t-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "already linked"
  # A fog item stops being fog.
  fixture_task t-2 "" active
  printf '# t-2\n' > .ai/workspace/tasks/t-2/task.md
  sed '/^branch:/d' .ai/workspace/tasks/t-2/state > s.tmp
  mv s.tmp .ai/workspace/tasks/t-2/state
  run jig spec item file idea-x "$gamma" --task t-2 --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"fog":false'
  assert_contains "$(_si_roadmap)" '- [ ] `t-2` — gamma area — why'
}

test_spec_item_file_refuses_with_codes() {
  own_tree_repo commit
  local alpha beta
  alpha=$(_si_id 'Alpha item continued here')
  beta=$(_si_id 'Beta item')
  run jig spec item file idea-x "$alpha" --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --task ../x --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec item file idea-x "$alpha" --task nope --json
  assert_contains "$OUT" '"code":"not-found"'
  fixture_task started "task/started" active
  run jig spec item file idea-x "$alpha" --task started --json
  assert_contains "$OUT" '"code":"not-linkable"'
  assert_contains "$OUT" "is started on task/started"
  fixture_task done-t "" consolidated
  run jig spec item file idea-x "$alpha" --task done-t --json
  assert_contains "$OUT" '"code":"not-linkable"'
  fixture_task t-1 "" active
  printf '# t-1\n\nSpec: .ai/specs/other/ — Phase 1\n' > .ai/workspace/tasks/t-1/task.md
  run jig spec item file idea-x "$alpha" --task t-1 --json
  assert_contains "$OUT" '"code":"not-linkable"'
  assert_contains "$OUT" "is linked to spec other"
  fixture_task t-2 "" active
  printf '# t-2\n' > .ai/workspace/tasks/t-2/task.md
  run jig spec item file idea-x "$beta" --task t-2 --json
  assert_contains "$OUT" '"code":"not-linkable"'
  assert_contains "$OUT" "is checked"
  run jig spec item file idea-x "$alpha" --task t-2 --bogus --json
  assert_contains "$OUT" '"code":"usage"'
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
}

test_spec_item_file_a_link_that_fails_is_an_answer_and_the_commit_stands() {
  skip_unless_readonly_dirs
  own_tree_repo commit
  fixture_task t-1 "" active
  printf '# t-1\n' > .ai/workspace/tasks/t-1/task.md
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  chmod 555 .ai/workspace/tasks/t-1
  run jig spec item file idea-x "$alpha" --task t-1 --json
  chmod 755 .ai/workspace/tasks/t-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"committed":true'
  assert_contains "$OUT" "jig spec link idea-x t-1"
  assert_file .ai/runtime/writes/spec-idea-x
}

test_spec_item_file_refuses_an_item_that_names_a_task() {
  own_tree_repo commit
  fixture_task t-1 "" active
  printf '# t-1\n' > .ai/workspace/tasks/t-1/task.md
  fixture_task t-2 "" active
  printf '# t-2\n' > .ai/workspace/tasks/t-2/task.md
  local alpha
  alpha=$(_si_id 'Alpha item continued here')
  run jig spec item file idea-x "$alpha" --task t-1 --json
  assert_eq 0 "$RC"
  run jig spec item file idea-x "$alpha" --task t-2 --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"already-filed"'
  assert_contains "$OUT" "already names task t-1"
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

# _si_epic — idea-x declares an open epic, on main, with the epic cut.
_si_epic() {
  awk '{ print } NR == 1 { print ""; print "Epic: epic/idea-x" }' .ai/specs/idea-x/roadmap.md > r.tmp
  mv r.tmp .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m epic
  git push -q origin main
  git branch epic/idea-x
  git push -q origin epic/idea-x
  git fetch -q origin
}

test_spec_item_on_an_epic_reaches_it_through_a_pull_request_and_never_a_push() {
  own_tree_repo pr
  _si_epic
  own_tree_stub_gh
  git fetch -q origin
  local epic
  epic=$(git rev-parse epic/idea-x)
  run jig spec item add idea-x --phase 2 --text "On the epic" --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"branch":"spec/idea-x","base":"epic/idea-x"'
  assert_contains "$(cat stub-gh/create.argv)" "$(printf -- '--base\nepic/idea-x\n--head\nspec/idea-x')"
  assert_eq "$epic" "$(git rev-parse epic/idea-x)"
  assert_eq "$epic" "$(git --git-dir=origin.git rev-parse epic/idea-x)"
  assert_eq "$epic" "$(git merge-base spec/idea-x epic/idea-x)"
}

test_spec_item_check_on_an_epic_reaches_it_through_a_pull_request() {
  _ic_repo pr
  _si_epic
  own_tree_stub_gh
  git fetch -q origin
  local epic
  epic=$(git rev-parse epic/idea-x)
  run jig spec item check idea-x --merged --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"branch":"spec/idea-x","base":"epic/idea-x"'
  assert_contains "$(cat stub-gh/create.argv)" "$(printf -- '--base\nepic/idea-x\n--head\nspec/idea-x')"
  assert_eq "$epic" "$(git rev-parse epic/idea-x)"
  assert_eq "$epic" "$(git --git-dir=origin.git rev-parse epic/idea-x)"
  assert_eq "$epic" "$(git merge-base spec/idea-x epic/idea-x)"
  assert_contains "$(_si_roadmap)" '- [x] `t-1` — Closed item'
}

test_spec_item_on_an_epic_that_is_not_here_is_refused() {
  own_tree_repo push
  _si_epic
  git branch -q -D epic/idea-x
  git update-ref -d refs/remotes/origin/epic/idea-x
  git --git-dir=origin.git update-ref -d refs/heads/epic/idea-x
  run jig spec item add idea-x --phase 2 --text "Lost" --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"epic-missing"'
}

test_spec_item_on_a_spec_only_on_its_own_branch_stays_on_it() {
  own_tree_repo push
  git switch -q -c spec/fresh
  mkdir -p .ai/specs/fresh
  printf '# Fresh\n' > .ai/specs/fresh/spec.md
  printf '## Phase 1 — One\n' > .ai/specs/fresh/roadmap.md
  git add -A
  git commit -q -m fresh
  git switch -q main
  # Not pushed, so it is a person's and a write will not publish it.
  run jig spec item add fresh --phase 1 --text "Reached" --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"branch-has-other-commits"'
  git push -q origin spec/fresh
  run jig spec item add fresh --phase 1 --text "Reached" --json
  assert_eq 0 "$RC"
  assert_contains "$OUT" '"branch":"spec/fresh"'
  assert_contains "$OUT" '"commits":2'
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

# --- spec drop --json: the item of an abandoned task, closed in Jig's own tree ----------
#
# The text form edits this checkout; this one never moves a checkout, so none of
# its checkout refusals apply (adr-20261104-a-write-goes-in-jigs-own-tree).

# _sd_repo <level> — an installed project at that `agent.git` whose roadmap on main
# has an open item naming the task t-1, abandoned and linked to the spec.
# shellcheck disable=SC2016 # the roadmap's backticks are literal
_sd_repo() {
  own_tree_repo "$1"
  awk '{ print } /^- \[x\] Beta item/ { print "- [ ] `t-1` — the thing" }' .ai/specs/idea-x/roadmap.md > r.tmp
  mv r.tmp .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m "an item for t-1"
  git push -q origin main
  git fetch -q origin
  fixture_task t-1 "" abandoned "abandoned_at:2026-11-01" "abandoned_reason:superseded"
  sed '/^branch:/d' .ai/workspace/tasks/t-1/state > s.tmp
  mv s.tmp .ai/workspace/tasks/t-1/state
  printf 'Spec: .ai/specs/idea-x/ — Phase 1\n' >> .ai/workspace/tasks/t-1/task.md
}

# shellcheck disable=SC2016 # the roadmap's backticks are literal
test_spec_drop_json_closes_the_item_on_the_spec_branch_and_moves_no_checkout() {
  _sd_repo commit
  local before after head
  head=$(git rev-parse main)
  before=$(own_tree_snapshot)
  run jig spec drop t-1 --json
  assert_eq 0 "$RC" "$OUT"
  after=$(own_tree_snapshot)
  assert_eq "$before" "$after" "a checkout moved"
  assert_eq "$head" "$(git rev-parse main)" "main moved"
  assert_eq 1 "$(printf '%s\n' "$OUT" | wc -l | tr -d ' ')"
  assert_contains "$OUT" '"data":{"spec":"idea-x","task":"t-1","item":{"id":"i-'
  assert_contains "$OUT" '"text":"`t-1` — the thing — dropped (2026-11-01): superseded","checked":true,"task":"t-1","fog":false,"phase":1},"write":{"target":"spec:idea-x","branch":"spec/idea-x","base":"main"'
  assert_contains "$OUT" '"commits":1,"pushed":false,"pr":null,"merged":false,"committed":true,"level":"commit"'
  assert_eq 1 "$(git rev-list --count main..spec/idea-x)"
  assert_contains "$(_si_roadmap)" '- [x] `t-1` — the thing — dropped (2026-11-01): superseded'
  assert_contains "$(cat .ai/specs/idea-x/roadmap.md)" '- [ ] `t-1` — the thing'
  assert_eq "Close t-1 in the roadmap of idea-x" "$(git log -1 --format=%s spec/idea-x)"
  assert_eq "superseded" "$(git log -1 --format=%b spec/idea-x | sed '/^$/d')"
  assert_eq ".ai/specs/idea-x/roadmap.md" "$(git show --name-only --format= spec/idea-x)"
  own_tree_gone
}

test_spec_drop_json_names_where_the_task_moved() {
  _sd_repo commit
  printf 'moved_to: pkg/mon#t-9\n' >> .ai/workspace/tasks/t-1/state
  run jig spec drop t-1 --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$(_si_roadmap)" '— moved to pkg/mon#t-9 (2026-11-01): superseded'
  assert_eq "Moved to pkg/mon#t-9. superseded" "$(git log -1 --format=%b spec/idea-x | sed '/^$/d')"
}

test_spec_drop_json_raises_the_revision_and_checks_a_stale_one() {
  _sd_repo commit
  local before old
  before=$(own_tree_rev)
  old=$((before + 5))
  run jig spec drop t-1 --revision "$old" --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"stale-revision"'
  assert_eq "$before" "$(own_tree_rev)" "a refused drop moved the revision"
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
  own_tree_gone
  run jig spec drop t-1 --revision "$before" --json
  assert_eq 0 "$RC" "$OUT"
}

test_spec_drop_json_a_second_drop_is_already_closed() {
  _sd_repo commit
  run jig spec drop t-1 --json
  assert_eq 0 "$RC" "$OUT"
  run jig spec drop t-1 --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"already-closed"'
  assert_eq 1 "$(git rev-list --count main..spec/idea-x)"
  own_tree_gone
}

test_spec_drop_json_refuses_with_codes_and_writes_nothing() {
  _sd_repo commit
  run jig spec drop --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec drop t-1 extra --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec drop t-1 --revision --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec drop t-1 --revision 08 --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec drop "bad!id" --json
  assert_contains "$OUT" '"code":"usage"'
  run jig spec drop nope --json
  assert_contains "$OUT" '"code":"not-found"'
  assert_contains "$OUT" "unknown task: nope"
  # A live task is not abandoned.
  fixture_task t-2 "" active
  printf 'Spec: .ai/specs/idea-x/\n' >> .ai/workspace/tasks/t-2/task.md
  run jig spec drop t-2 --json
  assert_contains "$OUT" '"code":"wrong-status"'
  # An abandoned task linked to no spec.
  fixture_task t-3 "" abandoned
  run jig spec drop t-3 --json
  assert_contains "$OUT" '"code":"not-found"'
  assert_contains "$OUT" "t-3 is not linked to a spec"
  # Linked to two.
  fixture_task t-4 "" abandoned
  printf 'Spec: .ai/specs/idea-x/\nSpec: .ai/specs/other/\n' >> .ai/workspace/tasks/t-4/task.md
  run jig spec drop t-4 --json
  assert_contains "$OUT" '"code":"failed"'
  assert_contains "$OUT" "links to more than one spec"
  # Linked to a spec the base does not have.
  fixture_task t-5 "" abandoned
  printf 'Spec: .ai/specs/nope/\n' >> .ai/workspace/tasks/t-5/task.md
  run jig spec drop t-5 --json
  assert_contains "$OUT" '"code":"not-found"'
  # An item that names no such task.
  fixture_task t-6 "" abandoned
  printf 'Spec: .ai/specs/idea-x/\n' >> .ai/workspace/tasks/t-6/task.md
  run jig spec drop t-6 --json
  assert_contains "$OUT" '"code":"not-found"'
  assert_contains "$OUT" "no item in the roadmap of idea-x"
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
  own_tree_gone
}

test_spec_drop_json_takes_a_task_archived_from_abandoned_and_refuses_one_archived_from_active() {
  _sd_repo commit
  sed -e 's/^status: abandoned/status: archived/' .ai/workspace/tasks/t-1/state > s.tmp
  printf 'archived_from: active\n' >> s.tmp
  mv s.tmp .ai/workspace/tasks/t-1/state
  run jig spec drop t-1 --json
  assert_contains "$OUT" '"code":"wrong-status"'
  sed -e 's/^archived_from: active/archived_from: abandoned/' .ai/workspace/tasks/t-1/state > s.tmp
  mv s.tmp .ai/workspace/tasks/t-1/state
  run jig spec drop t-1 --json
  assert_eq 0 "$RC" "$OUT"
}

test_spec_drop_json_at_none_refuses_and_writes_nothing() {
  _sd_repo none
  run jig spec drop t-1 --json
  assert_eq 1 "$RC"
  assert_contains "$OUT" '"code":"git-not-allowed"'
  assert_eq 0 "$(git rev-list --count main..spec/idea-x 2>/dev/null || printf 0)"
  assert_contains "$(cat .ai/specs/idea-x/roadmap.md)" '- [ ] `t-1` — the thing'
  own_tree_gone
}

# It does not matter which branch this checkout is on, nor whether it is the task's
# own: the text form refuses there and this one does not look.
test_spec_drop_json_ignores_the_checkout_the_text_form_refuses_in() {
  _sd_repo commit
  sed 's/^base_commit:.*//' .ai/workspace/tasks/t-1/state > s.tmp
  printf 'branch: task/t-1\nbase_commit: %s\n' "$(git rev-parse HEAD)" >> s.tmp
  mv s.tmp .ai/workspace/tasks/t-1/state
  git switch -q -c task/t-1
  run jig spec drop t-1
  assert_eq 3 "$RC"
  assert_contains "$OUT" "is checked out here on its own branch"
  local before after
  before=$(own_tree_snapshot)
  run jig spec drop t-1 --json
  assert_eq 0 "$RC" "$OUT"
  after=$(own_tree_snapshot)
  assert_eq "$before" "$after"
  assert_eq task/t-1 "$(git symbolic-ref --short HEAD)"
}

test_spec_drop_with_a_revision_and_no_json_answers_in_text() {
  _sd_repo commit
  local rev
  rev=$(own_tree_rev)
  run jig spec drop t-1 --revision "$rev"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" 'spec drop: t-1 closed in .ai/specs/idea-x/roadmap.md'
  assert_contains "$OUT" 'branch: spec/idea-x (into main)'
  assert_contains "$(_si_roadmap)" '- [x] `t-1` — the thing — dropped (2026-11-01): superseded'
}

test_spec_drop_json_keeps_a_crlf_roadmap_crlf_and_closes_every_open_item() {
  _sd_repo commit
  printf '# R\r\n\r\n## Phase 1 — One\r\n\r\n- [ ] `t-1` — first\r\n- [ ] `t-1` — second\r\n  continued\r\n' > .ai/specs/idea-x/roadmap.md
  git add -A
  git commit -q -m crlf
  git push -q origin main
  run jig spec drop t-1 --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"text":"`t-1` — first — dropped (2026-11-01): superseded","checked":true'
  local lines crs
  lines=$(_si_roadmap | wc -l | tr -d ' ')
  crs=$(_si_roadmap | tr -cd '\r' | wc -c | tr -d ' ')
  assert_eq 7 "$lines"
  assert_eq "$lines" "$crs"
  assert_eq 0 "$(_si_roadmap | tr -d '\r' | grep -c '^- \[ \]')"
}

# On an open epic the edit goes to the epic, through a pull request.
test_spec_drop_json_on_an_epic_reaches_it_through_a_pull_request_and_never_a_push() {
  _sd_repo pr
  _si_epic
  own_tree_stub_gh
  git fetch -q origin
  local epic
  epic=$(git rev-parse epic/idea-x)
  run jig spec drop t-1 --json
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" '"branch":"spec/idea-x","base":"epic/idea-x"'
  assert_eq "$epic" "$(git rev-parse epic/idea-x)"
  assert_eq "$epic" "$(git --git-dir=origin.git rev-parse epic/idea-x)"
  assert_contains "$(cat stub-gh/create.argv)" "$(printf -- '--base\nepic/idea-x\n--head\nspec/idea-x')"
}
