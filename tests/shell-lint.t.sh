# Lints over the shell that Jig still ships: no pipeline into a reader that can quit early, and no
# locale restored in bash's own shell. The scan covers the launchers and hooks and the three
# libraries in scripts/, the profiles, the adapters, the CI scripts in .github/scripts and the
# installer; each guard also has a test that plants the shapes it must report and the ones it
# must let through, since a guard over files that must stay clean is green whether it sees
# anything or not. (What was tests/dispatcher.t.sh; the dispatcher's other tests went with
# the bash Jig.)
# shellcheck shell=bash

# No script pipes into a reader that can quit before the end of its input: the
# writer dies of SIGPIPE and pipefail turns a match into a failure — about
# once in a hundred runs when bash is writing line by line, and every single
# time once the output outgrows a pipe buffer. conventions/shell.md carries
# the rule and the cures.
#
# What decides is the stage that writes *into* the reader, not the one that
# starts the pipeline. That is where the EPIPE lands: the reader leaves, and
# the next write by the stage feeding it fails. Everything further upstream
# dies only if that stage does. So `printf … | sed … | head -n 1` is not the
# defect — eleven places in the libraries read a frontmatter key that way, and
# the sed has a couple of short lines left to write, not a buffer's worth, so
# it finishes and the printf behind it finishes with it.
#
# `sed` is therefore deliberately absent from the writer list: shell.md
# blesses `sed -n 's/^key: //p' file | head -n 1` by name. `grep` is on it
# because a grep over a diff is the case the rule cannot bound — nothing at
# the call site says how many lines will match. A `grep -m` reading a *file*
# is not a pipeline and is the cure, not the defect, so only a reader
# preceded by `|` is reported.
#
# The scan joins line continuations before matching, because a pipeline
# written across lines has no single line holding both halves. That is not a
# refinement. `.github/scripts/ci-windows-scope.sh` was written as
# `git diff … \` / `| grep … \` / `| head -n 1`, which dropped the match on
# any diff over a few thousand lines — and when this guard was widened in
# #101 for that very defect, the line-by-line scan walked past it and the
# widening was believed to have caught it. What the widening did pay for is
# a stock profile script, where two greps over `package.json` piped into
# `head -n 1` on one line: one short line each, never seen to fail, and the
# cure — `grep -m 1` on the file — costs nothing and removes a question a
# reader would otherwise answer from the size of someone else's file.
#
# An awk reader is judged differently, on purpose. `| awk` whose program has an
# `exit` outside its END block is reported whatever writes into it. awk cannot
# be told "short writer, safe" the way `sed … | head` is: the flag cure
# (`!f && NF { print; f = 1 }`) costs nothing and reads to the end, and it is
# the only way to catch a shell-function writer — `my_rows | awk '… exit …'`
# names no external writer at all, yet is the case that dies. An `exit` inside
# END has read all input and is fine. Everything from `END {` on counts as the
# END block: counting braces breaks on a `"{"` in an awk string. The accepted
# limitation is a rule written after END that exits, which is missed. A
# multi-line program is joined while the quotes after the awk are odd in
# number; `NAME=value awk` prefixes are allowed. `||` is not a pipe.
#
# _pipe_guard_hits <dir>… — one line per pipeline found, `<file>:<line>:
# <joined text>`, the line being where the pipeline starts. No pipe of its
# own: `find … -exec … +` keeps this guard out of its own scan.
_pipe_guard_hits() {
  find "$@" -type f -exec awk '
    function quotes(s) { return gsub(/\047/, "", s) }
    function flag(text,   prog) {
      if (text ~ /(printf|echo|grep|find|sort|git|awk)[^|#]*\|[[:space:]]*(grep -[a-zA-Z]*[qm]|head([[:space:]]|$))/) {
        printf "%s:%d: %s\n", origin, start, text
        return
      }
      if (match(text, AWKPIPE)) {
        prog = substr(text, RSTART + RLENGTH)
        sub(/(^|[^a-zA-Z_])END[[:space:]]*\{.*/, "", prog)
        if (prog ~ /(^|[^a-zA-Z_])exit([^a-zA-Z_]|$)/)
          printf "%s:%d: %s\n", origin, start, text
      }
    }
    BEGIN { AWKPIPE = "(^|[^|])\\|[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*awk[[:space:]]" }
    # One awk reads every file `find` hands over, so a pipeline still being
    # joined when a file ends is flushed here rather than dropped — and it is
    # reported against the file it started in, which by now is not FILENAME.
    FNR == 1 { flag(buf); buf = "" }
    {
      line = $0
      # A comment runs to the end of its physical line, so a backslash there
      # continues nothing — and a pipeline in a header is an example.
      if (buf == "" && line ~ /^[[:space:]]*#/) next
      if (buf == "") { origin = FILENAME; start = FNR }
      # Only the line terminator is stripped, never trailing blanks: bash
      # continues a line on a backslash that ends it, and a backslash before
      # a space just escapes the space. A Windows checkout leaves the CR on
      # the record where MSYS awk has not already dropped it.
      sub(/\r$/, "", line)
      if (line ~ /\\$/) { sub(/\\$/, " ", line); buf = buf line; next }
      buf = buf line
      # A single-quoted awk program still open at the end of the line goes on
      # to the next one; an odd number of quotes after the awk says so.
      if (match(buf, AWKPIPE) && quotes(substr(buf, RSTART)) % 2 == 1) { buf = buf " "; next }
      flag(buf)
      buf = ""
    }
    END { flag(buf) }
  ' {} +
}

test_no_script_pipes_into_an_early_quitting_reader() {
  local hits
  hits=$(_pipe_guard_hits "$JIG_HOME/scripts" "$JIG_HOME/profiles" \
    "$JIG_HOME/adapters" "$JIG_HOME/.github/scripts" "$JIG_HOME/install.sh")
  assert_eq "" "$hits"
}

# The guard above reads files that must stay clean, so it is green whether it
# sees anything or not — which is how a widening shipped in #101 without
# catching what it was written for. This one plants both shapes: the pipeline
# spread over lines it has to report, and the blessed one it must not.
test_pipe_guard_reads_a_pipeline_written_across_lines() {
  mkdir -p sample
  cat > sample/across.sh <<'EOF'
hit=$(git diff -U0 "$base" HEAD -- "$path" 2>/dev/null \
  | grep -E '^[+-]' \
  | grep -oEi "$CONTENT" \
  | head -n 1) || hit=""
EOF
  cat > sample/blessed.sh <<'EOF'
# An example in a comment is not code: printf '%s\n' "$x" | grep -q y
raw=$(printf '%s\n' "$block" \
  | sed -n "s/^${key}:[[:space:]]*//p" \
  | head -n 1)
EOF
  local hits
  hits=$(_pipe_guard_hits sample)
  assert_contains "$hits" "sample/across.sh:1:"
  assert_contains "$hits" "| head -n 1"
  assert_not_contains "$hits" "blessed"
  assert_eq 1 "$(printf '%s' "$hits" | grep -c .)"
}

# The awk half of the guard, planted both ways: an `exit` outside END is
# reported on one line, across lines, behind an env prefix and behind a shell
# function; an `exit` only inside END, the flag form and a harmless pipeline
# after a multi-line program are not. The clean multi-line program in
# `after.sh` must stop being joined where its quote closes, or the real
# violation behind it would be swallowed.
test_pipe_guard_reads_an_awk_that_quits_early() {
  mkdir -p sample
  cat > sample/hits.sh <<'EOF'
one=$(printf '%s\n' "$x" | awk 'NF { print; exit }')
multi=$(printf '%s\n' "$x" | awk -F '\t' '
  $1 == k { print $2 }
  $1 == z {
    print $3
    exit
  }')
pref=$(printf '%s\n' "$x" | VAR=x OTHER=y awk '$1 == k { print; exit }')
fn=$(my_rows | awk '$1 == k { print; exit }')
EOF
  cat > sample/clean.sh <<'EOF'
a=$(printf '%s\n' "$x" | awk 'END { if (n) exit 1 }')
b=$(printf '%s\n' "$x" | awk '
  $1 == k { n++ }
  END {
    if (n) { print n; exit }
    else { print 0 }
  }')
c=$(printf '%s\n' "$x" | awk '!f && NF { print; f = 1 }')
d=$(cmd || awk 'NF { exit }' file)
e=$(printf '%s\n' "$x" | sed -n 1p | wc -l)
EOF
  cat > sample/after.sh <<'EOF'
a=$(printf '%s\n' "$x" | awk '
  NF { n++ }
  END { print n }')
b=$(printf '%s\n' "$y" | awk 'NF { print; exit }')
EOF
  local hits
  hits=$(_pipe_guard_hits sample)
  assert_eq 5 "$(printf '%s' "$hits" | grep -c .)"
  assert_contains "$hits" "sample/hits.sh:1:"
  assert_contains "$hits" "sample/hits.sh:2:"
  assert_contains "$hits" "sample/hits.sh:8:"
  assert_contains "$hits" "sample/hits.sh:9:"
  assert_contains "$hits" "sample/after.sh:4:"
  assert_not_contains "$hits" "clean.sh"
}

# One awk call reads every file find hands over, and the directories scanned
# hold more than shell: profile.yaml, jig.cmd, jig-session-hook. A pipeline
# left half-joined at the end of one file must not vanish when the next file
# opens — which is what the guard did until the file after it decided the
# answer, in whatever order the filesystem returned them.
test_pipe_guard_keeps_a_file_whose_last_line_continues() {
  mkdir -p sample
  # The last line ends on a backslash, so the pipeline is still being joined
  # when the file runs out.
  cat > sample/dangling.sh <<'EOF'
hit=$(git diff -U0 "$b" HEAD \
  | grep -oEi "$C" \
  | head -n 1) || hit="" \
EOF
  cat > sample/zz-after.yaml <<'EOF'
name: after
EOF
  local alone both
  alone=$(_pipe_guard_hits sample/dangling.sh)
  both=$(_pipe_guard_hits sample/dangling.sh sample/zz-after.yaml)
  assert_contains "$alone" "sample/dangling.sh:1:"
  assert_eq "$alone" "$both" "a following file swallowed the pipeline"
}

# bash continues a line on a backslash that ends it. A backslash before a
# trailing space escapes the space and ends the command, so the reader below
# belongs to no pipeline and this file is clean. printf writes the fixture
# because the trailing space is the whole point and a heredoc would carry it
# into this file, where it would not survive an editor.
test_pipe_guard_does_not_continue_on_a_backslash_before_a_space() {
  mkdir -p sample
  printf 'echo one \\ \n  | head -n 1\n' > sample/escaped.sh
  local hits
  hits=$(_pipe_guard_hits sample/escaped.sh)
  assert_eq "" "$hits"
}

# No script assigns a locale variable where bash restores it in its own shell:
# `LC_ALL=C cmd` as a statement or a condition, as the prefix of a function
# call, or `local LC_ALL=C`. Homebrew's bash 5.3 on macOS restores the locale
# through libintl into CoreFoundation, which does not survive a fork without
# exec, and dies there with SIGSEGV now and then — in any $(...) or ( … ) that
# jig runs in (conventions/shell.md). A simple command in a pipeline, `$(cmd)`,
# `<(…)` and `env LC_ALL=C cmd` exec the command and restore nothing, so the
# scan drops quoted text, $((…)), <(…) and a $(…) of one command before it
# looks, and what stands after a single `|` or `env` is never in a statement's
# place — unless the command is a shell function, which restores anywhere.
#
# _locale_guard_hits <dir|file>… — one line per site, `<file>:<line>: <text>`,
# line continuations joined as the pipe guard joins them.
_locale_guard_hits() {
  find "$@" -type f -exec awk '
    function flag(text,   t, prev, body, fn) {
      t = text
      gsub(/\047[^\047]*\047/, "", t)
      gsub(/"[^"]*"/, "", t)
      sub(/[[:space:]]#.*$/, "", t)
      # A command word with an underscore is taken for a shell function (jig
      # names its own so; no external it runs has one): a locale prefix on it is
      # restored on return wherever it stands, a pipeline or $(...) included.
      fn = (t ~ /(LC_[A-Z]+|LANG)=[^[:space:];|&]*[[:space:]]+([A-Za-z_][A-Za-z0-9_]*=[^[:space:];|&]*[[:space:]]+)*[A-Za-z0-9-]*_[A-Za-z0-9_]*([[:space:];|&)]|$)/)
      # A $(...) of one command execs it and goes; one holding a list runs it
      # in a shell of its own, so its body is read as statements.
      do {
        prev = t
        gsub(/\$\(\([^()]*\)\)/, "", t)
        if (match(t, /\$\([^()]*\)/)) {
          body = substr(t, RSTART + 2, RLENGTH - 3)
          t = substr(t, 1, RSTART - 1) (body ~ /;|&&|\|\|/ ? "; " body " ;" : "") substr(t, RSTART + RLENGTH)
        }
        gsub(/<\([^()]*\)/, "", t)
      } while (t != prev)
      if (fn ||
          t ~ /(^|[;!{()&]|\|\||(^|[[:space:]])(if|then|else|elif|do|while|until))[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=[^[:space:];|&]*[[:space:]]+)*(LC_[A-Z]+|LANG)=[^[:space:];|&]*[[:space:]]+[^[:space:];|&#]/ ||
          t ~ /(^|[[:space:];])(local|declare|typeset)[[:space:]]+([^;]*[[:space:]])?(LC_[A-Z]+|LANG)=/)
        printf "%s:%d: %s\n", origin, start, text
    }
    FNR == 1 { flag(buf); buf = "" }
    {
      line = $0
      if (buf == "" && line ~ /^[[:space:]]*#/) next
      if (buf == "") { origin = FILENAME; start = FNR }
      sub(/\r$/, "", line)
      if (line ~ /\\$/) { sub(/\\$/, " ", line); buf = buf line; next }
      flag(buf line)
      buf = ""
    }
    END { flag(buf) }
  ' {} +
}

test_no_script_restores_a_locale_in_its_own_shell() {
  local hits
  hits=$(_locale_guard_hits "$JIG_HOME/scripts" "$JIG_HOME/profiles" \
    "$JIG_HOME/adapters" "$JIG_HOME/.github/scripts" "$JIG_HOME/install.sh")
  assert_eq "" "$hits"
}

# The guard above reads files that must stay clean, so it is green whether it
# sees anything or not. This one plants every form it must report — the
# housekeeping trim as it was, prefixes and $((…)) included — and the forms it
# must let through.
test_locale_guard_tells_the_forms_apart() {
  mkdir -p sample
  cat > sample/bad.sh <<'EOF'
  LC_ALL=C sort -u "$f"
if LC_ALL=C grep -q "^$mark" "$err"; then :; fi
  if JIG_HK_FIRST=$((runs + pre - $(_keep) + 1)) JIG_HK_OUT=$(_out) \
    JIG_HK_PRE="$pre" LC_ALL=C awk '
    { print }' "$log" > "$tmp"; then :; fi
  local LC_ALL=C
  local s="$1" LC_CTYPE=C n=0
[ -s "$f" ] || LC_ALL=C tr -d a < "$f"
  LC_ALL=C jig knowledge sources --json > out
case $x in a) LC_ALL=C sort -o "$f" "$f" ;; esac
wait_for & LC_ALL=C sort -o "$f" "$f"
n=$(LC_ALL=C sort -u "$f"; printf x)
n=$(LC_ALL=C _my_func "$f")
printf '%s' "$x" | LC_ALL=C jig_cut 80
EOF
  cat > sample/good.sh <<'EOF'
# LC_ALL=C grep -q x "$f" in a comment
printf '%s\n' "$x" | LC_ALL=C sort -u
n=$(LC_ALL=C grep -c x "$f")
done < <(find . -type f | LC_ALL=C sort)
path=$(LC_ALL=C comm -3 <(printf '%s\n' "$a") <(printf '%s\n' "$b") | sed -n 1p)
env LC_ALL=C sort -o "$f" "$f"
  JIG_HK_PRE="$pre" env LC_ALL=C awk '{ print }' "$log"
( LC_ALL=C; out_init )
_cut() (
  LC_ALL=C
  printf '%s' "${#1}"
)
  } 2>/dev/null | sed '/^$/d' \
    | LC_ALL=C sort -u
EOF
  local hits
  hits=$(_locale_guard_hits sample)
  assert_not_contains "$hits" "good.sh"
  assert_eq 12 "$(printf '%s\n' "$hits" | grep -c 'sample/bad.sh:')"
  for line in 1 2 3 6 7 8 9 10 11 12 13 14; do
    assert_contains "$hits" "sample/bad.sh:$line:"
  done
}

# What is left in scripts/lib is read from outside this repository — version.sh
# and globalskill.sh by Jig 0.51.2, profile.sh by a project's own verify.sh —
# each one alone, with nothing else of Jig beside it
# (adr-20261211-the-bash-jig-is-deleted). So scripts/lib holds those three and
# no more, and each sources nothing: sourced alone in a clean bash under
# `set -eu`, it succeeds and prints nothing.
test_scripts_lib_holds_three_files_each_sourceable_alone() {
  local names f
  names=$(cd "$JIG_HOME/scripts/lib" && ls)
  assert_eq "globalskill.sh
profile.sh
version.sh" "$names" "scripts/lib holds only what readers outside this repository source"
  for f in globalskill.sh profile.sh version.sh; do
    cp "$JIG_HOME/scripts/lib/$f" "$JIG_TEST_TMP/$f"
    # shellcheck disable=SC2016 # expanded by the inner bash
    run env -i PATH="$PATH" HOME="$JIG_TEST_TMP" bash -c 'set -eu; . "$1"' _ "$JIG_TEST_TMP/$f"
    assert_eq 0 "$RC" "$f sources alone"
    assert_eq "" "$OUT" "$f prints nothing when sourced"
    rm -f "$JIG_TEST_TMP/$f"
  done
}
