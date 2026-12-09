# cmd_context — relevant knowledge for a task (ADR-0014; ADR-0004; ADR-0008).
# Sourced by scripts/jig-bash; defines cmd_context. Deterministic: no LLM, no
# judgement calls beyond the matching rules below. bash 3.2 compatible: no
# associative arrays, no ${var,,}, no mapfile.
# shellcheck shell=bash

# Global files, in the fixed order they are reported, when present.
_CTX_GLOBAL_FILES="GLOSSARY.md ARCHITECTURE.md RULES.md"

# Workspace artifacts other than task.md, in the fixed order they are
# reported, when present (domains/task).
_CTX_WORKSPACE_ARTIFACTS="discovery.md spec.md alternatives.md design.md plan.md review.md verification.md handoff.md"

CTX_USAGE="usage: jig context [--task <id>] [--files <list>|-] [--domains a,b] [--all] [--format list|paths]
       jig context resolve   [selectors] [--catalog]
       jig context pending   [selectors]
       jig context guard     [selectors]
       jig context acknowledge --task <id> [--stage <stage> | --revoke] --files <list>|-

selectors: --task <id>|--no-task --stage <stage> --files <list>|- --domains a,b --topics a,b --ids a,b --all"

cmd_context() {
  jig_require_init
  # shellcheck source=lib/frontmatter.sh
  . "$JIG_LIB/frontmatter.sh"
  # shellcheck source=lib/task.sh
  . "$JIG_LIB/task.sh"

  # A subcommand is a bare word; every option of the stateless form starts
  # with `--`, so the two cannot be confused and `jig context` keeps working
  # exactly as before (ADR-0014).
  case "${1:-}" in
    resolve) shift; ctx_resolve "$@"; return $? ;;
    pending) shift; ctx_pending "$@"; return $? ;;
    guard) shift; ctx_guard "$@"; return $? ;;
    acknowledge) shift; ctx_acknowledge "$@"; return $? ;;
    -* | '') ;;
    *) jig_die "$CTX_USAGE" ;;
  esac

  ctx_stateless "$@"
}

# --- the stateless form (unchanged behaviour) ---------------------------------

ctx_stateless() {
  local task_id="" no_task=0 files_arg="" files_stdin=0 domains_arg="" show_all=0 format="list"
  while [ $# -gt 0 ]; do
    case "$1" in
      --task) [ $# -ge 2 ] || jig_die "context: --task requires a value"; task_id="$2"; shift 2 ;;
      --no-task) no_task=1; shift ;;
      --stage) jig_die "context: --stage requires the progressive form; use jig context resolve" ;;
      --files)
        [ $# -ge 2 ] || jig_die "context: --files requires a value"
        if [ "$2" = "-" ]; then files_stdin=1; else files_arg="$2"; fi
        shift 2
        ;;
      --domains) [ $# -ge 2 ] || jig_die "context: --domains requires a value"; domains_arg="$2"; shift 2 ;;
      --all) show_all=1; shift ;;
      --format)
        [ $# -ge 2 ] || jig_die "context: --format requires a value"
        case "$2" in
          list | paths) format="$2" ;;
          *) jig_die "context: invalid --format: $2 (want list or paths)" ;;
        esac
        shift 2
        ;;
      *) jig_die "context: unknown argument: $1" ;;
    esac
  done

  # --- task resolution --------------------------------------------------------
  # An explicit --task must name a real workspace (the caller made a
  # deliberate choice); the implicit `task current` lookup fails silently on
  # "no candidate" — a normal outcome, not an error (ADR-0014: if nothing
  # matched, only global + workspace are returned). On "several candidates"
  # (exit 2, design.md §2) the workspace section is omitted too — picking one
  # would risk loading the wrong task's artifacts — but this time it is not
  # silent: task_current's own stderr (one line per candidate) is forwarded
  # so the caller can see why.
  if [ "$no_task" -eq 1 ] && [ -n "$task_id" ]; then jig_die "context: --task conflicts with --no-task"; fi
  if [ -n "$task_id" ]; then
    [ -f "$(task_dir "$task_id")/state" ] || jig_die "context: unknown task: $task_id"
  elif [ "$no_task" -eq 0 ]; then
    local tc_rc=0 tc_err_file
    tc_err_file=$(mktemp "${TMPDIR:-/tmp}/jig-context-current.XXXXXX")
    jig_cleanup_add "$tc_err_file"
    task_id=$(task_current 2>"$tc_err_file") || tc_rc=$?
    [ "$tc_rc" -eq 2 ] && cat "$tc_err_file" >&2
    [ "$tc_rc" -eq 0 ] || task_id=""
    rm -f "$tc_err_file"
  fi

  # --- files --------------------------------------------------------------------
  local files
  if [ "$files_stdin" -eq 1 ]; then
    files=$(cat)
  elif [ -n "$files_arg" ]; then
    files=$(printf '%s' "$files_arg" | tr ',' '\n')
  else
    # Against the selected task's own base (ADR-0039); with no task,
    # jig_task_base answers with the configured one.
    files=$(jig_git_touched_files --base-branch "$(jig_task_base "$task_id")")
  fi

  # --- domains --------------------------------------------------------------------
  local domains=""
  if [ -n "$domains_arg" ]; then
    domains=$(printf '%s' "$domains_arg" | tr ',' ' ')
  elif [ -n "$task_id" ]; then
    local task_domains
    task_domains=$(task_state_get "$task_id" domains)
    [ -n "$task_domains" ] && domains=$(printf '%s' "$task_domains" | tr ',' ' ')
  fi

  # --- rows: label<TAB>path<TAB>reason, in report order --------------------------
  local t rows=""
  t=$(printf '\t')

  local g
  for g in $_CTX_GLOBAL_FILES; do
    [ -f "$JIG_PROJECT/$JIG_AI_DIR/knowledge/$g" ] || continue
    rows="$rows
global${t}${JIG_AI_DIR}/knowledge/${g}${t}"
  done

  local matched
  matched=$(_ctx_matched_docs "$files" "$domains" "$show_all") || exit 1
  if [ -n "$matched" ]; then
    rows="$rows
$(printf '%s\n' "$matched" | sed "s/^/matched${t}/")"
  fi

  if [ -n "$task_id" ]; then
    local wdir="$JIG_AI_DIR/workspace/tasks/$task_id" wf
    if [ -f "$JIG_PROJECT/$wdir/task.md" ]; then
      rows="$rows
workspace${t}${wdir}/task.md${t}"
    fi
    for wf in $_CTX_WORKSPACE_ARTIFACTS; do
      [ -f "$JIG_PROJECT/$wdir/$wf" ] || continue
      rows="$rows
workspace${t}${wdir}/${wf}${t}"
    done
  fi

  rows=$(printf '%s\n' "$rows" | sed '/^$/d')

  # --- render --------------------------------------------------------------------
  [ -z "$rows" ] && return 0

  if [ "$format" = "paths" ]; then
    printf '%s\n' "$rows" | cut -f2
    return 0
  fi

  local label path reason
  while IFS="$t" read -r label path reason; do
    [ -n "$label" ] || continue
    if [ -n "$reason" ]; then
      printf '%-10s %s  (%s)\n' "$label:" "$path" "$reason"
    else
      printf '%-10s %s\n' "$label:" "$path"
    fi
  done < <(printf '%s\n' "$rows")
  [ -z "$task_id" ] || _ctx_queue_lines "$task_id"
}

# _ctx_queue_lines <id> — the task's place in the queue, as `queue:` lines
# after its workspace: its rank on its level and its priority, what it waits
# for, and a pause asked of it that it has not honoured yet, with its age.
# Nothing when the task is neither queued nor asked to pause. Read through
# common.sh (jig_queue_place, jig_pause_request), the readers `jig status`
# reads it by too: a command library never sources another (ARCHITECTURE.md).
_ctx_queue_lines() {
  local level on reason ago
  if jig_queue_place "$1"; then
    if [ "$_JIG_QUEUE_LEVEL" = "-" ]; then level="the top level"; else level=$_JIG_QUEUE_LEVEL; fi
    if [ "$_JIG_QUEUE_PRIORITY" = "-" ]; then
      printf '%-10s %s of %s on %s, no priority\n' "queue:" "$_JIG_QUEUE_RANK" "$_JIG_QUEUE_COUNT" "$level"
    else
      printf '%-10s %s of %s on %s, priority %s\n' "queue:" "$_JIG_QUEUE_RANK" "$_JIG_QUEUE_COUNT" "$level" "$_JIG_QUEUE_PRIORITY"
    fi
    while IFS=$'\t' read -r on reason; do
      [ -n "$on" ] || continue
      printf '%-10s waits for %s: %s\n' "queue:" "$on" "$reason"
    done <<EOF
$_JIG_QUEUE_DEPS
EOF
  fi
  if jig_pause_request "$1"; then
    ago=$(jig_utc_ago "$_JIG_PAUSE_AT")
    case "$ago" in
      "") ago="at $_JIG_PAUSE_AT" ;;
      "just now") ;;
      *) ago="$ago ago" ;;
    esac
    printf '%-10s pause requested %s%s; honoured when the next stage of the task resolves its context\n' \
      "queue:" "$ago" "${_JIG_PAUSE_REASON:+ ($_JIG_PAUSE_REASON)}"
  fi
  return 0
}

# --- knowledge matching -------------------------------------------------------------

# _ctx_path_matches_any <glob> <files-newline-list> — exit 0 when <glob>
# matches at least one line of <files>. jig_path_matches_any (common.sh) is
# the one matcher this and knowledge.sh both call.
_ctx_path_matches_any() {
  jig_path_matches_any "$1" "$2"
}

# _ctx_domain_matches_any <domain> <space-separated wanted domains>
_ctx_domain_matches_any() {
  local d="$1" domains="$2" want
  for want in $domains; do
    [ "$d" = "$want" ] && return 0
  done
  return 1
}

# _ctx_doc_reason_v <var> <files> <domains> <block> — set <var> to "paths: <glob>"
# or "domains: <domain>" for the first matching entry (frontmatter order, paths
# checked before domains) and exit 0; exit 1 with <var> empty when neither
# matches. Without a process: _ctx_matched_docs asks it for every document.
_ctx_doc_reason_v() {
  local __cdr_files="$2" __cdr_domains="$3" __cdr_block="$4" __cdr_list __cdr_item
  printf -v "$1" '%s' ''

  if [ -n "$__cdr_files" ]; then
    fm_list_block_v __cdr_list "$__cdr_block" paths
    while IFS= read -r __cdr_item; do
      [ -n "$__cdr_item" ] || continue
      if _ctx_path_matches_any "$__cdr_item" "$__cdr_files"; then
        printf -v "$1" 'paths: %s' "$__cdr_item"
        return 0
      fi
    done <<EOF
$__cdr_list
EOF
  fi

  if [ -n "$__cdr_domains" ]; then
    fm_list_block_v __cdr_list "$__cdr_block" domains
    while IFS= read -r __cdr_item; do
      [ -n "$__cdr_item" ] || continue
      if _ctx_domain_matches_any "$__cdr_item" "$__cdr_domains"; then
        printf -v "$1" 'domains: %s' "$__cdr_item"
        return 0
      fi
    done <<EOF
$__cdr_list
EOF
  fi

  return 1
}

# _ctx_matched_docs <files> <domains> <show_all> — "<relpath><TAB><reason>"
# lines, one per matching document, sorted by path.
#
# Enumeration is jig_knowledge_docs, shared with `knowledge` (common.sh): it
# walks .ai/knowledge recursively where this used to read three fixed
# directories, so a document filed anywhere else — a domain pack included —
# is resolved instead of silently ignored.
_ctx_matched_docs() {
  local files="$1" domains="$2" show_all="$3"
  local t doc status reason relpath out=""
  t=$(printf '\t')

  local block source_doc id load
  while IFS= read -r doc; do
    [ -n "$doc" ] || continue
    fm_read_v block "$doc" || continue

    # No stage here, so a stage-only document is never listed.
    fm_get_block_v load "$block" load
    [ "$load" = stage ] && continue

    if [ "$show_all" -ne 1 ]; then
      fm_get_block_v status "$block" status
      jig_knowledge_status_resolvable "$status" || continue
    fi

    _ctx_doc_reason_v reason "$files" "$domains" "$block" || continue
    relpath=$(_ctx_read_path "$doc") || exit 1
    fm_get_block_v source_doc "$block" source
    if [ -n "$source_doc" ]; then
      fm_get_block_v id "$block" id
      reason="$reason; linked by $id"
    fi
    out="$out
${relpath}${t}${reason}"
  done < <(jig_knowledge_docs)

  printf '%s\n' "$out" | sed '/^$/d' | sort
}

# --- progressive resolution ----------------------------------------------------
# The stateless form above answers "what matches this diff". The subcommands
# below answer the question a working agent actually has: what must I have read
# before I am allowed to change these files, and what have I not read yet.
#
# Selectors are shared by resolve, pending and guard, and land in CTX_* rather
# than being threaded through every helper: bash 3.2 has no way to return a
# record, and passing seven positional arguments down four call levels is how
# they drift apart.

_ctx_reset_selectors() {
  CTX_TASK=""
  CTX_TASK_NAMED=0
  CTX_NO_TASK=0
  CTX_STAGE=""
  CTX_FILES=""
  CTX_DOMAINS=""
  CTX_TOPICS=""
  CTX_IDS=""
  CTX_CATALOG=0
  CTX_ALL=0
}

# _ctx_parse_selectors <args...> — fill CTX_*. A task supplies its domains when
# --domains is absent, and the Git change set supplies the files when --files
# is absent, exactly as the stateless form does.
_ctx_parse_selectors() {
  local files_stdin=0 files_arg="" domains_arg=""
  _ctx_reset_selectors

  while [ $# -gt 0 ]; do
    case "$1" in
      --task) [ $# -ge 2 ] || jig_die "context: --task requires a value"; CTX_TASK="$2"; CTX_TASK_NAMED=1; shift 2 ;;
      --no-task) CTX_NO_TASK=1; shift ;;
      --stage) [ $# -ge 2 ] || jig_die "context: --stage requires a value"; jig_valid_stage "$2" || jig_die "context: invalid stage: $2"; CTX_STAGE="$2"; shift 2 ;;
      --files)
        [ $# -ge 2 ] || jig_die "context: --files requires a value"
        if [ "$2" = "-" ]; then files_stdin=1; else files_arg="$2"; fi
        shift 2
        ;;
      --domains) [ $# -ge 2 ] || jig_die "context: --domains requires a value"; domains_arg="$2"; shift 2 ;;
      --topics) [ $# -ge 2 ] || jig_die "context: --topics requires a value"; CTX_TOPICS=$(printf '%s' "$2" | tr ',' ' '); shift 2 ;;
      --ids) [ $# -ge 2 ] || jig_die "context: --ids requires a value"; CTX_IDS=$(printf '%s' "$2" | tr ',' ' '); shift 2 ;;
      --catalog) CTX_CATALOG=1; shift ;;
      --all) CTX_ALL=1; shift ;;
      *) jig_die "context: unknown argument: $1" ;;
    esac
  done

  if [ "$CTX_NO_TASK" -eq 1 ] && [ -n "$CTX_TASK" ]; then jig_die "context: --task conflicts with --no-task"; fi
  _ctx_check_globals
  if [ -n "$CTX_TASK" ]; then
    [ -f "$(task_dir "$CTX_TASK")/state" ] || jig_die "context: unknown task: $CTX_TASK"
  elif [ "$CTX_NO_TASK" -eq 0 ]; then
    # Same contract as the stateless form: "no candidate" is a normal outcome
    # and stays silent, but "several candidates" (exit 2) forwards task_current's
    # own listing so the caller can see why no workspace was selected
    # (ADR-0014, ADR-0012). Swallowing it would make the progressive commands
    # quieter than the command they extend.
    local tc_rc=0 tc_err_file
    tc_err_file=$(mktemp "${TMPDIR:-/tmp}/jig-context-current.XXXXXX")
    jig_cleanup_add "$tc_err_file"
    CTX_TASK=$(task_current 2>"$tc_err_file") || tc_rc=$?
    if [ "$tc_rc" -eq 2 ]; then cat "$tc_err_file" >&2; fi
    if [ "$tc_rc" -ne 0 ]; then CTX_TASK=""; fi
    rm -f "$tc_err_file"
  fi

  if [ "$files_stdin" -eq 1 ]; then
    CTX_FILES=$(cat)
  elif [ -n "$files_arg" ]; then
    CTX_FILES=$(printf '%s' "$files_arg" | tr ',' '\n')
  else
    CTX_FILES=$(jig_git_touched_files --base-branch "$(jig_task_base "$CTX_TASK")")
  fi

  if [ -n "$domains_arg" ]; then
    CTX_DOMAINS=$(printf '%s' "$domains_arg" | tr ',' ' ')
  elif [ -n "$CTX_TASK" ]; then
    local task_domains
    task_domains=$(task_state_get "$CTX_TASK" domains)
    # A full `if`, not `[ ... ] && ...`: this is the last statement of the
    # function, so a short-circuited `&&` would become its return value and,
    # under `set -e`, abort the caller silently for every task that has no
    # domains — which is most of them.
    if [ -n "$task_domains" ]; then
      CTX_DOMAINS=$(printf '%s' "$task_domains" | tr ',' ' ')
    fi
  fi
}

# _ctx_active_docs — knowledge documents eligible for selection: frontmatter
# present, and not retired unless --all.
_ctx_active_docs() {
  local doc status
  while IFS= read -r doc; do
    [ -n "$doc" ] || continue
    fm_has "$doc" || continue
    if [ "$CTX_ALL" -ne 1 ]; then
      status=$(fm_get "$doc" status)
      jig_knowledge_status_resolvable "$status" || continue
    fi
    printf '%s\n' "$doc"
  done < <(jig_knowledge_docs)
}

# _ctx_id_map <file> — write "<id><TAB><abs-path>" for every eligible document.
_ctx_id_map() {
  local out="$1" doc id t
  t=$(printf '\t')
  : > "$out"
  while IFS= read -r doc; do
    id=$(fm_get "$doc" id)
    [ -n "$id" ] || continue
    printf '%s%s%s\n' "$id" "$t" "$doc" >> "$out"
  done < <(_ctx_active_docs)
}

# _ctx_select_reason <doc> — why this document's full body is required, or
# nothing. `load` defaults to `matched`, so existing documents need no
# migration.
#
# A `matched` document is NOT selected by domain alone: domain membership is a
# discovery signal, not proof the body is relevant, so it surfaces in the
# catalog instead. This is the one place the progressive resolver deliberately
# differs from the stateless form, which keeps promoting a domain match.
#
# Reads the document's frontmatter block once (fm_block, one `awk`) and passes
# it to fm_get_block/fm_list_block for every field below — `load`, `domains`
# (read up to twice), `paths`, `topics`, `stages` — instead of each of the
# five going back through fm_get/fm_list and re-reading and re-parsing the
# same file. This is the loop `_ctx_required_rows` runs once per active
# document, so the saving is one file read and one block `awk` per document,
# not per field (knowledge-costs-one-walk task.md).
_ctx_select_reason() {
  local doc="$1" block load glob dom top
  block=$(fm_block "$doc")

  load=$(fm_get_block "$block" load)
  [ -n "$load" ] || load=matched

  # `load: stage` is selected by the stage alone: paths, domains and topics
  # never reach it, so it costs nothing outside the stage that needs it.
  if [ "$load" = stage ]; then
    if [ -n "$CTX_STAGE" ] && jig_has_line "$CTX_STAGE" "$(fm_list_block "$block" stages)"; then
      printf 'load: stage; stage: %s\n' "$CTX_STAGE"
      return 0
    fi
    return 1
  fi

  if [ "$load" = always ]; then
    printf 'load: always\n'
    return 0
  fi

  # `load: domain` is the domain OR the files: a document that names files in
  # `paths` must reach whoever edits them, whether or not they entered the
  # domain.
  if [ "$load" = domain ]; then
    if [ -n "$CTX_DOMAINS" ]; then
      while IFS= read -r dom; do
        [ -n "$dom" ] || continue
        if _ctx_domain_matches_any "$dom" "$CTX_DOMAINS"; then
          printf 'domains: %s\n' "$dom"
          return 0
        fi
      done < <(fm_list_block "$block" domains)
    fi
    if [ -n "$CTX_FILES" ]; then
      while IFS= read -r glob; do
        [ -n "$glob" ] || continue
        if _ctx_path_matches_any "$glob" "$CTX_FILES"; then
          printf 'paths: %s\n' "$glob"
          return 0
        fi
      done < <(fm_list_block "$block" paths)
    fi
    return 1
  fi

  if [ -n "$CTX_FILES" ]; then
    while IFS= read -r glob; do
      [ -n "$glob" ] || continue
      if _ctx_path_matches_any "$glob" "$CTX_FILES"; then
        printf 'paths: %s\n' "$glob"
        return 0
      fi
    done < <(fm_list_block "$block" paths)
  fi

  if [ -n "$CTX_TOPICS" ]; then
    while IFS= read -r top; do
      [ -n "$top" ] || continue
      # Same tag comparison as domains; the helper is named for its first
      # caller, not for the only kind of tag it can compare.
      if _ctx_domain_matches_any "$top" "$CTX_TOPICS"; then
        printf 'topics: %s\n' "$top"
        return 0
      fi
    done < <(fm_list_block "$block" topics)
  fi

  if [ -n "$CTX_STAGE" ] && [ -n "$CTX_DOMAINS" ] && [ "$load" = matched ]; then
    if jig_has_line "$CTX_STAGE" "$(fm_list_block "$block" stages)"; then
      while IFS= read -r dom; do
        [ -n "$dom" ] || continue
        if _ctx_domain_matches_any "$dom" "$CTX_DOMAINS"; then
          printf 'stage: %s; domain: %s\n' "$CTX_STAGE" "$dom"
          return 0
        fi
      done < <(fm_list_block "$block" domains)
    fi
  fi

  return 1
}

# _ctx_listed <rows-file> <relpath> — exit 0 when a row of <rows-file> is for
# <relpath>. awk reads the file itself: `cut | grep -q` quits before cut has
# written a long file, and pipefail turns cut's SIGPIPE into "not listed".
_ctx_listed() {
  JIG_CTX_P="$2" awk -F '\t' '$1 == ENVIRON["JIG_CTX_P"] { f = 1 } END { exit !f }' "$1"
}

# --- cache between commands in the same checkout ------------------------------
#
# `resolve`, `pending` and `guard` are separate processes, each a fresh call to
# _ctx_required_rows, and a T2 route calls one of them at every stage — the
# same selectors, against knowledge that has not changed since the stage
# before. Caching is legitimate here in a way it would not be for the ledger
# above: the cached answer is exactly what a fresh computation would give,
# never a stand-in for one.
#
# The cache is a fact about one checkout's workspace (ADR-0008: workspace per
# checkout), so it lives in the task directory alongside the ledger, and two
# worktrees on two tasks never share or race over it.

# _ctx_cache_file <task> — where the required-rows cache for <task> lives.
_ctx_cache_file() {
  printf '%s/context-cache\n' "$(task_dir "$1")"
}

# _ctx_cache_fingerprint — one block standing for "resolution would come out
# the same": every selector _ctx_select_reason and the `requires` closure
# actually read, plus the content of every knowledge document (jig_hash_list,
# one git process for all of them, not one read per document). A document
# added or removed changes the file list itself; one rewritten with identical
# bytes does not — deliberately, so a checkout re-reading the same content
# after a rebase is not forced to recompute what would resolve unchanged.
_ctx_cache_fingerprint() {
  local doclist
  doclist="${TMPDIR:-/tmp}/jig-context-fp-docs.$$"
  { while IFS= read -r doc; do
      [ -n "$doc" ] || continue
      jig_relpath "$doc" "$JIG_PROJECT"
    done < <(jig_knowledge_docs)
  } | LC_ALL=C sort > "$doclist"
  # rule= names the selection rule itself, so a cache written under an older
  # rule (load: domain was domain-only; load: stage did not exist) is never
  # served after the rule changed.
  printf 'rule=domain-or-paths;stage-only\nstage=%s\nfiles=%s\ndomains=%s\ntopics=%s\nids=%s\nall=%s\n' \
    "$CTX_STAGE" "$CTX_FILES" "$CTX_DOMAINS" "$CTX_TOPICS" "$CTX_IDS" "$CTX_ALL"
  jig_hash_list "$JIG_PROJECT" "$doclist"
  rm -f "$doclist"
}

# Marks the end of the fingerprint block in a cache file, so the reader knows
# where selectors and document hashes end and the cached rows begin.
_CTX_CACHE_MARK='=== rows ==='

# _ctx_cache_read <task> <rows-file> — exit 0 and fill <rows-file> when a
# cached answer for the current selectors exists and its fingerprint still
# matches; exit 1 (rows-file untouched) otherwise. Never trusts a cache it has
# not just re-fingerprinted against the documents on disk.
_ctx_cache_read() {
  local task="$1" rows="$2" cache fp cached_fp
  cache=$(_ctx_cache_file "$task")
  [ -f "$cache" ] || return 1
  fp=$(_ctx_cache_fingerprint)
  cached_fp=$(awk -v m="$_CTX_CACHE_MARK" '$0 == m { exit } { print }' "$cache")
  [ "$cached_fp" = "$fp" ] || return 1
  awk -v m="$_CTX_CACHE_MARK" 'found { print } $0 == m { found = 1 }' "$cache" > "$rows"
  return 0
}

# _ctx_cache_write <task> <rows-file> — record the rows just computed under
# the fingerprint that produced them. Through a temporary and `mv`
# (convention-shell): a reader must never see a half-written cache.
#
# A full `if`, not `cmd && mv` (review, knowledge-costs-one-walk): this is the
# last statement _ctx_required_rows calls before returning, so a failed write
# — the workspace purged mid-run, a full disk, a permissions slip — must not
# become that function's own exit status under `set -e` and abort a resolve
# that had already computed the right rows. A cache is a saved recomputation,
# never a requirement to have one.
_ctx_cache_write() {
  local task="$1" rows="$2" cache tmp
  # A cache is optional (see above), so a workspace that is not this
  # repository's own is left unwritten rather than refused: the same check as
  # every other writer, asked in a subshell so a refusal only skips the cache.
  ( _task_guard_write "$task" "context" ) >/dev/null 2>&1 || return 0
  cache=$(_ctx_cache_file "$task")
  tmp="$cache.tmp.$$"
  jig_cleanup_add "$tmp"
  if { _ctx_cache_fingerprint; printf '%s\n' "$_CTX_CACHE_MARK"; cat "$rows"; } > "$tmp"; then
    mv "$tmp" "$cache"
  else
    rm -f "$tmp"
  fi
}

# _ctx_required_rows <rows-file> — write "<relpath><TAB><reason>" for every
# required knowledge document: load policy and selector matches, the ids named
# with --ids, then the transitive `requires` closure. Reuses the cache above
# when the task, the selectors and the knowledge tree all still agree with the
# fingerprint that produced it; recomputes and rewrites it otherwise.
_ctx_required_rows() {
  local rows="$1" t doc reason relpath id idmap
  t=$(printf '\t')

  if [ -n "$CTX_TASK" ] && _ctx_cache_read "$CTX_TASK" "$rows"; then
    _ctx_check_selected_sources "$rows"
    return 0
  fi

  : > "$rows"

  while IFS= read -r doc; do
    reason=$(_ctx_select_reason "$doc") || continue
    relpath=$(jig_relpath "$doc" "$JIG_PROJECT")
    printf '%s%s%s\n' "$relpath" "$t" "$reason" >> "$rows"
  done < <(_ctx_active_docs)

  idmap="${TMPDIR:-/tmp}/jig-context-idmap.$$"
  _ctx_id_map "$idmap"

  for id in $CTX_IDS; do
    doc=$(awk -F "$t" -v want="$id" '$1 == want { print $2; exit }' "$idmap")
    [ -n "$doc" ] || { rm -f "$idmap"; jig_die "context: no active document with id: $id"; }
    relpath=$(jig_relpath "$doc" "$JIG_PROJECT")
    if _ctx_listed "$rows" "$relpath"; then continue; fi
    printf '%s%sid: %s\n' "$relpath" "$t" "$id" >> "$rows"
  done

  _ctx_close_requires "$rows" "$idmap"
  rm -f "$idmap"

  sort -o "$rows" "$rows"
  _ctx_check_selected_sources "$rows"

  # A full `if`, not `[ ... ] && ...`: this is the last statement of the
  # function, so a short-circuited `&&` would become its return value and,
  # under `set -e`, fail every taskless call (--no-task, or none active) —
  # exactly the mistake `_ctx_parse_selectors` warns against above.
  if [ -n "$CTX_TASK" ]; then
    _ctx_cache_write "$CTX_TASK" "$rows"
  fi
}

# _ctx_read_path <doc> — what the agent reads for <doc> (jig_knowledge_read_path),
# or death when <doc> is a stub whose source is missing. Only a selected
# document comes here: a stub nobody selected is listed in the catalog as
# "missing source" instead, so that someone else's reorganisation of `docs/`
# stops only the tasks the rule applies to (ADR-0014 as amended).
_ctx_read_path() {
  local doc="$1" readp rc=0
  jig_knowledge_read_path_v readp "$doc" || rc=$?
  if [ "$rc" -ne 0 ]; then
    jig_die "context: $(jig_relpath "$doc" "$JIG_PROJECT") is selected but its source $readp is missing; fix the link or reject the stub"
  fi
  printf '%s\n' "$readp"
}

# _ctx_check_selected_sources <rows-file> — die on the first required stub
# whose source is missing. Run where the rows are built, in the calling shell:
# the readers below run inside $(...), where jig_die would end only a subshell.
_ctx_check_selected_sources() {
  local relpath reason
  while IFS="$(printf '\t')" read -r relpath reason; do
    [ -n "$relpath" ] || continue
    _ctx_read_path "$JIG_PROJECT/$relpath" >/dev/null
  done < "$1"
}

# _ctx_read_rows <rows-file> — the required rows as the agent reads them: a
# stub's row names its source, and its reason says which stub linked it. The
# rows themselves keep document paths, which `requires` closure and the
# catalog's de-duplication read frontmatter from. Each row is read without a
# process: the block as fm_block reads it, its fields as fm_get gives them.
_ctx_read_rows() {
  local relpath reason doc t block src readp id
  t=$(printf '\t')
  while IFS="$t" read -r relpath reason; do
    [ -n "$relpath" ] || continue
    doc="$JIG_PROJECT/$relpath"
    jig_knowledge_source_v src "$doc"
    if [ -n "$src" ]; then
      jig_knowledge_read_path_v readp "$doc" || :
      fm_block_v block "$doc"
      fm_get_block_v id "$block" id
      printf '%s%s%s; linked by %s\n' "$readp" "$t" "$reason" "$id"
    else
      printf '%s%s%s\n' "$relpath" "$t" "$reason"
    fi
  done < "$1"
}

# _ctx_close_requires <rows-file> <id-map> — add the transitive `requires`
# closure to the required set, in place.
#
# A requirement that resolves to nothing is fatal here rather than quietly
# dropped: returning a partial context that looks complete is exactly the
# failure this feature exists to prevent. `jig knowledge check` reports the
# same thing earlier and in bulk.
_ctx_close_requires() {
  local rows="$1" idmap="$2" t snapshot added relpath reason doc reqid reqdoc reqrel id
  t=$(printf '\t')
  snapshot="${TMPDIR:-/tmp}/jig-context-rows.$$"

  added=1
  while [ "$added" -eq 1 ]; do
    added=0
    cp "$rows" "$snapshot"
    # The snapshot is read here and removed on the fatal path below; SC2094
    # reads that as a read/write overlap, but the removal is followed
    # immediately by jig_die.
    # shellcheck disable=SC2094
    while IFS="$t" read -r relpath reason; do
      [ -n "$relpath" ] || continue
      doc="$JIG_PROJECT/$relpath"
      id=$(fm_get "$doc" id)
      while IFS= read -r reqid; do
        [ -n "$reqid" ] || continue
        reqdoc=$(awk -F "$t" -v want="$reqid" '$1 == want { print $2; exit }' "$idmap")
        if [ -z "$reqdoc" ]; then
          rm -f "$snapshot"
          jig_die "context: $relpath requires unknown or inactive document: $reqid; run: jig knowledge check"
        fi
        reqrel=$(jig_relpath "$reqdoc" "$JIG_PROJECT")
        if _ctx_listed "$rows" "$reqrel"; then continue; fi
        printf '%s%srequires: %s\n' "$reqrel" "$t" "$id" >> "$rows"
        added=1
      done < <(fm_list "$doc" requires)
    done < "$snapshot"
  done

  rm -f "$snapshot"
}

# Validate synchronously: errors inside a process-substitution producer are lost.
_ctx_check_globals() {
  local g
  for g in $_CTX_GLOBAL_FILES; do
    if [ ! -f "$JIG_PROJECT/$JIG_AI_DIR/knowledge/$g" ] || [ ! -r "$JIG_PROJECT/$JIG_AI_DIR/knowledge/$g" ]; then
      jig_die "context: missing or unreadable mandatory global: $JIG_AI_DIR/knowledge/$g; restore project knowledge"
    fi
  done
}

# _ctx_global_rows — "<relpath><TAB>global" for each global document present.
_ctx_global_rows() {
  local t g
  t=$(printf '\t')
  for g in $_CTX_GLOBAL_FILES; do
    [ -f "$JIG_PROJECT/$JIG_AI_DIR/knowledge/$g" ] || continue
    printf '%s/knowledge/%s%sglobal\n' "$JIG_AI_DIR" "$g" "$t"
  done
}

# _ctx_catalog_rows <rows-file> — "<relpath><TAB><id><TAB><summary>" for active
# documents of the entered domains that are NOT required, plus every active
# project-wide document — one with neither `domains` nor `paths`, such as a
# team's own ADR or conventions linked in place (ADR-0036). Such a document
# belongs to no domain an agent could enter and matches no file it could
# touch, so without this it would reach no agent at all (ADR-0014 amendment
# 2026-09-18). Metadata only: the agent decides whether to pull one in with
# --ids, and no body is loaded merely because it is listed. A `load: stage`
# document is never listed: it is required at its stage or not offered at all.
_ctx_catalog_rows() {
  local rows="$1" t doc block relpath id summary dom hit readp read_rc doms
  t=$(printf '\t')

  while IFS= read -r doc; do
    relpath=$(jig_relpath "$doc" "$JIG_PROJECT")
    if _ctx_listed "$rows" "$relpath"; then continue; fi
    # One fm_block per document: everything below reads this instead of
    # re-reading and re-parsing $doc for each of domains, paths, id and
    # summary in turn (knowledge-costs-one-walk task.md).
    block=$(fm_block "$doc")
    [ "$(fm_get_block "$block" load)" = stage ] && continue
    hit=0
    doms=$(fm_list_block "$block" domains)
    if [ -z "$doms" ]; then
      [ -z "$(fm_list_block "$block" paths)" ] && hit=1
    elif [ -n "$CTX_DOMAINS" ]; then
      while IFS= read -r dom; do
        [ -n "$dom" ] || continue
        _ctx_domain_matches_any "$dom" "$CTX_DOMAINS" && { hit=1; break; }
      done <<EOF_DOMS
$doms
EOF_DOMS
    fi
    [ "$hit" -eq 1 ] || continue
    id=$(fm_get_block "$block" id)
    summary=$(fm_get_block "$block" summary)
    [ -n "$summary" ] || summary="(no summary)"
    if [ -n "$(fm_get_block "$block" source)" ]; then
      read_rc=0
      jig_knowledge_read_path_v readp "$doc" || read_rc=$?
      if [ "$read_rc" -eq 0 ]; then
        relpath=$readp
      else
        summary="missing source: $readp"
      fi
    fi
    printf '%s%s%s%s%s\n' "$relpath" "$t" "$id" "$t" "$summary"
  done < <(_ctx_active_docs) | sort
}

# _ctx_workspace_rows — the current task's own artifacts.
_ctx_workspace_rows() {
  local t wdir wf
  t=$(printf '\t')
  [ -n "$CTX_TASK" ] || return 0
  wdir="$JIG_AI_DIR/workspace/tasks/$CTX_TASK"
  [ -f "$JIG_PROJECT/$wdir/task.md" ] && printf '%s/task.md%sworkspace\n' "$wdir" "$t"
  for wf in $_CTX_WORKSPACE_ARTIFACTS; do
    [ -f "$JIG_PROJECT/$wdir/$wf" ] || continue
    printf '%s/%s%sworkspace\n' "$wdir" "$wf" "$t"
  done
}

# _ctx_linked_rows <task-id> — the documents the task's `Linked:` lines reach
# in neighbouring repositories (jig_task_ref,
# adr-20261029-a-task-reads-a-neighbouring-repository-through-a-link): one
# `<absolute path><TAB><ref>` line per document that exists, and one
# `-<TAB><ref><TAB><why>` line per link that reaches nothing. A linked task
# gives its task.md and the same artifacts `workspace:` lists for this task;
# a linked spec its spec.md and roadmap.md. Never cached: the neighbour
# changes independently of this repository's knowledge.
_ctx_linked_rows() {
  local id="$1" md ref f files t own
  t=$(printf '\t')
  [ -n "$id" ] || return 0
  md="$(task_dir "$id")/task.md"
  [ -f "$md" ] || return 0
  own=$(cd -P "$(task_dir "$id")" 2>/dev/null && pwd -P) || own=""
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    if ! jig_task_ref "$ref"; then
      printf -- '-%s%s%smalformed link: %s; the form is <repo>#<task-id> or <repo>#spec/<spec-id>\n' \
        "$t" "$ref" "$t" "$_JIG_REF_ERROR"
      continue
    fi
    if ! jig_task_ref_dir; then
      printf -- '-%s%s%s%s\n' "$t" "$ref" "$t" "$_JIG_REF_ERROR"
      continue
    fi
    # A link back to the task itself (`.#<own-id>`) gives nothing: its own
    # artifacts are `workspace:` lines, never tracked by the ledger (ADR-0015).
    if [ "$_JIG_REF_KIND" = task ] && [ -n "$own" ] \
       && [ "$(cd -P "$_JIG_REF_DIR" 2>/dev/null && pwd -P)" = "$own" ]; then
      printf -- '-%s%s%sthis is the task itself\n' "$t" "$ref" "$t"
      continue
    fi
    if [ "$_JIG_REF_KIND" = spec ]; then
      files="spec.md roadmap.md"
    else
      files="task.md $_CTX_WORKSPACE_ARTIFACTS"
    fi
    for f in $files; do
      [ -f "$_JIG_REF_DIR/$f" ] || continue
      printf '%s/%s%s%s\n' "$_JIG_REF_DIR" "$f" "$t" "$ref"
    done
  done < <(jig_task_links "$md")
}

# _ctx_linked_docs <task-id> — the linked documents that exist, one path per line.
_ctx_linked_docs() {
  _ctx_linked_rows "$1" | awk -F '\t' '$1 != "-" { print $1 }'
}

# _ctx_hash_paths <list-file> — `<hash><TAB><path>` for every path in the
# list. Repository-relative paths are hashed by one git process from the
# project root; absolute ones — linked documents — by one git process per
# directory, run in that directory on bare file names: git on Windows cannot
# read an absolute path through stdin (convention-shell, ADR-0037).
_ctx_hash_paths() {
  local list="$1" dir
  jig_cleanup_add "$list.rel"
  jig_cleanup_add "$list.abs"
  jig_cleanup_add "$list.h"
  jig_cleanup_add "$list.n"
  awk 'substr($0, 1, 1) != "/" && $0 != ""' "$list" > "$list.rel"
  awk 'substr($0, 1, 1) == "/"' "$list" > "$list.abs"
  if [ -s "$list.rel" ]; then
    jig_hash_list "$JIG_PROJECT" "$list.rel" > "$list.h" || return 1
    paste "$list.h" "$list.rel"
  fi
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    D="$dir/" awk '
      BEGIN { d = ENVIRON["D"] }
      index($0, d) == 1 { n = substr($0, length(d) + 1); if (index(n, "/") == 0) print n }
    ' "$list.abs" > "$list.n"
    jig_hash_list "$dir" "$list.n" > "$list.h" || return 1
    paste "$list.h" <(D="$dir/" awk '{ print ENVIRON["D"] $0 }' "$list.n")
  done < <(sed 's|/[^/]*$||' "$list.abs" | sort -u)
  rm -f "$list.rel" "$list.abs" "$list.h" "$list.n"
}

# _ctx_linked_lines — resolve's `linked:` lines for the current task. A
# document whose content differs from the hash the ledger holds for it says
# so: the change reaches the agent at the next stage it enters.
_ctx_linked_lines() {
  local rows ledger changed="" list path ref why t
  t=$(printf '\t')
  [ -n "$CTX_TASK" ] || return 0
  rows=$(_ctx_linked_rows "$CTX_TASK")
  [ -n "$rows" ] || return 0
  ledger=$(_ctx_ledger_file "$CTX_TASK")
  if [ -f "$ledger" ]; then
    list=$(mktemp "${TMPDIR:-/tmp}/jig-context-linked.XXXXXX")
    jig_cleanup_add "$list"
    printf '%s\n' "$rows" | awk -F '\t' '$1 != "-" { print $1 }' > "$list"
    if [ -s "$list" ]; then
      # $t, not a `\t` escape: BSD sed does not read one in a replacement.
      changed=$({
        sed "s/^/L$t/" "$ledger"
        _ctx_hash_paths "$list" | sed "s/^/W$t/"
      } | awk -F '\t' '$1 == "L" { have[$3] = $2; next } $1 == "W" && ($3 in have) && have[$3] != $2 { print $3 }')
    fi
    rm -f "$list"
  fi
  while IFS="$t" read -r path ref why; do
    [ -n "$path" ] || continue
    if [ "$path" = "-" ]; then
      printf '%-10s %s  unreachable: %s\n' "linked:" "$ref" "$why"
    elif [ -n "$changed" ] && jig_has_line "$path" "$changed"; then
      printf '%-10s %s  (%s; changed since acknowledged)\n' "linked:" "$path" "$ref"
    else
      printf '%-10s %s  (%s)\n' "linked:" "$path" "$ref"
    fi
  done <<< "$rows"
}

ctx_resolve() {
  _ctx_parse_selectors "$@"
  # Only a task named with --task: one guessed from the branch is not a
  # declared entry into a stage.
  if [ "$CTX_TASK_NAMED" -eq 1 ] && [ -n "$CTX_STAGE" ]; then
    _ctx_honour_pause "$CTX_TASK" "$CTX_STAGE" || return $?
  fi

  local rows relpath reason id summary
  rows="${TMPDIR:-/tmp}/jig-context-required.$$"
  _ctx_required_rows "$rows"

  while IFS= read -r relpath; do
    [ -n "$relpath" ] || continue
    printf '%-10s %s\n' "global:" "$relpath"
  done < <(_ctx_global_rows | cut -f1)

  while IFS="$(printf '\t')" read -r relpath reason; do
    [ -n "$relpath" ] || continue
    printf '%-10s %s  (%s)\n' "required:" "$relpath" "$reason"
  done < <(_ctx_read_rows "$rows")

  if [ "$CTX_CATALOG" -eq 1 ]; then
    while IFS="$(printf '\t')" read -r relpath id summary; do
      [ -n "$relpath" ] || continue
      printf '%-10s %s  [%s] %s\n' "catalog:" "$relpath" "$id" "$summary"
    done < <(_ctx_catalog_rows "$rows")
  fi

  while IFS="$(printf '\t')" read -r relpath reason; do
    [ -n "$relpath" ] || continue
    printf '%-10s %s\n' "workspace:" "$relpath"
  done < <(_ctx_workspace_rows)
  _ctx_linked_lines
  [ -z "$CTX_TASK" ] || _ctx_queue_lines "$CTX_TASK"

  rm -f "$rows"
}

# _ctx_honour_pause <id> <stage> — a named task resolving the context of a
# named stage is entering that stage, the one boundary an agent passes with or
# without autopilot: a pause asked of the task is honoured here, before any
# context is printed (adr-20261019-a-pause-request-is-honoured-at-the-stage-boundary).
# The pause is task's to write, so it runs as a process (ARCHITECTURE.md).
# Exit 4 when the task was paused, after saying what to do next; exit 0 when
# nothing was asked, or when the pause could not be made — the request then
# stays, sticky, and reading the context never breaks on the queue.
_ctx_honour_pause() {
  local id="$1" stage="$2" out rc=0
  jig_pause_request "$id" || return 0
  out=$("$JIG_SELF" task pause "$id" --if-requested --stage "$stage" 2>&1) || rc=$?
  if [ "$rc" -eq 4 ]; then
    printf '%s\n' "$out"
    printf 'next:      a person asked for this pause; do not start the %s stage, end the session; jig task resume %s continues the task\n' "$stage" "$id"
    return 4
  fi
  [ "$rc" -eq 0 ] || printf 'jig: warning: context: the pause requested for %s was not honoured: %s\n' "$id" "$out" >&2
  return 0
}

# --- the context ledger ----------------------------------------------------------
# One line per acknowledged document: `<git-hash><TAB><repo-relative-path>`,
# or an absolute path for a document a `Linked:` line of the task reaches,
# stored in the task workspace, which is gitignored — an acknowledgement is a
# fact about one session, never durable knowledge (RULES.md).
#
# What it proves is narrow and worth stating plainly: the agent said it read
# the document. It is not evidence of comprehension, and a passing guard is not
# evidence that the knowledge was applied. Same standing as "a skip is not a
# pass" — useful precisely because nobody overstates it.

_ctx_ledger_file() {
  printf '%s/context\n' "$(task_dir "$1")"
}

# _ctx_check_knowledge_path <relpath> — a caller-supplied path is validated
# before it is joined to the project root (RULES.md invariant, ADR-0008).
# Sets _CTX_PATH_PROBLEM to what is wrong with it and returns 1, or returns 0:
# `acknowledge` checks every path of a batch and refuses them all in one
# message. Called as a plain command, never in `$(...)`, so that a batch starts
# no process per path (conventions/shell.md).
#
# The one exception to "repository-relative" is a document a `Linked:` line of
# the task reaches in a neighbouring repository: accepted when it is one of
# the paths _ctx_linked_docs gives now (_CTX_LINKED_DOCS, which ctx_acknowledge
# computes once), never any other absolute path
# (adr-20261029-a-task-reads-a-neighbouring-repository-through-a-link).
_CTX_LINKED_DOCS=""
_CTX_PATH_PROBLEM=""
_ctx_check_knowledge_path() {
  local rel="$1"
  _CTX_PATH_PROBLEM=""
  case "$rel" in
    /*)
      if [ -n "$_CTX_LINKED_DOCS" ] && jig_has_line "$rel" "$_CTX_LINKED_DOCS"; then
        return 0
      fi
      printf -v _CTX_PATH_PROBLEM 'path must be repository-relative: %s (an absolute path only for a document a Linked: line of the task reaches)' "$rel"
      return 1
      ;;
    *..*) printf -v _CTX_PATH_PROBLEM "path may not contain '..': %s" "$rel"; return 1 ;;
  esac
  case "$rel" in
    "$JIG_AI_DIR/knowledge/"*.md) ;;
    *)
      # A source an accepted stub links is read in the stub's place, so its
      # reading is acknowledged too — that file, not any file (ADR-0015 as
      # amended).
      if ! _ctx_is_linked_source "$rel"; then
        printf -v _CTX_PATH_PROBLEM 'not a knowledge document or a linked source: %s' "$rel"
        return 1
      fi
      # The same test resolution applies: no symlink, nothing outside the
      # repository (jig_knowledge_read_path).
      if [ ! -f "$JIG_PROJECT/$rel" ] || [ -L "$JIG_PROJECT/$rel" ]; then
        printf -v _CTX_PATH_PROBLEM 'no such document: %s' "$rel"
        return 1
      fi
      local root dir
      root=$(cd -P "$JIG_PROJECT" && pwd -P)
      if ! dir=$(cd -P "$(dirname "$JIG_PROJECT/$rel")" 2>/dev/null && pwd -P); then
        printf -v _CTX_PATH_PROBLEM 'no such document: %s' "$rel"
        return 1
      fi
      case "$dir/" in
        "$root/"*) ;;
        *) printf -v _CTX_PATH_PROBLEM 'linked source leaves the repository: %s' "$rel"; return 1 ;;
      esac
      ;;
  esac
  if [ ! -f "$JIG_PROJECT/$rel" ]; then
    printf -v _CTX_PATH_PROBLEM 'no such document: %s' "$rel"
    return 1
  fi
  return 0
}

# _ctx_check_revoked_path <relpath> <ledger-paths> — the shape check for a
# path whose acknowledgement is withdrawn: the same refusals of an absolute
# path and of `..`, and the path must be in the ledger. The document need not
# exist any more: an acknowledgement of a deleted document is withdrawn too.
# Sets _CTX_PATH_PROBLEM and returns 1, as above.
_ctx_check_revoked_path() {
  local rel="$1" have="$2"
  _CTX_PATH_PROBLEM=""
  case "$rel" in
    /*)
      if ! jig_has_line "$rel" "$have"; then
        printf -v _CTX_PATH_PROBLEM 'path must be repository-relative: %s (an absolute path only for a document a Linked: line of the task reaches)' "$rel"
        return 1
      fi
      ;;
    *..*) printf -v _CTX_PATH_PROBLEM "path may not contain '..': %s" "$rel"; return 1 ;;
  esac
  if ! jig_has_line "$rel" "$have"; then
    printf -v _CTX_PATH_PROBLEM 'not acknowledged for this task: %s' "$rel"
    return 1
  fi
  return 0
}

# _ctx_normalise_path_v <var> <path> — sets <var> to the path as guard and
# resolve print it. A
# leading `./` goes, and an absolute path inside the project becomes
# repository-relative: an agent in a task worktree often writes one, and it
# names the same document. Nothing is accepted by this alone — the result is
# checked as any other path (_ctx_check_knowledge_path). A linked document's
# absolute path is kept as it is.
_ctx_normalise_path_v() {
  local _np_var="$1" p="$2" dir base phys
  while :; do
    case "$p" in
      ./*) p="${p#./}" ;;
      *) break ;;
    esac
  done
  case "$p" in
    /*)
      if [ -n "$_CTX_LINKED_DOCS" ] && jig_has_line "$p" "$_CTX_LINKED_DOCS"; then
        printf -v "$_np_var" '%s' "$p"
        return 0
      fi
      case "$p" in
        "$JIG_PROJECT/"*) printf -v "$_np_var" '%s' "${p#"$JIG_PROJECT/"}"; return 0 ;;
      esac
      # The same directory reached by another spelling — /var and
      # /private/var on macOS — compared physically (conventions/shell.md).
      dir=$(dirname "$p")
      base=$(basename "$p")
      # One subshell, and only for an absolute path outside the project's
      # own spelling.
      if phys=$(cd -P "$dir" 2>/dev/null && pwd -P); then
        case "$phys/" in
          "$JIG_PROJECT/"*)
            phys="${phys#"$JIG_PROJECT"}"
            phys="${phys#/}"
            if [ -n "$phys" ]; then printf -v "$_np_var" '%s/%s' "$phys" "$base"; else printf -v "$_np_var" '%s' "$base"; fi
            return 0
            ;;
        esac
      fi
      ;;
  esac
  printf -v "$_np_var" '%s' "$p"
}

# _ctx_is_linked_source <relpath> — true when a resolvable stub links <relpath>.
_ctx_is_linked_source() {
  local want="$1" doc
  while IFS= read -r doc; do
    [ -n "$doc" ] || continue
    fm_has "$doc" || continue
    [ "$(jig_knowledge_source "$doc")" = "$want" ] || continue
    jig_knowledge_status_resolvable "$(fm_get "$doc" status)" && return 0
  done < <(jig_knowledge_docs)
  return 1
}

# jig context acknowledge --task <id> [--stage <stage> | --revoke] --files <list>|-
#
# Records documents the agent states it has read, or with --revoke withdraws
# such a record. A revoke drops a path's line whatever stage it was made at, so
# `--revoke --stage` is refused rather than the stage silently ignored. Each ledger line is `<hash><TAB><path><TAB><stage>`: the stage
# the acknowledgement was made at, `-` when none was given. A line written
# before the stage field existed has two fields and reads as made at no stage.
# The stage is the acknowledger's own statement, with the standing of the
# acknowledgement itself: `guard` reports it, and nothing gates on it (ADR-0015
# as amended 2026-11-06).
#
# A batch is all or nothing: every path is checked first, every refused one is
# named, and the ledger is untouched unless all of them pass.
ctx_acknowledge() {
  local task_id="" files_arg="" files_stdin=0 files ledger tmp rel t hash rest count
  local stage="-" stage_given=0 revoke=0 norm="" problems="" have=""
  t=$(printf '\t')

  while [ $# -gt 0 ]; do
    case "$1" in
      --task) [ $# -ge 2 ] || jig_die "context: --task requires a value"; task_id="$2"; shift 2 ;;
      --files)
        [ $# -ge 2 ] || jig_die "context: --files requires a value"
        if [ "$2" = "-" ]; then files_stdin=1; else files_arg="$2"; fi
        shift 2
        ;;
      --stage)
        [ $# -ge 2 ] || jig_die "context: --stage requires a value"
        jig_valid_stage "$2" || jig_die "context: invalid stage: $2"
        stage="$2"
        stage_given=1
        shift 2
        ;;
      --revoke) revoke=1; shift ;;
      *) jig_die "context: unknown argument: $1" ;;
    esac
  done
  if [ "$revoke" -eq 1 ] && [ "$stage_given" -eq 1 ]; then
    jig_die "context acknowledge: --revoke takes no --stage: a revoke withdraws the path's acknowledgement whatever stage it was made at"
  fi

  [ -n "$task_id" ] || jig_die "context acknowledge: --task is required"
  [ -f "$(task_dir "$task_id")/state" ] || jig_die "context: unknown task: $task_id"
  _task_guard_write "$task_id" "context acknowledge"

  if [ "$files_stdin" -eq 1 ]; then
    files=$(cat)
  elif [ -n "$files_arg" ]; then
    files=$(printf '%s' "$files_arg" | tr ',' '\n')
  else
    jig_die "context acknowledge: --files is required"
  fi
  files=$(printf '%s\n' "$files" | sed '/^$/d')
  [ -n "$files" ] || jig_die "context acknowledge: --files is empty"

  ledger=$(_ctx_ledger_file "$task_id")
  tmp="$ledger.tmp.$$"
  # Registered before anything can refuse: a refusal must not leave either
  # behind in the workspace (conventions/shell.md).
  jig_cleanup_add "$tmp"
  jig_cleanup_add "$tmp.rel"
  jig_cleanup_add "$tmp.hash"
  _CTX_LINKED_DOCS=$(_ctx_linked_docs "$task_id")
  if [ -f "$ledger" ]; then have=$(cut -f2 "$ledger"); fi

  # Every path is normalised and checked before anything is written or hashed.
  count=0
  : > "$tmp.rel"
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    _ctx_normalise_path_v rel "$rel"
    if [ "$revoke" -eq 1 ]; then
      _ctx_check_revoked_path "$rel" "$have" || true
    else
      _ctx_check_knowledge_path "$rel" || true
    fi
    if [ -n "$_CTX_PATH_PROBLEM" ]; then
      problems="$problems  $_CTX_PATH_PROBLEM"$'\n'
      continue
    fi
    if jig_has_line "$rel" "$norm"; then continue; fi
    norm="$norm$rel"$'\n'
    printf '%s\n' "$rel" >> "$tmp.rel"
    count=$((count + 1))
  done < <(printf '%s\n' "$files")
  if [ -n "$problems" ]; then
    rm -f "$tmp.rel"
    printf '%s' "$problems" | sed 's/^  /context acknowledge: /' >&2
    jig_die "context acknowledge: $(printf '%s' "$problems" | sed '/^$/d' | wc -l | tr -d ' ') path(s) refused; nothing recorded. Give the paths as jig context guard prints them"
  fi

  # Rewrite through a temporary and `mv` (convention-shell): a crash must not
  # leave a half-written ledger, which would read as "already acknowledged".
  # The lines for the given paths are dropped and, unless revoking, written
  # again with their new hash and stage; every other line is kept whole.
  : > "$tmp"
  if [ -f "$ledger" ]; then
    while IFS="$t" read -r hash rel rest; do
      [ -n "$rel" ] || continue
      if jig_has_line "$rel" "$norm"; then continue; fi
      if [ -n "$rest" ]; then
        printf '%s%s%s%s%s\n' "$hash" "$t" "$rel" "$t" "$rest" >> "$tmp"
      else
        printf '%s%s%s\n' "$hash" "$t" "$rel" >> "$tmp"
      fi
    done < "$ledger"
  fi

  if [ "$revoke" -eq 0 ]; then
    # Repository-relative paths are hashed by one git process, linked
    # documents by one per directory (_ctx_hash_paths), into the ledger's own
    # `<hash><TAB><path>`; the stage, validated above, is appended.
    if ! _ctx_hash_paths "$tmp.rel" > "$tmp.hash"; then
      rm -f "$tmp" "$tmp.rel" "$tmp.hash"
      jig_die "context acknowledge: could not hash the documents"
    fi
    sed "s/\$/$t$stage/" "$tmp.hash" >> "$tmp"
  fi
  rm -f "$tmp.rel" "$tmp.hash"

  sort -o "$tmp" "$tmp"
  mv "$tmp" "$ledger"
  if [ "$revoke" -eq 1 ]; then
    printf 'revoked %s document(s) for %s\n' "$count" "$task_id"
  elif [ "$stage" = "-" ]; then
    printf 'acknowledged %s document(s) for %s\n' "$count" "$task_id"
  else
    printf 'acknowledged %s document(s) for %s at %s\n' "$count" "$task_id" "$stage"
  fi
}

# _ctx_tracked_paths <rows-file> — every path whose reading is tracked: the
# globals, the required set, and the documents the task's `Linked:` lines reach
# that exist now. Workspace artifacts are returned by resolve but never
# acknowledged; they are the task's own output, not knowledge it owes a reading
# of. A linked task's are another task's output, which this task owes a
# reading of: that is what the link says.
_ctx_tracked_paths() {
  _ctx_tracked_rows "$1" | cut -f1
}

# _ctx_tracked_rows <rows-file> — the same paths, each with the reason it is
# tracked, as resolve prints it: `global`, `paths: <glob>`, `domains: <d>`,
# `requires: <id>`, `id: <id>`, or `linked`. One row per path, sorted. What
# guard shows next to a pending document, so that what the diff asks a reader
# to read is said, not only listed.
_ctx_tracked_rows() {
  local t
  t=$(printf '\t')
  {
    _ctx_global_rows
    _ctx_read_rows "$1"
    _ctx_linked_docs "$CTX_TASK" | sed "s/\$/${t}linked/"
  } | awk -F '\t' 'NF && !seen[$1]++' | sort
}

# _ctx_pending_paths <rows-file> <ledger> — tracked documents with no
# acknowledgement, or whose content has changed since one. A changed document
# becomes pending again: that is the point of hashing rather than listing.
#
# One git process hashes every tracked document of this repository — one more
# per directory of linked documents (_ctx_hash_paths) — and one awk compares
# them with the ledger; the per-document loop started a git and an awk for each. The two inputs are tagged rather than joined on NR == FNR,
# which goes wrong when the ledger is empty (conventions/shell.md).
_ctx_pending_paths() {
  local rows="$1" ledger="$2" paths relpath tmp t
  t=$(printf '\t')
  paths=$(_ctx_tracked_paths "$rows")
  [ -n "$paths" ] || return 0
  tmp=$(mktemp "${TMPDIR:-/tmp}/jig-context-pending.XXXXXX")
  jig_cleanup_add "$tmp"
  while IFS= read -r relpath; do
    [ -n "$relpath" ] || continue
    printf '%s\n' "$relpath"
  done > "$tmp" < <(printf '%s\n' "$paths")
  jig_cleanup_add "$tmp.hash"
  if ! _ctx_hash_paths "$tmp" > "$tmp.hash"; then
    rm -f "$tmp" "$tmp.hash"
    jig_die "context: could not hash the tracked documents"
  fi
  {
    # $t, not a `\t` escape: BSD sed does not read one in a replacement.
    if [ -f "$ledger" ]; then sed "s/^/L$t/" "$ledger"; fi
    sed "s/^/W$t/" "$tmp.hash"
  } | awk -F '\t' '$1 == "L" { have[$3] = $2; next } $1 == "W" && have[$3] != $2 { print $3 }'
  rm -f "$tmp" "$tmp.hash"
}

ctx_pending() {
  _ctx_parse_selectors "$@"
  local rows ledger
  rows="${TMPDIR:-/tmp}/jig-context-required.$$"
  _ctx_required_rows "$rows"
  if [ -z "$CTX_TASK" ]; then
    rm -f "$rows"
    # Keep the historical implicit "no current task" result silent. An
    # explicit research request says why no ledger exists so callers cannot
    # overstate it as a completed read check (ADR-0021).
    if [ "$CTX_NO_TASK" -eq 1 ]; then
      printf 'context pending: no task workspace; nothing tracked\n'
    fi
    return 0
  fi
  ledger=$(_ctx_ledger_file "$CTX_TASK")
  _ctx_pending_paths "$rows" "$ledger"
  rm -f "$rows"
}

ctx_guard() {
  _ctx_parse_selectors "$@"

  local rows ledger pending tracked tracked_count pending_count t
  t=$(printf '\t')
  rows="${TMPDIR:-/tmp}/jig-context-required.$$"
  _ctx_required_rows "$rows"

  # T0 and T1 deliberately have no workspace (jig-task), so there is no ledger
  # to check. Saying so out loud is the whole point: a skill can call the guard
  # unconditionally, and the report never implies a check that did not happen.
  if [ -z "$CTX_TASK" ]; then
    rm -f "$rows"
    printf 'context guard: no task workspace; nothing tracked\n'
    return 0
  fi

  ledger=$(_ctx_ledger_file "$CTX_TASK")

  pending=$(_ctx_pending_paths "$rows" "$ledger")
  tracked=$(_ctx_tracked_rows "$rows")
  tracked_count=$(printf '%s\n' "$tracked" | sed '/^$/d' | wc -l | tr -d ' ')
  rm -f "$rows"

  if [ -z "$pending" ]; then
    printf 'context guard: ok (%s document(s) acknowledged)\n' "$tracked_count"
    _ctx_guard_attribution "$ledger" "$tracked"
    return 0
  fi

  pending_count=$(printf '%s\n' "$pending" | sed '/^$/d' | wc -l | tr -d ' ')
  printf 'context guard: %s of %s document(s) not acknowledged:\n' \
    "$pending_count" "$tracked_count" >&2
  # Each with the reason it is required, as resolve gives it.
  {
    printf '%s\n' "$tracked" | sed "s/^/R$t/"
    printf '%s\n' "$pending" | sed "s/^/P$t/"
  } | awk -F '\t' '
    $1 == "R" { why[$2] = $3; next }
    $1 == "P" && $2 != "" {
      if (why[$2] != "") printf "  %s  (%s)\n", $2, why[$2]
      else printf "  %s\n", $2
    }
  ' >&2
  if [ -n "$CTX_STAGE" ]; then
    printf 'read them, then: jig context acknowledge --task %s --stage %s --files <list>\n' \
      "$CTX_TASK" "$CTX_STAGE" >&2
  else
    printf 'read them, then: jig context acknowledge --task %s --files <list>\n' \
      "$CTX_TASK" >&2
  fi
  return 1
}

# _ctx_guard_attribution <ledger> <tracked-rows> — whose acknowledgements a
# passing guard took: one line per stage they were made at, and a line saying
# so when none was made at the stage this guard was asked for. A reviewer's
# guard passes on the implementer's acknowledgements as readily as on its own;
# this is where that becomes visible. It reports, and changes nothing about
# what passes (ADR-0015 as amended 2026-11-06).
_ctx_guard_attribution() {
  local ledger="$1" tracked="$2" t counts stage n here=0
  t=$(printf '\t')
  [ -f "$ledger" ] || return 0
  counts=$({
    sed "s/^/L$t/" "$ledger"
    printf '%s\n' "$tracked" | cut -f1 | sed "s/^/T$t/"
  } | awk -F '\t' '
    $1 == "L" { st[$3] = (NF >= 4 && $4 != "") ? $4 : "-"; next }
    $1 == "T" && $2 != "" { s = ($2 in st) ? st[$2] : "-"; n[s]++ }
    END { for (k in n) print k "\t" n[k] }
  ' | sort)
  while IFS="$t" read -r stage n; do
    [ -n "$stage" ] || continue
    if [ "$stage" = "-" ]; then
      printf '  %s acknowledged at no stage\n' "$n"
    else
      printf '  %s acknowledged at %s\n' "$n" "$stage"
      if [ "$stage" = "$CTX_STAGE" ]; then here=1; fi
    fi
  done <<< "$counts"
  if [ -n "$CTX_STAGE" ] && [ "$here" -eq 0 ]; then
    printf '  none acknowledged at %s: this guard passed on acknowledgements made elsewhere\n' "$CTX_STAGE"
  fi
  return 0
}
