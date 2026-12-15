# The per-user copy of jig-pr-review
# (adr-20261112-the-pr-review-skill-is-installed-per-user).
#
# Reviewing a colleague's pull request needs no project, so this one skill is
# placed where each runtime reads a person's own skills: ~/.claude/skills for
# Claude Code (when ~/.claude exists) and ~/.agents/skills for Codex (when
# ~/.codex exists). A symbolic link into the global framework checkout where
# links can be made, so `jig self-update` moves it along for free; elsewhere
# (Git Bash on Windows copies) a copy carrying a .jig-global marker, which is
# how a later run knows the copy is Jig's to replace or remove.
#
# Removing it is how a person turns it off. Beside each skill it places, Jig
# leaves a record (.jig-pr-review.placed in the same skills directory); a
# record with no skill beside it means the person removed the skill, and no
# later run puts it back until the record is deleted too.
#
# Jig itself places the skill with next/ts/src/core/install/global-skill.ts.
# This file stays after the bash Jig was deleted (adr-20261211-the-bash-jig-is-
# deleted) for one caller: Jig 0.51.2's `jig self-update` sources it by this
# path from the release it has just moved to and calls jig_global_skill_place,
# whose first step places Node in a 0.51.2 root. It must stay sourceable on its
# own: it uses nothing but bash and the commands git needs anyway.
# shellcheck shell=bash

JIG_GLOBAL_SKILL=jig-pr-review
JIG_GLOBAL_SKILL_MARKER=.jig-global
JIG_GLOBAL_SKILL_RECORD=.jig-pr-review.placed

# jig_global_skill_record <path> — the record that says Jig placed the skill at
# <path>: a file beside it, in the same skills directory, never inside it — a
# record inside would go with the skill it is meant to outlive.
jig_global_skill_record() {
  printf '%s/%s\n' "$(dirname "$1")" "$JIG_GLOBAL_SKILL_RECORD"
}

# _jig_global_skill_remember <path> — write the record for <path>, once. A
# record that cannot be written costs only the opt-out, never the skill.
_jig_global_skill_remember() {
  local record
  record=$(jig_global_skill_record "$1")
  [ -f "$record" ] && return 0
  printf '%s\n' \
    "Jig placed $JIG_GLOBAL_SKILL in this directory." \
    "Remove $JIG_GLOBAL_SKILL and Jig will not put it back; delete this file too to have it placed again." \
    > "$record" 2>/dev/null || true
}

# jig_global_skill_targets — one line per runtime present for this user: the
# path the skill goes to. Nothing for a runtime whose own directory is absent:
# a runtime the person does not use gets no directory made for it.
jig_global_skill_targets() {
  [ -n "${HOME:-}" ] || return 0
  if [ -d "$HOME/.claude" ]; then
    printf '%s\n' "$HOME/.claude/skills/$JIG_GLOBAL_SKILL"
  fi
  if [ -d "$HOME/.codex" ]; then
    printf '%s\n' "$HOME/.agents/skills/$JIG_GLOBAL_SKILL"
  fi
}

# _jig_global_skill_link_of <path> — the target a symbolic link at <path>
# names, with a relative one made absolute against the link's directory.
_jig_global_skill_link_of() {
  local t
  t=$(readlink "$1") || return 1
  case "$t" in
    /*) printf '%s\n' "$t" ;;
    *) printf '%s/%s\n' "$(dirname "$1")" "$t" ;;
  esac
}

# _jig_global_skill_same_dir <a> <b> — both name the same existing directory.
_jig_global_skill_same_dir() {
  local a b
  a=$(cd -P "$1" 2>/dev/null && pwd -P) || return 1
  b=$(cd -P "$2" 2>/dev/null && pwd -P) || return 1
  [ "$a" = "$b" ]
}

# _jig_global_skill_same_root <target> <source> — <target> names the skill of
# a version of <source>'s install root: <root>/versions/<name>/skills/... or,
# for the single checkout of the installers up to 0.51.2, <root>/skills/...
# Compared by text: the version it names may be gone already.
_jig_global_skill_same_root() {
  local target="$1" source="$2" root="$2" parent rest
  parent=${source%/*}
  if [ "${parent##*/}" = versions ]; then
    root=${parent%/*}
  fi
  [ "$target" != "$root/skills/$JIG_GLOBAL_SKILL" ] || return 0
  case "$target" in
    "$root"/versions/*/skills/"$JIG_GLOBAL_SKILL") ;;
    *) return 1 ;;
  esac
  rest=${target#"$root"/versions/}
  rest=${rest%/skills/"$JIG_GLOBAL_SKILL"}
  case "$rest" in '' | */*) return 1 ;; esac
  return 0
}

# jig_global_skill_owner <path> <source> — what is at <path>: `none` (nothing),
# `link` (a symbolic link to <source>'s skill), `moved` (a link to the skill
# of another version of the same install root: Jig's, to be moved to
# <source>, or it dangles once that version is pruned), `copy` (a directory
# with Jig's marker), or `foreign` (anything else — never touched).
jig_global_skill_owner() {
  local path="$1" source="$2" target
  if [ -L "$path" ]; then
    target=$(_jig_global_skill_link_of "$path") || { printf 'foreign\n'; return 0; }
    if _jig_global_skill_same_dir "$target" "$source/skills/$JIG_GLOBAL_SKILL"; then
      printf 'link\n'
    elif _jig_global_skill_same_root "$target" "$source"; then
      printf 'moved\n'
    else
      printf 'foreign\n'
    fi
  elif [ ! -e "$path" ]; then
    printf 'none\n'
  elif [ -d "$path" ] && [ -f "$path/$JIG_GLOBAL_SKILL_MARKER" ]; then
    printf 'copy\n'
  else
    printf 'foreign\n'
  fi
}

# _jig_global_skill_links_work <dir> — whether `ln -s` makes a real link in
# <dir>. Git Bash on Windows copies instead, unless Developer Mode is on.
_jig_global_skill_links_work() {
  local target="$1/.jig-link-target.$$" probe="$1/.jig-link-probe.$$" ok=1
  mkdir "$target" 2>/dev/null || return 1
  if ln -s "$target" "$probe" 2>/dev/null && [ -L "$probe" ]; then
    ok=0
  fi
  rm -rf "$probe" "$target"
  return "$ok"
}

# _jig_global_skill_copy <source> <path> <version> — a fresh marked copy at
# <path>, built beside it and moved in, so a failed copy never leaves half a
# skill where the runtime reads it.
_jig_global_skill_copy() {
  local source="$1" path="$2" version="$3" tmp old=""
  tmp="$path.jig-tmp.$$"
  rm -rf "$tmp"
  cp -R "$source/skills/$JIG_GLOBAL_SKILL" "$tmp" || { rm -rf "$tmp"; return 1; }
  printf 'source: %s\nversion: %s\n' "$source" "$version" > "$tmp/$JIG_GLOBAL_SKILL_MARKER" \
    || { rm -rf "$tmp"; return 1; }
  # The old copy is moved aside, not deleted, until the new one is in place:
  # a failed move leaves the person the skill they had.
  if [ -e "$path" ]; then
    old="$path.jig-old.$$"
    mv "$path" "$old" || { rm -rf "$tmp"; return 1; }
  fi
  if ! mv "$tmp" "$path"; then
    rm -rf "$tmp"
    [ -z "$old" ] || mv "$old" "$path"
    return 1
  fi
  [ -z "$old" ] || rm -rf "$old"
}

# jig_global_node_handover <source> — the hand-over of a machine still on
# 0.51.2's layout (adr-20261208-the-machine-wide-install-keeps-one-directory-
# per-version, amendment of machine-upgrade-0512). 0.51.2's `jig self-update`
# moves its single checkout at the install root to the newest release in
# place, asks it `jig version`, then sources THIS file of the release it moved
# to and calls jig_global_skill_place: the one moment code of the new release
# runs inside 0.51.2's update. When <source> is such a root — the checkout's
# own root, no versions/ in it, at the default root under $HOME (under
# %USERPROFILE% in Git Bash) — the release's installer places the Node runtime
# in <source>/runtime, and only that (`install.sh --runtime-only`; on Windows
# `install.ps1 -RuntimeOnly`, since only it places Node there): no clone, no
# link, no PATH entry changes, and the release's .gitignore keeps the checkout
# clean. A system Node new enough, or a runtime that works, leaves nothing to
# do. Never fails the caller, and says what it did on stderr only: 0.51.2's
# installer reads its own stdout. JIG_RUNTIME_HANDOVER keeps the installer it
# starts from starting another. This file stays when the bash Jig goes
# (task delete-bash): 0.51.2 sources it by this path.
jig_global_node_handover() {
  local source="$1" base windows=0 ps1
  [ -z "${JIG_RUNTIME_HANDOVER:-}" ] || return 0
  [ -d "$source/.git" ] || return 0
  [ -f "$source/install.sh" ] || return 0
  [ ! -e "$source/versions" ] || return 0
  [ ! -L "$source/versions" ] || return 0
  case "$(uname -s 2>/dev/null)" in MINGW* | MSYS* | CYGWIN*) windows=1 ;; esac
  # The default root install.sh uses ($HOME), or on Windows the one
  # install.ps1 uses (%USERPROFILE%), which is where -RuntimeOnly places Node.
  base=""
  if [ "$windows" = 1 ]; then
    if [ -n "${USERPROFILE:-}" ] && command -v cygpath >/dev/null 2>&1 \
      && _jig_global_skill_same_dir "$source" "$(cygpath -u "$USERPROFILE" 2>/dev/null)/.local/share/jig"; then
      base=$USERPROFILE
    fi
  elif [ -n "${HOME:-}" ] && _jig_global_skill_same_dir "$source" "$HOME/.local/share/jig"; then
    base=$HOME
  fi
  [ -n "$base" ] || return 0
  if [ "$windows" = 1 ]; then
    [ -f "$source/install.ps1" ] || return 0
    ps1=$(cygpath -w "$source/install.ps1" 2>/dev/null) || return 0
    JIG_RUNTIME_HANDOVER=1 powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$ps1" -RuntimeOnly 1>&2 \
      || printf 'jig: warning: could not place Node in %s/runtime; run install.ps1 again, or install Node 22.18 or later\n' "$source" >&2
  else
    JIG_RUNTIME_HANDOVER=1 bash "$source/install.sh" --runtime-only --install-dir "$source" 1>&2 \
      || printf 'jig: warning: could not place Node in %s/runtime; run install.sh again, or install Node 22.18 or later\n' "$source" >&2
  fi
  return 0
}

# jig_global_skill_place <source> <version> — place or refresh the skill for
# every runtime present. One line per path on stdout: `pr-review skill:
# <what> <path>`. Never fails the caller: a path it cannot write is reported
# and the next one tried, and foreign content is left exactly as it was. A
# path that is empty while its record is there was emptied by the person:
# it is reported and left empty.
jig_global_skill_place() {
  local source="$1" version="$2" path owner dir
  jig_global_node_handover "$source" || :
  [ -d "$source/skills/$JIG_GLOBAL_SKILL" ] || return 0
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    owner=$(jig_global_skill_owner "$path" "$source")
    dir=$(dirname "$path")
    case "$owner" in
      link)
        _jig_global_skill_remember "$path"
        printf 'pr-review skill: linked %s\n' "$path"
        ;;
      foreign)
        printf 'pr-review skill: left alone %s (not installed by Jig)\n' "$path"
        ;;
      none|copy|moved)
        if [ "$owner" = none ] && [ -f "$(jig_global_skill_record "$path")" ]; then
          printf 'pr-review skill: removed by you, left out %s (delete %s to have it placed again)\n' \
            "$path" "$(jig_global_skill_record "$path")"
          continue
        fi
        if ! mkdir -p "$dir" 2>/dev/null; then
          printf 'pr-review skill: could not create %s\n' "$dir"
          continue
        fi
        # A moved link is replaced, never renamed over: `mv` onto a link to a
        # directory moves into that directory.
        [ "$owner" != moved ] || rm -f "$path"
        if [ "$owner" != copy ] && _jig_global_skill_links_work "$dir" \
          && ln -s "$source/skills/$JIG_GLOBAL_SKILL" "$path" 2>/dev/null; then
          _jig_global_skill_remember "$path"
          printf 'pr-review skill: linked %s\n' "$path"
        elif _jig_global_skill_copy "$source" "$path" "$version"; then
          _jig_global_skill_remember "$path"
          printf 'pr-review skill: copied %s (%s)\n' "$path" "$version"
        else
          printf 'pr-review skill: could not write %s\n' "$path"
        fi
        ;;
    esac
  done <<EOF
$(jig_global_skill_targets)
EOF
  return 0
}

# jig_global_skill_installed <source> — the Claude Code path when Jig placed
# the skill there (its link or its marked copy); fails otherwise. Claude Code
# lets a person's own skill win over a project's of the same name, which is
# what `jig status` reports.
jig_global_skill_installed() {
  local path owner
  [ -n "${HOME:-}" ] || return 1
  path="$HOME/.claude/skills/$JIG_GLOBAL_SKILL"
  owner=$(jig_global_skill_owner "$path" "$1")
  case "$owner" in
    link|copy) printf '%s\n' "$path" ;;
    *) return 1 ;;
  esac
}
