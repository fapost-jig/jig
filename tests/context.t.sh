# Tests for `jig context` (ADR-0014; ADR-0004; ADR-0008).
# shellcheck shell=bash

ctx_setup() {
  fixture_jig_repo
}

# --- --files: paths glob matching -----------------------------------------------

test_context_files_glob_double_star_any_depth() {
  ctx_setup
  cat > .ai/knowledge/features/flow.md <<'EOF'
---
id: feature-flow
type: feature
status: active
paths:
  - "src/Flow/**"
---
EOF
  run jig context --files src/Flow/A.php
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/features/flow.md  (paths: src/Flow/**)"
}

test_context_files_glob_takes_question_mark_and_brackets_literally() {
  ctx_setup
  cat > .ai/knowledge/features/literal.md <<'EOF'
---
id: feature-literal
type: feature
status: active
paths:
  - "src/a?b[c].php"
---
EOF
  run jig context --files src/axbc.php
  assert_not_contains "$OUT" "literal.md"
  run jig context --files 'src/a?b[c].php'
  assert_contains "$OUT" "literal.md"
}

test_context_files_glob_ending_in_a_slash_covers_the_directory() {
  ctx_setup
  cat > .ai/knowledge/features/dir.md <<'EOF'
---
id: feature-dir
type: feature
status: active
paths:
  - src/Dir/
---
EOF
  run jig context --files src/Dir/A.php
  assert_contains "$OUT" "dir.md"
}

test_context_files_glob_single_segment_prefix() {
  ctx_setup
  cat > .ai/knowledge/features/trigger.md <<'EOF'
---
id: feature-trigger
type: feature
status: active
paths:
  - "app/Services/Trigger*"
---
EOF
  run jig context --files app/Services/TriggerService.php
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/features/trigger.md  (paths: app/Services/Trigger*)"

  # does not match a nested path: the glob has no ** and case's `*`
  # matching `/` does not change that the literal prefix must line up.
  run jig context --files app/Services/Other/TriggerService.php
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "trigger.md"
}

test_context_files_glob_any_depth_extension() {
  ctx_setup
  cat > .ai/knowledge/conventions/shellish.md <<'EOF'
---
id: convention-shellish
type: convention
status: active
paths:
  - "**/*.sh"
---
EOF
  run jig context --files scripts/lib/foo.sh
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/conventions/shellish.md  (paths: **/*.sh)"

  run jig context --files top.sh
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/conventions/shellish.md"
}

test_context_files_exact_match() {
  ctx_setup
  cat > .ai/knowledge/features/exact.md <<'EOF'
---
id: feature-exact
type: feature
status: active
paths:
  - "docs/EXAMPLE.md"
---
EOF
  run jig context --files docs/EXAMPLE.md
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/features/exact.md"

  run jig context --files docs/OTHER.md
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "exact.md"
}

test_context_files_csv_list() {
  ctx_setup
  cat > .ai/knowledge/features/a.md <<'EOF'
---
id: feature-a
type: feature
status: active
paths:
  - "a.php"
---
EOF
  cat > .ai/knowledge/features/b.md <<'EOF'
---
id: feature-b
type: feature
status: active
paths:
  - "b.php"
---
EOF
  run jig context --files a.php,b.php --format paths
  assert_eq 0 "$RC"
  assert_contains "$OUT" ".ai/knowledge/features/a.md"
  assert_contains "$OUT" ".ai/knowledge/features/b.md"
}

test_context_files_from_stdin() {
  ctx_setup
  cat > .ai/knowledge/features/a.md <<'EOF'
---
id: feature-a
type: feature
status: active
paths:
  - "a.php"
---
EOF
  run bash -c 'printf "a.php\n" | "$JIG_BIN" context --files -'
  assert_eq 0 "$RC"
  assert_contains "$OUT" "features/a.md"
}

test_context_matched_docs_sorted_by_path() {
  ctx_setup
  cat > .ai/knowledge/features/zzz.md <<'EOF'
---
id: feature-zzz
type: feature
status: active
paths:
  - "x.php"
---
EOF
  cat > .ai/knowledge/features/aaa.md <<'EOF'
---
id: feature-aaa
type: feature
status: active
paths:
  - "x.php"
---
EOF
  run jig context --files x.php --format paths
  assert_eq 0 "$RC"
  local first second
  first=$(printf '%s\n' "$OUT" | grep features | sed -n 1p)
  second=$(printf '%s\n' "$OUT" | grep features | sed -n 2p)
  assert_contains "$first" "aaa.md"
  assert_contains "$second" "zzz.md"
}

test_context_no_match_still_exits_0_with_only_global() {
  ctx_setup
  run jig context --files nonexistent/path.php
  assert_eq 0 "$RC"
  assert_contains "$OUT" "global:"
  assert_not_contains "$OUT" "matched:"
}

# --- domains ------------------------------------------------------------------------

test_context_domains_explicit() {
  ctx_setup
  cat > .ai/knowledge/adr/0007-x.md <<'EOF'
---
id: adr-0007-x
type: adr
status: accepted
date: 2026-01-01
domains: [triggers]
---
EOF
  run jig context --domains triggers
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/adr/0007-x.md  (domains: triggers)"
}

test_context_domains_from_task_state() {
  ctx_setup
  jig task new T-1 --domains triggers,flow >/dev/null
  cat > .ai/knowledge/adr/0007-x.md <<'EOF'
---
id: adr-0007-x
type: adr
status: accepted
date: 2026-01-01
domains: [triggers]
---
EOF
  run jig context --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/adr/0007-x.md  (domains: triggers)"
}

test_context_explicit_domains_override_task_domains() {
  ctx_setup
  jig task new T-1 --domains other >/dev/null
  cat > .ai/knowledge/adr/0007-x.md <<'EOF'
---
id: adr-0007-x
type: adr
status: accepted
date: 2026-01-01
domains: [triggers]
---
EOF
  run jig context --task T-1 --domains triggers
  assert_eq 0 "$RC"
  assert_contains "$OUT" "adr/0007-x.md"
}

test_context_no_domains_no_match_on_domains() {
  ctx_setup
  cat > .ai/knowledge/adr/0007-x.md <<'EOF'
---
id: adr-0007-x
type: adr
status: accepted
date: 2026-01-01
domains: [triggers]
---
EOF
  run jig context
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "0007-x.md"
}

# --- git-derived files ---------------------------------------------------------------

test_context_git_derived_union_of_committed_unstaged_untracked() {
  ctx_setup
  cat > .ai/knowledge/features/committed.md <<'EOF'
---
id: feature-committed
type: feature
status: active
paths:
  - "committed.php"
---
EOF
  cat > .ai/knowledge/features/modified.md <<'EOF'
---
id: feature-modified
type: feature
status: active
paths:
  - "README.md"
---
EOF
  cat > .ai/knowledge/features/untracked.md <<'EOF'
---
id: feature-untracked
type: feature
status: active
paths:
  - "new.php"
---
EOF
  git checkout -q -b feature
  printf '<?php\n' > committed.php
  git add committed.php
  git commit -q -m "add committed.php"
  printf 'unstaged change\n' >> README.md
  printf '<?php\n' > new.php

  run jig context --format paths
  assert_eq 0 "$RC"
  assert_contains "$OUT" ".ai/knowledge/features/committed.md"
  assert_contains "$OUT" ".ai/knowledge/features/modified.md"
  assert_contains "$OUT" ".ai/knowledge/features/untracked.md"
}

test_context_git_missing_base_branch_falls_back_to_working_tree_only() {
  ctx_setup
  cat > .ai/knowledge/features/committed.md <<'EOF'
---
id: feature-committed
type: feature
status: active
paths:
  - "committed.php"
---
EOF
  cat > .ai/knowledge/features/untracked.md <<'EOF'
---
id: feature-untracked
type: feature
status: active
paths:
  - "new.php"
---
EOF
  sed 's/^git\.base_branch:.*/git.base_branch: does-not-exist/' .ai/config.yaml > .ai/config.yaml.new
  mv .ai/config.yaml.new .ai/config.yaml

  git checkout -q -b feature
  printf '<?php\n' > committed.php
  git add committed.php
  git commit -q -m "add committed.php"
  printf '<?php\n' > new.php

  run jig context --format paths
  assert_eq 0 "$RC"
  # committed.php was only reachable through the merge-base diff, which is
  # skipped when the base branch does not exist.
  assert_not_contains "$OUT" "committed.md"
  assert_contains "$OUT" ".ai/knowledge/features/untracked.md"
}

test_context_git_derived_respects_the_tasks_own_base() {
  # A task cut from an epic branch, not from main (ADR-0039). Its own commit
  # must be seen; the epic's earlier commit, which never touched main, must
  # not — until the task base is dropped, when the old main-relative answer
  # returns.
  ctx_setup
  cat > .ai/knowledge/features/epiconly.md <<'EOF'
---
id: feature-epiconly
type: feature
status: active
paths:
  - "epic.php"
---
EOF
  cat > .ai/knowledge/features/ownonly.md <<'EOF'
---
id: feature-ownonly
type: feature
status: active
paths:
  - "own.php"
---
EOF
  git checkout -q -b epic/x
  printf '<?php\n' > epic.php
  git add epic.php
  git commit -q -m "epic work"

  git checkout -q -b task/kt epic/x
  printf '<?php\n' > own.php
  git add own.php
  git commit -q -m "own work"

  jig task new T-1 >/dev/null
  printf 'base_branch: epic/x\n' >> .ai/workspace/tasks/T-1/state

  run jig context --task T-1 --format paths
  assert_eq 0 "$RC"
  assert_contains "$OUT" "ownonly.md"
  assert_not_contains "$OUT" "epiconly.md"

  # No task named: jig_task_base answers with the configured base (main), and
  # the epic's own commit — never on main — is touched again.
  run jig context --format paths
  assert_eq 0 "$RC"
  assert_contains "$OUT" "ownonly.md"
  assert_contains "$OUT" "epiconly.md"
}

# --- status filtering ------------------------------------------------------------------

test_context_skips_superseded_deprecated_rejected_unless_all() {
  ctx_setup
  cat > .ai/knowledge/features/old.md <<'EOF'
---
id: feature-old
type: feature
status: superseded
paths:
  - "x.php"
---
EOF
  cat > .ai/knowledge/adr/0001-old.md <<'EOF'
---
id: adr-0001-old
type: adr
status: rejected
date: 2026-01-01
paths:
  - "x.php"
---
EOF
  run jig context --files x.php
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "old.md"

  run jig context --files x.php --all
  assert_eq 0 "$RC"
  assert_contains "$OUT" "features/old.md"
  assert_contains "$OUT" "adr/0001-old.md"
}

test_context_active_status_always_shown() {
  ctx_setup
  cat > .ai/knowledge/features/active.md <<'EOF'
---
id: feature-active
type: feature
status: active
paths:
  - "x.php"
---
EOF
  run jig context --files x.php
  assert_eq 0 "$RC"
  assert_contains "$OUT" "features/active.md"
}

# --- status filtering: allowlist (status: proposed / unknown values) -------------------

test_context_status_proposed_not_matched_unless_all() {
  ctx_setup
  cat > .ai/knowledge/features/prop.md <<'EOF'
---
id: feature-prop
type: feature
status: proposed
paths:
  - "x.php"
---
EOF
  run jig context --files x.php
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "prop.md"

  run jig context --files x.php --all
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/features/prop.md"
}

test_context_resolve_status_proposed_not_required_or_catalog_unless_all() {
  ctx_setup
  cat > .ai/knowledge/features/prop.md <<'EOF'
---
id: feature-prop
type: feature
status: proposed
load: always
domains: [payments]
---
EOF
  run jig context resolve --domains payments --catalog
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "required:  .ai/knowledge/features/prop.md"
  assert_not_contains "$OUT" "catalog:   .ai/knowledge/features/prop.md"

  run jig context resolve --domains payments --catalog --all
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/prop.md  (load: always)"
}

test_context_status_unknown_value_not_resolved_unless_all() {
  ctx_setup
  # Behaviour change: the old denylist (superseded|deprecated|rejected) let any
  # other value through as if active. The allowlist rejects it too.
  cat > .ai/knowledge/features/weird.md <<'EOF'
---
id: feature-weird
type: feature
status: banana
paths:
  - "x.php"
---
EOF
  run jig context --files x.php
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "weird.md"

  run jig context --files x.php --all
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   .ai/knowledge/features/weird.md"

  run jig context resolve --files x.php
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "weird.md"
}

# --- --format paths ---------------------------------------------------------------------

test_context_format_paths_prints_only_paths_no_prefixes() {
  ctx_setup
  cat > .ai/knowledge/features/x.md <<'EOF'
---
id: feature-x
type: feature
status: active
paths:
  - "x.php"
---
EOF
  run jig context --files x.php --format paths
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "global:"
  assert_not_contains "$OUT" "matched:"
  assert_not_contains "$OUT" "("
  assert_contains "$OUT" ".ai/knowledge/GLOSSARY.md"
  assert_contains "$OUT" ".ai/knowledge/features/x.md"
}

# --- global files -----------------------------------------------------------------------

test_context_global_files_present() {
  ctx_setup
  run jig context
  assert_eq 0 "$RC"
  assert_contains "$OUT" "global:    .ai/knowledge/GLOSSARY.md"
  assert_contains "$OUT" "global:    .ai/knowledge/ARCHITECTURE.md"
  assert_contains "$OUT" "global:    .ai/knowledge/RULES.md"
}

test_context_global_files_absent_are_omitted() {
  ctx_setup
  rm .ai/knowledge/ARCHITECTURE.md
  run jig context
  assert_eq 0 "$RC"
  assert_contains "$OUT" "global:    .ai/knowledge/GLOSSARY.md"
  assert_not_contains "$OUT" "ARCHITECTURE.md"
}

# --- workspace listing -------------------------------------------------------------------

test_context_workspace_lists_task_md_only_by_default() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/task.md"
}

test_context_workspace_lists_existing_artifacts_in_order() {
  ctx_setup
  jig task new T-1 >/dev/null
  printf '# discovery\n' > .ai/workspace/tasks/T-1/discovery.md
  printf '# plan\n' > .ai/workspace/tasks/T-1/plan.md
  printf '# verification\n' > .ai/workspace/tasks/T-1/verification.md

  run jig context --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/task.md"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/discovery.md"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/plan.md"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/verification.md"
  assert_not_contains "$OUT" "spec.md"
  assert_not_contains "$OUT" "design.md"
  assert_not_contains "$OUT" "review.md"

  # task.md before discovery.md before plan.md before verification.md
  local l_task l_disc l_plan l_verif
  l_task=$(printf '%s\n' "$OUT" | grep -n "task.md" | cut -d: -f1)
  l_disc=$(printf '%s\n' "$OUT" | grep -n "discovery.md" | cut -d: -f1)
  l_plan=$(printf '%s\n' "$OUT" | grep -n "plan.md" | cut -d: -f1)
  l_verif=$(printf '%s\n' "$OUT" | grep -n "verification.md" | cut -d: -f1)
  [ "$l_task" -lt "$l_disc" ] || fail "task.md not before discovery.md"
  [ "$l_disc" -lt "$l_plan" ] || fail "discovery.md not before plan.md"
  [ "$l_plan" -lt "$l_verif" ] || fail "plan.md not before verification.md"
}

test_context_no_workspace_line_without_a_task() {
  ctx_setup
  run jig context
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "workspace:"
}

# --- task resolution ---------------------------------------------------------------------

test_context_resolves_task_via_current_branch() {
  ctx_setup
  jig task new T-1 >/dev/null
  jig task start T-1 >/dev/null
  run jig context
  assert_eq 0 "$RC"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/task.md"
}

test_context_no_current_task_is_silent_not_fatal() {
  ctx_setup
  jig task new T-1 >/dev/null
  git checkout -q -b other
  run jig context
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "workspace:"
}

test_context_task_explicit_overrides_current_branch_resolution() {
  ctx_setup
  jig task new T-1 >/dev/null
  git checkout -q -b other
  jig task new T-2 >/dev/null

  run jig context --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/task.md"
  assert_not_contains "$OUT" "T-2/task.md"
}

test_context_ambiguous_omits_workspace_warns_stderr_exits_0() {
  ctx_setup
  # Ambiguity needs two *started* tasks sharing one branch, which only a
  # project with branch-per-task off can produce.
  sed 's|^git.branch_per_task:.*|git.branch_per_task: false|' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  jig task new T-1 >/dev/null; jig task start T-1 >/dev/null
  jig task new T-2 >/dev/null; jig task start T-2 >/dev/null

  run jig context
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "workspace:"
  assert_contains "$OUT" "T-1"
  assert_contains "$OUT" "T-2"
}

test_context_ambiguous_but_task_explicit_still_works() {
  ctx_setup
  jig task new T-1 >/dev/null
  jig task new T-2 >/dev/null

  run jig context --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/task.md"
  assert_not_contains "$OUT" "T-2/task.md"
}

test_context_paused_task_excluded_leaves_one_candidate() {
  ctx_setup
  # T-1 sorts before T-2, so an implementation that forgot to exclude paused
  # tasks would still resolve deterministically here (tie-break by id) and
  # mask the bug. Pausing T-1 — the one that would otherwise win the
  # tie-break — makes the assertion actually exercise the exclusion.
  # Both started on one branch, which needs branch-per-task off.
  sed 's|^git.branch_per_task:.*|git.branch_per_task: false|' .ai/config.yaml > c.tmp
  mv c.tmp .ai/config.yaml
  jig task new T-1 >/dev/null; jig task start T-1 >/dev/null
  jig task new T-2 >/dev/null; jig task start T-2 >/dev/null
  printf 'paused: true\n' >> .ai/workspace/tasks/T-1/state

  run jig context
  assert_eq 0 "$RC"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-2/task.md"
  assert_not_contains "$OUT" "T-1/task.md"
}

test_context_task_explicit_unknown_dies() {
  ctx_setup
  run jig context --task NOPE
  assert_eq 1 "$RC"
  assert_contains "$OUT" "unknown task"
}

# --- CLI plumbing -----------------------------------------------------------------------

test_context_unknown_flag_dies() {
  ctx_setup
  run jig context --bogus
  assert_eq 1 "$RC"
}

test_context_invalid_format_dies() {
  ctx_setup
  run jig context --format bogus
  assert_eq 1 "$RC"
}

test_context_missing_value_for_files_dies() {
  ctx_setup
  run jig context --files
  assert_eq 1 "$RC"
}

test_context_without_init_dies() {
  fixture_repo
  run jig context
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not initialised"
}

test_context_includes_staged_files_without_base_branch() {
  fixture_repo
  run jig init --from "$JIG_HOME"
  git branch -m main trunk   # base branch "main" no longer exists
  mkdir -p .ai/knowledge/features src/Flow
  cat > .ai/knowledge/features/flow.md <<'MD'
---
id: feature-flow
type: feature
status: active
paths: ["src/Flow/**"]
---
# Flow
MD
  printf 'x\n' > src/Flow/A.php
  git add src/Flow/A.php
  run jig context --format paths
  assert_eq 0 "$RC"
  assert_contains "$OUT" ".ai/knowledge/features/flow.md"
}

# --- resolve: load policy --------------------------------------------------------------

test_context_resolve_load_always_required_with_no_selectors() {
  ctx_setup
  cat > .ai/knowledge/features/always.md <<'EOF'
---
id: feature-always
type: feature
status: active
load: always
---
EOF
  run jig context resolve
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/always.md  (load: always)"
}

test_context_resolve_load_domain_matches_domains_selector() {
  ctx_setup
  mkdir -p .ai/knowledge/domains/payments
  cat > .ai/knowledge/domains/payments/RULES.md <<'EOF'
---
id: rule-payments
type: rule
status: active
domains: [payments]
load: domain
---
EOF
  run jig context resolve --domains payments
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/domains/payments/RULES.md  (domains: payments)"

  run jig context resolve
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "domains/payments/RULES.md"
}

test_context_resolve_load_domain_reaches_the_files_it_names_without_a_domain() {
  ctx_setup
  mkdir -p .ai/knowledge/domains/knowledge
  cat > .ai/knowledge/domains/knowledge/RULES.md <<'EOF'
---
id: rule-knowledge
type: rule
status: active
domains: [knowledge]
paths:
  - "scripts/lib/knowledge.sh"
load: domain
---
EOF
  run jig context resolve --files scripts/lib/knowledge.sh
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/domains/knowledge/RULES.md  (paths: scripts/lib/knowledge.sh)"

  # Neither the domain nor a named file: not required.
  run jig context resolve --files scripts/lib/other.sh
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "required:  .ai/knowledge/domains/knowledge/RULES.md"
}

test_context_resolve_load_domain_without_paths_still_needs_the_domain() {
  ctx_setup
  mkdir -p .ai/knowledge/domains/payments
  cat > .ai/knowledge/domains/payments/RULES.md <<'EOF'
---
id: rule-payments
type: rule
status: active
domains: [payments]
load: domain
---
EOF
  run jig context resolve --files src/Payments/Charge.php
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "required:  .ai/knowledge/domains/payments/RULES.md"
}

test_context_cache_fingerprint_names_the_selection_rule() {
  ctx_setup
  jig task new rule-fp >/dev/null
  run jig context resolve --task rule-fp --files src/a.php
  assert_eq 0 "$RC"
  local cache
  cache=$(ls .ai/workspace/tasks/rule-fp/context-cache)
  assert_contains "$(head -1 "$cache")" "rule="
}

test_context_resolve_matched_by_paths_glob() {
  ctx_setup
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
paths:
  - "src/Checkout/**"
---
EOF
  run jig context resolve --files src/Checkout/Order.php
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/checkout.md  (paths: src/Checkout/**)"
}

test_context_resolve_active_and_accepted_still_resolve() {
  ctx_setup
  cat > .ai/knowledge/features/active.md <<'EOF'
---
id: feature-active
type: feature
status: active
load: always
---
EOF
  cat > .ai/knowledge/adr/0001-accepted.md <<'EOF'
---
id: adr-0001-accepted
type: adr
status: accepted
date: 2026-01-01
load: always
---
EOF
  run jig context resolve
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/active.md  (load: always)"
  assert_contains "$OUT" "required:  .ai/knowledge/adr/0001-accepted.md  (load: always)"
}

test_context_resolve_matched_by_topics() {
  ctx_setup
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
topics: [refunds]
---
EOF
  run jig context resolve --topics refunds
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/checkout.md  (topics: refunds)"
}

# --- resolve: catalog (domain-only match is not required) -----------------------------

test_context_resolve_domain_only_match_goes_to_catalog_not_required() {
  ctx_setup
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
domains: [payments]
summary: "How checkout builds an order."
---
EOF
  run jig context resolve --domains payments
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "required:  .ai/knowledge/features/checkout.md"

  run jig context resolve --domains payments --catalog
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   .ai/knowledge/features/checkout.md  [feature-checkout] How checkout builds an order."
}

test_context_resolve_catalog_no_summary_shows_placeholder() {
  ctx_setup
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
domains: [payments]
---
EOF
  run jig context resolve --domains payments --catalog
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   .ai/knowledge/features/checkout.md  [feature-checkout] (no summary)"
}

test_context_resolve_without_catalog_flag_prints_no_catalog_line() {
  ctx_setup
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
domains: [payments]
---
EOF
  run jig context resolve --domains payments
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "catalog:"
}

# --- resolve: globals, required and workspace labels together -------------------------

test_context_resolve_prints_global_required_and_workspace_labels() {
  ctx_setup
  jig task new T-1 >/dev/null
  mkdir -p .ai/knowledge/domains/payments
  cat > .ai/knowledge/domains/payments/RULES.md <<'EOF'
---
id: rule-payments
type: rule
status: active
domains: [payments]
load: always
---
EOF
  run jig context resolve --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "global:    .ai/knowledge/GLOSSARY.md"
  assert_contains "$OUT" "required:  .ai/knowledge/domains/payments/RULES.md  (load: always)"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/task.md"
}

# --- resolve: transitive requires -------------------------------------------------------

test_context_resolve_transitive_requires_two_step_chain() {
  ctx_setup
  cat > .ai/knowledge/features/a.md <<'EOF'
---
id: feature-a
type: feature
status: active
load: always
requires: [feature-b]
---
EOF
  cat > .ai/knowledge/features/b.md <<'EOF'
---
id: feature-b
type: feature
status: active
requires: [feature-c]
---
EOF
  cat > .ai/knowledge/features/c.md <<'EOF'
---
id: feature-c
type: feature
status: active
---
EOF
  run jig context resolve
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/a.md  (load: always)"
  assert_contains "$OUT" "required:  .ai/knowledge/features/b.md  (requires: feature-a)"
  assert_contains "$OUT" "required:  .ai/knowledge/features/c.md  (requires: feature-b)"
}

test_context_resolve_requires_unknown_document_is_fatal() {
  ctx_setup
  cat > .ai/knowledge/features/a.md <<'EOF'
---
id: feature-a
type: feature
status: active
load: always
requires: [feature-ghost]
---
EOF
  run jig context resolve
  assert_eq 1 "$RC"
  assert_contains "$OUT" "requires unknown or inactive document:"
  assert_contains "$OUT" "run: jig knowledge check"
}

test_context_resolve_requires_inactive_document_is_fatal() {
  ctx_setup
  cat > .ai/knowledge/features/old.md <<'EOF'
---
id: feature-old
type: feature
status: deprecated
---
EOF
  cat > .ai/knowledge/features/a.md <<'EOF'
---
id: feature-a
type: feature
status: active
load: always
requires: [feature-old]
---
EOF
  run jig context resolve
  assert_eq 1 "$RC"
  assert_contains "$OUT" "requires unknown or inactive document: feature-old"
  assert_contains "$OUT" "run: jig knowledge check"
}

test_context_resolve_requires_proposed_document_is_fatal() {
  ctx_setup
  cat > .ai/knowledge/features/old.md <<'EOF'
---
id: feature-old
type: feature
status: proposed
---
EOF
  cat > .ai/knowledge/features/a.md <<'EOF'
---
id: feature-a
type: feature
status: active
load: always
requires: [feature-old]
---
EOF
  run jig context resolve
  assert_eq 1 "$RC"
  assert_contains "$OUT" "requires unknown or inactive document: feature-old"
  assert_contains "$OUT" "run: jig knowledge check"
}

# --- resolve: --ids ----------------------------------------------------------------------

test_context_resolve_ids_promotes_catalog_document_to_required() {
  ctx_setup
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
domains: [payments]
---
EOF
  run jig context resolve --ids feature-checkout
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/checkout.md  (id: feature-checkout)"
}

test_context_resolve_unknown_id_dies() {
  ctx_setup
  run jig context resolve --ids no-such-id
  assert_eq 1 "$RC"
  assert_contains "$OUT" "jig: error: context: no active document with id: no-such-id"
}

# --- resolve: linked-source stubs resolve to their source (ADR-0036 amended
# by linked-sources-reach-agents) ---

# A stub under .ai/knowledge/sources/ links an existing document with
# `source:`. Once it is resolvable (`active`/`accepted`), `jig context` hands
# an agent the source path in the stub's place, with "linked by <id>" naming
# which stub selected it — required, catalog, the stateless `matched:` form
# and `--format paths` all go through the same `jig_knowledge_read_path`
# (common.sh). A stub still `proposed` stays invisible, exactly like any
# other proposed document (ADR-0016): `_ctx_active_docs` filters a stub on
# status the same way it filters anything else, independent of what
# `knowledge check` would say about a hand-edited file on disk.
ctx_source_stub_setup() {
  ctx_setup
  mkdir -p docs
  printf '# style\n' > docs/style.md
  git add docs/style.md
  git commit -q -m "add docs/style.md"
  jig knowledge new convention style --source docs/style.md --proposed --domains stubdomain >/dev/null
}

# ctx_source_stub_accept — ctx_source_stub_setup, then accepted the way a
# human would through `jig-accept`: status active, source_hash recorded.
ctx_source_stub_accept() {
  ctx_source_stub_setup
  jig knowledge accept convention-style >/dev/null
}

test_context_resolve_never_lists_a_proposed_source_stub() {
  ctx_source_stub_setup
  run jig context resolve --no-task --catalog --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" ".ai/knowledge/sources/style.md"
  assert_not_contains "$OUT" "docs/style.md"
}

test_context_resolve_resolves_a_hand_edited_active_source_stub_to_its_source() {
  ctx_source_stub_setup
  sed 's/^status: proposed/status: active/' .ai/knowledge/sources/style.md \
    > .ai/knowledge/sources/style.md.new
  mv .ai/knowledge/sources/style.md.new .ai/knowledge/sources/style.md

  run jig context resolve --no-task --catalog --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   docs/style.md  [convention-style] (no summary)"
  assert_not_contains "$OUT" "sources/style.md"
}

test_context_resolve_ids_refuses_a_still_proposed_source_stub() {
  ctx_source_stub_setup
  run jig context resolve --no-task --ids convention-style --files - < /dev/null
  assert_eq 1 "$RC"
  assert_contains "$OUT" "jig: error: context: no active document with id: convention-style"
}

test_context_resolve_ids_selects_an_accepted_source_stub_to_its_source() {
  ctx_source_stub_accept
  run jig context resolve --no-task --ids convention-style --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  docs/style.md  (id: convention-style; linked by convention-style)"
}

test_context_resolve_required_via_paths_shows_source_with_linked_by() {
  ctx_source_stub_accept
  jig knowledge paths add convention-style "docs/**" >/dev/null

  run jig context resolve --no-task --files docs/other.md
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  docs/style.md  (paths: docs/**; linked by convention-style)"
}

test_context_resolve_requires_closure_pulls_in_a_stub_by_its_source() {
  ctx_source_stub_accept
  cat > .ai/knowledge/features/needer.md <<'EOF'
---
id: feature-needer
type: feature
status: active
load: always
requires: [convention-style]
---
Body.
EOF

  run jig context resolve --no-task --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  docs/style.md  (requires: feature-needer; linked by convention-style)"
}

# An ADR stub is created with no `paths` (spec decision, template default);
# `load` defaults to `matched`, so ADR-0014's own rules keep it out of
# `required` on a bare domain match — it surfaces in the catalog only, no new
# code needed for this case.
test_context_resolve_adr_stub_without_paths_is_catalog_only() {
  ctx_setup
  mkdir -p docs/adr
  printf '# adr\n' > docs/adr/0099-thing.md
  git add docs/adr/0099-thing.md
  git commit -q -m "add adr source"
  jig knowledge new adr thing --source docs/adr/0099-thing.md --proposed --domains stubdomain >/dev/null
  jig knowledge accept adr-thing >/dev/null

  run jig context resolve --no-task --catalog --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   docs/adr/0099-thing.md  [adr-thing]"
  assert_not_contains "$OUT" "required:"
}

# --all bypasses the resolvable-status filter (_ctx_active_docs); the source
# is still resolved for every document it lets through, proposed included.
test_context_resolve_all_resolves_a_still_proposed_source_stub_in_the_catalog() {
  ctx_source_stub_setup
  run jig context resolve --no-task --catalog --all --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   docs/style.md  [convention-style]"
  assert_not_contains "$OUT" "sources/style.md"
}

test_context_resolve_all_lets_ids_select_a_still_proposed_source_stub_to_its_source() {
  ctx_source_stub_setup
  run jig context resolve --no-task --ids convention-style --all --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  docs/style.md  (id: convention-style; linked by convention-style)"
}

# The stateless form (no subcommand) shares the same resolution, via
# jig_knowledge_read_path in common.sh (_ctx_matched_docs).
test_context_stateless_resolves_an_active_source_stub_to_its_source_in_matched() {
  ctx_source_stub_setup
  run jig context --no-task --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "docs/style.md"

  sed 's/^status: proposed/status: active/' .ai/knowledge/sources/style.md \
    > .ai/knowledge/sources/style.md.new
  mv .ai/knowledge/sources/style.md.new .ai/knowledge/sources/style.md

  run jig context --no-task --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   docs/style.md  (domains: stubdomain; linked by convention-style)"
  assert_not_contains "$OUT" "sources/style.md"
}

test_context_stateless_format_paths_shows_the_source_path() {
  ctx_source_stub_accept
  run jig context --no-task --domains stubdomain --files - --format paths < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "docs/style.md"
  assert_not_contains "$OUT" "sources/style.md"
}

# --- resolve: a linked-source stub whose source is missing (ADR-0014 amended) ---
# The `[ -f ]` check alone stops only the task that selects the stub; other
# tasks, and a catalog listing nobody selected, are unaffected (design.md §2).

test_context_resolve_catalog_shows_missing_source() {
  ctx_source_stub_accept
  rm docs/style.md

  run jig context resolve --no-task --catalog --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   .ai/knowledge/sources/style.md  [convention-style] missing source: docs/style.md"
}

test_context_resolve_does_not_die_when_an_unselected_stub_source_is_missing() {
  ctx_source_stub_accept
  rm docs/style.md

  run jig context resolve --no-task --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "docs/style.md"
}

test_context_resolve_ids_dies_when_the_selected_stub_source_is_missing() {
  ctx_source_stub_accept
  rm docs/style.md

  run jig context resolve --no-task --ids convention-style --files - < /dev/null
  assert_eq 1 "$RC"
  assert_contains "$OUT" \
    "jig: error: context: .ai/knowledge/sources/style.md is selected but its source docs/style.md is missing; fix the link or reject the stub"
}

test_context_resolve_required_via_paths_dies_when_the_selected_stub_source_is_missing() {
  ctx_source_stub_accept
  jig knowledge paths add convention-style "docs/**" >/dev/null
  rm docs/style.md

  run jig context resolve --no-task --files docs/other.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" \
    "jig: error: context: .ai/knowledge/sources/style.md is selected but its source docs/style.md is missing; fix the link or reject the stub"
}

test_context_stateless_dies_when_a_matched_stub_source_is_missing() {
  ctx_source_stub_accept
  rm docs/style.md

  run jig context --no-task --domains stubdomain --files - < /dev/null
  assert_eq 1 "$RC"
  assert_contains "$OUT" \
    "jig: error: context: .ai/knowledge/sources/style.md is selected but its source docs/style.md is missing; fix the link or reject the stub"
}

# --- required-rows cache: resolve / guard / pending agree without recomputing ----------
#
# resolve, guard and pending each call _ctx_required_rows; the cache lets a
# call reuse what an earlier one in the same task workspace already computed
# instead of walking every document again. These tests are about the cache
# itself, not the ledger above: a stale cache would show the *wrong set of
# required documents*, not merely an unacknowledged one.

test_context_guard_reuses_resolves_required_set_unchanged() {
  ctx_setup
  jig task new T-1 >/dev/null
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
load: always
---
EOF
  run jig context resolve --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/checkout.md  (load: always)"

  # A cache file now exists for this task and the same selectors; guard must
  # report the same four documents resolve just did, not a different set.
  assert_file .ai/workspace/tasks/T-1/context-cache

  run jig context guard --task T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context guard: 4 of 4 document(s) not acknowledged:"
  assert_contains "$OUT" "  .ai/knowledge/features/checkout.md"
}

test_context_cache_is_invalidated_when_a_documents_selection_changes() {
  ctx_setup
  jig task new T-1 >/dev/null
  cat > .ai/knowledge/features/extra.md <<'EOF'
---
id: feature-extra
type: feature
status: active
paths:
  - "does/not/exist/**"
---
EOF
  run jig context resolve --task T-1
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "extra.md"

  # The cache written by the call above must not survive this edit: the
  # document now matches by `load: always`, and the very next resolve has to
  # show it, not repeat what the first call cached.
  cat > .ai/knowledge/features/extra.md <<'EOF'
---
id: feature-extra
type: feature
status: active
load: always
---
EOF
  run jig context resolve --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/extra.md  (load: always)"
}

test_context_cache_is_invalidated_when_a_document_is_added() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context resolve --task T-1
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "added.md"

  cat > .ai/knowledge/features/added.md <<'EOF'
---
id: feature-added
type: feature
status: active
load: always
---
EOF
  run jig context resolve --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "required:  .ai/knowledge/features/added.md  (load: always)"
}

# --- context ledger: guard / pending / acknowledge --------------------------------------

# The ledger and the cache live in the task's workspace, so they are written
# under the same rule as `state`: through a link that leads outside the
# repository, acknowledging is refused and the cache is simply not written.
test_context_writers_refuse_a_planted_tasks_link() {
  mkdir repo || return 1
  cd repo || return 1
  ctx_setup
  jig task new T-1 >/dev/null
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
load: always
---
EOF
  mkdir ../outside
  cp -R .ai/workspace/tasks/. ../outside/
  rm -rf .ai/workspace/tasks
  plant_dir_link "$(cd ../outside && pwd -P)" "$PWD/.ai/workspace/tasks"

  run jig context acknowledge --task T-1 --files .ai/knowledge/features/checkout.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context acknowledge: .ai/workspace/tasks leads to"
  assert_no_file ../outside/T-1/context

  run jig context --task T-1 --files src/a.php
  assert_eq 0 "$RC" "$OUT"
  assert_no_file ../outside/T-1/context-cache
}

test_context_guard_ledger_round_trip() {
  ctx_setup
  jig task new T-1 >/dev/null
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
load: always
---
EOF
  run jig context guard --task T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context guard: 4 of 4 document(s) not acknowledged:"
  assert_contains "$OUT" "  .ai/knowledge/features/checkout.md"
  assert_contains "$OUT" "read them, then: jig context acknowledge --task T-1 --files <list>"

  run bash -c '"$JIG_BIN" context pending --task T-1 | "$JIG_BIN" context acknowledge --task T-1 --files -'
  assert_eq 0 "$RC"

  run jig context guard --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "context guard: ok (4 document(s) acknowledged)"
}

test_context_guard_reacknowledges_after_document_changes() {
  ctx_setup
  jig task new T-1 >/dev/null
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
load: always
---
EOF
  run bash -c '"$JIG_BIN" context pending --task T-1 | "$JIG_BIN" context acknowledge --task T-1 --files -'
  assert_eq 0 "$RC"
  run jig context guard --task T-1
  assert_eq 0 "$RC"

  printf 'extra line\n' >> .ai/knowledge/features/checkout.md

  run jig context guard --task T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context guard: 1 of 4 document(s) not acknowledged:"
  assert_contains "$OUT" "  .ai/knowledge/features/checkout.md"
  assert_not_contains "$OUT" "GLOSSARY.md"
}

test_context_ledger_file_format_and_location() {
  ctx_setup
  jig task new T-1 >/dev/null
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
load: always
---
EOF
  run bash -c '"$JIG_BIN" context pending --task T-1 | "$JIG_BIN" context acknowledge --task T-1 --files -'
  assert_eq 0 "$RC"

  assert_file .ai/workspace/tasks/T-1/context
  local expected_hash line
  expected_hash=$(git hash-object .ai/knowledge/features/checkout.md)
  line=$(grep "features/checkout.md" .ai/workspace/tasks/T-1/context)
  assert_eq "$(printf '%s\t%s\t-' "$expected_hash" ".ai/knowledge/features/checkout.md")" "$line"

  local sorted
  sorted=$(sort .ai/workspace/tasks/T-1/context)
  assert_eq "$sorted" "$(cat .ai/workspace/tasks/T-1/context)"
}

test_context_workspace_artifacts_never_tracked_by_ledger() {
  ctx_setup
  jig task new T-1 >/dev/null
  printf '# discovery\n' > .ai/workspace/tasks/T-1/discovery.md

  run jig context resolve --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/task.md"
  assert_contains "$OUT" "workspace: .ai/workspace/tasks/T-1/discovery.md"

  run jig context pending --task T-1
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "task.md"
  assert_not_contains "$OUT" "discovery.md"
}

test_context_guard_and_pending_with_no_live_task() {
  ctx_setup
  jig task new T-1 >/dev/null
  jig task pause T-1 --reason "testing" >/dev/null

  run jig context guard
  assert_eq 0 "$RC"
  assert_eq "context guard: no task workspace; nothing tracked" "$OUT"

  run jig context pending
  assert_eq 0 "$RC"
  assert_eq "" "$OUT"
}

# --- acknowledge: path validation --------------------------------------------------------

test_context_acknowledge_rejects_absolute_path() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context acknowledge --task T-1 --files /etc/passwd
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context acknowledge: path must be repository-relative:"
}

test_context_acknowledge_rejects_dotdot_path() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context acknowledge --task T-1 --files "../escape.md"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "path may not contain '..'"
}

test_context_acknowledge_rejects_path_outside_knowledge_dir() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context acknowledge --task T-1 --files "README.md"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not a knowledge document or a linked source: README.md"
}

test_context_acknowledge_rejects_nonexistent_document() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context acknowledge --task T-1 --files ".ai/knowledge/features/ghost.md"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "no such document:"
}

# --- acknowledge: friction (context-acknowledge-friction) ------------------------
# The guard says why each document is owed, acknowledge takes a path in the
# spellings an agent writes it in and refuses a batch in one message, an
# acknowledgement can be withdrawn, and a passing guard says at which stage
# the acknowledgements it took were made.

ctx_ack_doc() {
  cat > .ai/knowledge/features/checkout.md <<'EOF'
---
id: feature-checkout
type: feature
status: active
paths:
  - "src/**"
---
EOF
}

test_context_guard_names_why_each_document_is_owed() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_ack_doc
  run jig context guard --task T-1 --stage review --files src/a.php
  assert_eq 1 "$RC"
  assert_contains "$OUT" "  .ai/knowledge/RULES.md  (global)"
  assert_contains "$OUT" "  .ai/knowledge/features/checkout.md  (paths: src/**)"
  assert_contains "$OUT" "read them, then: jig context acknowledge --task T-1 --stage review --files <list>"

  # pending stays a bare list: it is piped into acknowledge.
  run jig context pending --task T-1 --files src/a.php
  assert_eq 0 "$RC"
  assert_contains "$OUT" ".ai/knowledge/features/checkout.md"
  assert_not_contains "$OUT" "(paths:"
}

test_context_acknowledge_takes_dot_slash_and_absolute_project_paths() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_ack_doc
  run jig context acknowledge --task T-1 --files "./.ai/knowledge/features/checkout.md,$(pwd -P)/.ai/knowledge/RULES.md"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "acknowledged 2 document(s) for T-1"
  assert_eq "2" "$(wc -l < .ai/workspace/tasks/T-1/context | tr -d ' ')"
  assert_contains "$(cut -f2 .ai/workspace/tasks/T-1/context)" ".ai/knowledge/RULES.md"
  assert_contains "$(cut -f2 .ai/workspace/tasks/T-1/context)" ".ai/knowledge/features/checkout.md"
}

test_context_acknowledge_refuses_a_batch_naming_every_bad_path() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_ack_doc
  run jig context acknowledge --task T-1 --files ".ai/knowledge/features/checkout.md,README.md,../x.md,/etc/passwd"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context acknowledge: not a knowledge document or a linked source: README.md"
  assert_contains "$OUT" "context acknowledge: path may not contain '..': ../x.md"
  assert_contains "$OUT" "context acknowledge: path must be repository-relative: /etc/passwd"
  assert_contains "$OUT" "context acknowledge: 3 path(s) refused; nothing recorded"
  assert_no_file .ai/workspace/tasks/T-1/context
  # A refusal leaves no temporary file in the workspace.
  assert_eq "" "$(find .ai/workspace/tasks/T-1 -name 'context.tmp.*')"
}

test_context_acknowledge_revoke_withdraws_an_acknowledgement() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_ack_doc
  run bash -c '"$JIG_BIN" context pending --task T-1 --files src/a.php | "$JIG_BIN" context acknowledge --task T-1 --files -'
  assert_eq 0 "$RC" "$OUT"
  run jig context guard --task T-1 --files src/a.php
  assert_eq 0 "$RC" "$OUT"

  run jig context acknowledge --task T-1 --revoke --files ./.ai/knowledge/features/checkout.md
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "revoked 1 document(s) for T-1"
  run jig context guard --task T-1 --files src/a.php
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context guard: 1 of 4 document(s) not acknowledged:"

  # Not in the ledger: the batch is refused and nothing changes.
  run jig context acknowledge --task T-1 --revoke --files .ai/knowledge/RULES.md,.ai/knowledge/features/checkout.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not acknowledged for this task: .ai/knowledge/features/checkout.md"
  assert_contains "$(cut -f2 .ai/workspace/tasks/T-1/context)" ".ai/knowledge/RULES.md"
}

test_context_acknowledge_revoke_refuses_a_stage() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_ack_doc
  jig context acknowledge --task T-1 --stage implement --files .ai/knowledge/features/checkout.md >/dev/null
  # A revoke drops the line whatever stage it was made at: a stage given with it
  # is refused, in either order, and the ledger is left as it was.
  run jig context acknowledge --task T-1 --revoke --stage review --files .ai/knowledge/features/checkout.md
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "context acknowledge: --revoke takes no --stage"
  run jig context acknowledge --task T-1 --stage implement --revoke --files .ai/knowledge/features/checkout.md
  assert_eq 1 "$RC" "$OUT"
  assert_contains "$OUT" "context acknowledge: --revoke takes no --stage"
  assert_eq ".ai/knowledge/features/checkout.md implement" "$(cut -f2,3 .ai/workspace/tasks/T-1/context | tr '\t' ' ')"
}

test_context_acknowledge_revoke_takes_a_deleted_document() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_ack_doc
  jig context acknowledge --task T-1 --files .ai/knowledge/features/checkout.md >/dev/null
  git rm -q --cached .ai/knowledge/features/checkout.md 2>/dev/null || true
  mv .ai/knowledge/features/checkout.md ../checkout.md
  run jig context acknowledge --task T-1 --revoke --files .ai/knowledge/features/checkout.md
  assert_eq 0 "$RC" "$OUT"
  assert_eq "" "$(cat .ai/workspace/tasks/T-1/context)"
}

test_context_guard_says_whose_acknowledgements_it_took() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_ack_doc
  jig context acknowledge --task T-1 --stage implement --files .ai/knowledge/GLOSSARY.md,.ai/knowledge/ARCHITECTURE.md,.ai/knowledge/RULES.md >/dev/null
  # A line from before the stage field: two fields, read as no stage.
  printf '%s\t%s\n' "$(git hash-object .ai/knowledge/features/checkout.md)" .ai/knowledge/features/checkout.md \
    >> .ai/workspace/tasks/T-1/context
  assert_eq "implement" "$(grep RULES.md .ai/workspace/tasks/T-1/context | cut -f3)"

  run jig context guard --task T-1 --stage review --files src/a.php
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "context guard: ok (4 document(s) acknowledged)"
  assert_contains "$OUT" "  3 acknowledged at implement"
  assert_contains "$OUT" "  1 acknowledged at no stage"
  assert_contains "$OUT" "  none acknowledged at review: this guard passed on acknowledgements made elsewhere"

  # Acknowledging again at review replaces the line, the old one included.
  run jig context acknowledge --task T-1 --stage review --files .ai/knowledge/features/checkout.md
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "acknowledged 1 document(s) for T-1 at review"
  assert_eq 1 "$(grep -c checkout.md .ai/workspace/tasks/T-1/context)"
  run jig context guard --task T-1 --stage review --files src/a.php
  assert_contains "$OUT" "  1 acknowledged at review"
  assert_not_contains "$OUT" "none acknowledged"
}

test_context_acknowledge_refuses_an_unknown_stage() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context acknowledge --task T-1 --stage reading --files .ai/knowledge/RULES.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context: invalid stage: reading"
}

# --- acknowledge: a linked source is acknowledged in its stub's place ----------
# (ADR-0015 amended by linked-sources-reach-agents): the tracked path is the
# source, so a path outside .ai/knowledge/ is accepted only when it is the
# `source:` of a resolvable stub — never any file in the repository.

test_context_acknowledge_accepts_the_source_of_an_accepted_stub() {
  ctx_source_stub_accept
  jig task new T-1 >/dev/null

  run jig context acknowledge --task T-1 --files docs/style.md
  assert_eq 0 "$RC"
  assert_file .ai/workspace/tasks/T-1/context
  local expected_hash line
  expected_hash=$(git hash-object docs/style.md)
  line=$(grep "docs/style.md" .ai/workspace/tasks/T-1/context)
  assert_eq "$(printf '%s\t%s\t-' "$expected_hash" "docs/style.md")" "$line"
}

# A source replaced by a symlink after acceptance, without touching the stub,
# must not hand an agent a file outside the repository (architecture review).
test_context_resolve_treats_a_source_swapped_for_a_symlink_as_missing() {
  skip_unless_symlinks
  ctx_source_stub_accept
  rm docs/style.md
  ln -s /etc/hosts docs/style.md

  run jig context resolve --no-task --catalog --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "[convention-style] missing source: docs/style.md"

  run jig context resolve --no-task --ids convention-style --files - < /dev/null
  assert_eq 1 "$RC"
  assert_contains "$OUT" "is selected but its source docs/style.md is missing"
}

test_context_resolve_treats_a_source_under_a_symlinked_directory_as_missing() {
  skip_unless_symlinks
  ctx_source_stub_accept
  local outside
  outside=$(mktemp -d "${TMPDIR:-/tmp}/jig-outside.XXXXXX")
  printf '# style\n' > "$outside/style.md"
  rm -rf docs
  ln -s "$outside" docs

  run jig context resolve --no-task --ids convention-style --files - < /dev/null
  assert_eq 1 "$RC"
  assert_contains "$OUT" "is selected but its source docs/style.md is missing"
  rm -rf "$outside"
}

# The guard answers without a process unless a directory on the source's way
# is a symlink; then it resolves that directory as it always did, and one that
# leads back inside the repository still resolves (stub-read-path-without-processes).
test_context_resolve_follows_a_source_under_a_directory_symlinked_inside_the_repository() {
  skip_unless_symlinks
  ctx_source_stub_accept
  mkdir -p real
  mv docs/style.md real/style.md
  rm -rf docs
  ln -s real docs

  run jig context resolve --no-task --ids convention-style --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "docs/style.md"
  assert_not_contains "$OUT" "missing"

  run jig context resolve --no-task --catalog --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   docs/style.md  [convention-style] (no summary)"
}

test_context_acknowledge_refuses_a_linked_source_swapped_for_a_symlink() {
  skip_unless_symlinks
  ctx_source_stub_accept
  jig task new T-1 >/dev/null
  rm docs/style.md
  ln -s /etc/hosts docs/style.md

  run jig context acknowledge --task T-1 --files docs/style.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context acknowledge: no such document: docs/style.md"
  assert_no_file .ai/workspace/tasks/T-1/context
}

test_context_stateless_all_resolves_a_proposed_stub_to_its_source() {
  ctx_source_stub_setup
  run jig context --no-task --all --domains stubdomain --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "matched:   docs/style.md  (domains: stubdomain; linked by convention-style)"
}

test_context_acknowledge_refuses_the_source_of_a_still_proposed_stub() {
  ctx_source_stub_setup
  jig task new T-1 >/dev/null

  run jig context acknowledge --task T-1 --files docs/style.md
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not a knowledge document or a linked source: docs/style.md"
}

test_context_pending_tracks_the_source_editing_the_source_reopens_it_editing_the_stub_metadata_does_not() {
  ctx_source_stub_accept
  # `load: always` keeps the stub required regardless of --files/--domains
  # churn below, so only the ledger hash — not the selection — is under test.
  sed 's/^source_hash:.*/&\nload: always/' .ai/knowledge/sources/style.md \
    > .ai/knowledge/sources/style.md.new
  mv .ai/knowledge/sources/style.md.new .ai/knowledge/sources/style.md
  jig task new T-1 >/dev/null
  run jig context acknowledge --task T-1 --files docs/style.md
  assert_eq 0 "$RC"

  run jig context pending --task T-1
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "docs/style.md"

  # Editing the source makes the acknowledgement stale again: the tracked
  # path (and its hash in the ledger) is the source, not the stub.
  printf 'extra rule\n' >> docs/style.md
  run jig context pending --task T-1
  assert_eq 0 "$RC"
  assert_contains "$OUT" "docs/style.md"

  # Re-acknowledge, then edit only the stub's own metadata — the ledger
  # never hashed the stub, so this must not reopen the acknowledgement.
  run jig context acknowledge --task T-1 --files docs/style.md
  assert_eq 0 "$RC"
  sed 's/^source_hash:.*/&\nsummary: "updated summary"/' .ai/knowledge/sources/style.md \
    > .ai/knowledge/sources/style.md.new
  mv .ai/knowledge/sources/style.md.new .ai/knowledge/sources/style.md

  run jig context pending --task T-1
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "docs/style.md"
}

test_context_acknowledge_requires_task() {
  ctx_setup
  run jig context acknowledge --files x
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context acknowledge: --task is required"
}

test_context_acknowledge_requires_files() {
  ctx_setup
  jig task new T-1 >/dev/null
  run jig context acknowledge --task T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context acknowledge: --files is required"
}

# --- CLI plumbing: subcommands ------------------------------------------------------------

test_context_unknown_subcommand_dies_with_usage() {
  ctx_setup
  run jig context bogus
  assert_eq 1 "$RC"
  assert_contains "$OUT" "usage: jig context"
}

sdd_stage_setup() {
  ctx_setup
  jig task new stage-task --class T3 --domains payments >/dev/null
  cat > .ai/knowledge/features/staged.md <<'DOC'
---
id: feature-staged
type: feature
status: active
domains: [payments]
load: matched
stages: [implement]
summary: Implementation guidance.
requires: [feature-dependency]
---
Stage body.
DOC
  cat > .ai/knowledge/features/dependency.md <<'DOC'
---
id: feature-dependency
type: feature
status: active
domains: [other]
summary: Dependency.
---
Dependency body.
DOC
}

test_sdd_stage_promotes_only_entered_catalog_and_closes_requires() {
  sdd_stage_setup
  run jig context resolve --task stage-task --stage implement --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'stage: implement; domain: payments'
  assert_contains "$OUT" 'requires: feature-staged'
  run jig context resolve --task stage-task --stage design --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'features/staged.md'
  run jig context resolve --no-task --stage implement --domains other --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'features/staged.md'
  run jig context resolve --no-task --stage implement --files - < /dev/null
  assert_not_contains "$OUT" 'features/staged.md'
}

test_sdd_requires_closure_brings_a_stage_only_document_at_any_stage() {
  sdd_stage_setup
  cat > .ai/knowledge/features/consolidation-only.md <<'DOC'
---
id: feature-consolidation-only
type: feature
status: active
domains: []
paths: []
load: stage
stages: [consolidate]
summary: Consolidation-only guidance.
---
Consolidation body.
DOC
  # The matched document requires a document that is stage-only at consolidate.
  sed -i.bak 's/^requires: \[feature-dependency\]/requires: [feature-dependency, feature-consolidation-only]/' .ai/knowledge/features/staged.md
  rm -f .ai/knowledge/features/staged.md.bak
  run jig context resolve --task stage-task --stage implement --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'features/consolidation-only.md'
  assert_contains "$OUT" 'requires: feature-staged'
}

test_sdd_stage_never_hides_path_topic_always_domain_or_explicit_ids() {
  sdd_stage_setup
  cat > .ai/knowledge/features/binding.md <<'DOC'
---
id: feature-binding
type: feature
status: active
paths: [bound.txt]
topics: [money]
stages: [verify]
---
Binding.
DOC
  run jig context resolve --task stage-task --stage design --files bound.txt
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'paths: bound.txt'
  run jig context resolve --task stage-task --stage design --topics money --files - < /dev/null
  assert_contains "$OUT" 'topics: money'
  run jig context resolve --task stage-task --stage design --ids feature-staged --files - < /dev/null
  assert_contains "$OUT" 'id: feature-staged'
  cat > .ai/knowledge/features/always.md <<'DOC'
---
id: feature-always
type: feature
status: active
load: always
stages: [verify]
---
Always.
DOC
  cat > .ai/knowledge/features/domain.md <<'DOC'
---
id: feature-domain
type: feature
status: active
load: domain
domains: [payments]
stages: [verify]
---
Domain.
DOC
  run jig context resolve --task stage-task --stage design --files - < /dev/null
  assert_contains "$OUT" 'load: always'
  assert_contains "$OUT" 'features/domain.md'
}

test_sdd_stage_change_uses_hash_ledger_without_rereading_unchanged() {
  sdd_stage_setup
  local global
  for global in GLOSSARY ARCHITECTURE RULES; do
    jig context acknowledge --task stage-task --files ".ai/knowledge/$global.md" >/dev/null
  done
  run jig context guard --task stage-task --stage design --files - < /dev/null
  assert_eq 0 "$RC"
  run jig context guard --task stage-task --stage implement --files - < /dev/null
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'features/staged.md'
  jig context acknowledge --task stage-task --files .ai/knowledge/features/staged.md,.ai/knowledge/features/dependency.md >/dev/null
  run jig context guard --task stage-task --stage implement --files - < /dev/null
  assert_eq 0 "$RC"
  echo changed >> .ai/knowledge/features/staged.md
  run jig context pending --task stage-task --stage implement --files - < /dev/null
  assert_eq '.ai/knowledge/features/staged.md' "$OUT"
}

test_sdd_stage_missing_dependencies_and_globals_fail_even_taskless() {
  sdd_stage_setup
  rm .ai/knowledge/features/dependency.md
  local sub
  for sub in resolve pending guard; do
    run jig context "$sub" --no-task --stage implement --domains payments --files - < /dev/null
    assert_eq 1 "$RC"
    assert_contains "$OUT" 'requires unknown or inactive'
    run jig context "$sub" --no-task --ids no-such-id --files - < /dev/null
    assert_eq 1 "$RC"
    assert_contains "$OUT" 'no active document'
  done
  rm .ai/knowledge/RULES.md
  for sub in resolve pending guard; do
    run jig context "$sub" --no-task --files - < /dev/null
    assert_eq 1 "$RC"
    assert_contains "$OUT" 'missing or unreadable mandatory global'
  done
}

test_sdd_stage_excludes_proposed_and_rejected() {
  sdd_stage_setup
  sed 's/status: active/status: proposed/' .ai/knowledge/features/staged.md > proposed.tmp
  mv proposed.tmp .ai/knowledge/features/staged.md
  run jig context resolve --task stage-task --stage implement --catalog --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'features/staged.md'
  jig knowledge reject feature-staged >/dev/null
  run jig context resolve --task stage-task --stage implement --catalog --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'features/staged.md'
}

test_sdd_taskless_research_bypasses_ambiguous_and_single_task() {
  sdd_stage_setup
  local before
  before=$(cat .ai/workspace/tasks/stage-task/state)
  run jig context resolve --no-task --stage implement --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'workspace:'
  assert_not_contains "$OUT" 'features/staged.md'
  jig task new another >/dev/null
  run jig context resolve --no-task --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'multiple'
  assert_not_contains "$OUT" 'stage-task'
  run jig context --no-task --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'workspace:'
  run jig context guard --no-task --files - < /dev/null
  assert_contains "$OUT" 'no task workspace; nothing tracked'
  assert_eq "$before" "$(cat .ai/workspace/tasks/stage-task/state)"
}

test_sdd_stage_and_taskless_argument_validation() {
  sdd_stage_setup
  run jig context resolve --stage nonsense
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'invalid stage'
  run jig context resolve --stage
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'requires a value'
  run jig context --stage implement
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'use jig context resolve'
  run jig context resolve --no-task --task stage-task
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'conflicts'
  run jig context --task stage-task --no-task
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'conflicts'
}

# --- load: stage — required at its stage and nowhere else ------------------------

stage_only_setup() {
  ctx_setup
  jig task new so-task --class T3 --domains payments >/dev/null
  cat > .ai/knowledge/conventions/published-docs.md <<'DOC'
---
id: convention-published-docs-updates
type: convention
status: active
domains: []
paths: []
load: stage
stages: [consolidate]
summary: Published docs follow the release.
---
Body.
DOC
}

test_stage_only_required_at_its_stage_with_task() {
  stage_only_setup
  run jig context resolve --task so-task --stage consolidate --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'load: stage; stage: consolidate'
  assert_contains "$OUT" '.ai/knowledge/conventions/published-docs.md'
}

test_stage_only_absent_elsewhere_even_from_catalog() {
  stage_only_setup
  run jig context resolve --task so-task --stage implement --catalog --files - < /dev/null
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'published-docs.md'
  run jig context resolve --task so-task --catalog --files - < /dev/null
  assert_not_contains "$OUT" 'published-docs.md'
}

test_stage_only_required_without_a_task() {
  stage_only_setup
  run jig context resolve --no-task --stage consolidate --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'published-docs.md'
}

test_stage_only_ignores_paths_domains_and_topics() {
  stage_only_setup
  cat > .ai/knowledge/conventions/bound.md <<'DOC'
---
id: convention-bound
type: convention
status: active
domains: [payments]
paths: [bound.txt]
topics: [money]
load: stage
stages: [verify]
---
Bound.
DOC
  run jig context resolve --task so-task --stage design --files bound.txt --topics money
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'conventions/bound.md'
  run jig context resolve --task so-task --stage verify --files - < /dev/null
  assert_contains "$OUT" 'conventions/bound.md'
}

test_stage_only_guard_fails_until_acknowledged() {
  stage_only_setup
  local global
  for global in GLOSSARY ARCHITECTURE RULES; do
    jig context acknowledge --task so-task --files ".ai/knowledge/$global.md" >/dev/null
  done
  run jig context guard --task so-task --stage consolidate --files - < /dev/null
  assert_eq 1 "$RC"
  assert_contains "$OUT" 'published-docs.md'
  jig context acknowledge --task so-task --files .ai/knowledge/conventions/published-docs.md >/dev/null
  run jig context guard --task so-task --stage consolidate --files - < /dev/null
  assert_eq 0 "$RC"
}

test_stage_only_ids_still_select_it() {
  stage_only_setup
  run jig context resolve --task so-task --stage implement --ids convention-published-docs-updates --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'id: convention-published-docs-updates'
}

test_stage_only_stateless_form_never_lists_it() {
  stage_only_setup
  cat > .ai/knowledge/conventions/bound.md <<'DOC'
---
id: convention-bound
type: convention
status: active
domains: [payments]
paths: [bound.txt]
load: stage
stages: [verify]
---
Bound.
DOC
  run jig context --files bound.txt --domains payments
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" 'conventions/bound.md'
}

test_stage_only_survives_the_resolution_cache() {
  stage_only_setup
  run jig context resolve --task so-task --stage consolidate --files - < /dev/null
  assert_contains "$OUT" 'published-docs.md'
  run jig context resolve --task so-task --stage consolidate --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" 'published-docs.md'
}

# --- resolve: catalog lists project-wide documents (ADR-0014 amendment 2026-09-18) ---
# A document with neither `domains` nor `paths` belongs to no domain an agent
# can enter and matches no file it can touch; the catalog is the one place it
# can still be seen, whatever domains were entered.

test_context_resolve_catalog_lists_a_project_wide_document_without_domains() {
  ctx_setup
  cat > .ai/knowledge/conventions/team.md <<'EOF2'
---
id: convention-team
type: convention
status: active
summary: "How the team writes code."
---
EOF2
  run jig context resolve --no-task --catalog --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   .ai/knowledge/conventions/team.md  [convention-team] How the team writes code."
  assert_not_contains "$OUT" "required:  .ai/knowledge/conventions/team.md"

  run jig context resolve --domains payments --catalog
  assert_contains "$OUT" "catalog:   .ai/knowledge/conventions/team.md  [convention-team]"
}

test_context_resolve_catalog_skips_a_document_with_paths_but_no_domains() {
  ctx_setup
  cat > .ai/knowledge/conventions/api.md <<'EOF2'
---
id: convention-api
type: convention
status: active
paths:
  - "src/api/**"
---
EOF2
  run jig context resolve --no-task --catalog --files - < /dev/null
  assert_not_contains "$OUT" "convention-api"
}

test_context_resolve_catalog_never_lists_a_proposed_project_wide_document() {
  ctx_setup
  cat > .ai/knowledge/conventions/team.md <<'EOF2'
---
id: convention-team
type: convention
status: proposed
---
EOF2
  run jig context resolve --no-task --catalog --files - < /dev/null
  assert_not_contains "$OUT" "convention-team"
}

test_context_resolve_accepted_linked_team_adr_without_domains_is_in_the_catalog() {
  ctx_setup
  mkdir -p docs/adr
  printf '# adr\n' > docs/adr/0001-team.md
  git add docs/adr/0001-team.md
  git commit -q -m "add team adr"
  jig knowledge new adr 0001-team --source docs/adr/0001-team.md --proposed >/dev/null
  jig knowledge accept adr-0001-team >/dev/null

  run jig context resolve --no-task --catalog --files - < /dev/null
  assert_eq 0 "$RC"
  assert_contains "$OUT" "catalog:   docs/adr/0001-team.md  [adr-0001-team]"
}

# --- the task's place in the queue (jig_queue_place, jig_pause_request) ------------

# _ctxq_setup <spec> <task-on-epic> <tasks...> — an installed project with a
# filed task for each of <tasks>, and <task-on-epic> linked to a spec whose
# roadmap declares an open epic.
_ctxq_setup() {
  local spec="$1" on="$2" id
  shift 2
  fixture_jig_repo
  for id in "$@"; do
    fixture_task "$id" "task/$id" active
  done
  mkdir -p ".ai/specs/$spec"
  printf '# %s\n' "$spec" > ".ai/specs/$spec/spec.md"
  printf '# Roadmap\n\nEpic: epic/%s\n\n## Phase 1 — One\n' "$spec" > ".ai/specs/$spec/roadmap.md"
  fixture_task "$on" "task/$on" active
  printf '# %s\n\nSpec: .ai/specs/%s/ — Phase 1\n' "$on" "$spec" > ".ai/workspace/tasks/$on/task.md"
}

# _ctxq_age_request <id> — make the pause request of <id> years old, so its
# age is counted in days and no test meets a minute boundary.
_ctxq_age_request() {
  awk -F '\t' -v r="task:$1" 'BEGIN { OFS = "\t" } $1 == "request" && $2 == r { $4 = "2020-01-01T00:00:00Z" } { print }' \
    .ai/runtime/queue > queue.tmp && mv queue.tmp .ai/runtime/queue
}

test_context_shows_the_tasks_place_in_the_queue() {
  _ctxq_setup big t1 a b c
  jig queue move a --top >/dev/null
  jig queue move b --bottom >/dev/null
  jig queue set t1 --priority 0 >/dev/null
  jig queue depend t1 --on a --reason "needs a" >/dev/null
  jig queue request t1 pause --reason "standup" >/dev/null
  _ctxq_age_request t1
  run jig context --task t1 --files x
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "queue:     1 of 1 on epic:big, priority 0"
  assert_contains "$OUT" "queue:     waits for task:a: needs a"
  printf '%s\n' "$OUT" | grep -Eq '^queue: +pause requested [0-9]+ days ago \(standup\); honoured when the next stage of the task resolves its context$' \
    || fail "no pause request: $OUT"
  # Without --stage, resolve enters no stage: it shows the request too.
  run jig context resolve --task t1 --files x
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "pause requested"
  assert_contains "$OUT" "queue:     1 of 1 on epic:big, priority 0"
  assert_contains "$OUT" "queue:     waits for task:a: needs a"
  run jig context --task a --files x
  assert_contains "$OUT" "queue:     1 of 2 on the top level, no priority"
  # The paths form stays paths alone.
  run jig context --task t1 --files x --format paths
  assert_not_contains "$OUT" "queue"
  run jig context --task c --files x
  assert_not_contains "$OUT" "queue:"
}

# --- a pause request honoured where a stage begins ---------------------------------
# (adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary) A stage skill's
# first step is `jig context resolve --task <id> --stage <stage>`, with or without
# autopilot: a pending request pauses the task there, and no context is printed.

test_context_resolve_with_a_stage_honours_a_pause_request() {
  _ctxq_setup big t1 a
  jig queue request t1 pause --reason "standup" >/dev/null
  local at
  at=$(awk -F '\t' '$1 == "request" { print $4 }' .ai/runtime/queue)
  run jig context resolve --task t1 --stage implement --files x
  assert_eq 4 "$RC" "$OUT"
  assert_eq "paused: t1 (pause requested at $at: standup); stage implement not entered" "$(printf '%s\n' "$OUT" | sed -n 1p)"
  assert_contains "$OUT" "next:      a person asked for this pause; do not start the implement stage, end the session; jig task resume t1 continues the task"
  assert_not_contains "$OUT" "global:"
  assert_eq true "$(sed -n 's/^paused: //p' .ai/workspace/tasks/t1/state)"
  assert_eq "" "$(grep '^request' .ai/runtime/queue || true)"
  # Paused, the next resolve reads as always: the pause is the person's to end.
  run jig context resolve --task t1 --stage implement --files x
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "global:"
  assert_not_contains "$OUT" "paused:"
}

# The commands an agent runs inside a stage, and a task guessed from the
# branch, pause nothing: only a named stage of a named task is its entry.
test_context_mid_stage_commands_leave_a_pause_request_standing() {
  _ctxq_setup big t1 a
  jig queue request t1 pause >/dev/null
  run jig context resolve --task t1 --files x
  assert_eq 0 "$RC" "$OUT"
  run jig context guard --task t1 --stage implement --files x
  run jig context pending --task t1 --stage implement --files x
  run jig context --task t1 --files x
  assert_eq 0 "$RC" "$OUT"
  git checkout -q -b task/t1 2>/dev/null || git checkout -q task/t1
  run jig context resolve --stage implement --files x
  assert_not_contains "$OUT" "paused:"
  assert_eq "" "$(sed -n 's/^paused: //p' .ai/workspace/tasks/t1/state)"
  assert_contains "$(cat .ai/runtime/queue)" "$(printf 'request\ttask:t1\tpause')"
  # Another task's request is not this one's.
  run jig context resolve --task a --stage implement --files x
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "paused:"
}

# A pause that cannot be made leaves the request standing, sticky, and the
# context is printed as always: reading it never breaks on the queue.
test_context_resolve_prints_the_context_when_the_pause_is_refused() {
  skip_unless_readonly_dirs
  _ctxq_setup big t1 a
  jig queue request t1 pause >/dev/null
  # The queue cannot be written, so the request cannot be taken out.
  chmod a-w .ai/runtime
  run jig context resolve --task t1 --stage implement --files x
  chmod u+w .ai/runtime
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "global:"
  assert_contains "$OUT" "jig: warning: context: the pause requested for t1 was not honoured"
  assert_eq "" "$(sed -n 's/^paused: //p' .ai/workspace/tasks/t1/state)"
  assert_contains "$(cat .ai/runtime/queue)" "$(printf 'request\ttask:t1\tpause')"
}

# --- links to a neighbouring repository's task or spec -----------------------------------
# adr-20261029-a-task-reads-a-neighbouring-repository-through-a-link

# ctx_neighbour <repo> <task-id> — a neighbouring repository's task workspace
# with a task.md and a design.md, the way a package under packages/ keeps one.
# Only the files resolve reads: the neighbour need not be a git repository.
ctx_neighbour() {
  mkdir -p "$1/.ai/workspace/tasks/$2"
  printf '# %s\n' "$2" > "$1/.ai/workspace/tasks/$2/task.md"
  printf '# design of %s\n' "$2" > "$1/.ai/workspace/tasks/$2/design.md"
}

# ctx_link <task-id> <ref> — append a `Linked:` line to the task's task.md.
ctx_link() {
  printf 'Linked: %s\n' "$2" >> ".ai/workspace/tasks/$1/task.md"
}

test_context_resolve_lists_a_linked_tasks_documents_marked_by_source() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_neighbour packages/saas up
  ctx_link T-1 packages/saas#up
  local d
  d="$(pwd -P)/packages/saas/.ai/workspace/tasks/up"

  run jig context resolve --task T-1
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "linked:    $d/task.md  (packages/saas#up)"
  assert_contains "$OUT" "linked:    $d/design.md  (packages/saas#up)"
  assert_not_contains "$OUT" "plan.md"
}

test_context_resolve_lists_a_linked_specs_documents() {
  mkdir repo || return 1
  cd repo || return 1
  ctx_setup
  jig task new T-1 >/dev/null
  mkdir -p ../other/.ai/specs/big
  printf '# spec\n' > ../other/.ai/specs/big/spec.md
  printf '# roadmap\n' > ../other/.ai/specs/big/roadmap.md
  ctx_link T-1 ../other#spec/big
  local d
  d="$(cd ../other && pwd -P)/.ai/specs/big"

  run jig context resolve --task T-1
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "linked:    $d/spec.md  (../other#spec/big)"
  assert_contains "$OUT" "linked:    $d/roadmap.md  (../other#spec/big)"
}

test_context_resolve_says_plainly_when_a_link_reaches_nothing() {
  ctx_setup
  jig task new T-1 >/dev/null
  mkdir -p packages/empty
  ctx_link T-1 packages/gone#up
  ctx_link T-1 packages/empty#up
  ctx_link T-1 packages/empty#spec/big
  ctx_link T-1 /abs/path#up
  ctx_link T-1 packages/empty

  run jig context resolve --task T-1
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "linked:    packages/gone#up  unreachable: no repository at"
  assert_contains "$OUT" "linked:    packages/empty#up  unreachable: no task up in"
  assert_contains "$OUT" "linked:    packages/empty#spec/big  unreachable: no spec big in"
  assert_contains "$OUT" "linked:    /abs/path#up  unreachable: malformed link: the repository path must be relative"
  assert_contains "$OUT" "linked:    packages/empty  unreachable: malformed link: no # between"
}

test_context_links_are_read_only_for_a_task() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_neighbour packages/saas up
  ctx_link T-1 packages/saas#up

  run jig context resolve --no-task --files README.md
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "linked:"
}

test_context_a_worktree_resolves_links_from_the_main_checkout() {
  mkdir repo || return 1
  cd repo || return 1
  ctx_setup
  printf 'packages/\n' >> .gitignore
  git add -A
  git commit -q -m "jig init snapshot"
  jig task new T-1 >/dev/null
  ctx_neighbour packages/saas up
  ctx_link T-1 packages/saas#up
  local d
  d="$(pwd -P)/packages/saas/.ai/workspace/tasks/up"

  local wt
  wt=$(jig task start T-1 --worktree 2>/dev/null) || fail "task start --worktree failed"
  assert_no_file "$wt/packages/saas/.ai/workspace/tasks/up/task.md"
  cd "$wt" || return 1

  run jig context resolve --task T-1
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "linked:    $d/design.md  (packages/saas#up)"
}

test_context_ledger_tracks_linked_documents_and_their_changes() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_neighbour packages/saas up
  ctx_link T-1 packages/saas#up
  local d
  d="$(pwd -P)/packages/saas/.ai/workspace/tasks/up"

  run jig context guard --task T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "  $d/design.md"
  assert_contains "$OUT" "  $d/task.md"

  run bash -c '"$JIG_BIN" context pending --task T-1 | "$JIG_BIN" context acknowledge --task T-1 --files -'
  assert_eq 0 "$RC" "$OUT"
  run jig context guard --task T-1
  assert_eq 0 "$RC" "$OUT"
  assert_eq "$(printf '%s\t%s\t-' "$(git hash-object "$d/design.md")" "$d/design.md")" \
    "$(grep "/design.md" .ai/workspace/tasks/T-1/context)"

  run jig context resolve --task T-1
  assert_contains "$OUT" "linked:    $d/design.md  (packages/saas#up)"

  printf 'a decision changed\n' >> "$d/design.md"

  run jig context resolve --task T-1
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "linked:    $d/design.md  (packages/saas#up; changed since acknowledged)"
  assert_contains "$OUT" "linked:    $d/task.md  (packages/saas#up)"

  run jig context guard --task T-1
  assert_eq 1 "$RC"
  assert_contains "$OUT" "context guard: 1 of"
  assert_contains "$OUT" "  $d/design.md"
}

test_context_acknowledge_takes_only_the_absolute_paths_a_link_reaches() {
  ctx_setup
  jig task new T-1 >/dev/null
  ctx_neighbour packages/saas up
  printf 'secret\n' > packages/saas/notes.md
  ctx_link T-1 packages/saas#up
  local root
  root=$(pwd -P)

  # Inside the project, an absolute path is read as the repository-relative
  # one it names, and that is no knowledge document either.
  run jig context acknowledge --task T-1 --files "$root/packages/saas/notes.md"
  assert_eq 1 "$RC"
  assert_contains "$OUT" "not a knowledge document or a linked source: packages/saas/notes.md"

  run jig context acknowledge --task T-1 --files "$root/packages/saas/.ai/workspace/tasks/up/task.md"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "acknowledged 1 document(s) for T-1"
}

test_context_a_link_back_to_the_task_itself_gives_nothing() {
  ctx_setup
  jig task new T-1 >/dev/null
  printf '# design\n' > .ai/workspace/tasks/T-1/design.md
  ctx_link T-1 '.#T-1'

  run jig context resolve --task T-1
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "linked:    .#T-1  unreachable: this is the task itself"
  run jig context pending --task T-1
  assert_not_contains "$OUT" "design.md"
}
