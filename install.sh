#!/usr/bin/env bash
# Jig remote installer (design.md, task framework-self-update, section 1).
#
# Bootstraps a per-user global framework checkout and a `jig` command
# without requiring a prior clone:
#
#   curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash
#
# Defaults: repository https://github.com/fapost-jig/jig.git, ref = the
# newest release tag, install root $HOME/.local/share/jig with one checkout
# per version under versions/ (each detached at its tag), executable
# $HOME/.local/bin/jig a link to the current version's scripts/jig. Never uses
# sudo and never touches the caller's current project (no `jig init`, no
# read of the launch directory).
#
# When the system has no Node 24.15 or later (the TypeScript port needs it),
# it also places Node 24 LTS in <install root>/runtime/, downloaded from
# ${JIG_NODE_MIRROR:-https://nodejs.org/dist} and checked against SHASUMS256.txt;
# curl or wget, tar and a SHA256 tool are needed for that optional step only.
# Not placing it never fails the install -- a SHA256 mismatch does.
#
# Downloaded and piped straight into bash, so it must tolerate a transfer
# cut short mid-stream: every behaviour lives inside a function, and the
# file ends with a compound `if` statement that calls main "$@" — no proper
# prefix of that statement is itself a complete command, so a truncated
# file either fails to parse (an unterminated function body, heredoc, or
# this final `if`) or, at best, finishes defining functions without ever
# reaching the `if`'s body — either way, nothing it defines has run (AC-10).
set -eu
set -o pipefail

# --- terminal output ---------------------------------------------------------
#
# The part of scripts/lib/output.sh this installer speaks, copied, because it
# runs before any checkout exists and cannot source it
# (adr-20261005-the-installer-speaks-one-form-in-two-shells). Same rule: a
# stream that is not a terminal gets exactly the bytes it got before the layer
# existed; a terminal gets blocks -- the level word (ok, warn, fail) padded to
# six columns, then the text, and every further line of the text indented six
# columns, keeping its own indentation (an empty line stays empty).
# tests/install.t.sh holds the bytes of a block equal to out_status's. stdout
# and stderr are measured apart, so an error redirected into a file never
# carries an escape code.
#
# The escape codes are made by printf inside _install_out_init rather than
# with $'...' up here, and outside bash the form stays plain: `sh install.sh`
# must still reach its own "must be run with bash" refusal, and every line
# above main's call is only a definition.
_INSTALL_OUT_TERMINAL=0
_INSTALL_OUT_COLOR=0
_INSTALL_ERR_TERMINAL=0
_INSTALL_ERR_COLOR=0
_INSTALL_SGR_RESET=""
_INSTALL_SGR_OK=""
_INSTALL_SGR_WARN=""
_INSTALL_SGR_FAIL=""

# _install_out_init — decide the form of each stream. JIG_TERMINAL=1 treats
# both as a terminal, 0 neither; NO_COLOR (non-empty) or TERM=dumb takes the
# colour away and keeps the layout.
_install_out_init() {
  _INSTALL_OUT_TERMINAL=0
  _INSTALL_ERR_TERMINAL=0
  # Under another shell the blocks themselves may not run (`local`), and the
  # one thing left to say is the plain "must be run with bash" refusal.
  [ -n "${BASH_VERSION:-}" ] || return 0
  case "${JIG_TERMINAL:-}" in
    1) _INSTALL_OUT_TERMINAL=1; _INSTALL_ERR_TERMINAL=1 ;;
    0) ;;
    *)
      if [ -t 1 ]; then _INSTALL_OUT_TERMINAL=1; fi
      if [ -t 2 ]; then _INSTALL_ERR_TERMINAL=1; fi
      ;;
  esac
  _INSTALL_OUT_COLOR=0
  _INSTALL_ERR_COLOR=0
  if [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ]; then
    _INSTALL_OUT_COLOR=$_INSTALL_OUT_TERMINAL
    _INSTALL_ERR_COLOR=$_INSTALL_ERR_TERMINAL
  fi
  _INSTALL_SGR_RESET=$(printf '\033[0m')
  _INSTALL_SGR_OK=$(printf '\033[32m')
  _INSTALL_SGR_WARN=$(printf '\033[33m')
  _INSTALL_SGR_FAIL=$(printf '\033[1;31m')
}

# _install_block <colour 0|1> <ok|warn|fail> <text> — one block of the
# terminal form, on stdout; the caller redirects it.
_install_block() {
  local color="$1" level="$2" text="$3" sgr="" pad="  " line first=1
  case "$level" in
    ok) sgr=$_INSTALL_SGR_OK; pad="    " ;;
    warn) sgr=$_INSTALL_SGR_WARN ;;
    fail) sgr=$_INSTALL_SGR_FAIL ;;
  esac
  while IFS= read -r line; do
    if [ "$first" = 1 ]; then
      if [ "$color" = 1 ]; then
        printf '%s%s%s%s%s\n' "$sgr" "$level" "$_INSTALL_SGR_RESET" "$pad" "$line"
      else
        printf '%s%s%s\n' "$level" "$pad" "$line"
      fi
      first=0
    elif [ -z "$line" ]; then
      printf '\n'
    else
      printf '      %s\n' "$line"
    fi
  done <<EOF
$text
EOF
}

# _install_later <text> — a warn block, held back at a terminal until just
# before the closing line, so what needs the person is read before it, as
# jig doctor orders its report. A failed run never prints them: the cleanup
# undoes what they were about.
_install_later() {
  INSTALL_LATER="$INSTALL_LATER$(_install_block "$_INSTALL_OUT_COLOR" warn "$1")
"
}

_install_die() {
  if [ "$_INSTALL_ERR_TERMINAL" = 1 ]; then
    _install_block "$_INSTALL_ERR_COLOR" fail "$*" >&2
  else
    printf 'install.sh: error: %s\n' "$*" >&2
  fi
  exit 1
}
_install_info() { printf '%s\n' "$*"; }
_install_warn() {
  if [ "$_INSTALL_ERR_TERMINAL" = 1 ]; then
    _install_block "$_INSTALL_ERR_COLOR" warn "$*" >&2
  else
    printf 'install.sh: warning: %s\n' "$*" >&2
  fi
}

# --- release versions and source-root check ---------------------------------
#
# Mirrors scripts/lib/common.sh's jig_release_version, jig_version_newer,
# jig_newest_release and jig_is_source_root, verbatim. install.sh runs
# before any checkout exists, so it cannot source common.sh; both copies
# are exercised against the same cases (tests/dispatcher.t.sh's AC-12 cases,
# reused in tests/install.t.sh) so they cannot silently drift apart.

# jig_release_version <tag> — the `X.Y.Z` of release tag `vX.Y.Z`. Prints
# nothing and fails for anything else: a pre-release suffix, a stray tag, a
# version with more or fewer than three fields.
jig_release_version() {
  local v a b c rest
  case "$1" in
    v*) v="${1#v}" ;;
    *) return 1 ;;
  esac
  case "$v" in
    '' | *[!0-9.]* | .* | *. | *..*) return 1 ;;
  esac
  IFS=. read -r a b c rest <<EOF
$v
EOF
  if [ -z "$a" ] || [ -z "$b" ] || [ -z "$c" ] || [ -n "$rest" ]; then
    return 1
  fi
  printf '%s\n' "$v"
}

# jig_version_newer <a> <b> — true when release version <a> (`X.Y.Z`) is
# strictly newer than <b>, comparing each field as a number: 0.10.0 is newer
# than 0.9.0. False for equal versions and for anything that is not three
# numeric fields, so an unparsable version never reads as an upgrade.
jig_version_newer() {
  local a1 a2 a3 b1 b2 b3
  jig_release_version "v$1" >/dev/null || return 1
  jig_release_version "v$2" >/dev/null || return 1
  IFS=. read -r a1 a2 a3 <<EOF
$1
EOF
  IFS=. read -r b1 b2 b3 <<EOF
$2
EOF
  # 10#: a field with a leading zero is still decimal, not octal.
  a1=$((10#$a1)); a2=$((10#$a2)); a3=$((10#$a3))
  b1=$((10#$b1)); b2=$((10#$b2)); b3=$((10#$b3))
  if [ "$a1" -ne "$b1" ]; then [ "$a1" -gt "$b1" ]; return; fi
  if [ "$a2" -ne "$b2" ]; then [ "$a2" -gt "$b2" ]; return; fi
  [ "$a3" -gt "$b3" ]
}

# jig_newest_release — read tag names on stdin, one per line, and print the
# newest release tag (`vX.Y.Z`). Accepts `git tag` names and `git ls-remote
# --tags` lines alike: a `refs/tags/` prefix and the `^{}` of a peeled
# annotated tag are stripped. Fails, printing nothing, when no line is a
# release tag.
jig_newest_release() {
  local line tag v best="" best_v=""
  while IFS= read -r line; do
    tag=${line##*refs/tags/}
    tag=${tag%'^{}'}
    v=$(jig_release_version "$tag") || continue
    if [ -z "$best_v" ] || jig_version_newer "$v" "$best_v"; then
      best="$tag"
      best_v="$v"
    fi
  done
  [ -n "$best" ] || return 1
  printf '%s\n' "$best"
}

# jig_is_source_root <dir> — true when <dir> is a framework source checkout.
jig_is_source_root() {
  [ -d "$1/skills" ] && [ -d "$1/templates" ] && [ -f "$1/scripts/jig" ]
}

# --- filesystem helpers ------------------------------------------------------

# _install_resolve_symlink <path> — <path> with every symlink in it resolved,
# without readlink -f (absent on older macOS). Mirrors the launcher's own
# real_dir (scripts/jig), duplicated for the same reason as the functions above:
# no library exists yet to source. Uses pwd -P (not plain pwd) because the
# result is compared against other physical paths, and macOS maps /tmp to
# /private/tmp (conventions/shell.md).
_install_resolve_symlink() {
  local p="$1" dir
  while [ -L "$p" ]; do
    dir=$(cd -P "$(dirname "$p")" 2>/dev/null && pwd -P) || return 1
    p=$(readlink "$p")
    case "$p" in /*) ;; *) p="$dir/$p" ;; esac
  done
  dir=$(cd -P "$(dirname "$p")" 2>/dev/null && pwd -P) || return 1
  printf '%s/%s\n' "$dir" "$(basename "$p")"
}

# _install_physical_path <path> — <path> with its directory made physical;
# the path itself need not exist, only its directory.
_install_physical_path() {
  local dir
  dir=$(cd -P "$(dirname "$1")" 2>/dev/null && pwd -P) || return 1
  printf '%s/%s\n' "$dir" "$(basename "$1")"
}

# --- usage -------------------------------------------------------------------

_install_usage() {
  cat <<'EOF'
Usage: install.sh [options]

Installs Jig into a per-user location and creates a `jig` command.

Options:
  --repository <url>      Git remote to install from
                           (default: https://github.com/fapost-jig/jig.git)
  --ref <branch-or-tag>   Install this ref instead of the newest release tag.
                           Use --ref main for the development channel.
  --install-dir <dir>     Install root: one checkout per version in versions/
                           (default: $HOME/.local/share/jig)
  --bin-dir <dir>         Where to place the jig executable
                           (default: $HOME/.local/bin)
  --no-path               Do not modify shell startup files
  --runtime-only          Only place Node in <install dir>/runtime when the
                           system's is older than 24.15 (25.7 on the 25 line);
                           nothing else changes
  --help                  Show this help and exit

Environment:
  JIG_NODE_MIRROR         Where Node 24 is downloaded from when the system's Node
                           is older than 24.15 (25.7 on the 25 line): a URL or a
                           directory laid out like https://nodejs.org/dist
                           (default: https://nodejs.org/dist)
EOF
}

# --- environment checks -------------------------------------------------------

_install_check_environment() {
  [ -n "${BASH_VERSION:-}" ] \
    || _install_die "this installer must be run with bash: bash install.sh, or curl ... | bash"
  [ -n "${HOME:-}" ] || _install_die "HOME is not set"
  [ -d "$HOME" ] || _install_die "HOME does not name a directory: $HOME"
  command -v git >/dev/null 2>&1 \
    || _install_die "git is required and was not found on PATH"
}

# --- ref resolution ------------------------------------------------------------

# _install_resolve_ref — sets INSTALL_REF from $REF, or from the newest
# release tag at $REPOSITORY when $REF is empty. Never falls back to a
# branch on its own: the day the first tag exists, a silent fallback would
# change what the default install-dir installs (design.md section 1).
_install_resolve_ref() {
  local ls_out ls_rc=0
  if [ -n "$REF" ]; then
    INSTALL_REF="$REF"
    return 0
  fi
  ls_out=$(git ls-remote --tags -- "$REPOSITORY" 2>&1) || ls_rc=$?
  if [ "$ls_rc" -ne 0 ]; then
    _install_die "could not reach $REPOSITORY: $ls_out"
  fi
  INSTALL_REF=$(printf '%s\n' "$ls_out" | jig_newest_release) \
    || _install_die "no release tag found at $REPOSITORY; install the development channel with --ref main"
}

# --- the install root: one directory per version --------------------------------
#
# $INSTALL_DIR is the install root. Each version lives in a directory of its
# own, $INSTALL_DIR/versions/<X.Y.Z> (a checkout detached at release tag
# vX.Y.Z) or $INSTALL_DIR/versions/<branch> (the development channel), and
# $BIN_DIR/jig is a link to one version's scripts/jig. That link is the only
# record of which version is current: a new version is cloned beside the
# others, verified, and only then made current by renaming a new link over
# the old one -- one rename(2), so `jig` always names a whole version, and a
# process already running keeps reading the directory it started from
# (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version).

# _install_git_root <dir> — true when <dir> is the root of a git checkout.
_install_git_root() {
  local top physical
  top=$(cd "$1" 2>/dev/null && git rev-parse --show-toplevel 2>/dev/null) || return 1
  top=$(cd "$top" 2>/dev/null && pwd -P) || return 1
  physical=$(cd "$1" 2>/dev/null && pwd -P) || return 1
  [ "$top" = "$physical" ]
}

# _install_clean <dir> — true when git can read <dir>'s status and it lists
# no change. --untracked-files=all pins what counts: with
# status.showUntrackedFiles=no in someone's git config, plain --porcelain
# hides untracked files (jig_source_changes, common.sh). A status git cannot
# read is not clean: this answer decides whether a directory may be removed.
_install_clean() {
  local out
  out=$(git -C "$1" status --porcelain --untracked-files=all 2>/dev/null) || return 1
  [ -z "$out" ]
}

# _install_check_ours <dir> — dies, touching nothing, unless <dir> is the
# clean root of a checkout whose 'origin' is $REPOSITORY (design.md of
# framework-self-update: "a dirty checkout, unexpected remote, or conflicting
# file/link fails without overwrite, stash, reset or deletion").
_install_check_ours() {
  local dir="$1" origin
  [ -d "$dir" ] \
    || _install_die "$dir exists and is not a directory; refusing to overwrite it"
  _install_git_root "$dir" \
    || _install_die "$dir is not the root of its git checkout; refusing to overwrite it"
  origin=$(git -C "$dir" remote get-url origin 2>/dev/null) \
    || _install_die "$dir has no 'origin' remote; refusing to overwrite it"
  _install_same_repository "$origin" "$REPOSITORY" \
    || _install_die "$dir tracks $origin, not $REPOSITORY; refusing to overwrite it"
  _install_clean "$dir" \
    || _install_die "$dir has local changes; refusing to overwrite it"
}

# _install_dir_name <ref> — the directory name a ref is installed under: X.Y.Z
# for release tag vX.Y.Z, the ref itself otherwise, with each `/` made `-`
# (a branch feature/x is one directory, not two).
_install_dir_name() {
  local v
  if v=$(jig_release_version "$1"); then
    printf '%s\n' "$v"
    return 0
  fi
  printf '%s\n' "$1" | tr '/' '-'
}

# _install_setup_root — makes $INSTALL_DIR an install root: creates it on a
# first install, moves a single checkout of an older installer into
# versions/ (_install_migrate), and refuses anything else untouched.
_install_setup_root() {
  local parent
  VERSIONS_DIR="$INSTALL_DIR/versions"
  if [ ! -e "$INSTALL_DIR" ] && [ ! -L "$INSTALL_DIR" ]; then
    parent=$(dirname "$INSTALL_DIR")
    if [ ! -d "$parent" ]; then
      CREATED_INSTALL_PARENT=1
      INSTALL_PARENT="$parent"
    fi
    mkdir -p "$parent" || _install_die "could not create $parent"
    # A plain mkdir (no -p) creates $INSTALL_DIR atomically: it either makes
    # the directory, and nothing could have raced into it since the check
    # above, or fails because something now exists there. CREATED_INSTALL_DIR
    # is set only after it succeeds, so _install_cleanup_on_failure can only
    # ever remove a directory this process itself created.
    mkdir "$INSTALL_DIR" || _install_die "could not create $INSTALL_DIR"
    CREATED_INSTALL_DIR=1
    mkdir "$VERSIONS_DIR" || _install_die "could not create $VERSIONS_DIR"
    return 0
  fi
  [ -d "$INSTALL_DIR" ] \
    || _install_die "$INSTALL_DIR exists and is not a directory; refusing to overwrite it"
  if _install_git_root "$INSTALL_DIR"; then
    _install_migrate
    return 0
  fi
  [ -d "$VERSIONS_DIR" ] \
    || _install_die "$INSTALL_DIR exists and is not a git checkout; refusing to overwrite it"
}

# _install_migrate — an older installer's single checkout at $INSTALL_DIR
# becomes versions/<its version> of a new root, and a $BIN_DIR/jig that
# selected it is switched to its new place. Each step that fails puts back
# what the steps before it moved, so a refused migration leaves the checkout
# where it was. Between the first rename and the link's switch $BIN_DIR/jig
# names nothing, for as long as three renames and a mkdir take, once.
_install_migrate() {
  local name tag branch parent moving linked=0 resolved legacy_jig
  _install_check_ours "$INSTALL_DIR"
  tag=$(git -C "$INSTALL_DIR" tag --points-at HEAD 2>/dev/null | jig_newest_release) || tag=""
  branch=$(git -C "$INSTALL_DIR" symbolic-ref -q --short HEAD 2>/dev/null || true)
  if [ -n "$branch" ]; then
    name=$(_install_dir_name "$branch")
  elif [ -n "$tag" ]; then
    name=$(_install_dir_name "$tag")
  else
    _install_die "$INSTALL_DIR is detached at a commit that is not a release tag; refusing to update it"
  fi

  if [ -L "$BIN_DIR/jig" ]; then
    resolved=$(_install_resolve_symlink "$BIN_DIR/jig") || resolved=""
    legacy_jig=$(_install_physical_path "$INSTALL_DIR/scripts/jig") || legacy_jig=""
    if [ -n "$resolved" ] && [ "$resolved" = "$legacy_jig" ]; then
      linked=1
    fi
  fi

  parent=$(dirname "$INSTALL_DIR")
  moving="$parent/.jig-migrating-$$"
  mv "$INSTALL_DIR" "$moving" \
    || _install_die "could not move $INSTALL_DIR aside to make it an install root"
  mkdir "$INSTALL_DIR" \
    || _install_migrate_back "$moving" 0 "could not create the install root $INSTALL_DIR"
  mkdir "$VERSIONS_DIR" \
    || _install_migrate_back "$moving" 1 "could not create $VERSIONS_DIR"
  mv "$moving" "$VERSIONS_DIR/$name" \
    || _install_migrate_back "$moving" 2 "could not move the checkout to $VERSIONS_DIR/$name"
  if [ "$linked" = 1 ]; then
    _install_switch_link "$VERSIONS_DIR/$name" \
      || { mv "$VERSIONS_DIR/$name" "$moving" 2>/dev/null || :; _install_migrate_back "$moving" 2 "could not switch $BIN_DIR/jig to $VERSIONS_DIR/$name"; }
  fi
  # The Node a 0.51.2 checkout got in place (adr-20261208, amendment of
  # machine-upgrade-0512) belongs to the root, where the launchers look: it
  # moves back up, once the root has none.
  if [ -d "$VERSIONS_DIR/$name/runtime" ] && [ ! -L "$VERSIONS_DIR/$name/runtime" ] \
    && [ -f "$VERSIONS_DIR/$name/runtime/.jig-runtime" ] \
    && [ ! -e "$INSTALL_DIR/runtime" ] && [ ! -L "$INSTALL_DIR/runtime" ]; then
    mv "$VERSIONS_DIR/$name/runtime" "$INSTALL_DIR/runtime" \
      || _install_warn "could not move $VERSIONS_DIR/$name/runtime to $INSTALL_DIR/runtime; Node is placed again"
  fi
  _install_note "Moved the Jig checkout $INSTALL_DIR to $VERSIONS_DIR/$name: each version now has a directory of its own."
}

# _install_exclude_runtime — where $INSTALL_DIR is itself a checkout (0.51.2's
# layout), its .git/info/exclude names runtime/ and the Node step's staging
# directory, so the checkout stays clean whatever release is checked out in
# it: a release before this one (0.51.2, after `self-update --version 0.51.2`)
# does not ignore them in its .gitignore. Best effort.
_install_exclude_runtime() {
  local exclude="$INSTALL_DIR/.git/info/exclude" pattern
  [ -d "$INSTALL_DIR/.git" ] || return 0
  mkdir -p "$INSTALL_DIR/.git/info" 2>/dev/null || return 0
  for pattern in /runtime '/.runtime.new-*'; do
    if [ -f "$exclude" ] && grep -qxF -- "$pattern" "$exclude" 2>/dev/null; then
      continue
    fi
    printf '%s\n' "$pattern" >> "$exclude" 2>/dev/null || return 0
  done
}

# _install_migrate_back <moving> <made> <reason> — undoes a migration that
# failed after the checkout was renamed to <moving>: removes, by rmdir, what
# it had made (<made>: 0 nothing, 1 the root, 2 the root and versions/), puts
# the checkout back at $INSTALL_DIR, then dies with <reason>. Each step is
# tried whatever the one before it answered, and a checkout that cannot be
# put back is named, so it is never lost under a temporary name.
_install_migrate_back() {
  local moving="$1" made="$2" reason="$3"
  if [ "$made" -ge 2 ]; then rmdir "$VERSIONS_DIR" 2>/dev/null || :; fi
  if [ "$made" -ge 1 ]; then rmdir "$INSTALL_DIR" 2>/dev/null || :; fi
  if [ -d "$moving" ] && ! mv "$moving" "$INSTALL_DIR" 2>/dev/null; then
    _install_die "$reason; the Jig checkout is at $moving -- move it back to $INSTALL_DIR by hand"
  fi
  _install_die "$reason; $INSTALL_DIR was left as it was"
}

# _install_note <text> — a line for the person: kept for the end at a
# terminal, said now otherwise.
_install_note() {
  if [ "$_INSTALL_OUT_TERMINAL" = 1 ]; then
    _install_later "$1"
  else
    _install_info "note: $1"
  fi
}

# _install_current_version — sets CURRENT_DIR to the version directory that is
# current before this run changes anything: the one $BIN_DIR/jig resolves
# into, or, where there is no such link (no symbolic links here, or a link
# that selects another checkout), the first directory under versions/ whose
# scripts/ is on $PATH, else the newest release directory, else the only
# directory there is. Empty on a first install.
#
# Without a link, $PATH is what selects the version
# (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version): a
# person who went back to an older release has that release's scripts/ on
# PATH while newer directories exist, and taking the newest as current would
# let the prune at the end of the run delete the one in use.
_install_current_version() {
  local resolved versions_phys dir name v best="" best_v="" only="" count=0
  local entry rest parent
  CURRENT_DIR=""
  versions_phys=$(cd -P "$VERSIONS_DIR" 2>/dev/null && pwd -P) || return 0
  if [ -L "$BIN_DIR/jig" ]; then
    resolved=$(_install_resolve_symlink "$BIN_DIR/jig") || resolved=""
    case "$resolved" in
      "$versions_phys"/*/scripts/jig)
        dir=${resolved%/scripts/jig}
        case "${dir#"$versions_phys"/}" in
          */*) ;;
          *)
            if jig_is_source_root "$dir"; then
              CURRENT_DIR="$VERSIONS_DIR/${dir##*/}"
              return 0
            fi
            ;;
        esac
        ;;
    esac
  fi
  # Each PATH entry is compared by the physical directory above its scripts/:
  # Git Bash spells one directory two ways (/tmp/... and
  # /c/Users/.../Temp/...), so the text of an entry cannot be compared with
  # $VERSIONS_DIR.
  rest="$PATH:"
  while [ -n "$rest" ]; do
    entry=${rest%%:*}
    rest=${rest#*:}
    case "$entry" in
      */scripts)
        parent=$(cd -P "${entry%/scripts}" 2>/dev/null && pwd -P) || continue
        case "$parent" in
          "$versions_phys"/*)
            name=${parent#"$versions_phys"/}
            case "$name" in
              */*) ;;
              *)
                if jig_is_source_root "$parent"; then
                  CURRENT_DIR="$VERSIONS_DIR/$name"
                  return 0
                fi
                ;;
            esac
            ;;
        esac
        ;;
    esac
  done
  for dir in "$VERSIONS_DIR"/*; do
    [ -d "$dir" ] || continue
    jig_is_source_root "$dir" || continue
    name=${dir##*/}
    count=$((count + 1))
    only="$dir"
    v=$(jig_release_version "v$name") || continue
    if [ -z "$best_v" ] || jig_version_newer "$v" "$best_v"; then
      best="$dir"
      best_v="$v"
    fi
  done
  if [ -n "$best" ]; then
    CURRENT_DIR="$best"
  elif [ "$count" -eq 1 ]; then
    CURRENT_DIR="$only"
  fi
}

# _install_choose_version — sets TARGET_REF, the ref this run makes current.
# An explicit --ref is what it names: a release tag, an older one too (that
# is how a person goes back to a version), or a branch. Without one, a
# current version on a branch stays on it and is fast-forwarded; otherwise
# the newest release, unless the current one is newer still.
_install_choose_version() {
  local branch current_tag current_v newest_v
  if [ -n "$REF" ]; then
    TARGET_REF="$REF"
    return 0
  fi
  TARGET_REF="$INSTALL_REF"
  [ -n "$CURRENT_DIR" ] || return 0
  branch=$(git -C "$CURRENT_DIR" symbolic-ref -q --short HEAD 2>/dev/null || true)
  if [ -n "$branch" ]; then
    TARGET_REF="$branch"
    return 0
  fi
  current_tag=$(git -C "$CURRENT_DIR" tag --points-at HEAD 2>/dev/null | jig_newest_release) || return 0
  current_v=$(jig_release_version "$current_tag")
  newest_v=$(jig_release_version "$INSTALL_REF") || return 0
  if jig_version_newer "$current_v" "$newest_v"; then
    TARGET_REF="$current_tag"
  fi
}

# _install_setup_version — puts $TARGET_REF in place as VERSION_DIR and
# verifies it. A directory already there is reused only when it is ours,
# clean and at that ref (a branch is fast-forwarded, as `jig self-update`
# does); a new one is cloned under a temporary name, verified there, and only
# then renamed into versions/, so a version that fails to verify never sits
# under a version's name. Sets ACTUAL_REF and ACTUAL_IS_RELEASE.
_install_setup_version() {
  local name dir out
  name=$(_install_dir_name "$TARGET_REF")
  dir="$VERSIONS_DIR/$name"
  if [ -e "$dir" ] || [ -L "$dir" ]; then
    _install_check_ours "$dir"
    _install_reuse_version "$dir"
    jig_is_source_root "$dir" \
      || _install_die "$dir is not a Jig framework checkout"
    _install_describe_checkout "$dir"
    _install_verify "$dir"
    VERSION_DIR="$dir"
    return 0
  fi
  STAGING_DIR="$VERSIONS_DIR/.new-$$"
  mkdir "$STAGING_DIR" || _install_die "could not create $STAGING_DIR"
  out=$(git clone --quiet --branch "$TARGET_REF" -- "$REPOSITORY" "$STAGING_DIR" 2>&1) \
    || _install_die "could not clone $REPOSITORY at $TARGET_REF: $out"
  jig_is_source_root "$STAGING_DIR" \
    || _install_die "$REPOSITORY at $TARGET_REF is not a Jig framework checkout"
  _install_describe_checkout "$STAGING_DIR"
  _install_verify "$STAGING_DIR"
  # Checked again just before the rename: another installer run may have made
  # $dir meanwhile, and `mv` onto a directory moves into it. A rename that
  # still lands inside one made in the instant between is moved back out, so
  # this run never takes that directory for its own.
  [ ! -e "$dir" ] && [ ! -L "$dir" ] \
    || _install_die "$dir appeared while this run was cloning it; another install may be running -- run the installer again"
  mv "$STAGING_DIR" "$dir" || _install_die "could not move the new version to $dir"
  if [ -e "$dir/${STAGING_DIR##*/}" ]; then
    mv "$dir/${STAGING_DIR##*/}" "$STAGING_DIR" 2>/dev/null || :
    _install_die "$dir appeared while this run was cloning it; another install may be running -- run the installer again"
  fi
  STAGING_DIR=""
  CREATED_VERSION_DIR="$dir"
  VERSION_DIR="$dir"
}

# _install_reuse_version <dir> — <dir> already holds a version: it must be at
# $TARGET_REF. A branch is fast-forwarded only (never a merge or reset); a
# failed verification after that is not undone, since undoing a pull would
# need a reset of state this run did not create.
_install_reuse_version() {
  local dir="$1" branch out
  branch=$(git -C "$dir" symbolic-ref -q --short HEAD 2>/dev/null || true)
  if [ -n "$branch" ]; then
    [ "$branch" = "$TARGET_REF" ] \
      || _install_die "$dir is on branch $branch, not $TARGET_REF; refusing to overwrite it -- move it away and run the installer again"
    git -C "$dir" rev-parse --abbrev-ref "$branch@{upstream}" >/dev/null 2>&1 \
      || _install_die "$dir is on branch $branch with no upstream; refusing to update it"
    out=$(git -C "$dir" pull --quiet --ff-only 2>&1) \
      || _install_die "could not fast-forward $dir on branch $branch: $out"
    return 0
  fi
  # Read the tags first, then match: `git ... | grep -q` under pipefail can
  # fail on a match, when grep exits before git has finished writing and git
  # dies of SIGPIPE, and a tag that is there would read as missing.
  local tags
  tags=$(git -C "$dir" tag --points-at HEAD 2>/dev/null) || tags=""
  printf '%s\n' "$tags" | grep -Fx -- "$TARGET_REF" >/dev/null \
    || _install_die "$dir is not at $TARGET_REF; refusing to overwrite it -- move it away and run the installer again"
}

# _install_same_repository <origin> <repository> — true when a checkout's
# origin names the repository asked for. A URL is compared as written. Two
# local paths are compared as the physical directories they resolve to: Git
# for Windows stores a /tmp/... argument converted, as C:/Users/RUNNER~1/...,
# and a repeat run refused its own install as "tracks another remote".
_install_same_repository() {
  local a b
  if [ "$1" = "$2" ]; then
    return 0
  fi
  case "$1" in *://* | *@*:*) return 1 ;; esac
  case "$2" in *://* | *@*:*) return 1 ;; esac
  a=$(cd -P "$1" 2>/dev/null && pwd -P) || return 1
  b=$(cd -P "$2" 2>/dev/null && pwd -P) || return 1
  [ "$a" = "$b" ]
}

# _install_describe_checkout <dir> — sets ACTUAL_REF/ACTUAL_IS_RELEASE from
# <dir>'s actual HEAD, independent of what was requested.
_install_describe_checkout() {
  local dir="$1" exact head_ref
  exact=$(git -C "$dir" tag --points-at HEAD 2>/dev/null | jig_newest_release) || exact=""
  if [ -n "$exact" ]; then
    ACTUAL_REF="$exact"
    ACTUAL_IS_RELEASE=1
    return 0
  fi
  head_ref=$(git -C "$dir" symbolic-ref -q --short HEAD 2>/dev/null || true)
  if [ -n "$head_ref" ]; then
    ACTUAL_REF="$head_ref"
  else
    ACTUAL_REF="$TARGET_REF"
  fi
  ACTUAL_IS_RELEASE=0
}

# _install_prune — removes version directories older than the current and the
# previous one. Kept always: VERSION_DIR (current), CURRENT_DIR (the one
# current before this run: going back to it needs no network, and a process
# started on it is still reading it). Removed only what an installer made and
# nobody changed: a directory named X.Y.Z, the clean root of a checkout of
# $REPOSITORY. A branch directory, anything else and anything with changes
# stay, and a run that switched nothing removes nothing. RULES.md names this
# as a deletion outside .ai/.
_install_prune() {
  local dir name origin keep_a keep_b phys
  keep_a=$(cd -P "$VERSION_DIR" 2>/dev/null && pwd -P) || return 0
  [ -n "$CURRENT_DIR" ] || return 0
  keep_b=$(cd -P "$CURRENT_DIR" 2>/dev/null && pwd -P) || return 0
  # Only a run that made another version current has a previous one to name;
  # on any other run the version before the current one is not known here, so
  # nothing is removed.
  [ "$keep_a" != "$keep_b" ] || return 0
  for dir in "$VERSIONS_DIR"/*; do
    [ -d "$dir" ] || continue
    [ ! -L "$dir" ] || continue
    name=${dir##*/}
    jig_release_version "v$name" >/dev/null || continue
    phys=$(cd -P "$dir" 2>/dev/null && pwd -P) || continue
    [ "$phys" != "$keep_a" ] || continue
    [ "$phys" != "$keep_b" ] || continue
    jig_is_source_root "$dir" || continue
    _install_git_root "$dir" || continue
    origin=$(git -C "$dir" remote get-url origin 2>/dev/null) || continue
    _install_same_repository "$origin" "$REPOSITORY" || continue
    _install_clean "$dir" || continue
    rm -rf "$dir" || continue
    _install_note "Removed the old version $dir (the current and the previous version are kept)."
  done
}

# --- the bin-dir link ------------------------------------------------------------

# _install_link_target <version-dir> — what $BIN_DIR/jig points at: a
# relative target when both directories are at their defaults (siblings under
# $HOME/.local: it keeps working if $HOME itself resolves to a different
# absolute path later); an absolute, physical target otherwise, since
# arbitrary --install-dir/--bin-dir values need not share a parent.
_install_link_target() {
  if [ "$INSTALL_DIR_IS_DEFAULT" = 1 ] && [ "$BIN_DIR_IS_DEFAULT" = 1 ]; then
    printf '../share/jig/versions/%s/scripts/jig\n' "${1##*/}"
  else
    _install_physical_path "$1/scripts/jig"
  fi
}

# _install_switch_link <version-dir> — makes $BIN_DIR/jig point at
# <version-dir>'s scripts/jig with one rename: a new link is made beside it
# and renamed over it. A link to a file, never to a directory: `mv` onto a
# link to a directory moves into that directory (GNU and BSD alike), while a
# rename over a link to a file replaces it whole. SWITCHED_FROM keeps the old
# target for _install_cleanup_on_failure.
_install_switch_link() {
  local target tmp="$BIN_DIR/.jig.new-$$" old
  target=$(_install_link_target "$1") || return 1
  old=$(readlink "$BIN_DIR/jig" 2>/dev/null) || old=""
  rm -f "$tmp"
  ln -s "$target" "$tmp" || return 1
  if ! mv -f "$tmp" "$BIN_DIR/jig"; then
    rm -f "$tmp"
    return 1
  fi
  if [ -z "$SWITCHED_FROM" ]; then
    SWITCHED_FROM="$old"
  fi
}

# _install_place_symlink — $BIN_DIR/jig for VERSION_DIR (design.md section 1
# of framework-self-update): made when there is none; switched when it selects
# a version of this root; kept when it already selects VERSION_DIR; when it
# selects another, still-valid Jig source checkout it is preserved and
# reported, never overwritten; anything else (a regular file, an unrelated or
# broken link) fails without overwriting.
_install_place_symlink() {
  local link="$BIN_DIR/jig" resolved dir target_physical versions_phys
  if [ ! -e "$BIN_DIR" ]; then
    CREATED_BIN_DIR=1
  fi
  mkdir -p "$BIN_DIR" || _install_die "could not create $BIN_DIR"

  if [ ! -e "$link" ] && [ ! -L "$link" ]; then
    ln -s "$(_install_link_target "$VERSION_DIR")" "$link" \
      || _install_die "could not create $link"
    CREATED_SYMLINK=1
    return 0
  fi

  if [ -L "$link" ]; then
    resolved=$(_install_resolve_symlink "$link") || resolved=""
    target_physical=$(_install_physical_path "$VERSION_DIR/scripts/jig") \
      || _install_die "could not resolve $VERSION_DIR/scripts/jig"
    if [ -n "$resolved" ] && [ "$resolved" = "$target_physical" ]; then
      return 0
    fi
    versions_phys=$(cd -P "$VERSIONS_DIR" 2>/dev/null && pwd -P) || versions_phys=""
    if [ -n "$resolved" ] && [ -n "$versions_phys" ]; then
      case "$resolved" in
        "$versions_phys"/*/scripts/jig)
          _install_switch_link "$VERSION_DIR" \
            || _install_die "could not switch $link to $VERSION_DIR"
          return 0
          ;;
      esac
    fi
    if [ -n "$resolved" ]; then
      dir=${resolved%/scripts/jig}
      if [ "$dir" != "$resolved" ] && jig_is_source_root "$dir"; then
        SYMLINK_ELSEWHERE=1
        _install_note "$link already selects another Jig checkout ($dir); left unchanged."
        return 0
      fi
    fi
    _install_die "$link already exists and does not select a Jig checkout; refusing to overwrite it"
  fi

  _install_die "$link already exists and is not a symlink; refusing to overwrite it"
}

# --- verification --------------------------------------------------------------

# _install_symlinks_work — whether `ln -s` makes a symbolic link here. Git Bash
# on Windows copies by default, and a copied $BIN_DIR/jig looks for lib/ next
# to the copy: every call died with "cd: .../.local/bin/lib: No such file or
# directory", and a repeat run refused the copy as "not a symlink". The probe
# lives in a temporary directory of its own and removes only that.
_install_symlinks_work() {
  local probe ok=1
  probe=$(mktemp -d "${TMPDIR:-/tmp}/jig-install-link.XXXXXX") || return 1
  # Called as an `if` condition, so `set -e` is off here: a failed mkdir must
  # end the probe itself, not leave `ln -s` pointing at nothing.
  mkdir "$probe/target" || { rm -rf "$probe"; return 1; }
  if ln -s "$probe/target" "$probe/link" 2>/dev/null && [ -L "$probe/link" ]; then
    ok=0
  fi
  rm -rf "$probe"
  return "$ok"
}

# _install_verify <dir> — runs <dir>/scripts/jig directly, not through
# $BIN_DIR/jig: it runs before the link is switched, and when the link was
# preserved pointing at another checkout (_install_place_symlink),
# $BIN_DIR/jig deliberately is not ours; verification is about this run's
# own version, not about whatever bin-dir happens to select. A release tag
# must match exactly; a branch only needs a single non-empty `jig <version>`
# line (design.md section 1).
_install_verify() {
  local out version
  # A release of the TypeScript port carries its bundle, scripts/jig.mjs, on
  # its release commit (.github/scripts/release-tag.sh): a release tag of a
  # tree of the port without it was not made by the release job. A branch
  # has no bundle and runs the bash Jig; an older release has no port.
  if [ "$ACTUAL_IS_RELEASE" = 1 ] && [ -f "$1/next/ts/src/cli/main.ts" ] && [ ! -f "$1/scripts/jig.mjs" ]; then
    _install_die "$ACTUAL_REF carries the TypeScript port but not its bundle (scripts/jig.mjs); nothing was changed"
  fi
  out=$("$1/scripts/jig" version 2>&1) \
    || _install_die "installed jig failed to run: $out"
  case "$out" in
    *'
'*) _install_die "installed jig printed more than one line: $out" ;;
  esac
  if [ "$ACTUAL_IS_RELEASE" = 1 ]; then
    version=$(jig_release_version "$ACTUAL_REF") \
      || _install_die "internal error: $ACTUAL_REF is not a release tag"
    [ "$out" = "jig $version" ] \
      || _install_die "installed jig reports '$out', expected 'jig $version' for $ACTUAL_REF"
  else
    case "$out" in
      'jig '?*) ;;
      *) _install_die "installed jig printed unexpected output: $out" ;;
    esac
  fi
}

# --- PATH setup ------------------------------------------------------------

# _install_startup_file — the one file PATH setup may touch, chosen from
# $SHELL the way login shells are actually configured; unknown or unset
# $SHELL falls back to .profile, which every POSIX-ish shell reads.
_install_startup_file() {
  case "$(basename "${SHELL:-}")" in
    zsh) printf '%s/.zshrc\n' "$HOME" ;;
    bash) printf '%s/.bashrc\n' "$HOME" ;;
    *) printf '%s/.profile\n' "$HOME" ;;
  esac
}

# _install_setup_path — puts $PATH_DIR on PATH: $BIN_DIR normally, the
# checkout's own scripts/ where symbolic links cannot be made. Writes nothing
# when $PATH_DIR is already on $PATH or
# the target startup file already mentions it (repeat runs never duplicate
# the block). The piped process cannot change its parent shell's
# environment, so both the new-terminal instruction and the command that
# works immediately are printed either way that PATH gets there.
_install_setup_path() {
  case ":$PATH:" in
    *":$PATH_DIR:"*)
      return 0
      ;;
  esac

  local rc_file
  rc_file=$(_install_startup_file)

  if [ -f "$rc_file" ] && grep -qF "$PATH_DIR" "$rc_file" 2>/dev/null; then
    return 0
  fi

  {
    printf '\n# added by the Jig installer (install.sh)\n'
    # shellcheck disable=SC2016 # $PATH must reach the file literally, expanded when the shell starts, not now
    printf 'export PATH="%s:$PATH"\n' "$PATH_DIR"
  } >> "$rc_file" || _install_die "could not update $rc_file"

  if [ "$_INSTALL_OUT_TERMINAL" = 1 ]; then
    _install_later "Added $PATH_DIR to PATH in $rc_file.
Open a new terminal, or run this in the current one:
  export PATH=\"$PATH_DIR:\$PATH\""
    return 0
  fi
  _install_info ""
  _install_info "Added $PATH_DIR to PATH in $rc_file."
  _install_info "Open a new terminal, or run this in the current one:"
  _install_info "  export PATH=\"$PATH_DIR:\$PATH\""
}

# --- the per-user pr-review skill ----------------------------------------------

# _install_global_skill — place jig-pr-review where Claude Code and Codex read
# a person's own skills, with the code of the version just installed: its own
# `jig self-update --place-skill <source> <version>`, the TypeScript Jig where
# it can start and the bash one where it cannot
# (adr-20261112-the-pr-review-skill-is-installed-per-user). The installer
# sources nothing of the version it installs. Last of all, after everything
# that can fail: the failure cleanup removes a fresh checkout, and a link
# placed before it would be left pointing at nothing. Run from / with stdin
# closed, so it never takes the directory the installer was started in for a
# project; only its `pr-review skill:` lines are kept. A release whose jig
# predates the step refuses the word and places nothing, and a path it cannot
# write is reported, never fatal.
_install_global_skill() {
  local source version lines
  [ -f "$VERSION_DIR/scripts/jig" ] || return 0
  # Only the global Jig: the default checkout, and the one `jig` selects. A
  # checkout installed elsewhere, or one a `jig` from another checkout
  # shadows, is not what `jig self-update` keeps current, and a link into it
  # would outlive it.
  [ "$INSTALL_DIR_IS_DEFAULT" = 1 ] || return 0
  [ "$SYMLINK_ELSEWHERE" = 0 ] || return 0
  source=$(cd -P "$VERSION_DIR" 2>/dev/null && pwd -P) || return 0
  version=$(jig_release_version "$ACTUAL_REF" 2>/dev/null) || version="$ACTUAL_REF"
  # A failing status keeps the lines printed before it: the skill is placed.
  lines=$(cd / && { sh "$source/scripts/jig" self-update --place-skill "$source" "$version" \
    </dev/null 2>/dev/null || :; } | sed -n '/^pr-review skill: /p') || lines=""
  [ -n "$lines" ] || return 0
  if [ "$_INSTALL_OUT_TERMINAL" = 1 ]; then
    _install_block "$_INSTALL_OUT_COLOR" ok "$lines"
  else
    printf '%s\n' "$lines"
  fi
}

# --- the Node runtime ---------------------------------------------------------
#
# The TypeScript port needs Node 24.15 or later (25.7 on the 25 line). Where the
# system has none, the installer places Node 24 LTS in $INSTALL_DIR/runtime/,
# where the launchers (scripts/jig, a project's .ai/scripts/jig too) look
# before PATH. Windows is install.ps1's: this
# step does nothing under Git Bash. A problem here is a warning and the install
# goes on; only a download that does not match its SHA256 stops it.

# _install_node_new_enough <X.Y.Z> — the launcher's own test
# (scripts/jig, nodeIsNewEnough): from 24.15 and from 25.7 node:sqlite is a
# release candidate and prints no ExperimentalWarning
# (adr-20261217-jig-needs-node-24-15). tests/install.t.sh and the launcher's
# tests hold both copies to the same lists of versions.
_install_node_new_enough() {
  local v="${1#v}" major minor rest
  major=${v%%.*}
  rest=${v#*.}
  [ "$rest" != "$v" ] || return 1
  minor=${rest%%.*}
  case "$major" in '' | *[!0-9]*) return 1 ;; esac
  case "$minor" in '' | *[!0-9]*) return 1 ;; esac
  if [ "$major" -eq 24 ] && [ "$minor" -ge 15 ]; then return 0; fi
  if [ "$major" -eq 25 ] && [ "$minor" -ge 7 ]; then return 0; fi
  [ "$major" -ge 26 ]
}

# _install_node_is_musl — a musl libc (Alpine): Node publishes no build for it.
_install_node_is_musl() {
  local f
  for f in /lib/ld-musl-*; do
    [ -e "$f" ] && return 0
  done
  return 1
}

# _install_node_platform <uname -s> <uname -m> <musl 0|1> — prints the name
# Node's downloads carry (linux-x64, darwin-arm64, ...), or, failing, why
# there is no build, on stdout.
_install_node_platform() {
  local os="$1" machine="$2" musl="${3:-0}" arch
  case "$os" in
    Linux)
      if [ "$musl" = 1 ]; then
        printf 'Node publishes no build for musl libc (Alpine)\n'
        return 1
      fi
      case "$machine" in
        x86_64 | amd64) arch=x64 ;;
        aarch64 | arm64) arch=arm64 ;;
        ppc64le) arch=ppc64le ;;
        s390x) arch=s390x ;;
        i?86 | armv6* | armv7*)
          printf 'Node publishes no build for 32-bit machines (%s)\n' "$machine"
          return 1 ;;
        *)
          printf 'Node publishes no build for the architecture %s\n' "$machine"
          return 1 ;;
      esac
      printf 'linux-%s\n' "$arch" ;;
    Darwin)
      case "$machine" in
        x86_64) arch=x64 ;;
        arm64 | aarch64) arch=arm64 ;;
        *)
          printf 'Node publishes no build for the architecture %s\n' "$machine"
          return 1 ;;
      esac
      printf 'darwin-%s\n' "$arch" ;;
    *)
      printf 'Node publishes no build for %s\n' "$os"
      return 1 ;;
  esac
}

# _install_node_pick <platform> — reads a SHASUMS256.txt on stdin and prints
# "<version> <sha256>" of the first node-v<version>-<platform>.tar.gz line;
# fails when there is none.
_install_node_pick() {
  local platform="$1" sha name extra ver a b c
  # shellcheck disable=SC2034 # `extra` only takes what follows the name
  while read -r sha name extra; do
    case "$name" in
      node-v*-"$platform".tar.gz) ;;
      *) continue ;;
    esac
    ver=${name#node-v}
    ver=${ver%-"$platform".tar.gz}
    case "$ver" in '' | *[!0-9.]*) continue ;; esac
    a=${ver%%.*}
    b=${ver#*.}
    [ "$b" != "$ver" ] || continue
    c=${b#*.}
    [ "$c" != "$b" ] || continue
    b=${b%%.*}
    case "$a$b$c" in '' | *.*) continue ;; esac
    [ -n "$a" ] && [ -n "$b" ] && [ -n "$c" ] || continue
    case "$sha" in *[!0-9a-fA-F]*) continue ;; esac
    [ "${#sha}" -eq 64 ] || continue
    printf '%s %s\n' "$ver" "$sha"
    return 0
  done
  return 1
}

# _install_node_version_of <node> — the X.Y.Z that <node> answers to
# `--version`; fails when it does not run or answers anything else.
_install_node_version_of() {
  local out
  out=$("$1" --version 2>/dev/null) || return 1
  out=${out#v}
  case "$out" in '' | *[!0-9.]* | *.*.*.*) return 1 ;; esac
  case "$out" in *.*.*) ;; *) return 1 ;; esac
  printf '%s\n' "$out"
}

# _install_node_source — the directory or address of latest-v24.x.
_install_node_source() {
  local mirror="${JIG_NODE_MIRROR:-https://nodejs.org/dist}"
  printf '%s/latest-v24.x\n' "${mirror%/}"
}

# _install_node_fetch <file name> <destination> — copies the file from a
# mirror that is a local directory (a value starting with /), else downloads
# it with curl, else wget. Fails with the reason on stdout.
_install_node_fetch() {
  local src
  src=$(_install_node_source)
  case "$src" in
    /*)
      cp "$src/$1" "$2" 2>/dev/null || { printf 'could not read %s/%s\n' "$src" "$1"; return 1; }
      ;;
    *)
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL -o "$2" "$src/$1" 2>/dev/null || { printf 'could not download %s/%s\n' "$src" "$1"; return 1; }
      elif command -v wget >/dev/null 2>&1; then
        wget -q -O "$2" "$src/$1" 2>/dev/null || { printf 'could not download %s/%s\n' "$src" "$1"; return 1; }
      else
        printf 'neither curl nor wget is here to download %s/%s\n' "$src" "$1"
        return 1
      fi
      ;;
  esac
}

# _install_node_sha256 <file> — prints the SHA256 of <file>: sha256sum, else
# shasum -a 256, else openssl dgst -sha256; fails when there is none.
_install_node_sha256() {
  local out
  if command -v sha256sum >/dev/null 2>&1; then
    out=$(sha256sum "$1") || return 1
    printf '%s\n' "${out%% *}"
  elif command -v shasum >/dev/null 2>&1; then
    out=$(shasum -a 256 "$1") || return 1
    printf '%s\n' "${out%% *}"
  elif command -v openssl >/dev/null 2>&1; then
    out=$(openssl dgst -sha256 "$1") || return 1
    printf '%s\n' "${out##* }"
  else
    return 1
  fi
}

# _install_node_problem <text> — the runtime was not placed and the install
# goes on: a warning off a terminal, a block before the closing line at one.
# Says what the person can do about it.
_install_node_problem() {
  local text="Node was not placed in $INSTALL_DIR/runtime: $1; the system's Node is $NODE_SYSTEM. Jig needs Node 24.15 or later: install it yourself, or run the installer again."
  if [ "$_INSTALL_OUT_TERMINAL" = 1 ]; then
    _install_later "$text"
  else
    _install_warn "$text"
  fi
}

# _install_node_place <platform> — downloads, checks, unpacks and renames into
# place; sets NODE_PLACED to the version. Returns 1 with NODE_PROBLEM set for a
# problem that leaves the install going on; a SHA256 that does not match dies.
# The archive and the sums live in NODE_TMP, the unpacked tree in NODE_STAGING,
# beside runtime/ so that the rename is one step on one file system; both are
# removed by the caller and by the EXIT trap, whatever happens.
_install_node_place() {
  local platform="$1" runtime="$INSTALL_DIR/runtime" sums pick ver sha name archive got why
  NODE_TMP=$(mktemp -d "${TMPDIR:-/tmp}/jig-install-node.XXXXXX") \
    || { NODE_PROBLEM="could not make a temporary directory"; return 1; }
  sums="$NODE_TMP/SHASUMS256.txt"
  why=$(_install_node_fetch SHASUMS256.txt "$sums") || { NODE_PROBLEM="$why"; return 1; }
  pick=$(_install_node_pick "$platform" < "$sums") \
    || { NODE_PROBLEM="SHASUMS256.txt lists no build for $platform"; return 1; }
  ver=${pick%% *}
  sha=${pick#* }
  name="node-v$ver-$platform.tar.gz"
  archive="$NODE_TMP/$name"
  why=$(_install_node_fetch "$name" "$archive") || { NODE_PROBLEM="$why"; return 1; }
  got=$(_install_node_sha256 "$archive") \
    || { NODE_PROBLEM="there is no sha256sum, shasum or openssl to check the download with"; return 1; }
  [ "$got" = "$sha" ] \
    || _install_die "$name does not match its SHA256 in SHASUMS256.txt (expected $sha, got $got); not using it"
  NODE_STAGING="$INSTALL_DIR/.runtime.new-$$"
  mkdir "$NODE_STAGING" || { NODE_PROBLEM="could not create $NODE_STAGING"; return 1; }
  tar -xzf "$archive" -C "$NODE_STAGING" --strip-components=1 >/dev/null 2>&1 \
    || { NODE_PROBLEM="could not unpack $name"; return 1; }
  got=$(_install_node_version_of "$NODE_STAGING/bin/node") || got=""
  [ "$got" = "$ver" ] \
    || { NODE_PROBLEM="the unpacked node does not run here (answers '${got:-nothing}', wanted $ver)"; return 1; }
  printf '%s %s\n' "$name" "$sha" > "$NODE_STAGING/.jig-runtime" \
    || { NODE_PROBLEM="could not write $NODE_STAGING/.jig-runtime"; return 1; }
  # Checked again just before the rename: another run may have placed one
  # meanwhile, and `mv` onto a directory moves into it.
  if [ -e "$runtime" ] || [ -L "$runtime" ]; then
    NODE_PROBLEM="$runtime appeared while this run was fetching Node; another install may be running"
    return 1
  fi
  mv "$NODE_STAGING" "$runtime" || { NODE_PROBLEM="could not move Node to $runtime"; return 1; }
  if [ -e "$runtime/${NODE_STAGING##*/}" ]; then
    mv "$runtime/${NODE_STAGING##*/}" "$NODE_STAGING" 2>/dev/null || :
    NODE_PROBLEM="$runtime appeared while this run was fetching Node; another install may be running"
    return 1
  fi
  NODE_STAGING=""
  CREATED_RUNTIME=1
  NODE_PLACED="$ver"
}

# _install_node_clean — removes the temporary directory and the staging one.
_install_node_clean() {
  if [ -n "${NODE_TMP:-}" ] && [ -d "$NODE_TMP" ]; then
    rm -rf "$NODE_TMP"
  fi
  NODE_TMP=""
  if [ -n "${NODE_STAGING:-}" ] && [ -d "$NODE_STAGING" ]; then
    rm -rf "$NODE_STAGING"
  fi
  NODE_STAGING=""
}

# _install_node_runtime — the step: nothing when the system's Node is new
# enough or $INSTALL_DIR/runtime already holds one that is (it is kept, never
# refreshed: a running runtime\node.exe cannot be replaced on Windows, and
# what a newer LTS means is a task of its own); a runtime that is there but
# not usable is left alone and said so.
_install_node_runtime() {
  local uname_s uname_m musl=0 version platform runtime="$INSTALL_DIR/runtime"
  uname_s=$(uname -s 2>/dev/null) || uname_s=""
  case "$uname_s" in MINGW* | MSYS* | CYGWIN*) return 0 ;; esac
  NODE_SYSTEM="missing"
  if command -v node >/dev/null 2>&1; then
    if version=$(_install_node_version_of node); then
      if _install_node_new_enough "$version"; then return 0; fi
      NODE_SYSTEM="v$version, older than 24.15 (25.7 on the 25 line)"
    else
      NODE_SYSTEM="not working"
    fi
  fi
  if [ -e "$runtime" ] || [ -L "$runtime" ]; then
    if version=$(_install_node_version_of "$runtime/bin/node") && _install_node_new_enough "$version"; then
      return 0
    fi
    _install_node_problem "$runtime holds no Node that runs and is 24.15 or later, and is left as it is"
    return 0
  fi
  uname_m=$(uname -m 2>/dev/null) || uname_m=""
  if _install_node_is_musl; then musl=1; fi
  if ! platform=$(_install_node_platform "$uname_s" "$uname_m" "$musl"); then
    _install_node_problem "$platform"
    return 0
  fi
  NODE_PROBLEM=""
  NODE_PLACED=""
  if _install_node_place "$platform"; then
    _install_node_clean
    _install_note "Placed Node v$NODE_PLACED in $runtime: the system's Node is $NODE_SYSTEM."
  else
    _install_node_clean
    _install_node_problem "$NODE_PROBLEM"
  fi
}

# --- failure cleanup ---------------------------------------------------------

# _install_cleanup_on_failure — removes only what this run itself created
# (design.md: never overwrite, stash, reset or delete pre-existing state).
# CREATED_* is set at the one place each thing gets created, right after
# confirming nothing was there before, so provenance is established before
# the flag exists, not re-derived here. SWITCHED_FROM is the one thing that is
# not created but changed: a $BIN_DIR/jig this run switched to a new version
# is put back on the version it named before. A version that fails to verify
# never reaches versions/ under its own name (it is verified in
# STAGING_DIR), so an existing install is never left on it. A branch's `pull
# --ff-only` is not undone: that would need a reset of state this run did not
# create. Referenced from an EXIT trap, so every variable it reads is
# script-global (conventions/shell.md), never local to main.
_install_cleanup_on_failure() {
  local rc=$?
  # The Node step's temporary directories go whatever the exit status: a run
  # that placed the runtime has moved the staging one away already.
  _install_node_clean
  [ "$rc" -ne 0 ] || return 0
  if [ "${CREATED_SYMLINK:-0}" = 1 ] && [ -L "${BIN_DIR:-}/jig" ]; then
    rm -f "$BIN_DIR/jig"
  fi
  if [ -n "${SWITCHED_FROM:-}" ] && [ -L "${BIN_DIR:-}/jig" ]; then
    { ln -s "$SWITCHED_FROM" "$BIN_DIR/.jig.back-$$" && mv -f "$BIN_DIR/.jig.back-$$" "$BIN_DIR/jig"; } 2>/dev/null \
      || _install_warn "could not point $BIN_DIR/jig back at $SWITCHED_FROM; link it by hand"
  fi
  if [ -n "${STAGING_DIR:-}" ] && [ -d "$STAGING_DIR" ]; then
    rm -rf "$STAGING_DIR"
  fi
  if [ -n "${CREATED_VERSION_DIR:-}" ] && [ -d "$CREATED_VERSION_DIR" ]; then
    rm -rf "$CREATED_VERSION_DIR"
  fi
  # A runtime this run placed, when a later step failed.
  if [ "${CREATED_RUNTIME:-0}" = 1 ] && [ -n "${INSTALL_DIR:-}" ] && [ -d "$INSTALL_DIR/runtime" ]; then
    rm -rf "$INSTALL_DIR/runtime"
  fi
  if [ "${CREATED_INSTALL_DIR:-0}" = 1 ] && [ -e "${INSTALL_DIR:-}" ]; then
    rm -rf "$INSTALL_DIR"
  fi
  if [ "${CREATED_INSTALL_PARENT:-0}" = 1 ] && [ -d "${INSTALL_PARENT:-}" ]; then
    rmdir "$INSTALL_PARENT" 2>/dev/null || true
  fi
  if [ "${CREATED_BIN_DIR:-0}" = 1 ] && [ -d "${BIN_DIR:-}" ]; then
    rmdir "$BIN_DIR" 2>/dev/null || true
  fi
}

# --- entry point --------------------------------------------------------------

main() {
  _install_out_init
  INSTALL_LATER=""
  _install_check_environment

  REPOSITORY="https://github.com/fapost-jig/jig.git"
  REF=""
  INSTALL_DIR="$HOME/.local/share/jig"
  BIN_DIR="$HOME/.local/bin"
  ADD_PATH=1
  RUNTIME_ONLY=0
  INSTALL_DIR_IS_DEFAULT=1
  BIN_DIR_IS_DEFAULT=1

  while [ $# -gt 0 ]; do
    case "$1" in
      --repository)
        [ $# -ge 2 ] || _install_die "--repository requires a value"
        REPOSITORY="$2"; shift 2 ;;
      --ref)
        [ $# -ge 2 ] || _install_die "--ref requires a value"
        REF="$2"; shift 2 ;;
      --install-dir)
        [ $# -ge 2 ] || _install_die "--install-dir requires a value"
        INSTALL_DIR="$2"; INSTALL_DIR_IS_DEFAULT=0; shift 2 ;;
      --bin-dir)
        [ $# -ge 2 ] || _install_die "--bin-dir requires a value"
        BIN_DIR="$2"; BIN_DIR_IS_DEFAULT=0; shift 2 ;;
      --no-path)
        ADD_PATH=0; shift ;;
      --runtime-only)
        RUNTIME_ONLY=1; shift ;;
      --help)
        _install_usage; exit 0 ;;
      *)
        _install_die "unknown argument: $1 (see --help)" ;;
    esac
  done

  CREATED_INSTALL_DIR=0
  CREATED_INSTALL_PARENT=0
  INSTALL_PARENT=""
  CREATED_BIN_DIR=0
  CREATED_SYMLINK=0
  CREATED_VERSION_DIR=""
  CREATED_RUNTIME=0
  NODE_TMP=""
  NODE_STAGING=""
  NODE_SYSTEM=""
  NODE_PROBLEM=""
  NODE_PLACED=""
  STAGING_DIR=""
  SWITCHED_FROM=""
  SYMLINK_ELSEWHERE=0
  NO_SYMLINKS=0
  PATH_DIR="$BIN_DIR"
  VERSIONS_DIR="$INSTALL_DIR/versions"
  VERSION_DIR=""
  CURRENT_DIR=""
  TARGET_REF=""
  trap _install_cleanup_on_failure EXIT

  # Only the Node step, on a root that is there already: what a machine still
  # on 0.51.2's single checkout gets when 0.51.2's `jig self-update` has moved
  # it to this release in place (scripts/lib/globalskill.sh,
  # adr-20261208-the-machine-wide-install-keeps-one-directory-per-version,
  # amendment of machine-upgrade-0512). No clone, no link, no PATH: the root
  # stays where it is, and `/runtime` is in the release's .gitignore.
  if [ "$RUNTIME_ONLY" = 1 ]; then
    [ -d "$INSTALL_DIR" ] || _install_die "$INSTALL_DIR is not a directory; --runtime-only places Node in an install that is there"
    _install_exclude_runtime
    _install_node_runtime
    [ "$_INSTALL_OUT_TERMINAL" != 1 ] || printf '%s' "$INSTALL_LATER"
    return 0
  fi

  _install_resolve_ref
  LINKS_WORK=0
  if _install_symlinks_work; then
    LINKS_WORK=1
  fi
  _install_setup_root
  # A migration switches the link to the checkout's new place, which is where
  # it already was: nothing for a failure later in this run to undo.
  SWITCHED_FROM=""
  _install_current_version
  _install_choose_version
  _install_setup_version
  _install_node_runtime
  if [ "$LINKS_WORK" = 1 ]; then
    _install_place_symlink
  else
    # No link: the version's own scripts/ goes on PATH instead. The global
    # jig is then still a path ending in /scripts/jig, which is all that
    # jig_global_executable, status and self-update look for.
    NO_SYMLINKS=1
    # Spelled as given, like $BIN_DIR, not made physical: the startup file and
    # $PATH are compared as text, and Git Bash spells one directory two ways
    # (/tmp/... and /c/Users/.../Temp/...), so a physical spelling was never
    # found there and the PATH line was appended again on every run.
    PATH_DIR="$VERSION_DIR/scripts"
  fi

  if [ "$ADD_PATH" = 1 ]; then
    _install_setup_path
  elif [ "$NO_SYMLINKS" = 1 ]; then
    if [ "$_INSTALL_OUT_TERMINAL" = 1 ]; then
      _install_later "Symbolic links cannot be made here; add $PATH_DIR to PATH to use jig."
    else
      _install_info "Symbolic links cannot be made here; add $PATH_DIR to PATH to use jig."
    fi
  fi

  # Anything but a release tag is the development channel, and projects in
  # copy mode take released code only
  # (adr-20261106-copy-mode-projects-take-released-code-only). Said on stderr
  # off a terminal: stdout's last line is install.ps1's contract.
  if [ "$ACTUAL_IS_RELEASE" != 1 ]; then
    local channel="This Jig is on the development channel ($ACTUAL_REF), not a release; copy-mode projects will not take files from it without --unreleased."
    if [ "$_INSTALL_OUT_TERMINAL" = 1 ]; then
      _install_later "$channel"
    else
      _install_warn "$channel"
    fi
  fi

  _install_global_skill
  # Last, after everything that can fail and be undone: a removed version
  # cannot be put back.
  _install_prune

  # The closing line, and install.ps1's machine contract
  # (Get-JigInstalledInfo): it reads this line from a captured, never a
  # terminal, stdout, and runs install.sh with JIG_TERMINAL=0 besides.
  local installed
  if [ "$NO_SYMLINKS" = 1 ]; then
    installed="jig installed: $PATH_DIR/jig ($ACTUAL_REF)"
  elif [ "$SYMLINK_ELSEWHERE" = 1 ]; then
    installed="jig installed: $VERSION_DIR ($ACTUAL_REF)"
  else
    installed="jig installed: $BIN_DIR/jig -> $VERSION_DIR ($ACTUAL_REF)"
  fi
  if [ "$_INSTALL_OUT_TERMINAL" = 1 ]; then
    printf '%s' "$INSTALL_LATER"
    _install_block "$_INSTALL_OUT_COLOR" ok "$installed"
  else
    printf '%s\n' "$installed"
  fi
}

# The guard lets tests source this file and exercise its functions (e.g. the
# release-ordering helpers above) without running the installer. It is part
# of this final `if`, not a separate trailing line: a bare
# `[ cond ] || main "$@"` is a complete command the instant `main "$@"` is
# fully spelled out, so a transfer truncated right after those characters
# would run the installer with default arguments instead of failing to
# parse. Written as `if`/`fi`, no proper prefix of this statement is a
# complete command, so any truncation before the closing `fi` is a syntax
# error and nothing defined above ever runs (AC-10).
if [ "${JIG_INSTALL_NO_MAIN:-}" != 1 ]; then
  main "$@"
fi
