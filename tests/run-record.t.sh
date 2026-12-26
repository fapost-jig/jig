# Tests of the run record tests/run.sh takes while it runs (tests/lib/run-record.sh): one test run
# per clone (adr-20260925-one-test-run-per-clone-and-a-dead-run-is-not-a-pass). The file is the
# runner's own copy of the record `jig verify` (the TypeScript port) holds and reads, so what is held
# here is that copy's claim, its release and how it reads a record's age. The port's side of the
# same record is next/ts/test/verify-busy.test.ts (and verify-runenv.test.ts, verify-processes.test.ts
# for its waiting).
# shellcheck shell=bash

# verify_uutils_mkdir — put first on PATH a `mkdir` that answers as uutils' does at its
# worst: success though the directory is already there (Ubuntu 25.10 and
# later; adr-20261023-a-claim-is-an-exclusive-create).
verify_uutils_mkdir() {
  local real
  real=$(command -v mkdir)
  mkdir -p uubin
  printf '#!/bin/sh\nexec "%s" -p "$@"\n' "$real" > uubin/mkdir
  chmod +x uubin/mkdir
  PATH="$PWD/uubin:$PATH"
}

# `run` is the claim of the record, not `busy/`: where `mkdir` succeeds for a
# second maker, the second claim still fails and the first record stands.
test_verify_busy_claim_excludes_a_second_where_mkdir_excludes_nobody() {
  verify_uutils_mkdir
  mkdir -p rt
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    JIG_PROJECT=first; _verify_busy_claim "$PWD/rt" || exit 3
    JIG_PROJECT=second; _verify_busy_claim "$PWD/rt" && exit 4
    exit 0'
  assert_eq 0 "$RC" "the second claim was granted (rc $RC): $OUT"
  assert_file_contains rt/busy/run "checkout: first"
}

# --- the record's ttl is its holder's; a run releases only its own ------------

test_verify_busy_claim_records_the_holders_ttl() {
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    JIG_PROJECT=me; _verify_busy_claim "$PWD/rt" 7200 || exit 3'
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains rt/busy/run "ttl: 7200"
}

# The record is the one the port reads (next/ts/src/core/verify/busy.ts): `key: value` lines, the project,
# the holder's pid, its ttl and when it began, and here that the holder is this runner: without that line
# `jig monitor` would call a runner started by hand a `jig verify`.
test_verify_busy_claim_writes_the_fields_the_port_reads() {
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    JIG_PROJECT=me; _verify_busy_claim "$PWD/rt" 60 || exit 3
    printf "%s\n" "$$" > pid'
  assert_eq 0 "$RC" "$OUT"
  assert_file_contains rt/busy/run "checkout: me"
  assert_file_contains rt/busy/run "pid: $(cat pid)"
  assert_file_contains rt/busy/run "ttl: 60"
  assert_file_contains rt/busy/run "since: "
  assert_file_contains rt/busy/run "by: tests/run.sh"
  assert_eq 5 "$(wc -l < rt/busy/run | tr -d ' ')"
}

test_verify_own_release_leaves_a_record_of_another_pid() {
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: /other\npid: 999999\nttl: 60\n' > .ai/runtime/verify/busy/run
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    _verify_busy_release "$PWD/.ai/runtime/verify" own'
  assert_eq 0 "$RC" "$OUT"
  assert_file .ai/runtime/verify/busy/run
  # Taking over a dead or expired record passes no `own`, and still removes it.
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    _verify_busy_release "$PWD/.ai/runtime/verify"'
  assert_eq 0 "$RC" "$OUT"
  assert_no_file .ai/runtime/verify/busy
  # A record of this very process is given back by its own release.
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    JIG_PROJECT=me
    _verify_busy_claim "$PWD/.ai/runtime/verify" 60 || exit 3
    _verify_busy_release "$PWD/.ai/runtime/verify" own'
  assert_eq 0 "$RC" "$OUT"
  assert_no_file .ai/runtime/verify/busy
}

# A directory that is not the clone's record is never emptied, whatever a caller passes.
test_verify_release_touches_only_the_clones_record_directory() {
  mkdir -p elsewhere/busy
  printf 'checkout: /other\npid: 1\n' > elsewhere/busy/run
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    _verify_busy_release "$PWD/elsewhere"'
  assert_eq 0 "$RC" "$OUT"
  assert_file elsewhere/busy/run
}

# The record's directory is the main checkout's, from every worktree of the clone: what is protected is the
# CPU, one per clone.
test_verify_busy_dir_of_a_worktree_is_its_main_checkouts() {
  fixture_repo
  git worktree add -q "$JIG_TEST_TMP.wt" -b wt
  run bash -c '
    . "$JIG_HOME/tests/lib/run-record.sh"
    JIG_PROJECT=$1 jig_verify_busy_dir' _ "$JIG_TEST_TMP.wt"
  assert_eq 0 "$RC" "$OUT"
  assert_eq "$(cd "$PWD" && pwd -P)/.ai/runtime/verify" "$OUT"
}

# verify.busy_ttl: the clone's local file first, then the project's; `0` is off; a mistyped value leaves the
# default of thirty minutes.
test_verify_busy_ttl_reads_the_local_file_then_the_project_then_the_default() {
  mkdir -p .ai
  run bash -c '. "$JIG_HOME/tests/lib/run-record.sh"; JIG_PROJECT=$PWD jig_verify_busy_ttl'
  assert_eq 1800 "$OUT"
  printf 'verify.busy_ttl: 2h   # comment\n' > .ai/config.yaml
  run bash -c '. "$JIG_HOME/tests/lib/run-record.sh"; JIG_PROJECT=$PWD jig_verify_busy_ttl'
  assert_eq 7200 "$OUT"
  printf 'verify.busy_ttl: 5m\n' > .ai/config.local.yaml
  run bash -c '. "$JIG_HOME/tests/lib/run-record.sh"; JIG_PROJECT=$PWD jig_verify_busy_ttl'
  assert_eq 300 "$OUT"
  printf 'verify.busy_ttl: 0\n' > .ai/config.local.yaml
  run bash -c '. "$JIG_HOME/tests/lib/run-record.sh"; JIG_PROJECT=$PWD jig_verify_busy_ttl'
  assert_eq 0 "$OUT"
  printf 'verify.busy_ttl: soon\n' > .ai/config.local.yaml
  run bash -c '. "$JIG_HOME/tests/lib/run-record.sh"; JIG_PROJECT=$PWD jig_verify_busy_ttl'
  assert_eq 1800 "$OUT"
}

# --- the run record under a GNU-shaped stat -----------------------------------
#
# A live holder of the record the run waits for. Its subject is how the record's age is read through `stat`:
# under GNU coreutils `stat -f '%m' <file>` answers a file-system block and fails, and a reader that trusted
# the exit status instead of the value saw no record at all on Linux and in Git Bash.

test_verify_sees_a_live_record_when_the_first_stat_answers_like_gnu() {
  mkdir -p .ai stub
  printf 'verify.busy_ttl: 5m\n' > .ai/config.yaml
  cat > stub/stat <<'STUB'
#!/bin/sh
if [ "$1" = "-f" ]; then
  shift
  for a in "$@"; do
    [ -e "$a" ] && printf '  File: "%s"\n    ID: 0 Namelen: 255\n' "$a"
  done
  exit 1
fi
if [ "$1" = "-c" ]; then
  printf '%s\n' "${JIG_TEST_FAKE_MTIME:-}"
  exit 0
fi
exit 1
STUB
  chmod +x stub/stat

  sleep 120 &
  local holder_pid=$!
  mkdir -p .ai/runtime/verify/busy
  printf 'checkout: /elsewhere\npid: %s\n' "$holder_pid" > .ai/runtime/verify/busy/run

  PATH="$PWD/stub:$PATH" JIG_TEST_FAKE_MTIME="$(date +%s)" \
    bash -c '
      . "$JIG_HOME/tests/lib/run-record.sh"
      JIG_PROJECT=$PWD
      _verify_busy_acquire || exit 3
      [ "${JIG_VERIFY_BUSY:-}" = "$PWD/.ai/runtime/verify" ] || exit 4
      _verify_busy_release "$JIG_VERIFY_BUSY" own' > gnu-out.log 2>&1 &
  local acquire_pid=$!
  local start=$SECONDS
  until grep -q "waiting for it" gnu-out.log 2>/dev/null; do
    if ! kill -0 "$acquire_pid" 2>/dev/null; then
      kill "$holder_pid" 2>/dev/null || true
      fail "the run never saw the record under a GNU-shaped stat: $(cat gnu-out.log); record now: $(cat .ai/runtime/verify/busy/run 2>&1)"
    fi
    if [ $((SECONDS - start)) -ge 60 ]; then
      kill "$holder_pid" 2>/dev/null || true
      kill "$acquire_pid" 2>/dev/null || true
      fail "no waiting line within 60s under a GNU-shaped stat: $(cat gnu-out.log)"
    fi
    sleep 1
  done

  kill "$holder_pid" 2>/dev/null || true
  local rc=0
  wait "$acquire_pid" || rc=$?
  assert_eq 0 "$rc" "$(cat gnu-out.log)"
  assert_file_contains gnu-out.log "verify: waited"
  assert_no_file .ai/runtime/verify/busy
  wait 2>/dev/null || true
}
