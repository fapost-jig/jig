# The clock section of scripts/lib/common.sh as it was when the bash Jig was deleted
# (adr-20261211-the-bash-jig-is-deleted): the clock seam test/helpers.ts lays over the
# v0.51.2 baseline of the storage oracle, which knows nothing of JIG_NOW.
# --- the clock -----------------------------------------------------------------
#
# Every reading of the current time goes through the helpers below, so a test can
# pin it: JIG_NOW=<seconds since the epoch> makes them answer that instant (and
# fork nothing); unset or empty they ask `date`. Anything else is refused, never
# read as the real clock — a recording made against a typo would be a lie.
#
# Only a stamp that is written or compared with a recorded time reads this clock.
# Waiting (a deadline, an elapsed time, $SECONDS) and the age of a file (its mtime
# comes from the OS clock) stay on the real one; each such `date` carries the
# marker `# real clock: <why>` on its own line or the line above it, and
# tests/clock.t.sh fails on any `date` that reads "now" and is neither, outside
# this section (which ends at jig_today).

# jig_now_valid — JIG_NOW is unset, empty, or seconds since the epoch (digits,
# fewer than 15 of them). Says nothing.
jig_now_valid() {
  case "${JIG_NOW:-}" in
    *[!0-9]* | ???????????????*) return 1 ;;
  esac
}

# jig_now_check — refuse a JIG_NOW that is not seconds since the epoch. The
# dispatcher runs it once, before any command: a helper below dies only in the
# subshell of a `$(jig_today)`, and the command around it would go on with an
# empty stamp. A `--json` command is checked inside its envelope (json_run).
jig_now_check() {
  jig_now_valid || jig_die "JIG_NOW must be seconds since the epoch, got '$JIG_NOW'"
}

# _jig_now_pin — _JIG_NOW_PIN <- JIG_NOW as a plain number, or empty when unset.
_jig_now_pin() {
  jig_now_check
  _JIG_NOW_PIN=${JIG_NOW:-}
  [ -z "$_JIG_NOW_PIN" ] || _JIG_NOW_PIN=$((10#$_JIG_NOW_PIN))
}

# jig_now_epoch_v <var> — <var> <- seconds since the epoch.
jig_now_epoch_v() {
  _jig_now_pin
  if [ -n "$_JIG_NOW_PIN" ]; then
    printf -v "$1" '%s' "$_JIG_NOW_PIN"
  else
    printf -v "$1" '%s' "$(date +%s)"
  fi
}

# jig_now_date [-u] +<format> — `date` for the current instant, printed: the
# local formats (a day, the status page's time). Pinned, GNU `date -d @<n>`
# first, as jig_utc_from_epoch does: GNU's `-r` takes a file, so the BSD form
# tried first would read a file that happens to be named <n>.
jig_now_date() {
  local u=""
  if [ "$1" = -u ]; then
    u=-u
    shift
  fi
  _jig_now_pin
  if [ -z "$_JIG_NOW_PIN" ]; then
    date ${u:+"$u"} "$1"
  else
    date ${u:+"$u"} -d "@$_JIG_NOW_PIN" "$1" 2>/dev/null \
      || date ${u:+"$u"} -r "$_JIG_NOW_PIN" "$1" 2>/dev/null \
      || jig_die "date cannot format JIG_NOW=$_JIG_NOW_PIN"
  fi
}

# jig_now_utc_v <var> — <var> <- the time as UTC `YYYY-MM-DDTHH:MM:SSZ`; pinned,
# through jig_utc_from_epoch, the one place seconds become UTC.
jig_now_utc_v() {
  local __jnu_at
  _jig_now_pin
  if [ -z "$_JIG_NOW_PIN" ]; then
    printf -v "$1" '%s' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  else
    __jnu_at=$(jig_utc_from_epoch "$_JIG_NOW_PIN") || jig_die "date cannot format JIG_NOW=$_JIG_NOW_PIN"
    printf -v "$1" '%s' "$__jnu_at"
  fi
}

# jig_now_utc — the same, printed, for a stamp written once per command.
jig_now_utc() {
  local __jnp_at
  jig_now_utc_v __jnp_at
  printf '%s\n' "$__jnp_at"
}

jig_today() { jig_now_date +%Y-%m-%d; }
