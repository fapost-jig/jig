# cmd_housekeeping — reconcile task workspaces with remote merge state and
# retire what is finished (domains/housekeeping; ADR-0005, ADR-0006).
# Sourced by scripts/jig-bash; defines cmd_housekeeping.
#
# Deterministic and unattended: no LLM (ADR-0001), no prompt, no interactive
# input. It runs from a terminal, from `scripts/jig-session-hook` and from an
# external scheduler with identical semantics, so every decision it makes has
# to be reconstructable afterwards from the log alone.
#
# bash 3.2 compatible: no associative arrays, no ${var,,}, no mapfile.
# shellcheck shell=bash

# Derived remote state is never written into a task `state` file (ADR-0005);
# it lives in these run-scoped globals and in the log.
_HK_VIA=""          # tier that decided the last remote state: forge|ancestry|none
_HK_FORGE_KIND=""   # github|gitlab|none — resolved once per run
_HK_FORGE_PRS=""    # "<head><TAB><base><TAB><state><TAB><head-commit><TAB><url>[<TAB><merge-status>]" lines, fetched once per run (C1); the sixth on GitLab only
_HK_STALE_REMOTE=0  # 1 when the fetch or the forge tier could not answer
_HK_FORGE_TOKEN=""  # github|gitlab|none|failed — the run marker's forge= field
_HK_VERBOSE=0       # 1 with --verbose: also print one decision line per task
_HK_ROWS=""         # "<group>\t<task>\t<note>" per task, printed as the report
_HK_WT_LINE=""      # what _hk_worktree_retire did, as a --verbose line
_HK_WT_NOTE=""      # ... and as a note in the grouped report
_HK_BASE_LOG=""     # "<base>\t<ref>\t<epoch>\t<sha>" reflog of every task base's refs, newest first, read once per run
_HK_WRONG_NOTE=""   # why the last task was flagged wrong-base, as a note in the grouped report
_HK_KEEP_NOTE=""    # why the last closed task without a branch counts as started, as a note in the grouped report
_HK_ROADMAP_OPEN="" # "<spec><TAB><id>" per unchecked roadmap item of every spec in this checkout; read once per run, on the first never-started candidate
_HK_ROADMAP_UNSEEN="" # " <spec> ..." whose open epic has no ref here, so its current roadmap cannot be read; with _HK_ROADMAP_OPEN
_HK_ROADMAP_READ=0  # 1 once _HK_ROADMAP_OPEN has been read
_HK_DEFAULT_BASE="" # git.base_branch, read once per run
_HK_STAGING_BRANCH="" # git.staging_branch on a sound staging flow, empty otherwise; read once per run
_HK_STAGING=""      # "<task><TAB>on|behind" for the tasks on the staging branch (jig_staging_states), once per run
_HK_STAGING_STATE="" # the last task's staging state: on, behind or empty
_HK_DRIFT_ROWS=""   # "<task><TAB><branch><TAB><base><TAB><promote_url>" for the staging drift report, once per run
_HK_LOCK_DIR=""      # the run's own lock directory, once claimed (_hk_lock_acquire); empty otherwise

cmd_housekeeping() {
  jig_require_init
  # shellcheck source=lib/task.sh
  . "$JIG_LIB/task.sh"
  # shellcheck source=lib/forgecache.sh
  . "$JIG_LIB/forgecache.sh"

  local dry=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1; shift ;;
      --verbose) _HK_VERBOSE=1; shift ;;
      *) jig_die "usage: jig housekeeping [--dry-run] [--verbose]" ;;
    esac
  done

  # The report is printed once every task is decided, grouped by outcome:
  # forty identical lines in id order said nothing a person could act on.
  _HK_ROWS=$(mktemp "${TMPDIR:-/tmp}/jig-housekeeping.XXXXXX")
  # shellcheck disable=SC2016 # evaluated at exit, by design
  jig_on_exit '_hk_lock_release "$_HK_LOCK_DIR"'
  jig_cleanup_add "$_HK_ROWS"

  local runtime="$JIG_PROJECT/$JIG_AI_DIR/runtime"
  # Every walk of this path below is `find "$tasks_dir" ...` with no trailing
  # slash, and that is load-bearing. In a worktree the path is a link to the
  # owner's directory (_task_link_workspace), and find descends a symlink
  # named as its starting point only when the slash is written. Without it
  # housekeeping in a borrowing checkout finds no task at all, which is the
  # point: a workspace is purged and its worktree retired by the checkout it
  # was filed in, never by one that borrowed it (ADR-0008).
  local tasks_dir="$JIG_PROJECT/$JIG_AI_DIR/workspace/tasks"

  local trash_ttl abandoned_ttl stale_after
  trash_ttl=$(cfg housekeeping.trash_ttl 7d)
  abandoned_ttl=$(cfg housekeeping.abandoned_ttl 14d)
  stale_after=$(cfg housekeeping.stale_after 60d)
  # Validate all three before touching anything: a typo in config.yaml must
  # fail the run, not silently become "0 days" and expire every trash entry.
  local trash_ttl_days abandoned_ttl_days stale_after_days
  trash_ttl_days=$(( $(jig_duration_seconds "$trash_ttl") / 86400 ))
  abandoned_ttl_days=$(( $(jig_duration_seconds "$abandoned_ttl") / 86400 ))
  stale_after_days=$(( $(jig_duration_seconds "$stale_after") / 86400 ))

  # Two runs at once help nobody: both would fetch, both would walk
  # $tasks_dir and both would purge or log the same tasks. A dry run reads
  # and prints only, so it never contends with anything and takes no lock
  # (this task, minor point from the review).
  if [ "$dry" != 1 ]; then
    mkdir -p "$runtime" 2>/dev/null || true
    if ! _hk_lock_acquire "$runtime/housekeeping-lock"; then
      printf 'another housekeeping run holds this clone; skipping\n'
      return 0
    fi
    # A run writes its log line by line and may move workspaces to trash: one
    # change of the clone, counted once when the run ends, however it ends
    # (jig_revision_bump, common.sh). Registered before the first write.
    jig_on_exit 'jig_revision_bump'
    # Under the lock and before this run's marker, so no other run writes
    # the log while it is rewritten and the run about to start is never cut.
    _hk_log_trim "$runtime/housekeeping.log"
    # A tree a killed write left would hold its branch against a person's `git switch`
    # (adr-20261104-a-write-goes-in-jigs-own-tree).
    # shellcheck source=lib/owntree.sh
    . "$JIG_LIB/owntree.sh"
    ot_sweep
  fi

  _HK_DEFAULT_BASE=$(cfg git.base_branch main)
  _hk_fetch "$dry"
  _hk_check_latest_release "$dry" "$runtime"
  _hk_forge_init
  [ "$dry" = 1 ] || _hk_forge_cache_write
  _hk_base_reflog_init "$tasks_dir"
  _hk_staging_init "$tasks_dir"

  # Finished tasks leave the queue before any workspace is purged: a wait on a
  # closed task is read as met while its state is still here to say so
  # (adr-20261107-a-finished-task-leaves-the-queue). Through `jig queue`, the
  # queue's one writer; a dry run only says what would go. Before this run's
  # marker, so a real run and a dry run both read the merges the last run saw,
  # as `jig queue next` does.
  _hk_queue_prune "$dry"

  # A run boundary in the log. Without it the log is an undifferentiated
  # append-only history, and any reader asking "what does the latest run say"
  # has to guess with a line count — which is how `jig status` came to report
  # one unconsolidated task as three. Its forge= field says whether the run's
  # pull request states came from a forge (github|gitlab), from nowhere
  # (none) or were missing because the forge did not answer (failed): the
  # status page shows `remote=open` only as fresh as that.
  if [ "$dry" != 1 ]; then
    _hk_log "--- run $(jig_now_utc) forge=$_HK_FORGE_TOKEN"
  fi

  local needs_consolidation=0 wrong_base=0 archive_refused=0 found=0 keep_branches="" archive_err
  local reason state_file tid st paused archived_from archived_reason age branch base_commit task_base remote remote_pair via landed released decision action flags dest facts wt retire started

  # Worktrees tasks were started in, from git's own list, read once per run.
  # A task's worktree goes when the task is closed and its branch landed on its
  # own base, or when its workspace goes (ADR-0029 as amended 2026-09-22).
  local worktrees here
  worktrees=$(_task_worktrees)
  # The branch this checkout has out, which `_task_worktrees` leaves out of its
  # list: a task worked on here has no worktree to keep its workspace for it.
  here=$(_task_current_branch)

  if [ -d "$tasks_dir" ]; then
    while IFS= read -r state_file; do
      [ -z "$state_file" ] && continue
      tid=$(basename "$(dirname "$state_file")")
      # A directory that is not a well-formed task id is not ours to touch:
      # report it and never build a path from it (RULES.md, convention-shell).
      if ! _task_valid_id "$tid"; then
        [ "$_HK_VERBOSE" != 1 ] || printf 'skip %s (invalid task id)\n' "$tid"
        printf 'skipped\t%s\t\n' "$tid" >> "$_HK_ROWS"
        continue
      fi
      found=1

      # Before anything is read through the workspace or acted on because of it
      # (a worktree retired, a checkout record kept, a purge): a workspace that
      # is not this repository's own is refused for the whole run. In this
      # shell, not in a $(...), so the refusal ends the run. A dry run writes
      # nothing and is left to report.
      [ "$dry" = 1 ] || _task_guard_write "$tid" "housekeeping"

      st=$(task_state_get "$tid" status)
      paused=$(task_state_get "$tid" paused)
      branch=$(task_state_get "$tid" branch)
      age=$(_hk_task_age_days "$tid")

      base_commit=$(task_state_get "$tid" base_commit)
      task_base=$(jig_task_base "$tid")
      remote_pair=$(_hk_remote_state "$branch" "$base_commit" "$task_base")
      read -r remote via landed <<EOF
$remote_pair
EOF
      _HK_VIA=$via
      _hk_staging_state_of "$tid"

      # A task of an epic that landed on its epic has not reached the default
      # branch yet; its records are kept for the epic's final review
      # (ADR-0040). Asked only where it could matter: a merged task whose base
      # is not the project's.
      released=true
      if [ "$remote" = merged ] && [ "$task_base" != "$_HK_DEFAULT_BASE" ]; then
        released=$(_hk_released "$branch" "$base_commit" "$task_base")
      fi

      archived_from=""
      archived_reason=""
      if [ "$st" = archived ]; then
        archived_from=$(task_state_get "$tid" archived_from)
        archived_reason=$(task_state_get "$tid" archived_reason)
      fi

      # A closed task is `started` unless nothing ever marked a branch for it:
      # no recorded branch or base commit, no ref at the template name, and no
      # pull request from it in the forge's list (a forge that failed keeps it;
      # with none in use, the refs alone decide). Anything less
      # certain counts as started, and _HK_KEEP_NOTE says why it stays.
      # (adr-20261114-a-closed-task-never-started-goes-to-trash)
      started=true
      _HK_KEEP_NOTE=""
      if [ "$st" = consolidated ] && [ -z "$branch" ] && [ -z "$base_commit" ]; then
        _hk_never_started "$tid" && started=false
      fi

      decision=$(housekeeping_decide \
        "$st" "$remote" "$paused" "$age" "$abandoned_ttl_days" "$stale_after_days" "$released" \
        "$archived_from" "$archived_reason" "$started")
      action=${decision%% *}
      flags=${decision#* }
      [ "$flags" = "$decision" ] && flags=""
      # A pull request into staging closed unmerged is no abandoned work when
      # the work is on staging all the same: a landing pushed directly, its
      # pull request closed by hand. Git says where the task stands.
      if [ -n "$_HK_STAGING_STATE" ]; then
        case ",$flags," in
          *",abandoned?,"*)
            flags=",$flags,"
            flags=${flags//",abandoned?,"/,}
            flags=${flags#,}
            flags=${flags%,}
            ;;
        esac
      fi

      # Work that landed on another branch than the task's base. The remote
      # state stays `unknown`, so the policy keeps the workspace; the flag is
      # what tells a person why (ADR-0039).
      _HK_WRONG_NOTE=""
      if [ -n "$landed" ]; then
        flags="${flags:+$flags,}wrong-base"
        wrong_base=1
        if [ "$via" = "forge" ]; then
          _HK_WRONG_NOTE="pull request merged into $landed, not $task_base"
        else
          _HK_WRONG_NOTE="its branch is merged into $landed, not $task_base"
        fi
      fi

      case "$flags" in
        *needs-consolidation*) needs_consolidation=1 ;;
      esac

      # A task's worktree goes when its workspace is purged, and also as soon
      # as the task is closed and its branch landed on its own base — an epic
      # included — whether or not the work has been released yet: the records
      # a phase keeps for the epic's review live in the workspace, not in the
      # worktree (ADR-0029 as amended 2026-09-22, ADR-0040).
      # A worktree that has to stay keeps its workspace too when it is purged.
      # Purging the workspace would leave the worktree's link dangling beside
      # whatever made it stay — and the uncertain direction is always preserve.
      _HK_WT_LINE=""
      _HK_WT_NOTE=""
      retire=0
      reason=""
      [ "$action" = "purge" ] && retire=1
      if [ "$action" = "archive" ]; then
        if [ "$st" = "abandoned" ]; then
          reason="abandoned"
          retire=1
        else
          reason="stale"
          # Nobody abandoned this task, so a worktree or a dirty checkout on its
          # branch may hold work that is still being done: it is reported as
          # stale and left as it is. So is one whose work landed on the wrong
          # base, which the policy could not see, and one whose work is on the
          # staging branch, waiting for its promotion, perhaps for weeks
          # (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-status).
          wt=""
          [ -z "$branch" ] || wt=$(_task_worktree_for "$branch" "$worktrees")
          if [ -n "$wt" ] || [ -n "$landed" ] || [ -n "$_HK_STAGING_STATE" ] \
             || { [ -n "$branch" ] && [ "$branch" = "$here" ] && ! _hk_checkout_keep "$dry" "$tid"; }; then
            action="preserve"
            reason=""
            flags="${flags:+$flags,}STALE_CANDIDATE"
          fi
        fi
      fi
      [ "$st" = "consolidated" ] && [ "$remote" = "merged" ] && retire=1
      if [ "$retire" = 1 ] && [ -n "$branch" ]; then
        wt=$(_task_worktree_for "$branch" "$worktrees")
        if [ -n "$wt" ] && ! _hk_worktree_retire "$dry" "$tid" "$wt"; then
          if [ "$action" = "purge" ]; then
            action="preserve"
            flags="worktree-kept"
          else
            flags="${flags:+$flags,}worktree-kept"
          fi
        elif [ -z "$wt" ] && [ "$action" = "purge" ] && [ "$branch" = "$here" ] \
             && ! _hk_checkout_keep "$dry" "$tid"; then
          action="preserve"
          flags="worktree-kept"
        fi
        if [ "$_HK_VERBOSE" = 1 ] && [ -n "$_HK_WT_LINE" ]; then
          printf '%s\n' "$_HK_WT_LINE"
        fi
      fi

      dest=""
      facts=""
      if [ "$action" = "purge" ]; then
        # Read the facts a measurement needs *before* the workspace moves:
        # after `_hk_purge` the state file is in trash and this task's class
        # and age exist nowhere else (jig measure, ADR-0006).
        facts=$(_hk_task_facts "$tid")
        if [ "$dry" = 1 ]; then
          dest=$(_hk_trash_dest "$tid")
        else
          dest=$(_hk_purge "$tid")
        fi
      fi

      # The only writer of `archived` is the task domain's; housekeeping asks it
      # and never writes the state itself. The workspace stays where it is
      # (adr-20261027-a-task-nobody-finished-is-archived-not-purged).
      # A refusal there is one task's, not the run's: the writer dies, so it is
      # asked in a subshell, and a task it refused is kept and reported while
      # the run goes on to the rest, its report and its log. Its exit status is
      # not the proof: errexit is off in a tested command, so a failed write
      # inside would go unnoticed. The state it leaves is asked instead.
      if [ "$action" = "archive" ] && [ "$dry" != 1 ]; then
        archive_err=$( (_task_archive "$tid" "$reason") 2>&1 >/dev/null) || true
        if [ "$(task_state_get "$tid" status)" != archived ]; then
          [ -n "$archive_err" ] || archive_err="its state was not written"
          printf 'housekeeping: %s was not archived: %s\n' "$tid" "${archive_err#jig: error: }" >&2
          action="preserve"
          reason=""
          archive_refused=1
        fi
      fi

      # A workspace that stays keeps its branch: ancestry, the epic's final
      # review and the person still read it. It keeps its base too, which may
      # be another task's branch (ADR-0026). One the run purged lets its branch
      # go (_hk_branch_sweep, adr-20261007-a-merged-branch-leaves-with-its-work).
      if [ "$action" != "purge" ]; then
        keep_branches="$keep_branches$branch
$(_hk_task_branch_name "$tid")
$task_base
"
      fi

      _hk_report "$dry" "$tid" "$st" "$remote" "$action" "$flags" "$dest" "$facts" "$reason"
      _hk_record "$tid" "$st" "$remote" "$action" "$flags" "$age" \
        "$abandoned_ttl_days" "$branch" "$base_commit" "$task_base"
    done < <(find "$tasks_dir" -mindepth 2 -maxdepth 2 -name state -type f 2>/dev/null | LC_ALL=C sort)
  fi

  # The report is for a person; every decision it describes is already made
  # and logged. A failure to print it must not stop trash expiry, the stamp or
  # exit code 3 from happening.
  _hk_print_report "$dry" "$trash_ttl_days" \
    || jig_warn "housekeeping: could not print the report; the decisions are in .ai/runtime/housekeeping.log"
  [ "$found" = 1 ] || printf 'no task workspaces\n'
  # The staging drift report is a fact for the person, like the report: a
  # failure to work it out must not stop the rest of the run either.
  _hk_staging_drift \
    || jig_warn "housekeeping: the staging drift report failed; the rest goes on"

  _hk_branch_sweep "$dry" "$keep_branches"

  _hk_trash_expire "$dry" "$trash_ttl_days"

  [ "$_HK_STALE_REMOTE" = 1 ] && printf 'stale-remote: remote state could not be refreshed\n'

  if [ "$dry" = 1 ]; then
    printf 'dry run: nothing was changed\n'
    return 0
  fi

  mkdir -p "$runtime"
  : > "$runtime/last-housekeeping"

  # The status page shows this run's flags and pull requests, and a run is
  # also when its cached counts are refreshed: a full redraw, when there is a
  # page at all. Never changes this command's output or exit code.
  jig_status_page_touch --full

  # Exit 3, not 1: a hook or a cron job must be able to tell "someone has to
  # consolidate this" from "the command crashed" (jig_die uses 1), and 2 is
  # already `task current`'s ambiguity code (domains/housekeeping).
  if [ "$needs_consolidation" = 1 ]; then
    printf 'action needed: consolidate the tasks flagged needs-consolidation\n'
  fi
  if [ "$wrong_base" = 1 ]; then
    printf 'action needed: check the tasks flagged wrong-base; their work landed outside their base\n'
  fi
  if [ "$archive_refused" = 1 ]; then
    printf 'action needed: a task could not be archived; the reason is above\n'
  fi
  if [ "$needs_consolidation" = 1 ] || [ "$wrong_base" = 1 ] || [ "$archive_refused" = 1 ]; then
    return 3
  fi
  return 0
}

# _hk_queue_prune <dry> — `jig queue prune` (`--dry-run` on a dry run), its
# lines printed when it took anything out; a refusal is warned about and never
# fails the run. Nothing is asked of a clone with no queue.
_hk_queue_prune() {
  local out rc=0 args=""
  [ -f "$(jig_queue_file)" ] || return 0
  [ "$1" != 1 ] || args=--dry-run
  out=$(JIG_INTERNAL_REDRAW=1 "$JIG_SELF" queue prune ${args:+"$args"} 2>&1) || rc=$?
  if [ "$rc" -ne 0 ]; then
    jig_warn "housekeeping: the queue was not pruned: ${out#jig: error: }"
    return 0
  fi
  case "$out" in
    'queue: no finished task to take out') ;;
    *) printf '%s\n' "$out" ;;
  esac
  return 0
}

# --- policy ------------------------------------------------------------------

# housekeeping_decide <status> <remote> <paused> <age_days> <abandoned_ttl_days>
#                     <stale_after_days> [released] [archived_from] [archived_reason] [started]
# Print "<action> [flags]" where action is purge|preserve|archive and flags is a
# comma-separated subset of needs-consolidation, abandoned?, base-unreleased,
# STALE_CANDIDATE. `released` (default true) is false for a task merged into a
# base that has not reached the default branch yet — a phase of an open epic:
# closed and merged, it is kept rather than purged (ADR-0040).
# `archived_from` and `archived_reason` are an archived task's state keys of
# those names; they decide whether its merge still asks for consolidation.
# `started` (default true) is false for a task that never had a branch: a
# closed one has no change whose landing could be unknown, so the person's
# close is the decision and its workspace is purged rather than kept forever.
#
# `archive` is for work nobody finished: an abandoned task past its TTL, or an
# active/ready one untouched past stale_after with no flag and no pull request.
# The reason (abandoned|stale) is the caller's to derive from the status. The
# caller may still refuse a stale archive where a worktree holds the task's
# work; the decision stays pure and says only what age and state allow.
#
# A pure function of its strings: no filesystem, no git, no config. That is
# what makes the domains/housekeeping policy table exhaustively testable, and it is the reason
# the destructive decision is separated from the destructive act.
housekeeping_decide() {
  local status="$1" remote="$2" paused="$3" age="$4" abandoned_ttl="$5" stale_after="$6"
  local released="${7:-true}" archived_from="${8:-}" archived_reason="${9:-}"
  local started="${10:-true}"
  local action="preserve" flags="" settled=false

  # An archived task whose fate a person already decided — abandoned before it
  # was archived, or absorbed by another task — has nothing to consolidate,
  # like an abandoned one.
  if [ "$archived_from" = abandoned ] || [ "$archived_reason" = absorbed ]; then
    settled=true
  fi

  case "$status:$remote" in
    consolidated:merged)
      if [ "$released" = true ]; then
        action="purge"
      else
        flags="base-unreleased"
      fi
      ;;
    consolidated:unknown)
      if [ "$started" = false ]; then action="purge"; fi
      ;;
    active:merged|ready:merged)
      flags="needs-consolidation"
      ;;
    # Already abandoned: "abandoned?" would ask a question that has been
    # answered.
    abandoned:closed) ;;
    # Archived unfinished — stale, or by hand from active/ready — its merge
    # means the work landed after all with nobody's knowledge decision, and a
    # person has to consolidate it. Archived from `abandoned`, or `absorbed` by
    # another task, the question was answered when it was set aside: like
    # abandoned:merged, nothing to consolidate. Unknown keys keep the flag
    # (adr-20261027-a-task-nobody-finished-is-archived-not-purged, amended
    # 2026-11-06). A closed pull request is no question to ask of a task
    # already set aside.
    archived:merged)
      [ "$settled" = true ] || flags="needs-consolidation"
      ;;
    archived:closed) ;;
    *:closed)
      flags="abandoned?"
      ;;
  esac

  # A merged task that was paused before consolidation still needs
  # consolidating: pause is orthogonal to status (ADR-0012) and never
  # suppresses a flag. An abandoned task has nothing to consolidate, whatever
  # its branch did — five abandoned, paused tasks on this repository were
  # flagged on every run, and made exit code 3 mean nothing.
  if [ "$paused" = "true" ] && [ "$remote" = "merged" ]; then
    case "$status" in
      consolidated | abandoned) ;;
      archived) [ "$settled" = true ] || flags="needs-consolidation" ;;
      *) flags="needs-consolidation" ;;
    esac
  fi

  # `abandoned` is the one status whose end is driven by a TTL rather than by
  # remote state, because a closed PR gives the workspace no other end. The end
  # is the archive, not the trash: nobody finished the work, so the workspace
  # stays readable (adr-20261027-a-task-nobody-finished-is-archived-not-purged).
  if [ "$status" = "abandoned" ] && [ "$age" -gt "$abandoned_ttl" ]; then
    action="archive"
    flags=""
  fi

  # An unfinished task untouched past stale_after, with nothing else to say
  # about it, is set aside the same way. Any flag, or a pull request in any
  # state, means the lifecycle has something to say and age does not decide.
  if [ "$action" = "preserve" ] && [ -z "$flags" ] && [ "$age" -gt "$stale_after" ]; then
    case "$status:$remote" in
      active:unknown | ready:unknown) action="archive" ;;
    esac
  fi

  # Reported, never acted on: age is a hint, semantic lifecycle has priority
  # over TTL (domains/housekeeping). An archived task is already set aside.
  if [ "$age" -gt "$stale_after" ] && [ "$action" = "preserve" ] && [ "$status" != "archived" ]; then
    if [ -n "$flags" ]; then
      flags="$flags,STALE_CANDIDATE"
    else
      flags="STALE_CANDIDATE"
    fi
  fi

  if [ -n "$flags" ]; then
    printf '%s %s\n' "$action" "$flags"
  else
    printf '%s\n' "$action"
  fi
}

# --- remote state ------------------------------------------------------------

# _hk_remote_state <branch> <base_commit> <base> — print "<state> <via>
# [<landed-on>]" where state is merged|open|closed|unknown, via is the tier that
# decided it (domains/housekeeping), and <landed-on> — present only with
# `unknown` — names the branch the work was merged into instead of <base>
# (the wrong-base flag, ADR-0039). There is no fifth state: work in the wrong
# place is as unknown to the policy as work nowhere.
#
# Both values are printed rather than one of them assigned to a global,
# because every caller reads this through `$(...)` and a subshell would
# discard the assignment — the log would then report a tier that never ran.
_hk_remote_state() {
  local branch="$1" base_commit="${2:-}" base="${3:-}" state default

  if [ -z "$branch" ] || [ "$branch" = "detached" ]; then
    # `detached` is task.sh:100's fallback when HEAD is not on a branch, not a
    # ref name: there is nothing to resolve and nothing to infer from.
    printf 'unknown none\n'
    return 0
  fi

  [ -n "$base" ] || base=$(cfg git.base_branch main)

  state=$(_hk_forge_state "$branch" "$base")
  case "$state" in
    '') ;;
    wrong-base\ *)
      printf 'unknown forge %s\n' "${state#wrong-base }"
      return 0
      ;;
    *)
      printf '%s forge\n' "$state"
      return 0
      ;;
  esac

  state=$(_hk_ancestry_state "$branch" "$base_commit" "$base")
  if [ "$state" = "merged" ]; then
    printf 'merged ancestry\n'
    return 0
  fi

  # Without a forge the one wrong place git can show is the project's base: a
  # task of another base whose branch is merged there. Asked only while the
  # task's own base still resolves — with it gone, "not on the base" is
  # nothing more than "the base is not here". And only with a fork point: without
  # one, a branch that never moved reads as merged into anything it came from.
  default=$(cfg git.base_branch main)
  if [ -n "$base_commit" ] && [ "$base" != "$default" ] && [ -n "$(jig_base_ref "$base")" ] \
     && [ "$(_hk_ancestry_state "$branch" "$base_commit" "$default")" = "merged" ]; then
    printf 'unknown ancestry %s\n' "$default"
    return 0
  fi

  printf 'unknown none\n'
}

# _hk_released <branch> <base_commit> <base> — true|false: whether the work of a
# task merged into <base> has also reached the default branch. Forge first: a
# merged pull request from <base> into the default branch. Then ancestry of the
# task's own branch against the default branch, which sees a merge commit and
# a rebase of the epic but not a squash — a squashed epic reads as not
# released, and its phases' workspaces stay (ADR-0040; when uncertain,
# preserve).
_hk_released() {
  local branch="$1" base_commit="$2" base="$3" default="$_HK_DEFAULT_BASE"
  [ -n "$default" ] || default=$(cfg git.base_branch main)
  if [ "$base" = "$default" ]; then
    printf 'true\n'
    return 0
  fi
  if [ "$_HK_FORGE_KIND" != none ] && [ -n "$_HK_FORGE_PRS" ] \
     && printf '%s\n' "$_HK_FORGE_PRS" | awk -F '\t' -v h="$base" -v b="$default" '
          $1 == h && $2 == b && tolower($3) == "merged" { found = 1 }
          END { exit !found }'; then
    printf 'true\n'
    return 0
  fi
  if [ "$(_hk_ancestry_state "$branch" "$base_commit" "$default")" = merged ]; then
    printf 'true\n'
    return 0
  fi
  printf 'false\n'
}

# _hk_lock_ttl — how long a claimed lock still counts as live without a
# reachable pid behind it (the backstop `jig_verify_busy_holder` also uses
# for `jig verify`, common.sh). A run here does one fetch, one forge call and
# one walk of the task directory — minutes, not the long test suites verify
# waits out — so an hour is generous headroom, and there is no
# `housekeeping.busy_ttl` to configure: this lock is the review's minor
# point, not a new surface to tune.
_hk_lock_ttl() { printf '3600\n'; }

# _hk_lock_acquire <dir> — claim the run for this process alone, or say no.
#
# Non-blocking, unlike `jig verify`'s busy record: nobody is waiting on
# housekeeping to finish (it runs detached off the session hook,
# jig-session-hook), so a run that finds the lock held just skips instead of
# queuing — whichever run got there first will do the same work either way.
#
# Creating `busy/run` exclusively is the claim (jig_claim_file,
# adr-20261023-a-claim-is-an-exclusive-create), the same idiom `_verify_busy_claim` uses in
# verify.sh — not shared with it, because one command library never sources
# another (ARCHITECTURE.md); `jig_verify_busy_holder` (common.sh) is shared,
# and reads the same "checkout: / pid: " shape this writes, so liveness is
# checked once, in one place. A record whose pid is no longer alive, or that
# has outlived the ttl, is reclaimed. A directory that plain will not
# `mkdir` (a read-only clone root, a permission this agent lacks) is not a
# reason to refuse to run: fail open, exactly as `_verify_busy_acquire` does.
_hk_lock_acquire() {
  local dir="$1"
  # `busy/run` is the claim; `$dir` and `busy/` are only its containers and may
  # be made ahead of time by anyone, same as `mkdir -p` everywhere else here.
  mkdir -p "$dir" 2>/dev/null || true
  if mkdir -p "$dir/busy" 2>/dev/null && jig_claim_file "$dir/busy/run"; then
    printf 'checkout: %s\npid: %s\n' "$JIG_PROJECT" "$$" > "$dir/busy/run" 2>/dev/null || true
    _HK_LOCK_DIR="$dir"
    return 0
  fi
  if [ -d "$dir/busy" ]; then
    if jig_verify_busy_holder "$dir" "$(_hk_lock_ttl)" >/dev/null 2>&1; then
      return 1
    fi
    rm -f "$dir/busy/run" 2>/dev/null || true
    rmdir "$dir/busy" 2>/dev/null || true
  fi
  if mkdir -p "$dir/busy" 2>/dev/null && jig_claim_file "$dir/busy/run"; then
    printf 'checkout: %s\npid: %s\n' "$JIG_PROJECT" "$$" > "$dir/busy/run" 2>/dev/null || true
    _HK_LOCK_DIR="$dir"
    return 0
  fi
  # Lost the reclaim race to a neighbour, or the filesystem itself refuses:
  # run anyway rather than refuse (see above).
  return 0
}

# _hk_lock_release <dir> — give the record back. Only ever removes the exact
# path this run built (RULES.md): no `rm -rf` on anything computed elsewhere,
# and nothing happens for a run that never held the lock (dry runs, or a run
# that found it already held).
_hk_lock_release() {
  local dir="$1"
  [ -n "$dir" ] || return 0
  case "$dir" in
    */"$JIG_AI_DIR"/runtime/housekeeping-lock) ;;
    *) return 0 ;;
  esac
  rm -f "$dir/busy/run" 2>/dev/null || true
  rmdir "$dir/busy" 2>/dev/null || true
  return 0
}

# _hk_fetch <dry> — refresh remote refs once per run when allowed.
# `--no-prune`, whatever fetch.prune says: an origin/ ref is the upstream
# `git branch -d` compares a squash-merged branch against, so it stays until
# the branch sweep has used it (adr-20261007-a-merged-branch-leaves-with-its-work). A failure
# is not fatal: the run continues on local state and says so (domains/housekeeping).
#
# GIT_TERMINAL_PROMPT=0 and GIT_SSH_COMMAND (jig_git_batch_ssh, common.sh):
# this runs from the session hook, detached and unattended (jig-session-hook)
# — nobody is at the terminal to answer a credential prompt, so a remote that
# would ask for one must fail this fetch instead of hanging it forever
# (fetch-never-waits-for-a-prompt).
_hk_fetch() {
  local dry="$1"
  if ! cfg_bool housekeeping.fetch true; then
    return 0
  fi
  if [ "$dry" = 1 ]; then
    return 0
  fi
  if ! git -C "$JIG_PROJECT" rev-parse --verify --quiet HEAD >/dev/null 2>&1; then
    return 0
  fi
  if ! git -C "$JIG_PROJECT" remote get-url origin >/dev/null 2>&1; then
    return 0
  fi
  jig_git_origin_account housekeeping read
  if ! jig_git_origin fetch --quiet --no-prune origin >/dev/null 2>&1; then
    _HK_STALE_REMOTE=1
  fi
  return 0
}

# _hk_check_latest_release <dry> <runtime> — the newest jig release, written
# to .ai/runtime/latest-release so `jig status` can name it without a
# network call of its own (task status-says-a-newer-jig-exists: "человек
# узнаёт о вышедшей версии jig, не запуская jig doctor"). Doctor already asks
# this same question of the global framework checkout on demand; this is the
# unattended, once-a-cadence twin of that check, for the audience that never
# runs doctor.
#
# Gated on housekeeping.fetch exactly like _hk_fetch above (no new config
# key, per the task's own boundary), and skipped on a dry run for the same
# reason _hk_fetch is: a dry run reads and prints only. Nothing here can fail
# the run — a network hiccup is recorded as "failed", honestly, rather than
# raised (jig_check_newest_release's own contract, common.sh): the file never
# claims "up to date" without having actually heard so, and `jig status`
# (_status_latest_release_available) treats "failed" exactly like "no file".
_hk_check_latest_release() {
  local dry="$1" runtime="$2"
  if ! cfg_bool housekeeping.fetch true; then
    return 0
  fi
  if [ "$dry" = 1 ]; then
    return 0
  fi
  mkdir -p "$runtime" 2>/dev/null || return 0
  jig_release_check_record "$runtime/latest-release" || true
  return 0
}

# _hk_forge_init — resolve which forge CLI to use (jig_forge_kind, common.sh)
# and pull every pull request in one call (alternatives.md C1). One network
# call per run, not per task: this command may fire at the start of every
# agent session.
#
# One row per pull request: `<head>\t<base>\t<state>\t<head-commit>\t<url>`.
# The fourth column is read by the branch sweep (_hk_branch_sweep), as the
# commit a merged branch may be deleted at on origin; a row without it never
# deletes anything there. The fourth and fifth go into the forge cache, where
# `jig status` names an upgrade's pull request by them (lib/forgecache.sh).
_hk_forge_init() {
  _HK_FORGE_PRS=""
  _HK_FORGE_KIND=$(jig_forge_kind) || exit 1
  _HK_FORGE_TOKEN=$_HK_FORGE_KIND

  case "$_HK_FORGE_KIND" in
    github)
      jig_gh_prepare housekeeping
      _HK_FORGE_PRS=$(jig_gh pr list --state all --limit 200 \
        --json headRefName,baseRefName,state,headRefOid,url \
        --jq '.[] | "\(.headRefName)\t\(.baseRefName)\t\(.state)\t\(.headRefOid)\t\(.url)"' 2>/dev/null || printf '__failed__')
      ;;
    gitlab)
      # A row needs a branch and a state; jig_glab_fields (common.sh) splits
      # glab's compact array into its top-level objects (nested assignee and
      # reviewer objects stay inside theirs) and drops objects without a source
      # branch. The merge request's own web_url, not its author's, which comes
      # first.
      # 100, GitLab's largest page, where glab's own default is 30: an upgrade
      # merge request behind 30 newer ones would drop out of the forge cache,
      # which this list replaces whole (GitHub's list asks for 200).
      _HK_FORGE_PRS=$(glab mr list --all --per-page 100 --output json 2>/dev/null \
        | jig_glab_fields source_branch target_branch state sha web_url@/merge_requests/ detailed_merge_status \
        | awk -F '\t' '$3 != ""' \
        || printf '__failed__')
      ;;
    *) return 0 ;;
  esac

  if [ "$_HK_FORGE_PRS" = "__failed__" ]; then
    # The tier is abandoned for the whole run rather than retried per task:
    # a forge that failed once will fail 40 times, slowly.
    _HK_FORGE_PRS=""
    _HK_FORGE_KIND="none"
    _HK_FORGE_TOKEN="failed"
    _HK_STALE_REMOTE=1
    return 0
  fi
  return 0
}

# _hk_forge_ci — one row per open pull request on GitHub, for the forge cache:
#   `<head>\t<base>\t<ci>\t<mergeable>\t<head-commit>\t<url>\t<review>\t<waiting_for>`
# `-` for a field the forge did not say; nothing on another forge or when gh
# does not answer. <mergeable> is gh's word (MERGEABLE, CONFLICTING, UNKNOWN),
# asked in the same call: the staging drift report names a promotion the forge
# calls conflicting (jig_staging_drift). <head-commit> and <url> let a pull
# request older than the newest 200 the first list holds still get its row
# (_hk_forge_cache_write). <review> is approved|changes|waiting|none, or `-`
# when the forge's decision was not one jig_pr_approval_github_v knows;
# <waiting_for> the reviewers still requested, comma-separated.
#
# A second list call, asked only when the cache is written. Asked in the first
# call for all 200, the check rollup made it about six times slower (13 s and
# 680 KB against 2 s, measured on this repository on 2026-10-15); for the open
# ones alone it costs about 1 s, and the review fields (reviewDecision,
# latestReviews, reviewRequests), asked in this same call, leave that as it was
# (1.0 to 1.1 s, measured 2026-11-14). A merged or closed pull request's checks
# and review are not asked. GitLab's list carries neither a pipeline nor an
# approval, so its CI stays unknown rather than cost a call per merge request;
# its reviews are asked one merge request at a time (_hk_forge_gitlab_reviews).
#
# The checks are read into one word the way `task ship` reads them
# (_jig_ship_checks_github, common.sh, through `gh pr checks`): a check re-run
# counts once, at its newest run, as gh keeps only that one per workflow and
# name; a skipped or neutral check counts as neither, a cancelled one as
# failed, anything unfinished as pending. red, pending, green, or none when no
# check ran. gh's own --jq, not jq (ADR-0002), with no "/" in it (not even
# "//": Git Bash may take such an argument for a path; tests/gh.t.sh guards it).
# The filter hands over the review's raw words and the decision is made in the
# shell, once, in jig_pr_approval_github_v, where `task pr-status` and
# `task land` make it too.
_hk_forge_ci() {
  [ "$_HK_FORGE_KIND" = github ] || return 0
  local out h b c m oid url dec reviews pending rv w t=$'\t'
  # shellcheck disable=SC2016 # $c is the --jq expression's variable, not the shell's
  out=$(jig_gh pr list --state open --limit 200 \
    --json headRefName,baseRefName,statusCheckRollup,mergeable,headRefOid,url,reviewDecision,latestReviews,reviewRequests \
    --jq '.[] | [(if .statusCheckRollup == null then [] else .statusCheckRollup end)
          | group_by([(if .workflowName == null then "" else .workflowName end), (if .name != null then .name elif .context != null then .context else "" end)])[]
          | max_by(if .startedAt != null then .startedAt elif .completedAt != null then .completedAt else "" end)
          | if .__typename == "StatusContext" then
              (if .state == "SUCCESS" then "pass"
               elif .state == "ERROR" or .state == "FAILURE" then "fail"
               else "pending" end)
            elif .status != "COMPLETED" then "pending"
            elif .conclusion == "SUCCESS" then "pass"
            elif .conclusion == "SKIPPED" or .conclusion == "NEUTRAL" then "skip"
            elif .conclusion == "FAILURE" or .conclusion == "ERROR" or .conclusion == "TIMED_OUT"
              or .conclusion == "ACTION_REQUIRED" or .conclusion == "CANCELLED" then "fail"
            else "pending" end] as $c
        | "\(.headRefName)\t\(.baseRefName)\t\(
            if any($c[]; . == "fail") then "red"
            elif any($c[]; . == "pending") then "pending"
            elif any($c[]; . == "pass") then "green"
            else "none" end)\t\(.mergeable | if . == null or . == "" then "-" else . end)\t\(.headRefOid | if . == null or . == "" then "-" else . end)\t\(.url | if . == null or . == "" then "-" else . end)\t\(.reviewDecision | if . == null or . == "" then "-" else . end)\t\([.latestReviews[]?.state] | join(",") | if . == "" then "-" else . end)\t\([.reviewRequests[]? | (if .login then .login elif .slug then .slug else .name end) | select(. != null)] | join(",") | if . == "" then "-" else . end)"' 2>/dev/null) || return 0
  # One row per line, read in this shell: no process per pull request. A row
  # with no decision field (a shorter one) carries no review.
  while IFS="$t" read -r h b c m oid url dec reviews pending; do
    [ -n "$h" ] || continue
    pending=${pending%$'\r'}
    rv="-"
    w="-"
    if [ -n "$dec" ]; then
      [ "$dec" != "-" ] || dec=""
      [ "$reviews" != "-" ] || reviews=""
      [ "$pending" != "-" ] || pending=""
      jig_pr_approval_github_v rv "$dec" "$reviews" "$pending"
      case "$rv" in
        approved | changes | none) ;;
        waiting) w=$pending ;;
        *) rv="-" ;;
      esac
    fi
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$h" "$b" "${c:--}" "${m:--}" "${oid:--}" "${url:--}" "$rv" "$w"
  done <<EOF
$out
EOF
  return 0
}

# _hk_forge_gitlab_reviews — `<head>\t<staging branch>\t<review>\t<waiting_for>\t<reviewed_at>`
# for every open merge request into the staging branch, on a GitLab project on
# the staging flow; nothing otherwise. GitLab's list carries no approvals, so
# asking is one call of jig_pr_approval_v (approvals and the merge request
# itself) per merge request, never for one that is not open into the staging
# branch. <reviewed_at> is when that call was made. A merge request whose
# cached row holds a review at the same head commit, asked less than
# _HK_REVIEW_REUSE_SECS ago by its own <reviewed_at> (not the row's fetched_at,
# which every run renews), is not asked again: its row and its old stamp are
# carried forward, so a run over unchanged merge requests makes no call of its
# own and a reused review is at most that old. Called before the cache is
# written, so the cache read here is the previous run's.
_HK_REVIEW_REUSE_SECS=900
_hk_forge_gitlab_reviews() {
  [ "$_HK_FORGE_KIND" = gitlab ] || return 0
  local st rows h url sha rv pend t=$'\t' cache now now_iso at heard reuse
  st=$(jig_staging_in_use) || return 0
  [ -n "$st" ] || return 0
  rows=$(printf '%s\n' "$_HK_FORGE_PRS" | awk -F '\t' -v st="$st" "$_HK_PR_STATE_AWK"'
    $1 != "" && $2 == st && prstate($3) == "open" && $5 != "" { print $1 "\t" $5 "\t" $4 }')
  [ -n "$rows" ] || return 0
  cache=$(forgecache_read)
  jig_now_epoch_v now
  jig_now_utc_v now_iso
  while IFS="$t" read -r h url sha; do
    [ -n "$h" ] || continue
    reuse=""
    at=$now_iso
    if [ -n "$cache" ] && [ -n "$sha" ] && [ "$sha" != "-" ]; then
      forgecache_entry "$cache" "$h" "$st"
      case "$_FORGECACHE_REVIEW" in
        approved | changes | waiting | none)
          if [ "$_FORGECACHE_COMMIT" = "$sha" ] && [ "$_FORGECACHE_STATE" = open ] && [ -n "$_FORGECACHE_REVIEWED_AT" ]; then
            heard=$(jig_utc_epoch "$_FORGECACHE_REVIEWED_AT")
            if [ -n "$heard" ] && [ $((now - heard)) -ge 0 ] && [ $((now - heard)) -lt "$_HK_REVIEW_REUSE_SECS" ]; then
              reuse=1
              rv=$_FORGECACHE_REVIEW
              pend=$_FORGECACHE_WAITING
              at=$_FORGECACHE_REVIEWED_AT
            fi
          fi ;;
      esac
    fi
    [ -n "$reuse" ] || jig_pr_approval_v rv pend "$url"
    case "$rv" in
      approved | changes | none) printf '%s\t%s\t%s\t-\t%s\n' "$h" "$st" "$rv" "$at" ;;
      waiting) printf '%s\t%s\t%s\t%s\t%s\n' "$h" "$st" "$rv" "${pend:--}" "$at" ;;
    esac
  done <<EOF
$rows
EOF
  return 0
}

# _HK_PR_STATE_AWK — the awk function that reads a forge's word for a pull
# request's state as open, merged or closed (empty for any other), shared by
# _hk_forge_state and the forge cache so the two cannot read a state apart.
_HK_PR_STATE_AWK='
  function prstate(s) {
    s = tolower(s)
    if (s == "opened") return "open"
    if (s == "locked") return "closed"
    if (s == "open" || s == "merged" || s == "closed") return s
    return ""
  }'

# _hk_forge_cache_write — keep what this run heard from the forge in the forge
# cache (lib/forgecache.sh) for the reads that never ask it: one line per pull
# request, `<head>\t<base>\t<state>\t<ci>\t<fetched_at>\t<head-commit>\t<url>\t<mergeable>\t<review>\t<waiting_for>[\t<reviewed_at>]`,
# the state normalised
# as _hk_forge_state normalises it. An open pull request the open list has and
# the list of all lacks (older than its newest 200) gets its own row after the
# others. <review> and <waiting_for> are kept for open pull requests only: all
# of them on GitHub, the ones into the staging branch on GitLab
# (_hk_forge_ci, _hk_forge_gitlab_reviews). Only after a list the forge
# answered: a run without a forge or with a failed one leaves the last cache as
# it is, every entry still carrying the time it was heard. Never fails the run.
_hk_forge_cache_write() {
  local at rows ci reviews
  case "$_HK_FORGE_KIND" in
    github | gitlab) ;;
    *) return 0 ;;
  esac
  forgecache_owned || return 0
  ci=$(_hk_forge_ci)
  reviews=$(_hk_forge_gitlab_reviews)
  jig_now_utc_v at
  # One stream, each line tagged with the list it came from: the checks first
  # (C, GitHub's open list), then the reviews GitLab was asked for (R), so
  # every pull request row can be joined to them in one pass.
  rows=$({
    printf '%s\n' "$ci" | awk '$0 != "" { print "C\t" $0 }'
    printf '%s\n' "$reviews" | awk '$0 != "" { print "R\t" $0 }'
    printf '%s\n' "$_HK_FORGE_PRS" | awk '$0 != "" { print "P\t" $0 }'
  } | awk -F '\t' -v at="$at" "$_HK_PR_STATE_AWK"'
    BEGIN { rat[""] = "" }
    function word(r) { return r == "approved" || r == "changes" || r == "waiting" || r == "none" }
    function row(h, b, s, c, hc, u, m, key,    r, w, x) {
      if (c != "green" && c != "red" && c != "pending" && c != "none") c = "-"
      if (hc !~ /^[0-9a-f]+$/) hc = "-"
      if (u == "" || u ~ /[[:space:]]/ || u == "null") u = "-"
      r = "-"; w = "-"
      if (s == "open" && (key in rv) && word(rv[key])) {
        r = rv[key]
        if (r == "waiting" && wf[key] != "" && wf[key] != "-") w = wf[key]
      }
      x = ""
      if (r != "-" && (key in rat) && rat[key] != "") x = "\t" rat[key]
      print h "\t" b "\t" s "\t" c "\t" at "\t" hc "\t" u "\t" m "\t" r "\t" w x
    }
    function mword(w) {
      w = tolower(w)
      if (w == "conflicting" || w == "conflict") return "conflicting"
      if (w == "mergeable") return "mergeable"
      return "-"
    }
    $1 == "C" {
      if (NF >= 4 && !(($2 FS $3) in ci)) {
        k = $2 FS $3
        ci[k] = $4; mg[k] = $5; co[k] = $6; cu[k] = $7; rv[k] = $8; wf[k] = $9
        order[++n] = k; ch[n] = $2; cb[n] = $3
      }
      next
    }
    $1 == "R" {
      if (NF >= 4 && !(($2 FS $3) in rv)) { rv[$2 FS $3] = $4; wf[$2 FS $3] = $5; rat[$2 FS $3] = $6 }
      next
    }
    $1 == "P" && NF >= 4 && $2 != "" && $3 != "" {
      s = prstate($4)
      if (s == "") next
      k = $2 FS $3
      c = "-"
      if (s == "open" && (k in ci)) { c = ci[k]; seen[k] = 1 }
      # Whether the forge can merge it: GitHub'"'"'s word from the checks
      # call, GitLab'"'"'s detailed_merge_status from the list; `-` for a pull
      # request that is not open and a word that says neither.
      m = "-"
      if (s == "open") m = mword((k in mg) ? mg[k] : $7)
      row($2, $3, s, c, $5, $6, m, k)
      next
    }
    END {
      for (i = 1; i <= n; i++) {
        k = order[i]
        if (k in seen) continue
        row(ch[i], cb[i], "open", ci[k], co[k], cu[k], mword(mg[k]), k)
      }
    }') || return 0
  forgecache_write "$rows"
}

# _hk_forge_state <branch> <base> — merged|open|closed from the newest pull
# request of <branch> into <base>; `wrong-base <other>` when there is none but
# one into another branch was merged; nothing otherwise (fall through to
# ancestry). A pull request into another base is not the task's landing —
# that is how a phase merged into `main` instead of its epic, or stacked on
# another phase's branch, would read as done (ADR-0039).
_hk_forge_state() {
  local branch="$1" base="$2" line
  [ "$_HK_FORGE_KIND" = "none" ] && return 0
  [ -n "$_HK_FORGE_PRS" ] || return 0

  # On the staging flow a pull request merged into the staging branch is the
  # flow's own step, not work landed in the wrong place: it is passed over
  # here, and the task's staging state says where it stands (ADR-0039 as
  # amended 2026-11-11). The newest one into the staging branch that is
  # still open, or was closed unmerged, is the task's pull request while it has
  # none into its base: a staging `task ship` leaves exactly that, and it must
  # keep the task as an open pull request into the base would. Off that flow
  # no base is named so.
  # The awk below reads to the end of its pipe, with a flag in place of an
  # early quit, so the writer is never left to SIGPIPE under pipefail
  # (conventions/shell.md).
  line=$(printf '%s\n' "$_HK_FORGE_PRS" | awk -F'\t' -v b="$branch" -v base="$base" -v st="$_HK_STAGING_BRANCH" "$_HK_PR_STATE_AWK"'
    !found && $1 == b && $2 == base { print prstate($3); found = 1 }
    !found && $1 == b && st != "" && $2 == st && !seen_st { seen_st = 1; s = prstate($3); if (s == "open" || s == "closed") staged = s }
    !found && $1 == b && other == "" && (st == "" || $2 != st) && prstate($3) == "merged" { other = $2 }
    END {
      if (found) exit
      if (staged != "") print staged
      else if (other != "") print "wrong-base " other
    }')
  [ -n "$line" ] || return 0
  printf '%s\n' "$line"
}

# _hk_ancestry_state <branch> <base_commit> <base> — merged|unknown, judged
# against <base> as jig_base_ref resolves it.
#
# Deliberately narrower than domains/housekeeping (design.md §2): git knows whether work
# landed and knows nothing about pull requests, so "not an ancestor" is not
# evidence of an open PR. The housekeeping policy gives `open` and `unknown` the same
# action, so this costs no behaviour and keeps the report honest.
_hk_ancestry_state() {
  local branch="$1" base_commit="${2:-}" base_name="${3:-}" base tip
  [ -n "$base_name" ] || base_name=$(cfg git.base_branch main)

  # The task never had a branch of its own: it was worked on directly on the
  # base branch. "Did it merge?" is then unanswerable locally, because
  # `merge-base --is-ancestor main main` is trivially true — a commit is its
  # own ancestor — and would report every such task as merged.
  #
  # This is not hypothetical. On this repository, where 17 of 19 workspaces
  # carry `branch: main`, the earlier version of this function reported
  # `merged` for all of them, which turned 13 `consolidated` workspaces into
  # would-purge on the first real run. Trunk-based work has no local evidence
  # of landing, so the honest answer is `unknown` and the workspace is
  # preserved; only a forge can resolve these (domains/housekeeping: when uncertain,
  # preserve).
  if [ "$branch" = "$base_name" ]; then
    printf 'unknown\n'
    return 0
  fi

  base=$(jig_base_ref "$base_name")
  [ -n "$base" ] || { printf 'unknown\n'; return 0; }

  tip=$(_hk_resolve_ref "$branch")
  if [ -z "$tip" ]; then
    printf 'unknown\n'
    return 0
  fi

  # 0. The branch has contributed nothing since the task forked it, so there
  # is nothing that could have landed. Without this, a freshly created task
  # branch answers `merged` — its tip *is* the base's — and a task that
  # reaches `consolidated` without ever committing gets purged while all of
  # its work sits uncommitted in the working tree. Measured, not theorised.
  #
  # Only tasks that recorded a fork point can be asked this; a workspace from
  # before `base_commit` existed skips the check and behaves as it always did.
  # `cat-file -e <sha>^{commit}`, not `rev-parse --verify`: the latter accepts
  # the all-zero SHA as a well-formed object name and reports success, so a
  # stale fork point from a rewritten history would pass the check and then
  # make every rev-list against it empty — reading as "did nothing" for a
  # branch that may well have landed.
  if [ -n "$base_commit" ] \
     && git -C "$JIG_PROJECT" cat-file -e "$base_commit^{commit}" 2>/dev/null; then
    if [ -z "$(git -C "$JIG_PROJECT" rev-list -n 1 "$base_commit..$tip" 2>/dev/null)" ]; then
      printf 'unknown\n'
      return 0
    fi
    # ... and commits since the fork are not yet the branch's own. A branch
    # fast-forwarded onto a newer base carries the base's commits, its tip is
    # an ancestor of the base, and step 1 would call it merged. Observed on
    # 2026-09-13: `merge origin/main` onto a task branch with no commits of its
    # own, and housekeeping flagged the task for closing (ADR-0032).
    if [ "$(_hk_own_work "$tip" "$base_commit" "$base_name")" != "own" ]; then
      printf 'unknown\n'
      return 0
    fi
  fi

  # 1. Fast-forward or a real merge commit; 2. a squash merge, matched by the
  # patch-id of the branch's combined diff, never commit by commit; 3. a
  # rebase merge, every commit upstream by `git cherry` (jig_branch_in_base).
  if jig_branch_in_base "$tip" "$base"; then
    printf 'merged\n'
    return 0
  fi

  printf 'unknown\n'
}

# _hk_reflog <ref> — "<epoch> <sha>" for every reflog entry of <ref>, newest
# first. Empty when the ref has no reflog.
_hk_reflog() {
  local out
  out=$(git -C "$JIG_PROJECT" reflog show --format='%gd %H' --date=unix "$1" 2>/dev/null \
    | sed -n 's/^.*@{\([0-9][0-9]*\)} \([0-9a-f][0-9a-f]*\)$/\1 \2/p') || out=""
  [ -z "$out" ] || printf '%s\n' "$out"
}

# _hk_base_reflog_init <tasks-dir> — read the reflog of the local and the
# remote-tracking ref of every distinct task base, and of the configured base,
# once per run into _HK_BASE_LOG, each line tagged with its base.
# `_hk_own_work` runs inside `$(...)` for every task, and a cache filled there
# would be discarded with the subshell. Per base, never `main` alone: judged
# against `main`'s reflog, every commit an epic gained would count as a task
# branch's own work (ADR-0032, ADR-0039).
_hk_base_reflog_init() {
  local tasks_dir="${1:-}" bases base ref lines tid state_file
  _HK_BASE_LOG=""
  bases=$(cfg git.base_branch main)
  if [ -n "$tasks_dir" ] && [ -d "$tasks_dir" ]; then
    while IFS= read -r state_file; do
      [ -n "$state_file" ] || continue
      tid=$(basename "$(dirname "$state_file")")
      jig_valid_id "$tid" || continue
      bases="$bases
$(jig_task_base "$tid")"
    done < <(find "$tasks_dir" -mindepth 2 -maxdepth 2 -name state -type f 2>/dev/null)
  fi
  while IFS= read -r base; do
    [ -n "$base" ] || continue
    for ref in "refs/heads/$base" "refs/remotes/origin/$base"; do
      lines=$(_hk_reflog "$ref")
      [ -n "$lines" ] || continue
      _HK_BASE_LOG="$_HK_BASE_LOG$(printf '%s\n' "$lines" | awk -v b="$base" -v r="$ref" '{ print b "\t" r "\t" $1 "\t" $2 }')
"
    done
  done <<EOF
$(printf '%s\n' "$bases" | LC_ALL=C sort -u)
EOF
  return 0
}

# _hk_own_work <tip-ref> <base_commit> <base> — own|none|nolog: whether the
# branch holds a commit of its own, one <base> did not have when the branch
# took it. Only <base>'s reflog lines are read.
#
# Git's refs cannot tell "merged by fast-forward" from "fast-forwarded onto the
# base with nothing of its own": in both, the tip is an ancestor of the base
# and commits exist since the fork. Only time separates them — did the base
# contain the commit before the branch moved onto it, or after — and the
# reflog is where git records that time (ADR-0032). Positions are compared,
# never reflog messages: IDEs and GUI clients write those as they please.
#
# A position counts as the branch's own when it is not the fork point or
# behind it, is still contained in the tip (a commit reset away landed
# nothing), and neither base ref contained it at the latest entry no later
# than the branch's. A tie in the second goes to the base: `git pull` moves
# both in one second. With no base entry that early the position cannot be
# judged, and it is not counted — every uncertainty here resolves to
# `unknown` (RULES.md).
_hk_own_work() {
  local tip="$1" fork="$2" base="${3:-}" log t p bases b foreign undecided=0 base_log
  [ -n "$base" ] || base=$(cfg git.base_branch main)
  base_log=$(printf '%s' "$_HK_BASE_LOG" | awk -F '\t' -v b="$base" '$1 == b { print $2 "\t" $3 "\t" $4 }')
  log=$(_hk_reflog "$tip")
  if [ -z "$log" ] || [ -z "$base_log" ]; then
    printf 'nolog\n'
    return 0
  fi
  while read -r t p; do
    [ -n "$p" ] || continue
    [ "$p" != "$fork" ] || continue
    ! git -C "$JIG_PROJECT" merge-base --is-ancestor "$p" "$fork" 2>/dev/null || continue
    git -C "$JIG_PROJECT" merge-base --is-ancestor "$p" "$tip" 2>/dev/null || continue
    bases=$(printf '%s\n' "$base_log" \
      | awk -F '\t' -v t="$t" '$2 <= t && !($1 in seen) { seen[$1] = 1; print $3 }')
    if [ -z "$bases" ]; then
      undecided=1
      continue
    fi
    foreign=0
    for b in $bases; do
      if git -C "$JIG_PROJECT" merge-base --is-ancestor "$p" "$b" 2>/dev/null; then
        foreign=1
        break
      fi
    done
    if [ "$foreign" = 0 ]; then
      printf 'own\n'
      return 0
    fi
  done <<EOF
$log
EOF
  if [ "$undecided" = 1 ]; then
    printf 'nolog\n'
  else
    printf 'none\n'
  fi
}

# _hk_resolve_ref <name> — print the first of <name> / origin/<name> that
# resolves to a commit, or nothing.
_hk_resolve_ref() {
  local name="$1"
  [ -n "$name" ] || return 0
  if git -C "$JIG_PROJECT" rev-parse --verify --quiet "refs/heads/$name" >/dev/null 2>&1; then
    printf '%s\n' "refs/heads/$name"
    return 0
  fi
  if git -C "$JIG_PROJECT" rev-parse --verify --quiet "refs/remotes/origin/$name" >/dev/null 2>&1; then
    printf '%s\n' "refs/remotes/origin/$name"
    return 0
  fi
  return 0
}

# --- merged branches -----------------------------------------------------------

# _hk_task_branch_name <task-id> — the branch git.branch_template names for
# <task-id>, whether or not it exists; nothing for a template without {id}.
_hk_task_branch_name() {
  local template
  template=$(cfg git.branch_template "task/{id}")
  case "$template" in
    *'{id}'*) printf '%s\n' "${template%%'{id}'*}$1${template#*'{id}'}" ;;
  esac
}

# _hk_branch_forge_merged <branch> — the head commit of a merged pull request
# from <branch>, printed (empty when the forge did not say), exit 0; exit 1
# when the forge knows of none, or of one still open. Merged means into the
# default branch, or into a branch whose own pull request into the default
# branch is merged: a phase of an epic that has been released (ADR-0040). A
# branch with an open pull request is in use, whatever an older one says — as
# its head, or as the base another one is stacked on.
_hk_branch_forge_merged() {
  local b="$1"
  [ "$_HK_FORGE_KIND" != none ] && [ -n "$_HK_FORGE_PRS" ] || return 1
  printf '%s\n' "$_HK_FORGE_PRS" | awk -F '\t' -v h="$b" -v d="$_HK_DEFAULT_BASE" '
    { s = tolower($3) }
    s == "merged" && $2 == d { released[$1] = 1 }
    ($1 == h || $2 == h) && (s == "open" || s == "opened") { open = 1 }
    $1 == h && s == "merged" { n++; base[n] = $2; head[n] = $4 }
    END {
      if (open) exit 1
      for (i = 1; i <= n; i++)
        if (base[i] == d || released[base[i]]) { print head[i]; exit 0 }
      exit 1
    }'
}

# _hk_branch_sweep <dry> <keep> — delete the branches Jig made whose work has
# landed and that nothing here still needs (adr-20261007-a-merged-branch-
# leaves-with-its-work). <keep> lists the branches of the workspaces this run
# leaves in place, one per line. A candidate is a local branch or an origin/
# ref that jig_branch_deletable (common.sh) calls Jig's — under a template
# with nothing before `{id}`, by a task record in the workspace or in trash,
# read afresh here since this run may have just moved workspaces there — is
# in <keep> under neither name, and is checked out in no worktree. It has landed when the
# forge reports its pull request merged (_hk_branch_forge_merged) — the only
# way a squash merge shows — or when its tip is an ancestor of the default
# branch. The deleting is jig_branch_leave's, with git's own `-d` first and,
# past its refusal, only a tip inside the merged pull request's head; origin
# is touched only with a merged pull request whose head is where origin's
# branch still is, and an origin/ ref whose branch origin no longer has (one
# `ls-remote` per run) is dropped after the local branch. Origin's copies go
# together, in one lease push after the loop (jig_branches_leave_origin): a
# run makes two network calls however many branches it deletes (issue #317).
#
# A branch that has not landed is still swept when it is a superseded upgrade
# branch (adr-20261117-a-superseded-upgrade-branch-leaves-without-landing):
# `jig/upgrade-<v>[-<n>]` whose manifest records <v> while the base already
# carries a newer Jig, and whose every commit is Jig's own upgrade commit
# (_hk_superseded_upgrade). It goes without a landing, here at any agent.git
# level and on origin with the same rights as a merged one; its open pull
# request is closed with a comment first, only at agent.git pr or above. A
# commit that is not Jig's keeps the branch, named, local and origin alike.
#
# Only in the clone's main checkout: a worktree borrows `tasks/`, finds no
# workspace of its own, and would take every task's branch for an orphan.
# Off with git.delete_merged_branches: false; nothing remote below agent.git,
# autopilot.git or agent.git_staging push, without housekeeping.fetch, on a dry run, or without origin.
_hk_branch_sweep() {
  local dry="$1" keep="$2" lvl def_ref remote_ok=0 remote_rights=0 pr_rights=0 heads="" b tip sha merged landed have_local have_track rsha out origin_go=()
  cfg_bool git.delete_merged_branches true || return 0
  [ "$(jig_config_clone_root)" = "$JIG_PROJECT" ] || return 0
  _JIG_RECORDED_READ=0
  def_ref=$(jig_base_ref "$_HK_DEFAULT_BASE")
  [ -n "$def_ref" ] || return 0
  # origin is shared: housekeeping writes to it only for a person whose own
  # agent may push (agent.git, autopilot.git or agent.git_staging at push or
  # above, local-only keys), the same right `task ship` needs to put the
  # branch there in the first place; a run that pushed under autopilot.git, or a task shipped
  # at agent.git_staging, leaves a branch behind that agent.git alone would
  # never sweep.
  for lvl in "$(jig_agent_git 2>/dev/null || true)" "$(cfg autopilot.git "" 2>/dev/null || true)" "$(cfg agent.git_staging "" 2>/dev/null || true)"; do
    case "$lvl" in
      push | pr | merge) remote_rights=1 ;;
    esac
    case "$lvl" in
      pr | merge) pr_rights=1 ;;
    esac
  done
  # Named here, in this shell: the branch deletions below run in `$(...)`.
  if [ "$dry" != 1 ] && [ "$remote_rights" = 1 ] \
     && git -C "$JIG_PROJECT" remote get-url origin >/dev/null 2>&1; then
    jig_git_origin_account housekeeping read
  fi
  if [ "$dry" != 1 ] && [ "$remote_rights" = 1 ] && cfg_bool housekeeping.fetch true \
     && git -C "$JIG_PROJECT" remote get-url origin >/dev/null 2>&1; then
    if heads=$(jig_git_origin ls-remote --heads origin 2>/dev/null); then
      remote_ok=1
    fi
  fi
  while IFS= read -r b; do
    [ -n "$b" ] || continue
    jig_branch_deletable "$b" || continue
    ! jig_has_line "$b" "$keep" || continue
    ! jig_branch_checked_out "$b" || continue
    landed=0
    if sha=$(_hk_branch_forge_merged "$b"); then
      landed=1
    else
      sha=""
      tip=$(_hk_resolve_ref "$b")
      if [ -n "$tip" ] && git -C "$JIG_PROJECT" merge-base --is-ancestor "$tip" "$def_ref" 2>/dev/null; then
        landed=1
      fi
    fi
    if [ "$landed" != 1 ]; then
      case "$b" in
        jig/upgrade-*) _hk_superseded_upgrade "$dry" "$b" "$def_ref" "$remote_ok" "$remote_rights" "$pr_rights" "$heads" ;;
      esac
      continue
    fi
    have_local=0
    have_track=0
    git -C "$JIG_PROJECT" show-ref --verify --quiet "refs/heads/$b" && have_local=1
    git -C "$JIG_PROJECT" show-ref --verify --quiet "refs/remotes/origin/$b" && have_track=1
    if [ "$dry" = 1 ]; then
      [ "$have_local" = 0 ] || printf 'would delete branch %s\n' "$b"
      if [ -n "$sha" ] && [ "$have_track" = 1 ] && [ "$remote_rights" = 1 ] \
         && cfg_bool housekeeping.fetch true; then
        printf 'would delete branch %s on origin, if it is still at the merged commit\n' "$b"
      fi
      continue
    fi
    # origin is asked only with a merged pull request, and only at the commit
    # origin's branch is still at: ls-remote's answer, not the local ref's.
    rsha=""
    if [ "$remote_ok" = 1 ]; then
      rsha=$(_hk_origin_head "$heads" "$b")
    fi
    # The merged head still vouches for the local branch when origin's copy
    # is gone or moved: its upstream ref may be gone with it, and then `-d`
    # alone refuses a squash-merged branch.
    merged="$sha"
    if [ -z "$sha" ] || [ -z "$rsha" ] || [ "$sha" != "$rsha" ]; then
      sha=""
    fi
    # Here the local branch only; origin's copy waits for the one push after
    # the loop, and only if the local branch is gone (jig_branch_leave says
    # why that order is the safety).
    out=$(jig_branch_leave housekeeping "$b" "" "$merged")
    _hk_branch_say "$b" "$out"
    case "$out" in
      *": kept branch $b:"*) ;;
      *) [ -z "$sha" ] || origin_go+=("$b" "$sha") ;;
    esac
    # A cache of a branch origin no longer has, dropped once the local branch
    # is gone (it was what `-d` compared that branch against).
    if [ "$remote_ok" = 1 ] && [ "$have_track" = 1 ] && [ -z "$rsha" ] \
       && ! git -C "$JIG_PROJECT" show-ref --verify --quiet "refs/heads/$b"; then
      git -C "$JIG_PROJECT" branch -q -d -r "origin/$b" >/dev/null 2>&1 || true
    fi
  done < <( {
      git -C "$JIG_PROJECT" for-each-ref --format='%(refname:strip=2)' refs/heads/ 2>/dev/null
      git -C "$JIG_PROJECT" for-each-ref --format='%(refname:strip=3)' refs/remotes/origin/ 2>/dev/null
    } | grep -vx 'HEAD' | LC_ALL=C sort -u)
  if [ "${#origin_go[@]}" -gt 0 ]; then
    out=$(jig_branches_leave_origin housekeeping "${origin_go[@]}")
    while [ "${#origin_go[@]}" -ge 2 ]; do
      _hk_branch_say "${origin_go[0]}" "$(printf '%s\n' "$out" | grep -F " branch ${origin_go[0]} on origin" || true)"
      origin_go=("${origin_go[@]:2}")
    done
  fi
  return 0
}

# _hk_superseded_upgrade <dry> <branch> <base-ref> <remote-ok> <remote-rights> <pr-rights> <heads>
# — the sweep's path for an upgrade branch that has not landed: delete it,
# here and on origin, when the base carries a newer Jig and only Jig's own
# upgrade commits are on it (jig_upgrade_superseded and
# jig_upgrade_commits_are_jigs, common.sh). Runs in the sweep's shell: origin's
# deletion is added to the sweep's `origin_go`, which its one lease push after
# the loop carries out. Each copy is judged by its own commits; a commit that
# is not Jig's keeps both, with a line that names it.
#
# Here: `update-ref -d` with the checked tip as the old value, so a branch
# that moved since is not deleted. On origin: only where ls-remote saw the
# branch at a commit this clone has fetched, and only when the forge, asked
# about this branch alone (_hk_open_prs_of), answers which pull requests are
# open from it and onto it: the run's list holds only the newest ones, and no
# row there is no evidence that none is open — while deleting the head of an
# open pull request on GitHub closes it with no comment. One stacked on it
# keeps the branch. Its own open pull request is closed first, with a
# comment, only at agent.git pr or above and only while the pull request is at
# origin's commit; otherwise the branch stays, and the line says what stopped
# it. Never closes with --delete-branch: the deleting is the lease push's. A
# dry run reads the forge, never writes it, and writes no log.
_hk_superseded_upgrade() {
  local dry="$1" b="$2" def_ref="$3" remote_ok="$4" remote_rights="$5" pr_rights="$6" heads="$7"
  local tip have label what local_kept=0 trk rsha rows url first psha text stacked base="$_HK_DEFAULT_BASE" ok line
  tip=$(git -C "$JIG_PROJECT" rev-parse --verify --quiet "refs/heads/$b^{commit}" 2>/dev/null || true)
  if [ -n "$tip" ] && have=$(jig_upgrade_superseded "$b" "$tip" "$def_ref"); then
    label=$(jig_upgrade_version_at "$tip")
    if jig_upgrade_commits_are_jigs "$def_ref" "$tip" "$label"; then
      if [ "$dry" = 1 ]; then
        printf 'would delete superseded branch %s\n' "$b"
      elif git -C "$JIG_PROJECT" update-ref -d "refs/heads/$b" "$tip" >/dev/null 2>&1; then
        git -C "$JIG_PROJECT" config --remove-section "branch.$b" >/dev/null 2>&1 || true
        _hk_branch_say "$b" "housekeeping: deleted superseded branch $b (was ${tip:0:7}): $base carries Jig $have"
      else
        local_kept=1
        _hk_branch_say "$b" "housekeeping: kept branch $b: it moved while it was being deleted"
      fi
    else
      local_kept=1
      what=$(_hk_not_jigs_what)
      line="housekeeping: kept branch $b: superseded by Jig $have on $base, but $what; delete it yourself once nothing on it is needed"
      if [ "$dry" = 1 ]; then printf '%s\n' "$line"; else _hk_branch_say "$b" "$line"; fi
    fi
  fi
  [ "$local_kept" = 0 ] || return 0
  [ "$remote_rights" = 1 ] || return 0

  if [ "$dry" = 1 ]; then
    cfg_bool housekeeping.fetch true || return 0
    rsha=$(git -C "$JIG_PROJECT" rev-parse --verify --quiet "refs/remotes/origin/$b^{commit}" 2>/dev/null || true)
    [ -n "$rsha" ] || return 0
  else
    [ "$remote_ok" = 1 ] || return 0
    rsha=$(_hk_origin_head "$heads" "$b")
    [ -n "$rsha" ] || return 0
    trk=$(git -C "$JIG_PROJECT" rev-parse --verify --quiet "refs/remotes/origin/$b^{commit}" 2>/dev/null || true)
    if [ "$trk" != "$rsha" ]; then
      # Only a branch that would otherwise qualify by its name is worth a line.
      [ -n "$(jig_upgrade_branch_version "$b")" ] || return 0
      _hk_branch_say "$b" "housekeeping: kept branch $b on origin: superseded, but origin's copy is not fetched here, so what is on it cannot be checked"
      return 0
    fi
  fi
  have=$(jig_upgrade_superseded "$b" "$rsha" "$def_ref") || return 0
  label=$(jig_upgrade_version_at "$rsha")
  if ! jig_upgrade_commits_are_jigs "$def_ref" "$rsha" "$label"; then
    what=$(_hk_not_jigs_what)
    # The local line said it already when both copies are the same commit.
    if [ "$tip" != "$rsha" ]; then
      line="housekeeping: kept branch $b on origin: superseded by Jig $have on $base, but $what; delete it yourself once nothing on it is needed"
      if [ "$dry" = 1 ]; then printf '%s\n' "$line"; else _hk_branch_say "$b" "$line"; fi
    fi
    return 0
  fi
  if ! rows=$(_hk_open_prs_of "$b" head) || ! stacked=$(_hk_open_prs_of "$b" base); then
    line="housekeeping: kept branch $b on origin: the forge did not say whether a pull request is open on it"
    if [ "$dry" = 1 ]; then printf '%s\n' "$line"; else _hk_branch_say "$b" "$line"; fi
    return 0
  fi
  if [ -n "$stacked" ]; then
    line="housekeeping: kept branch $b on origin: a pull request is stacked on it"
    if [ "$dry" = 1 ]; then printf '%s\n' "$line"; else _hk_branch_say "$b" "$line"; fi
    return 0
  fi
  if [ -n "$rows" ]; then
    first=$(printf '%s\n' "$rows" | awk -F '\t' 'NR == 1 { print $2 }')
    if [ "$pr_rights" != 1 ]; then
      line="housekeeping: kept branch $b on origin: its pull request $first is open; closing it needs agent.git pr or above"
      if [ "$dry" = 1 ]; then printf '%s\n' "$line"; else _hk_branch_say "$b" "$line"; fi
      return 0
    fi
    ok=1
    while IFS="$(printf '\t')" read -r psha url; do
      [ "$psha" = "$rsha" ] || ok=0
    done <<EOF
$rows
EOF
    if [ "$ok" != 1 ]; then
      line="housekeeping: kept branch $b on origin: its pull request $first is not at the checked commit"
      if [ "$dry" = 1 ]; then printf '%s\n' "$line"; else _hk_branch_say "$b" "$line"; fi
      return 0
    fi
    if [ "$dry" = 1 ]; then
      while IFS="$(printf '\t')" read -r psha url; do
        [ -z "$url" ] || printf 'would close pull request %s\n' "$url"
      done <<EOF
$rows
EOF
    else
      text="Superseded: $base already carries Jig $have, newer than this upgrade ($(jig_upgrade_branch_version "$b")). Closed by Jig housekeeping, which also deletes the branch; restore it from this pull request if anything on it is still needed."
      while IFS="$(printf '\t')" read -r psha url; do
        if ! _hk_close_pull_request "$b" "$url" "$text"; then
          _hk_branch_say "$b" "housekeeping: kept branch $b on origin: its pull request $url could not be closed"
          return 0
        fi
        printf 'housekeeping: closed pull request %s: superseded by Jig %s\n' "$url" "$have"
        _hk_log_at "branch=$b where=origin action=close-pr"
      done <<EOF
$rows
EOF
    fi
  fi
  if [ "$dry" = 1 ]; then
    printf 'would delete superseded branch %s on origin, if it is still at the checked commit\n' "$b"
    return 0
  fi
  origin_go+=("$b" "$rsha")
}

# _hk_open_prs_of <branch> <head|base> — the open pull requests (merge
# requests) from <branch> (head) or onto it (base), asked of the forge for this
# branch alone, one `<head-commit>\t<url>` per line; nothing when none is
# open. Exit 1 when the run has no forge that answered, or this question fails:
# then nothing is known, and the caller keeps the branch.
_hk_open_prs_of() {
  local out flag
  case "$_HK_FORGE_KIND" in
    github)
      [ "$2" = head ] && flag=--head || flag=--base
      out=$(jig_gh pr list "$flag" "$1" --state open --limit 100 \
        --json headRefName,baseRefName,headRefOid,url \
        --jq '.[] | "\(.headRefName)\t\(.baseRefName)\t\(.headRefOid)\t\(.url)"' 2>/dev/null) || return 1
      ;;
    gitlab)
      [ "$2" = head ] && flag=--source-branch || flag=--target-branch
      out=$(glab mr list "$flag" "$1" --per-page 100 --output json 2>/dev/null) || return 1
      out=$(printf '%s\n' "$out" | jig_glab_fields source_branch target_branch sha web_url@/merge_requests/)
      ;;
    *) return 1 ;;
  esac
  # The forge's filter, asked again here: the head or base must be <branch> exactly.
  printf '%s\n' "$out" | awk -F '\t' -v b="$1" -v w="$2" '
    $1 == "" { next }
    (w == "head" && $1 == b) || (w == "base" && $2 == b) { print $3 "\t" $4 }'
}

# _hk_origin_head <heads> <branch> — the commit `git ls-remote --heads origin`
# (<heads>) gives for refs/heads/<branch>; nothing when it is absent. The awk
# reads its whole input and never quits early: under pipefail a writer cut off
# by a reader that exited at the first match turns a found branch into a
# failure that aborts housekeeping (conventions/shell.md).
_hk_origin_head() {
  printf '%s\n' "$1" | awk -v r="refs/heads/$2" '$2 == r && !found { print $1; found = 1 }'
}

# _hk_not_jigs_what — in words, what jig_upgrade_commits_are_jigs found that is
# not Jig's (JIG_UPGRADE_NOT_JIGS).
_hk_not_jigs_what() {
  if [ -n "$JIG_UPGRADE_NOT_JIGS" ]; then
    printf "commit %s on it is not Jig's upgrade\n" "${JIG_UPGRADE_NOT_JIGS:0:7}"
  else
    printf "it holds no commit of Jig's upgrade\n"
  fi
}

# _hk_close_pull_request <branch> <url> <comment> — close the open pull request
# (merge request) of <branch> with a comment, on the forge the run asked.
# Closing only: the branch is deleted by the sweep's own push, never by the forge.
_hk_close_pull_request() {
  case "$_HK_FORGE_KIND" in
    github) jig_gh pr close "$2" --comment "$3" >/dev/null 2>&1 ;;
    gitlab) glab mr note "$1" -m "$3" >/dev/null 2>&1 && glab mr close "$1" >/dev/null 2>&1 ;;
    *) return 1 ;;
  esac
}

# _hk_branch_say <branch> <lines> — print what jig_branch_leave or
# jig_branches_leave_origin said about <branch>, and log each outcome.
_hk_branch_say() {
  local b="$1" line
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    printf '%s\n' "$line"
    case "$line" in
      *": deleted superseded branch $b "*) _hk_log_at "branch=$b where=local action=delete" ;;
      *": deleted branch $b on origin") _hk_log_at "branch=$b where=origin action=delete" ;;
      *": deleted branch $b") _hk_log_at "branch=$b where=local action=delete" ;;
      *": kept branch $b on origin"*) _hk_log_at "branch=$b where=origin action=keep" ;;
      *": kept branch $b"*) _hk_log_at "branch=$b where=local action=keep" ;;
    esac
  done <<EOF
$2
EOF
}

# --- purge -------------------------------------------------------------------

# _hk_trash_dest <task-id> — the trash path this task would be moved to,
# avoiding collision with an entry purged earlier the same day. The rule is
# shared with `jig spec remove` and lives in common.sh (jig_trash_dest).
_hk_trash_dest() {
  jig_trash_dest "$1"
}

# _hk_purge <task-id> — move the workspace to trash. Prints the destination.
# Phase one of ADR-0006: this function contains no `rm`.
_hk_purge() {
  local id="$1" dir dest expect
  # task_dir applies _task_valid_id, the single choke point for every path
  # built from a task id (RULES.md). ADR-0006's own text states a weaker
  # pattern that matches `..`; the implementation is the correct one and is
  # not restated here.
  dir=$(task_dir "$id")
  [ -d "$dir" ] || jig_die "housekeeping: not a directory: $dir"

  # Belt and braces: after resolution the path must still be a task workspace
  # inside this project's .ai/ tree.
  expect="$(cd "$JIG_PROJECT/$JIG_AI_DIR/workspace/tasks" && pwd -P)"
  case "$(cd "$dir" && pwd -P)" in
    "$expect"/*) ;;
    *) jig_die "housekeeping: refusing to move a path outside $expect: $dir" ;;
  esac

  dest=$(_hk_trash_dest "$id")
  mkdir -p "$(dirname "$dest")"
  mv "$dir" "$dest"
  printf '%s\n' "$dest"
}

# _hk_worktree_retire <dry> <task-id> <path> — remove the worktree a task was
# started in, once the task is closed and its branch landed on its own base, or
# as its workspace is purged (ADR-0029 as amended). Non-zero, having said why,
# when the worktree has to stay.
#
# The one deletion outside .ai/ (RULES.md), so it is narrow on purpose:
# - git lists <path> as the worktree of the task's branch (the caller's lookup);
# - <path> lies under git.worktree_root, so a worktree somebody made by hand,
#   or an agent runtime made for its session, is never touched;
# - nothing under its .ai/workspace/tasks/ is anything but a link: `git
#   worktree remove` deletes ignored files silently, and a real workspace
#   there is one this checkout knows nothing about;
# - git does the deleting, without --force, so tracked changes and untracked
#   files make it refuse. At agent.git none (the default, config.sh) agents
#   do not commit, so uncommitted work in a task worktree is the normal state
#   before review, not debris; at a higher level `jig task ship` is what
#   commits it, and the same refusal still protects whatever it has not
#   reached yet.
# - no git repository inside the files the project ignores holds work that is
#   nowhere else. That refusal git does not make: it deletes ignored files
#   without a word, so a nested repository's unpushed commits went with the
#   worktree (adr-20260925-a-worktree-goes-only-when-every-git-in-it-agrees).
#   `status --porcelain` is deliberately still asked without `--ignored`: a
#   worktree that only holds node_modules/ is a worktree with nothing to lose,
#   and keeping it would make the cleanup stop cleaning.
#
# A worktree outside the root is left in place, and when it is clean and not
# locked it no longer holds the workspace back: the task is closed, its work
# landed, and nothing waits there. Keeping the workspace would put the task
# under "needs you" on every run until somebody removed a tree jig does not
# own (ADR-0029 as amended). Uncommitted work, or a lock — Claude Code locks the
# worktree of a running agent — still keeps it.
_hk_worktree_retire() {
  local dry="$1" tid="$2" path="$3" root="" reason="" own="" ours=0
  local ignored="" nested="" gone=""
  root=$(cd -P "$(_task_worktree_root)" 2>/dev/null && pwd -P) || root=""
  if [ -n "$root" ]; then
    case "$path" in
      "$root"/*) ours=1 ;;
    esac
  fi
  if [ "$ours" = 1 ]; then
    # A worktree that borrows the owner's `tasks/` directory whole holds no
    # workspace of its own, and this walk says so by itself: the path is
    # written without a trailing slash, and find does not descend a symlink
    # named as its own starting point. Add the slash and this answers with the
    # owner's tasks, every borrowing worktree reads as holding a workspace, and
    # no such worktree is ever retired again -- which is what
    # test_housekeeping_removes_the_worktree_of_a_purged_task fails on.
    own=$(find "$path/$JIG_AI_DIR/workspace/tasks" -mindepth 1 -maxdepth 1 ! -type l -print -quit 2>/dev/null) || own=""
    [ -z "$own" ] || reason="own-workspace"
  fi
  if [ -z "$reason" ] && [ -n "$(git -C "$path" status --porcelain 2>/dev/null || true)" ]; then
    reason="uncommitted-changes"
  fi
  # A lock keeps any worktree. For one of ours git would refuse anyway; asking
  # first names the real reason, which in a phase run is most likely a live
  # agent, and keeps a dry run from promising a removal git would refuse.
  if [ -z "$reason" ] && _hk_worktree_locked "$path"; then
    reason="locked"
  fi
  # What git will delete without a word, asked once and used twice: to find the
  # repositories hiding in it, and to name what went when there was none. Last
  # of the questions, because it is the only one that walks the tree.
  if [ -z "$reason" ] && [ "$ours" = 1 ]; then
    if ignored=$(_hk_worktree_ignored "$path"); then
      if [ -n "$ignored" ]; then
        nested=$(_hk_worktree_unshared "$path" "$ignored") && reason="nested-repository"
      fi
    else
      # Git did not say which files it ignores, and those are the files it would
      # delete without a word. An unanswered question keeps the worktree, as
      # every other uncertainty here does — the opposite reading, "nothing is
      # ignored", turns a failed question into a deletion.
      ignored=""
      reason="ignored-unknown"
    fi
  fi
  if [ -z "$reason" ] && [ "$ours" = 1 ] && [ "$dry" != 1 ]; then
    git -C "$JIG_PROJECT" worktree remove "$path" >/dev/null 2>&1 || reason="git-refused"
    if [ -z "$reason" ] && [ -e "$path" ]; then
      jig_worktree_leftover "$path" || reason="leftover"
    fi
  fi

  # Recorded, not printed: the caller shows it as a --verbose line and as a
  # note in the grouped report.
  if [ -n "$reason" ]; then
    _HK_WT_LINE="worktree $path kept ($reason)"
    case "$reason" in
      own-workspace) _HK_WT_NOTE="worktree kept, it holds a task workspace of its own ($path)" ;;
      uncommitted-changes) _HK_WT_NOTE="worktree kept, it has uncommitted changes ($path)" ;;
      locked) _HK_WT_NOTE="worktree kept, it is locked, a session may still be using it ($path)" ;;
      nested-repository) _HK_WT_NOTE="worktree kept, an ignored folder in it holds a git repository with work that is nowhere else ($nested)" ;;
      ignored-unknown) _HK_WT_NOTE="worktree kept, git would not say which of its files are ignored, and those are the ones it deletes without a word ($path)" ;;
      leftover) _HK_WT_NOTE="worktree removed by git, but files remain in its directory ($path)" ;;
      *) _HK_WT_NOTE="worktree kept, git refused to remove it ($path)" ;;
    esac
    [ "$dry" = 1 ] || _hk_log_at "task=$tid worktree=$path action=keep reason=$reason"
    return 1
  fi
  if [ "$ours" = 0 ]; then
    _HK_WT_LINE="worktree $path left in place (outside-worktree-root)"
    _HK_WT_NOTE="worktree left in place, jig did not create it ($path)"
    [ "$dry" = 1 ] || _hk_log_at "task=$tid worktree=$path action=leave reason=outside-worktree-root"
    return 0
  fi
  if [ "$dry" = 1 ]; then
    _HK_WT_LINE="would-remove worktree $path"
    _HK_WT_NOTE="worktree would be removed"
  else
    _HK_WT_LINE="remove worktree $path"
    _HK_WT_NOTE="worktree removed"
    # The ignored files git deleted without a word are named here, where the
    # record outlives the run: none of them held a repository, but a .env or a
    # local database is still gone, and a person who has to ask "what was in
    # there" can no longer look.
    gone=$(_hk_ignored_summary "$ignored")
    _hk_log_at "task=$tid worktree=$path action=remove${gone:+ ignored=$gone}"
  fi
  return 0
}

# _hk_worktree_ignored <path> — the paths `git worktree remove` would delete
# without a word: what the project ignores, as git reports it, one per line and
# relative to the worktree. Whole ignored directories come back as one entry,
# so a tree full of dependencies is a handful of lines, not thousands — but only
# in the `normal` untracked mode, so it is asked for by name. A person's own
# `status.showUntrackedFiles=all` otherwise lists every file inside them: 43 621
# lines for one worktree with vendor/ and node_modules/ (measured, 2026-10-16),
# and a find for each in _hk_worktree_unshared. `-z`
# spares the quoting git otherwise puts around a path with a space, a quote or a
# byte above ASCII in it — measured: without `-z` those come back as
# `"with space/"` and no `[ -e ]` finds them again. The NUL stays inside the
# pipe on purpose: a command substitution drops NUL bytes, which would glue
# every entry into one line. A path with a newline in it is beyond this, and
# beyond the loops that read it.
#
# Non-zero when git did not answer: `set -o pipefail` (scripts/jig-bash) makes the
# pipeline carry git's failure out, and the caller reads that as an uncertainty,
# never as "nothing is ignored".
_hk_worktree_ignored() {
  git -C "$1" status --porcelain -z --ignored --untracked-files=normal 2>/dev/null \
    | tr '\0' '\n' \
    | sed -n 's/^!! //p'
}

# _hk_repo_holds_work <repo> — true when this repository holds work no other
# repository has. Asked of the repository's own git, because nothing outside it
# knows: the project around it does not track a line of it. A git that cannot
# answer keeps the worktree, like every other uncertainty here.
#
# The questions were chosen by measuring the cases, not by reasoning about them
# (git 2.48.1):
# - a working tree that is not clean, which needs no remote to be work;
# - no remote configured at all: then there is nowhere anything could have been
#   pushed to, and one commit is one commit that exists here only;
# - otherwise `--all --not --remotes --tags`, which catches a local branch, a
#   stash and a commit made on a detached HEAD, and stays quiet on a dependency
#   pinned to a tag. Tags are on the excluding side because a dependency cloned
#   with `--depth 1 --branch <tag>` or `--single-branch --branch <tag>` has no
#   remote-tracking ref at all — only `refs/tags/<tag>` — so `--not --remotes`
#   excludes nothing and the pin would read as unpushed work. That would keep
#   every worktree with a pinned dependency in it for ever, which is the
#   cleanup not cleaning. The cost is named in the ADR: in a repository that
#   does have a remote, a local commit reachable only from a local tag is
#   missed.
_hk_repo_holds_work() {
  local repo="$1" out
  git -C "$repo" rev-parse --git-dir >/dev/null 2>&1 || return 0
  out=$(git -C "$repo" status --porcelain 2>/dev/null) || return 0
  [ -z "$out" ] || return 0
  if [ -z "$(git -C "$repo" remote 2>/dev/null)" ]; then
    # "Has a commit", not "HEAD resolves": after `git checkout --orphan` HEAD is
    # unborn while the commits are still on another branch, and reading that as
    # an empty repository deletes the only copy of them.
    out=$(git -C "$repo" rev-list --max-count=1 --all 2>/dev/null) || return 0
    [ -z "$out" ] || return 0
    return 1
  fi
  out=$(git -C "$repo" rev-list --max-count=1 --all --not --remotes --tags 2>/dev/null) || return 0
  [ -z "$out" ] || return 0
  return 1
}

# _hk_worktree_unshared <path> <ignored> — the first repository inside the
# ignored files of <path> that holds work nowhere else, printed; non-zero when
# there is none. Only ignored paths are walked: anything untracked git refuses
# to delete by itself, so this is exactly its blind spot.
#
# `-prune` keeps the walk out of the object store of a repository it just
# found, and find is not given -L, so neither a starting point that is a link
# nor a link inside one is followed — .ai/workspace/tasks is itself the link
# that borrows another checkout's workspaces (the fallback shape holds one link
# per task under it instead), and it leads into another checkout entirely.
#
# Ignored files are listed one by one even in the normal mode (*.pyc beside
# the sources), so the walk stays cheap per entry: a file other than a `.git`
# of its own holds no repository and gets no find, and find's answer is read
# from a here-document, not a process substitution — bash 3.2 keeps every
# process substitution opened in a loop until the function returns, one
# descriptor per ignored path (measured; on 2026-10-16 that ran the system's
# file table out).
_hk_worktree_unshared() {
  local path="$1" list="$2" rel dot dots repo
  while IFS= read -r rel; do
    # git marks a directory with a trailing slash; find implementations differ
    # on whether they double it into the paths they print.
    rel=${rel%/}
    [ -n "$rel" ] || continue
    [ -e "$path/$rel" ] || continue
    case "/$rel" in
      */.git) ;;
      *) [ -d "$path/$rel" ] || continue ;;
    esac
    dots=$(find "$path/$rel" -name .git -prune -print 2>/dev/null) || true
    [ -n "$dots" ] || continue
    while IFS= read -r dot; do
      repo=${dot%/.git}
      [ "$repo" != "$dot" ] || continue
      _hk_repo_holds_work "$repo" || continue
      printf '%s\n' "$repo"
      return 0
    done <<EOF
$dots
EOF
  done <<EOF
$list
EOF
  return 1
}

# _hk_ignored_summary <ignored> — those paths on one line, for the log entry of
# a removal. Jig's own ignored paths are left out: .ai/runtime is derived and
# .ai/workspace holds nothing here but the link to the tasks directory, which
# stays where it was filed. Five names, then a count: the line is a record of what
# was lost, not an inventory.
#
# Comma-separated without a space, and the caller puts the field last: the log
# line is a space-separated `key=value` record three readers parse (domains/
# housekeeping/OVERVIEW.md), and a path with a space in it must not read as the
# next field.
_hk_ignored_summary() {
  printf '%s\n' "$1" | awk -v ai="$JIG_AI_DIR/" '
    NF == 0 { next }
    index($0, ai) == 1 { next }
    { n++; if (n <= 5) out = out (out == "" ? "" : ",") $0 }
    END { if (n > 5) out = out ",+" n - 5 "-more"; print out }'
}

# _hk_worktree_locked <path> — true when git lists the worktree at <path> as
# locked, and also when git cannot list worktrees at all: an unanswered
# question keeps the workspace, like every other uncertainty here. Paths are
# compared physically, as `_task_worktrees` prints them.
_hk_worktree_locked() {
  local want="$1" list p
  list=$(git -C "$JIG_PROJECT" worktree list --porcelain 2>/dev/null) || return 0
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    p=$(cd -P "$p" 2>/dev/null && pwd -P) || continue
    [ "$p" != "$want" ] || return 0
  done < <(printf '%s\n' "$list" \
    | awk '/^worktree / { cur = substr($0, 10) } /^locked/ { print cur }')
  return 1
}

# _hk_checkout_keep <dry> <task-id> — the guard `_hk_worktree_retire` gives a
# task worktree, for a task whose branch is checked out in this checkout.
# Non-zero, having said why, when uncommitted changes sit here: they are most
# likely the task's own, and a `merged` that turned out wrong must not take the
# workspace from beside them.
_hk_checkout_keep() {
  local dry="$1" tid="$2"
  [ -n "$(git -C "$JIG_PROJECT" status --porcelain 2>/dev/null || true)" ] || return 0
  _HK_WT_LINE="checkout $JIG_PROJECT kept (uncommitted-changes)"
  _HK_WT_NOTE="this checkout has uncommitted changes on the task's branch"
  [ "$dry" = 1 ] || _hk_log_at "task=$tid worktree=$JIG_PROJECT action=keep reason=uncommitted-changes"
  return 1
}

# _hk_trash_expire <dry> <ttl_days> — phase two of ADR-0006. The age comes
# from the <date> directory name, not from mtime, so moving a workspace into
# trash does not restart its clock.
_hk_trash_expire() {
  local dry="$1" ttl="$2" trash day entry age
  trash="$JIG_PROJECT/$JIG_AI_DIR/runtime/trash"
  [ -d "$trash" ] || return 0

  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    day=$(basename "$entry")
    case "$day" in
      [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;;
      *) continue ;;
    esac
    age=$(_hk_days_since "$day")
    [ "$age" -gt "$ttl" ] || continue

    case "$(cd "$entry" && pwd -P)" in
      "$(cd "$trash" && pwd -P)"/*) ;;
      *) jig_die "housekeeping: refusing to delete outside $trash: $entry" ;;
    esac

    if [ "$dry" = 1 ]; then
      printf 'would-delete trash/%s (%d days old)\n' "$day" "$age"
    else
      rm -rf "$entry"
      printf 'delete trash/%s (%d days old)\n' "$day" "$age"
      _hk_log_at "trash=$day action=delete age=${age}d"
    fi
  done < <(find "$trash" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | LC_ALL=C sort)
}

# --- reporting ---------------------------------------------------------------

# _hk_report <dry> <task> <status> <remote> <action> <flags> <dest> [facts] [reason]
# One log line for the audit trail, and the same decision as a stdout line
# with --verbose; the grouped report is _hk_record's. The log
# records `via=` — the tier that decided — because "why was this deleted" has
# to be answerable from the log alone, months later.
#
# `facts` carries the purged task's own attributes and is logged, not printed:
# a purge is the last moment they exist anywhere, and the log is the only thing
# that outlives the workspace. It is empty for every non-purge decision, so a
# preserve line keeps repeating the same short shape on every run.
_hk_report() {
  local dry="$1" tid="$2" st="$3" remote="$4" action="$5" flags="$6" dest="$7"
  local facts="${8:-}" reason="${9:-}"
  local shown="$action" rel=""

  if [ "$action" = "purge" ]; then
    rel=$(jig_relpath "$dest" "$JIG_PROJECT")
    [ "$dry" = 1 ] && shown="would-purge"
  fi
  [ "$action" = "archive" ] && [ "$dry" = 1 ] && shown="would-archive"

  local line="$tid status=$st remote=$remote via=$_HK_VIA action=$shown"
  [ -n "$reason" ] && line="$line reason=$reason"
  [ -n "$rel" ] && line="$line dest=$rel"
  [ -n "$flags" ] && line="$line flags=$flags"
  [ -n "$_HK_STAGING_STATE" ] && line="$line staging=$_HK_STAGING_STATE"
  [ "$_HK_VERBOSE" != 1 ] || printf '%s\n' "$line"

  [ "$dry" = 1 ] && return 0
  _hk_log_at "task=$tid status=$st remote=$remote via=$_HK_VIA action=$shown${reason:+ reason=$reason}${rel:+ dest=$rel}${flags:+ flags=$flags}${_HK_STAGING_STATE:+ staging=$_HK_STAGING_STATE}${facts:+ $facts}"
}

# _hk_record <task> <status> <remote> <action> <flags> <age_days>
#            <abandoned_ttl_days> <branch> <base_commit> <base>
# File one task under the report group its outcome belongs to, with a note a
# person can act on. Groups: needs (something only a human can do), removed,
# waiting (consolidated, pull request open), progress, unknown (kept because
# jig cannot tell whether the work landed), expiring (abandoned, TTL running),
# archived (set aside by this run), shelved (archived earlier), skipped.
_hk_record() {
  local tid="$1" st="$2" remote="$3" action="$4" flags="$5" age="$6" ttl="$7"
  local branch="$8" base_commit="$9" base="${10:-}" group note=""

  if [ "$action" = "purge" ]; then
    group="removed"
    note="$_HK_WT_NOTE"
  elif [ "$action" = "archive" ]; then
    group="archived"
    note="$_HK_WT_NOTE"
    case ",$flags," in
      *,worktree-kept,*) note="${note:+$note, }its worktree stays" ;;
    esac
  else
    case ",$flags," in
      *,worktree-kept,*) group="needs"; note="$_HK_WT_NOTE" ;;
      *,wrong-base,*) group="needs"; note="$_HK_WRONG_NOTE" ;;
      *,base-unreleased,*)
        group="waiting"
        note="waiting for $base to reach $_HK_DEFAULT_BASE${_HK_WT_NOTE:+, $_HK_WT_NOTE}"
        ;;
      *,needs-consolidation,*)
        group="needs"
        # An archived task changes status only by unarchive, so the close it
        # needs starts there.
        if [ "$st" = archived ]; then
          note="merged after it was archived, run jig task unarchive $tid, then jig-consolidate"
        else
          note="merged but not consolidated, run jig-consolidate"
        fi
        ;;
      *,abandoned?,*) group="needs"; note="pull request closed, run jig task abandon or reopen it" ;;
      *)
        case "$st" in
          abandoned) group="expiring"; note="goes to the archive in $((ttl - age + 1)) days" ;;
          archived) group="shelved"; note="" ;;
          consolidated)
            if [ "$remote" = "open" ]; then
              group="waiting"
            else
              group="unknown"
              note=${_HK_KEEP_NOTE:-$(_hk_unknown_reason "$branch" "$base_commit" "$base")}
            fi
            ;;
          *)
            group="progress"
            if [ "$remote" = "open" ]; then note="pull request open"; fi
            # Filed but never started (no branch, no base commit): nobody is
            # working on it, so it is not in progress.
            if [ -z "$branch" ] && [ -z "$base_commit" ] && [ "$st" = active ]; then group="filed"; note=""; fi
            ;;
        esac
        # Where the task's work is on the staging flow says more than "cannot
        # tell whether it landed": it landed on the staging branch, and the
        # base is the step still to come.
        if [ -n "$_HK_STAGING_STATE" ]; then
          case "$group" in
            progress) note="$_HK_STAGING_STATE staging${note:+, $note}" ;;
            unknown) note="$_HK_STAGING_STATE staging, not on $base yet" ;;
          esac
        fi
        ;;
    esac
  fi
  case ",$flags," in
    *,STALE_CANDIDATE,*) note="${note:+$note, }untouched for more than the stale_after period" ;;
  esac
  printf '%s\t%s\t%s\n' "$group" "$tid" "$note" >> "$_HK_ROWS"
}

# _hk_staging_init <tasks-dir> — on a sound staging flow, the staging branch
# into _HK_STAGING_BRANCH and every task's staging state into _HK_STAGING, in
# one jig_staging_states call after this run's fetch: derived every run, like
# the remote state, and written into no task's state (ADR-0005). Both stay
# empty on any other flow, which this run then judges exactly as before.
_hk_staging_init() {
  local tasks_dir="$1" rows
  _HK_STAGING_BRANCH=""
  _HK_STAGING=""
  _HK_STAGING_BRANCH=$(jig_staging_in_use) || { _HK_STAGING_BRANCH=""; return 0; }
  [ -d "$tasks_dir" ] || return 0
  # "<task><TAB><branch><TAB><base>" for every started task, read through the
  # one reader of the state format (task_state_var, jig_task_base_v) as
  # `task list --json` reads them, with no process per task. Found as the run
  # finds them — `find` with no trailing slash, so a worktree that borrows the
  # owner's tasks sees none — and a directory that is not a task id is skipped.
  local state_file tid branch base purl t=$'\t'
  rows=""
  _HK_DRIFT_ROWS=""
  while IFS= read -r state_file; do
    [ -n "$state_file" ] || continue
    tid=${state_file%/state}
    tid=${tid##*/}
    _task_valid_id "$tid" || continue
    task_state_var branch "$tid" branch
    [ -n "$branch" ] || continue
    jig_task_base_v base "$tid"
    rows="$rows$tid$t$branch$t$base
"
    # The drift report's rows add the promotion this checkout opened.
    task_state_var purl "$tid" promote_url
    _HK_DRIFT_ROWS="$_HK_DRIFT_ROWS$tid$t$branch$t$base$t$purl
"
  done < <(find "$tasks_dir" -mindepth 2 -maxdepth 2 -name state -type f 2>/dev/null | LC_ALL=C sort)
  _HK_STAGING=$(jig_staging_states "$_HK_STAGING_BRANCH" "$rows")
}

# _hk_staging_drift — the staging drift report (jig_staging_drift), a
# `staging: ` line each as `jig status` prints them, after the run's report:
# read from git by branch name after this run's fetch, and from the forge cache
# this run wrote (on a dry run, the last one). Nothing off a sound staging
# flow. A fact for the person, never a decision about a workspace.
_hk_staging_drift() {
  local stale records
  [ -n "$_HK_STAGING_BRANCH" ] || return 0
  stale=$(jig_staging_stale_after) || stale=""
  records=$(jig_staging_drift "$_HK_STAGING_BRANCH" "$stale" "$_HK_DRIFT_ROWS" "$(forgecache_read)")
  [ -n "$records" ] || return 0
  jig_staging_drift_lines "$_HK_STAGING_BRANCH" "$records"
}

# _hk_staging_state_of <task> — that task's staging state into
# _HK_STAGING_STATE: on, behind, or empty.
_hk_staging_state_of() {
  local id st
  _HK_STAGING_STATE=""
  [ -n "$_HK_STAGING" ] || return 0
  while IFS=$'\t' read -r id st; do
    [ "$id" != "$1" ] || _HK_STAGING_STATE=$st
  done <<EOF
$_HK_STAGING
EOF
}

# _hk_roadmap_open_read — every unchecked roadmap item of every spec in this
# checkout into _HK_ROADMAP_OPEN, once per run, as "<spec><TAB><id>" lines. A
# spec with an open epic that is not checked out here is read from the epic's
# ref as well, as `spec plan` reads it (jig_spec_roadmap_ref): its items are filed
# and checked there. An open epic with no ref here puts the spec in
# _HK_ROADMAP_UNSEEN — its current roadmap cannot be read, so a task linked to
# it stays.
_hk_roadmap_open_read() {
  local f spec id loc ref here rc
  [ "$_HK_ROADMAP_READ" = 1 ] && return 0
  _HK_ROADMAP_READ=1
  _HK_ROADMAP_OPEN=""
  _HK_ROADMAP_UNSEEN=" "
  here=$(git -C "$JIG_PROJECT" symbolic-ref --quiet --short HEAD 2>/dev/null || true)
  for f in "$JIG_PROJECT/$JIG_AI_DIR"/specs/*/roadmap.md; do
    [ -f "$f" ] || continue
    spec=${f%/roadmap.md}
    spec=${spec##*/}
    while IFS= read -r id; do
      [ -n "$id" ] || continue
      _HK_ROADMAP_OPEN="${_HK_ROADMAP_OPEN}${spec}"$'\t'"${id}"$'\n'
    done <<EOF
$(jig_roadmap_open_ids "$f")
EOF
    rc=0
    jig_spec_roadmap_ref_v loc "$spec" "$here" || rc=$?
    if [ "$rc" -ne 0 ]; then
      _HK_ROADMAP_UNSEEN="$_HK_ROADMAP_UNSEEN$spec "
      continue
    fi
    [ -n "$loc" ] || continue
    ref=${loc%%$'\t'*}
    while IFS= read -r id; do
      [ -n "$id" ] || continue
      _HK_ROADMAP_OPEN="${_HK_ROADMAP_OPEN}${spec}"$'\t'"${id}"$'\n'
    done <<EOF
$(jig_git_show_path "$ref" "$JIG_AI_DIR/specs/$spec/roadmap.md" 2>/dev/null | jig_roadmap_open_ids -)
EOF
  done
  return 0
}

# _hk_never_started <task> — exit 0 when a closed task without a recorded
# branch or fork point shows no sign of ever having been started; otherwise
# exit 1 with the reason it is kept in _HK_KEEP_NOTE. Kept: a commit message in
# its workspace (a task closed before its commit, ADR-0030, may not have
# landed); an unchecked roadmap item that names it — in this checkout, or on
# the ref of a spec's open epic — or a `Spec:` link to a spec whose current
# roadmap cannot be read here: none in this checkout, an open epic with no ref,
# or a task.md linking to more than one spec (`spec plan` reads a closed task as
# merged until `jig spec done` checks the item); a branch template that names
# no branch for it; a ref or a pull request at its template branch name; a
# forge that did not answer; and a triage task whose source is still here —
# that source's next ship reads the triage workspace to file its findings only
# once (adr-20261029-a-ship-hands-open-findings-to-one-triage-task).
_hk_never_started() {
  local tid="$1" dir tmpl src spec line rc=0
  task_dir_v dir "$tid"
  if [ -f "$dir/commit-message.md" ]; then
    _HK_KEEP_NOTE="never started, but it holds a commit message, so its change may not have landed"
    return 1
  fi
  _hk_roadmap_open_read
  while IFS=$'\t' read -r spec line; do
    if [ -n "$spec" ] && [ "$line" = "$tid" ]; then
      _HK_KEEP_NOTE="never started, but its roadmap item in $spec is not checked"
      return 1
    fi
  done <<EOF
$_HK_ROADMAP_OPEN
EOF
  if [ -f "$dir/task.md" ]; then
    jig_spec_link_v spec "$dir/task.md" || rc=$?
    if [ "$rc" -ne 0 ]; then
      _HK_KEEP_NOTE="never started, but its task.md does not link to one readable spec"
      return 1
    fi
    if [ -n "$spec" ] && [ ! -f "$JIG_PROJECT/$JIG_AI_DIR/specs/$spec/roadmap.md" ]; then
      _HK_KEEP_NOTE="never started, but its spec $spec is not in this checkout"
      return 1
    fi
    case "${spec:+$_HK_ROADMAP_UNSEEN}" in
      *" $spec "*)
        _HK_KEEP_NOTE="never started, but the epic of its spec $spec is not here to read its roadmap from"
        return 1
        ;;
    esac
  fi
  tmpl=$(_hk_task_branch_name "$tid")
  if [ -z "$tmpl" ]; then
    _HK_KEEP_NOTE="never started, but git.branch_template names no branch for it"
    return 1
  fi
  if [ -n "$(_hk_resolve_ref "$tmpl")" ]; then
    _HK_KEEP_NOTE="never started, but its branch $tmpl exists"
    return 1
  fi
  if [ "$_HK_FORGE_TOKEN" = failed ]; then
    _HK_KEEP_NOTE="never started, but the forge did not answer whether $tmpl had a pull request"
    return 1
  fi
  # Any pull request from it, into whatever base and in whatever state:
  # _hk_forge_state answers only for the task's own base and staging.
  case $'\n'"$_HK_FORGE_PRS" in
    *$'\n'"$tmpl"$'\t'*)
      _HK_KEEP_NOTE="never started, but a pull request from $tmpl exists"
      return 1
      ;;
  esac
  task_state_var src "$tid" triage_of
  if [ -n "$src" ] && _task_valid_id "$src" && [ -f "$(task_dir "$src")/state" ]; then
    _HK_KEEP_NOTE="triage of $src, kept while $src is here"
    return 1
  fi
  return 0
}

# _hk_unknown_reason <branch> <base_commit> <base> — why the remote state of a
# consolidated task came out `unknown`, in words. It answers the question the
# report exists for: this workspace is kept, so what would it take for it not
# to be? Mirrors the order _hk_ancestry_state gives up in.
_hk_unknown_reason() {
  local branch="$1" base_commit="$2" base="${3:-}" tip
  [ -n "$base" ] || base=$(cfg git.base_branch main)
  case "$branch" in
    '') printf 'never started, so there is no branch to check\n'; return 0 ;;
    detached) printf 'recorded on a detached HEAD, so there is no branch to check\n'; return 0 ;;
  esac
  if [ "$branch" = "$base" ]; then
    printf 'worked on %s directly, which leaves no trace of landing\n' "$base"
    return 0
  fi
  tip=$(_hk_resolve_ref "$branch")
  if [ -z "$tip" ]; then
    printf 'its branch %s no longer exists\n' "$branch"
    return 0
  fi
  if [ -n "$base_commit" ] \
     && git -C "$JIG_PROJECT" cat-file -e "$base_commit^{commit}" 2>/dev/null \
     && [ -z "$(git -C "$JIG_PROJECT" rev-list -n 1 "$base_commit..$tip" 2>/dev/null || true)" ]; then
    printf 'its branch has no commits since the task started\n'
    return 0
  fi
  if [ -n "$base_commit" ] \
     && git -C "$JIG_PROJECT" cat-file -e "$base_commit^{commit}" 2>/dev/null; then
    case "$(_hk_own_work "$tip" "$base_commit" "$base")" in
      none)
        printf 'its branch has no commits of its own (only commits %s already had)\n' "$base"
        return 0
        ;;
      nolog)
        printf "no reflog for its branch, so its own commits cannot be told from %s's\n" "$base"
        return 0
        ;;
    esac
  fi
  printf 'no sign that its branch landed on %s\n' "$base"
}

# _hk_print_report <dry> <trash_ttl_days> — the grouped report: what needs a
# person first, then what happened, then what is simply being kept. Within a
# group, tasks sharing a note are listed together after it, wrapped. Empty
# groups are not printed.
#
# Nothing here may look like a log line: the session hook and the scheduler
# templates append this output to the log that `jig status` and `jig measure`
# read by `task=` fields and `--- run` markers.
_hk_print_report() {
  local dry="$1" ttl="$2" day
  [ -s "$_HK_ROWS" ] || return 0
  day=$(jig_today)
  awk -F '\t' -v dry="$dry" -v day="$day" -v ttl="$ttl" '
    function emit(prefix, names,   n, p, i, w, line) {
      n = split(names, p, SUBSEP)
      line = prefix
      for (i = 1; i <= n; i++) {
        w = p[i] (i < n ? "," : "")
        if (line == prefix) line = prefix w
        else if (length(line) + 1 + length(w) > 88) { print line; line = "    " w }
        else line = line " " w
      }
      print line
    }
    {
      g = $1; note = $3
      count[g]++
      key = g SUBSEP note
      if (!(key in names)) { order[g, ++notes[g]] = note; names[key] = $2 }
      else names[key] = names[key] SUBSEP $2
    }
    END {
      split("needs removed archived waiting progress filed unknown expiring shelved skipped", groups, " ")
      head["needs"] = "needs you (%d):"
      if (dry == 1) head["removed"] = "would remove (%d): would move to .ai/runtime/trash/" day "/"
      else head["removed"] = "removed (%d): moved to .ai/runtime/trash/" day "/, recoverable for " ttl " days"
      head["waiting"] = "waiting for merge (%d): consolidated, pull request still open"
      head["progress"] = "in progress (%d):"
      head["filed"] = "filed, not started (%d):"
      head["unknown"] = "kept, cannot tell whether it landed (%d):"
      head["archived"] = "archived (%d): workspace kept, nothing was removed"
      head["expiring"] = "abandoned, waiting to go to the archive (%d):"
      head["shelved"] = "already in the archive (%d):"
      head["skipped"] = "skipped (%d): not a valid task id, left alone"
      for (gi = 1; gi <= 10; gi++) {
        g = groups[gi]
        if (!(g in count)) continue
        printf head[g] "\n", count[g]
        if (g == "archived" || g == "shelved") {
          print "  list them: jig task list --status archived"
          print "  bring one back: jig task unarchive <id>"
        }
        if ((g SUBSEP "") in names) emit("  ", names[g SUBSEP ""])
        for (k = 1; k <= notes[g]; k++) {
          if (order[g, k] == "") continue
          emit("  " order[g, k] ": ", names[g SUBSEP order[g, k]])
        }
      }
    }
  ' "$_HK_ROWS"
}

_hk_log() {
  local runtime="$JIG_PROJECT/$JIG_AI_DIR/runtime"
  mkdir -p "$runtime"
  printf '%s\n' "$1" >> "$runtime/housekeeping.log"
}

# _hk_log_at <record> — _hk_log of <record> behind the current UTC time. Read into a
# variable, not $(jig_now_utc): it is called once per task or branch.
_hk_log_at() {
  local at
  jig_now_utc_v at
  _hk_log "$at $1"
}

# _hk_log_keep_runs, _hk_log_keep_output — how much of the log a trim keeps:
# the last runs whole, and per run that many lines that are not a record (the
# report on stdout, a runaway's stderr). A normal run prints under 200 lines;
# one session hook out of file descriptors printed 55 000. Not configurable,
# like _hk_lock_ttl: a bound nobody has to set.
_hk_log_keep_runs() { printf '10\n'; }
_hk_log_keep_output() { printf '200\n'; }

# _hk_log_trim <log> — keep the log from growing without bound.
#
# A block is a `--- run` marker and what follows it, or what precedes the
# first marker in a log older than markers. The last _hk_log_keep_runs blocks
# stay; of the older ones only the `action=purge` lines do, in their order and
# ahead of the kept runs, because `jig measure` reads them from the whole
# history (ADR-0027) and every other reader reads only the newest run
# (hklog.sh). In a kept block every record stays -- the marker and each line
# that starts with a UTC time -- and of the other lines the first
# _hk_log_keep_output, then one note counting the rest. The note carries no
# `task=` and does not begin with `--- run`, so no reader takes it for a
# record, and it is exempt from the cap, so trimming again changes nothing.
#
# Rewritten in place, never moved over: the session hook and the schedulers
# hold the log open for appending, and a renamed file would take their output
# into an unlinked inode. Only a smaller result is written back, and a failed
# trim leaves the log as it was without failing the run. The copy is not
# atomic: when it fails, the trimmed text is left in `<log>.trim` rather than
# removed, since the log is the only copy of the purge history. One fixed
# name, so a run killed mid-trim leaves one file, overwritten by the next.
_hk_log_trim() {
  local log="$1" tmp runs pre
  [ -s "$log" ] || return 0
  runs=$(LC_ALL=C grep -c '^--- run ' "$log" 2>/dev/null) || runs=0
  pre=1
  case "$(head -n 1 "$log" 2>/dev/null)" in '--- run '*) pre=0 ;; esac
  tmp="$log.trim"
  # The C locale goes through env, never as `LC_ALL=C awk` here: bash would
  # restore its own locale after the command, which crashes Homebrew's bash on
  # macOS now and then (conventions/shell.md).
  # shellcheck disable=SC2016 # the program is awk's, run by env
  if JIG_HK_FIRST=$((runs + pre - $(_hk_log_keep_runs) + 1)) JIG_HK_OUT=$(_hk_log_keep_output) \
    JIG_HK_PRE="$pre" env LC_ALL=C awk '
    function flush() {
      if (over > 0) printf "housekeeping: log trimmed: %d more lines of output in this run dropped\n", over
      out = 0; over = 0
    }
    BEGIN { b = ENVIRON["JIG_HK_PRE"] + 0; first = ENVIRON["JIG_HK_FIRST"] + 0; cap = ENVIRON["JIG_HK_OUT"] + 0 }
    /^--- run / { flush(); b++ }
    b < first {
      if ($0 ~ /(^| )action=purge( |$)/) print
      next
    }
    /^--- run / || /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9:]*Z / || /^housekeeping: log trimmed: / { print; next }
    { if (++out <= cap) print; else over++ }
    END { flush() }
  ' "$log" 2>/dev/null > "$tmp"; then
    if [ "$(wc -c < "$tmp")" -lt "$(wc -c < "$log")" ]; then
      { cat "$tmp" > "$log"; } 2>/dev/null || return 0
    fi
  fi 2>/dev/null
  rm -f "$tmp" 2>/dev/null || true
  return 0
}

# _hk_task_facts <id> — the attributes a purged task takes with it, as log
# fields: `class=`, `created=`, `consolidated=`. A value the state file does not
# carry is omitted entirely rather than defaulted, so a reader can tell "this
# task had no class" from "this line predates the field" — neither of which is
# a T0 (jig measure).
#
# Recording them here rather than in a series of its own is the whole storage
# decision: measurement is derived from evidence that already exists, and the
# purge is the one gate every workspace passes through on its way out.
_hk_task_facts() {
  local id="$1" class created consolidated out=""
  class=$(task_state_get "$id" class)
  created=$(task_state_get "$id" created_at)
  consolidated=$(task_state_get "$id" knowledge_consolidated)
  [ -z "$class" ] || out="class=$class"
  [ -z "$created" ] || out="${out:+$out }created=$created"
  [ -z "$consolidated" ] || out="${out:+$out }consolidated=$consolidated"
  printf '%s\n' "$out"
}

# --- age ---------------------------------------------------------------------

# _hk_task_age_days <id> — days since the task was last touched. `updated_at`
# is refreshed by every `jig task set`, so it measures "how long since anyone
# worked on this", which is what both TTLs are about.
_hk_task_age_days() {
  local id="$1" d
  d=$(task_state_get "$id" updated_at)
  [ -n "$d" ] || d=$(task_state_get "$id" created_at)
  _hk_days_since "$d"
}

# _hk_days_since <YYYY-MM-DD> — whole days elapsed, 0 when unparsable.
# Mirrors jig_file_age_days's BSD/GNU `date` portability trick. The day is read
# as its midnight, as GNU reads it: BSD `-j -f` fills the missing time of day from
# the real clock, and the count would change with the hour under JIG_NOW.
_hk_days_since() {
  local d="$1" ts now
  [ -n "$d" ] || { printf '0\n'; return; }
  if ts=$(date -j -f '%Y-%m-%d %H:%M:%S' "$d 00:00:00" +%s 2>/dev/null); then :; else
    ts=$(date -d "$d" +%s 2>/dev/null) || { printf '0\n'; return; }
  fi
  jig_now_epoch_v now
  printf '%d\n' $(( (now - ts) / 86400 ))
}
