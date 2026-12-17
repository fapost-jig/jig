# Tests for install.sh (design.md, task framework-self-update, section 1).
# shellcheck shell=bash
#
# No network: every "remote" is a local bare repository, always passed via
# --repository, the pattern the self-update tests use. Helpers below
# are prefixed inst_.
#
# Fixture shape, all under the test's own isolated $HOME (tests/run.sh):
#   $HOME/remote.git         a bare remote built by inst_build_remote
#   $HOME/.local/share/jig   the default install root: versions/<X.Y.Z> under it
#   $HOME/.local/bin/jig     the default bin-dir symlink install.sh creates
#
# PATH is never inherited: inst_system_path resolves a fixed set of tool
# directories from this run's own PATH and excludes any */.local/bin, so
# neither a maintainer's real ~/.local/bin/jig nor anything else ambient is
# reachable (conventions/shell.md: "a test decides its own environment").
# Tests that do not exercise PATH/startup-file behaviour pass --no-path to
# stay independent of it.

# --- fixture builders --------------------------------------------------------

# A fixed, deterministic system PATH: the directory of every tool install.sh
# or the installed scripts/jig might invoke, resolved once from this run's
# own PATH. Never the run's PATH verbatim -- that could also contain a real
# jig ahead of our fixture's.
inst_system_path() {
  local tools="bash sh git sed awk grep find cut sort mktemp cp mv rm mkdir basename dirname tr date stat paste head tail wc printf env xargs ln readlink tar gzip uname curl sha256sum shasum perl openssl"
  local t p dir result=""
  # A Node that is new enough, so that the installer's Node step does nothing
  # (and reaches no network) in a test that is not about it.
  [ -z "${INST_FAKE_NODE_DIR:-}" ] || result="$INST_FAKE_NODE_DIR"
  for t in $tools; do
    p=$(command -v "$t" 2>/dev/null) || continue
    case "$p" in /*) ;; *) continue ;; esac
    dir=${p%/*}
    # install.sh's own default bin dir (design.md section 1): excluded even
    # if it happens to hold one of the tools above, so a maintainer's real
    # ~/.local/bin/jig is never reachable through this constructed PATH.
    case "$dir" in */.local/bin) continue ;; esac
    case ":$result:" in *":$dir:"*) ;; *) result="$result:$dir" ;; esac
  done
  printf '%s\n' "${result#:}"
}

# inst_fake_node <version> <dir> — a `node` in <dir> that answers
# `--version` with v<version> and fails at anything else; prints <dir>.
inst_fake_node() {
  mkdir -p "$2"
  # shellcheck disable=SC2016 # lines of a script, expanded when it runs
  # shellcheck disable=SC2016 # lines of a script, expanded when it runs
  printf '#!/bin/sh\nif [ "$1" = --version ]; then echo v%s; exit 0; fi\nexit 1\n' "$1" > "$2/node"
  chmod +x "$2/node"
  printf '%s\n' "$2"
}

# This file is sourced once per test, after HOME and JIG_TEST_TMP are set, so what
# follows is every test's environment. The Node step of install.sh must never
# reach the network here: its mirror is a directory that does not exist, and the
# first `node` on PATH is one that is new enough, so that only a test about the
# step gives it a reason to fetch anything.
if [ -n "${JIG_TEST_TMP:-}" ]; then
  JIG_NODE_MIRROR="$JIG_TEST_TMP.no-node-mirror"
  export JIG_NODE_MIRROR
  INST_FAKE_NODE_DIR=$(inst_fake_node 24.15.0 "$JIG_TEST_TMP.node-system")
  PATH="$INST_FAKE_NODE_DIR:$PATH"
  export PATH
fi

# inst_fixture_source_tree <dir> — a minimal framework source tree at <dir>:
# the real scripts/ (so `scripts/jig version` runs for real), and skills/
# and templates/ each holding a placeholder file (jig_is_source_root only
# checks the directories exist, but an empty directory is not tracked by
# git and would silently vanish from a clone).
inst_fixture_source_tree() {
  mkdir -p "$1"
  cp -R "$JIG_HOME/scripts" "$1/scripts"
  mkdir -p "$1/skills/jig-pr-review" "$1/templates"
  touch "$1/skills/.gitkeep" "$1/templates/.gitkeep"
  printf 'pr review\n' > "$1/skills/jig-pr-review/SKILL.md"
  # A release carries the bundle of the port, scripts/jig.mjs, and its launcher runs the port with it. A release
  # fixture has none unless INST_PORT is set: its launcher then answers `version` from scripts/VERSION alone, which
  # is all most of these tests ask of it, and which a stand-in Node (a fake `node` first on PATH) cannot disturb.
  if [ -n "${INST_PORT:-}" ]; then
    cp "$(inst_real_bundle)" "$1/scripts/jig.mjs" || return 1
  fi
}

# inst_real_node_dir — the directory of the machine's own Node, not the stand-in this file puts first on PATH; fails
# when there is none.
inst_real_node_dir() {
  local dir
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    [ "$dir" != "${INST_FAKE_NODE_DIR:-}" ] || continue
    [ -x "$dir/node" ] || continue
    printf '%s\n' "$dir"
    return 0
  done <<PATHS
$(printf '%s\n' "$PATH" | tr ':' '\n')
PATHS
  return 1
}

# inst_real_bundle — the bundle of the port built from this checkout's sources (next/ts, dist/ untouched: it is
# built into a directory of its own), once per run, in the runner's cache; prints its path. Built with the machine's
# real Node and the checkout's installed dependencies (tests/lib/next-ts.sh). Of the tests that need it at once, one
# builds and the others wait for it, for at most three minutes.
inst_real_bundle() {
  local dir="${JIG_TEST_CACHE:-$JIG_TEST_TMP.bundle}" out tmp ts real waited=0
  out="$dir/jig.mjs"
  mkdir -p "$dir" || fail "cannot make $dir"
  if [ ! -f "$out" ]; then
    if ( set -C; : > "$dir/jig.mjs.lock" ) 2>/dev/null; then
      real=$(inst_real_node_dir) || fail "node was not found: the port's bundle cannot be built (https://nodejs.org)"
      ts="$(_nts_root)/next/ts"
      tmp=$(mktemp -d "$dir/bundle.XXXXXX") || fail "cannot make a directory for the bundle"
      (
        # shellcheck disable=SC2030 # the real Node for this build only
        PATH="$real:$PATH"
        _nts_need_node
        _nts_deps "$ts"
        cd "$ts" || exit 1
        # shellcheck disable=SC2016 # JavaScript
        node --input-type=module -e 'import { bundle } from "./tools/bundle.ts"; await bundle(process.argv[1])' "$tmp"
      ) > "$tmp.log" 2>&1 || fail "the port's bundle was not built: $(cat "$tmp.log")"
      mv "$tmp/jig.mjs" "$out" || fail "cannot place the bundle"
    fi
    while [ ! -f "$out" ]; do
      [ "$waited" -lt 180 ] || fail "the port's bundle was not built within 180 s (a build of another test that died holds $dir/jig.mjs.lock)"
      sleep 1
      waited=$((waited + 1))
    done
  fi
  printf '%s\n' "$out"
}

# inst_use_the_port — the release fixtures built from here on carry the port's bundle, and the machine's real Node
# comes first on PATH, ahead of the stand-in: for a test whose install runs the installed jig for real
# (`self-update --place-skill`).
inst_use_the_port() {
  local real
  real=$(inst_real_node_dir) || skip "no node to run the port with"
  INST_PORT=1
  # shellcheck disable=SC2031 # the build's own PATH above is a subshell's
  PATH="$real:$PATH"
  export INST_PORT PATH
}

# inst_set_version <source-tree-dir> <X.Y.Z> — scripts/VERSION and the
# scripts/lib/version.sh that repeats it.
inst_set_version() {
  printf '%s\n' "$2" > "$1/scripts/VERSION"
  printf 'JIG_VERSION="%s"\nexport JIG_VERSION\n' "$2" > "$1/scripts/lib/version.sh"
}

# inst_build_remote <bare-dir> <tag>... — a bare repository at <bare-dir>,
# reachable only on the local filesystem so the suite never touches the
# network (AC-00). One commit per tag with scripts/lib/version.sh set to
# that tag's own version, an annotated tag per commit, all on branch main.
# The work tree used to build it is a sibling of $JIG_TEST_TMP (dot-suffixed,
# like assert.sh's _run_out), never inside it, so it cannot pollute a repo a
# test builds in its own directory.
inst_build_remote() {
  local bare="$1" work tag
  shift
  git init -q --bare "$bare"
  # A bare repo's HEAD defaults to refs/heads/master (or init.defaultBranch);
  # pushing "main" to it does not retarget HEAD, so a later `git clone` of
  # this bare repo alone would warn "remote HEAD refers to nonexistent ref"
  # and check out nothing at all.
  git -C "$bare" symbolic-ref HEAD refs/heads/main
  work="$JIG_TEST_TMP.src"
  inst_fixture_source_tree "$work"
  # INST_JIG_STUB, when set, is the scripts/jig of every release built; it
  # must answer `version` as the release does.
  if [ -n "${INST_JIG_STUB:-}" ]; then
    printf '%s\n' "$INST_JIG_STUB" > "$work/scripts/jig"
  fi
  (
    cd "$work" || exit 1
    git init -q .
    git symbolic-ref HEAD refs/heads/main
    git remote add origin "$bare"
    for tag in "$@"; do
      inst_set_version "$work" "${tag#v}"
      git add -A
      git commit -q -m "$tag"
      git tag -a -m "$tag" "$tag"
    done
    git push -q origin main --tags
  )
  rm -rf "$work"
}

# inst_build_remote_no_tags <bare-dir> — a reachable remote with a commit on
# main and no tags at all (AC-00d: no release tag must fail, never install
# main by default).
inst_build_remote_no_tags() {
  local bare="$1" work
  git init -q --bare "$bare"
  git -C "$bare" symbolic-ref HEAD refs/heads/main
  work="$JIG_TEST_TMP.src"
  inst_fixture_source_tree "$work"
  inst_set_version "$work" "0.0.0"
  (
    cd "$work" || exit 1
    git init -q .
    git symbolic-ref HEAD refs/heads/main
    git remote add origin "$bare"
    git add -A
    git commit -q -m "no releases yet"
    git push -q origin main
  )
  rm -rf "$work"
}

# inst_push_tag <bare-dir> <tag> — clone <bare-dir>, add one more commit and
# annotated tag on top of its existing history, and push it back: models a
# release landing on an already-installed remote (AC-00a).
inst_push_tag() {
  local bare="$1" tag="$2" work
  work="$JIG_TEST_TMP.src2"
  git clone -q "$bare" "$work"
  (
    cd "$work" || exit 1
    inst_set_version "$work" "${tag#v}"
    git add -A
    git commit -q -m "$tag"
    git tag -a -m "$tag" "$tag"
    git push -q origin main --tags
  )
  rm -rf "$work"
}

# inst_clone_root — the clone this test file is in, whose tags hold 0.51.2's code ($JIG_HOME is a copy of the working
# tree, tagged as its own version, with no history).
inst_clone_root() {
  cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd
}

# inst_build_remote_of_0_51_2 <bare-dir> <tag> — like inst_build_remote with one release, but that release is 0.51.2's
# own code (the v0.51.2 tag of this clone) under another number: the version a person rolled back to. Fails, so that the
# test skips, where this clone has no such tag.
inst_build_remote_of_0_51_2() {
  local bare="$1" tag="$2" work clone
  clone=$(inst_clone_root)
  git -C "$clone" rev-parse -q --verify 'v0.51.2^{commit}' >/dev/null 2>&1 || return 1
  git init -q --bare "$bare"
  git -C "$bare" symbolic-ref HEAD refs/heads/main
  work="$JIG_TEST_TMP.src"
  mkdir -p "$work"
  (
    cd "$work" || exit 1
    git init -q .
    git symbolic-ref HEAD refs/heads/main
    git remote add origin "$bare"
    git -C "$clone" archive v0.51.2 scripts skills templates install.sh .gitignore | tar -xf -
    inst_set_version "$work" "${tag#v}"
    git add -A
    git commit -q -m "$tag"
    git tag -a -m "$tag" "$tag"
    git push -q origin main --tags
  )
  rm -rf "$work"
}

# inst_push_tag_of_this_tree <bare-dir> <tag> — like inst_push_tag, but the commit swaps the tree for this checkout's
# release fixture (inst_fixture_source_tree): what a release of today's code looks like on top of an older one.
inst_push_tag_of_this_tree() {
  local bare="$1" tag="$2" work
  work="$JIG_TEST_TMP.src2"
  git clone -q "$bare" "$work"
  (
    cd "$work" || exit 1
    rm -rf scripts skills templates
    inst_fixture_source_tree "$work"
    inst_set_version "$work" "${tag#v}"
    git add -A
    git commit -q -m "$tag"
    git tag -a -m "$tag" "$tag"
    git push -q origin main --tags
  )
  rm -rf "$work"
}

# inst_push_mislabeled_tag <bare-dir> <tag> — like inst_push_tag, but the new
# commit does NOT bump scripts/lib/version.sh: its own `jig version` still
# reports the previous release, so <tag>'s name disagrees with what it
# installs (models a release tagged without bumping JIG_VERSION, on a
# remote that already has an earlier, correctly-labeled install behind it).
inst_push_mislabeled_tag() {
  local bare="$1" tag="$2" work
  work="$JIG_TEST_TMP.src3"
  git clone -q "$bare" "$work"
  (
    cd "$work" || exit 1
    git commit -q --allow-empty -m "$tag (mislabeled)"
    git tag -a -m "$tag" "$tag"
    git push -q origin main --tags
  )
  rm -rf "$work"
}

# inst_git_stub_dir <log-file> — a directory holding a `git` script that
# appends its arguments to <log-file> and exits 1 instead of doing anything
# real; prints the directory. Prepended to PATH, it proves a script never
# invoked git at all (AC-10): a truncated install.sh that wrongly reached
# `main` would try to clone the default GitHub repository, which is both
# unreachable in this sandboxed suite and slow to fail over the network --
# the stub makes that mistake instant, network-free and observable in the
# log instead.
inst_git_stub_dir() {
  local log="$1" dir="$JIG_TEST_TMP.gitstub"
  mkdir -p "$dir"
  cat > "$dir/git" <<STUB
#!/bin/sh
printf '%s\n' "\$*" >> "$log"
exit 1
STUB
  chmod +x "$dir/git"
  printf '%s\n' "$dir"
}

inst_share() { printf '%s/.local/share/jig\n' "$HOME"; }
inst_bin() { printf '%s/.local/bin\n' "$HOME"; }

# inst_version_dir <X.Y.Z|branch> — the directory install.sh keeps one
# version in, under the install root, spelled as install.sh spells it.
inst_version_dir() { printf '%s/versions/%s\n' "$(inst_share)" "$1"; }

# inst_release_names — the X.Y.Z names of the version directories, one per
# line. A function of its own: bash 3.2 cannot parse a `case` inside `$(...)`.
inst_release_names() {
  local d
  for d in "$(inst_share)"/versions/*; do
    [ -d "$d" ] || continue
    case "${d##*/}" in
      *[!0-9.]* | .* | *. | *..*) ;;
      *.*.*) printf '%s\n' "${d##*/}" ;;
    esac
  done
}

# inst_checkout — the current version's checkout: the directory the bin-dir
# link names (resolved against the bin dir, without making it physical: the
# Cygwin readlink of a relative link is spelled from another base but still
# resolves), or, where no link was made, the last version directory there is,
# release names compared as numbers (the glob sorts 0.10.0 before 0.9.0) and a
# branch directory, which sorts after them, taken as it was.
inst_checkout() {
  local link t d last="" newest
  link="$(inst_bin)/jig"
  if [ -L "$link" ]; then
    t=$(readlink "$link")
    case "$t" in /*) ;; *) t="$(inst_bin)/$t" ;; esac
    t=${t%/scripts/jig}
    (cd "$t" 2>/dev/null && pwd) || printf '%s\n' "$t"
    return 0
  fi
  for d in "$(inst_share)"/versions/*; do
    [ -d "$d" ] && last="$d"
  done
  case "${last##*/}" in
    '' | *[!0-9.]*) printf '%s\n' "$last"; return 0 ;;
  esac
  newest=$(inst_release_names | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
  if [ -n "$newest" ]; then
    printf '%s/versions/%s\n' "$(inst_share)" "$newest"
  else
    printf '%s\n' "$last"
  fi
}

# inst_global_jig — the executable install.sh actually put where a user's
# PATH would find it: the bin-dir symlink when `ln -s` made one, or the
# version's own scripts/jig otherwise (install.sh's no-symlink fallback,
# _install_symlinks_work). Tests that only care "the installed jig runs and
# reports the right version" use this instead of assuming the bin-dir symlink
# always exists, so they pass unmodified whether or not this machine can make
# a symlink -- on Windows Git Bash, production installs never get the
# symlink, so these tests must exercise that real path, not skip it.
inst_global_jig() {
  if [ -e "$(inst_bin)/jig" ]; then
    printf '%s/jig\n' "$(inst_bin)"
  else
    printf '%s/scripts/jig\n' "$(inst_checkout)"
  fi
}

# inst_path_dir — the directory install.sh put on PATH for this install: the
# bin dir when the symlink exists, the version's own scripts/ otherwise
# (PATH_DIR in install.sh), spelled as given rather than made physical, the
# way install.sh compares it with $PATH and the startup file.
inst_path_dir() {
  if [ -e "$(inst_bin)/jig" ]; then
    inst_bin
  else
    printf '%s/scripts\n' "$(inst_checkout)"
  fi
}

# inst_predict_path_dir [<version>] — inst_path_dir's answer, but usable
# *before* install.sh has ever run: a "skips when already on PATH / already
# mentioned" test has to pre-seed that state ahead of the install. Probes
# whether `ln -s` makes a real symlink here -- the same check install.sh's
# own _install_symlinks_work makes -- and predicts the bin dir when it does,
# the would-be scripts/ dir of <version> (default 0.1.0) otherwise, built as
# a string rather than by cd -P into a directory that may not exist yet.
inst_predict_path_dir() {
  local probe linked=0
  probe=$(mktemp -d "${TMPDIR:-/tmp}/jig-inst-predict.XXXXXX") || return 1
  mkdir "$probe/target" || { rm -rf "$probe"; return 1; }
  if ln -s "$probe/target" "$probe/link" 2>/dev/null && [ -L "$probe/link" ]; then
    linked=1
  fi
  rm -rf "$probe"
  if [ "$linked" -eq 1 ]; then
    inst_bin
  else
    printf '%s/scripts\n' "$(inst_version_dir "${1:-0.1.0}")"
  fi
}

# --- AC-00: fresh install through the documented one-liner -------------------

test_install_fresh_via_piped_bash() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0

  run bash -c 'cat "$JIG_HOME/install.sh" | bash -s -- --repository "'"$PWD"'/remote.git" --no-path'
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_contains "$OUT" "jig installed"

  assert_dir "$(inst_share)"
  assert_symlink "$(inst_bin)/jig"
  # Not a literal-text comparison: Cygwin's readlink answers a relative link
  # with a different (but still correct) spelling — seen in CI as
  # "../../../../../../../runneradmin/AppData/Local/Temp/jig-test.X/.local/share/jig/scripts/jig"
  # instead of "../share/jig/scripts/jig" — because it renders the link
  # relative to a different base than plain POSIX readlink. The invariant
  # this test protects is "defaults are siblings under $HOME/.local: the
  # link must be relative", so assert that (not absolute) and that it still
  # resolves, physically, to the installed jig.
  local link_text target target_dir resolved expected
  link_text=$(readlink "$(inst_bin)/jig")
  case "$link_text" in
    /*) fail "defaults are siblings under \$HOME/.local: the link must be relative: $link_text" ;;
  esac
  # A relative target resolves against the directory holding the link, not
  # cwd; make it physical the way the scripts do (jig_physical_path,
  # common.sh): cd -P into its directory, then append the basename.
  target="$(inst_bin)/$link_text"
  target_dir=$(cd -P "${target%/*}" 2>/dev/null && pwd -P) \
    || fail "symlink target directory does not exist: $target"
  resolved="$target_dir/${target##*/}"
  expected="$(cd -P "$(inst_version_dir 0.1.0)/scripts" && pwd -P)/jig"
  assert_eq "$expected" "$resolved" \
    "relative link must resolve to the installed jig: $link_text"

  run "$(inst_bin)/jig" version
  assert_eq 0 "$RC"
  assert_eq "jig 0.1.0" "$OUT"
}

test_install_direct_invocation_matches_piped_result() {
  inst_build_remote "$PWD/remote.git" v0.1.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"

  run "$(inst_global_jig)" version
  assert_eq "jig 0.1.0" "$OUT"
}

# Non-default --install-dir and --bin-dir need not share a parent, so the
# link between them cannot be relative (_install_link_new): it must be
# absolute, and that absolute target must still resolve to the checkout.
test_install_custom_dirs_use_absolute_symlink() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  local install_dir="$HOME/custom/share-jig" bin_dir="$HOME/custom/bin-jig"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" \
    --install-dir "$install_dir" --bin-dir "$bin_dir" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"

  assert_symlink "$bin_dir/jig"
  case "$(readlink "$bin_dir/jig")" in
    /*) ;;
    *) fail "a non-default install-dir/bin-dir pair must produce an absolute symlink target: $(readlink "$bin_dir/jig")" ;;
  esac
  run "$bin_dir/jig" version
  assert_eq "jig 0.1.0" "$OUT" "the absolute symlink must resolve to the installed checkout"
}

# --- Windows Git Bash: `ln -s` copies instead of linking ---------------------

test_install_copying_symlinks_falls_back_to_the_scripts_dir() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  local lndir
  lndir=$(stub_ln_copy_dir)
  export PATH
  PATH="$lndir:$(inst_system_path)"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should still succeed: $OUT"
  assert_no_file "$(inst_bin)/jig"

  local expected_dir
  expected_dir="$(inst_checkout)/scripts"
  assert_contains "$OUT" "add $expected_dir to PATH"

  run "$(inst_checkout)/scripts/jig" version
  assert_eq 0 "$RC"
  assert_eq "jig 0.1.0" "$OUT"

  # A repeat run is a no-op, not a retry that tries (and fails) to link.
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "repeat run should still succeed: $OUT"
  assert_no_file "$(inst_bin)/jig"
}

test_install_copying_symlinks_adds_scripts_dir_to_path_once() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/usr/bin/zsh
  local lndir
  lndir=$(stub_ln_copy_dir)
  export PATH
  PATH="$lndir:$(inst_system_path)"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "install should succeed: $OUT"

  local expected_dir
  expected_dir="$(inst_checkout)/scripts"
  assert_file_contains "$HOME/.zshrc" "$expected_dir"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "repeat run should succeed: $OUT"

  grep -c -- "$expected_dir" "$HOME/.zshrc" > "$JIG_TEST_TMP.count"
  assert_eq "1" "$(cat "$JIG_TEST_TMP.count")" "the PATH entry must not be duplicated"
}

# --- AC-00a: idempotent repeat runs ------------------------------------------

test_install_repeat_run_is_a_no_op_at_the_same_tag() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  local head_before head_after
  head_before=$(git -C "$(inst_checkout)" rev-parse HEAD)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "repeat run should succeed: $OUT"
  head_after=$(git -C "$(inst_checkout)" rev-parse HEAD)
  assert_eq "$head_before" "$head_after" "a repeat run at the same tag must not move HEAD"

  run "$(inst_global_jig)" version
  assert_eq "jig 0.1.0" "$OUT"
}

test_install_repeat_run_moves_to_a_newly_pushed_tag() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  inst_push_tag "$PWD/remote.git" v0.2.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "repeat run should move forward: $OUT"

  run "$(inst_global_jig)" version
  assert_eq "jig 0.2.0" "$OUT"
  git -C "$(inst_checkout)" describe --tags --exact-match HEAD > "$JIG_TEST_TMP.tag"
  assert_eq "v0.2.0" "$(cat "$JIG_TEST_TMP.tag")"
}

test_install_repeat_run_preserves_a_dirty_checkout() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  local share head_before
  share=$(inst_checkout)
  head_before=$(git -C "$share" rev-parse HEAD)
  printf 'local change\n' >> "$share/scripts/lib/version.sh"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a dirty checkout must refuse the update: $OUT"

  assert_contains "$(git -C "$share" status --porcelain)" "version.sh"
  assert_eq "$head_before" "$(git -C "$share" rev-parse HEAD)" "HEAD must not move on refusal"
}

test_install_repeat_run_refuses_a_different_remote() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_remote "$PWD/other-remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  git -C "$(inst_checkout)" remote set-url origin "$PWD/other-remote.git"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a checkout tracking a different remote must refuse: $OUT"
  # Not a literal-text comparison: git.exe on Windows stores (and echoes
  # back) a converted spelling of the path, e.g.
  # "C:/Users/RUNNER~1/.../other-remote.git" instead of "$PWD/other-remote.git",
  # even though both name the same directory. Compare physical directories,
  # the way the scripts do (conventions/shell.md), so the assertion still
  # means what it says: the refused run must not change origin.
  assert_eq \
    "$(cd -P "$PWD/other-remote.git" && pwd -P)" \
    "$(cd -P "$(git -C "$(inst_checkout)" remote get-url origin)" && pwd -P)" \
    "a refused install must not change origin"
}

test_install_repeat_run_refuses_conflicting_bin_dir_file_and_cleans_up() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  mkdir -p "$(inst_bin)"
  printf 'not jig\n' > "$(inst_bin)/jig"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a conflicting bin-dir file must refuse: $OUT"

  assert_eq "not jig" "$(cat "$(inst_bin)/jig")"
  assert_no_file "$(inst_share)" "a failed install must remove the checkout it just cloned"
}

test_install_repeat_run_preserves_another_valid_checkout_linked() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_fixture_source_tree "$HOME/other-jig"
  mkdir -p "$(inst_bin)"
  ln -s "$HOME/other-jig/scripts/jig" "$(inst_bin)/jig"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "another valid checkout must be preserved, not treated as a conflict: $OUT"
  assert_contains "$OUT" "already selects another Jig checkout"

  assert_eq "$HOME/other-jig/scripts/jig" "$(readlink "$(inst_bin)/jig")" \
    "the pre-existing link must be left exactly as it was"
  assert_dir "$(inst_version_dir 0.1.0)"
  run "$(inst_version_dir 0.1.0)/scripts/jig" version
  assert_eq "jig 0.1.0" "$OUT"
}

# A repeat run must never make current a tag whose own `jig version`
# disagrees with the tag's name: the new version is verified under a
# temporary name before anything switches to it, and a failure there leaves
# the version that was current exactly as it was, not a wedged install.
test_install_repeat_run_tag_mismatch_never_switches_and_stays_failing() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  local head_v1
  head_v1=$(git -C "$(inst_checkout)" rev-parse HEAD)

  inst_push_mislabeled_tag "$PWD/remote.git" v0.2.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a tag/version mismatch on a repeat run must fail: $OUT"
  assert_not_contains "$OUT" "jig installed"
  assert_eq "$head_v1" "$(git -C "$(inst_checkout)" rev-parse HEAD)" \
    "a failed repeat-run update must leave the current version as it was"
  assert_no_file "$(inst_version_dir 0.2.0)" "a version that failed to verify must not sit under its name"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.1.0" "$OUT"

  # A third run must retry the same update and fail the same way, never
  # read the rolled-back state as if the bad tag were now accepted.
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a third run must still fail rather than report success: $OUT"
  assert_not_contains "$OUT" "jig installed"
  assert_eq "$head_v1" "$(git -C "$(inst_checkout)" rev-parse HEAD)"
}

# --- AC-00b: PATH setup -------------------------------------------------------

test_install_path_appends_zshrc_for_zsh() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/usr/bin/zsh
  export PATH
  PATH=$(inst_system_path)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "install should succeed: $OUT"

  assert_file_contains "$HOME/.zshrc" "$(inst_path_dir)"
  assert_no_file "$HOME/.bashrc"
  assert_no_file "$HOME/.profile"
  assert_contains "$OUT" "new terminal"
}

test_install_path_appends_bashrc_for_bash() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/bin/bash
  export PATH
  PATH=$(inst_system_path)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "install should succeed: $OUT"

  assert_file_contains "$HOME/.bashrc" "$(inst_path_dir)"
  assert_no_file "$HOME/.zshrc"
  assert_no_file "$HOME/.profile"
}

test_install_path_falls_back_to_profile_for_other_shells() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/bin/tcsh
  export PATH
  PATH=$(inst_system_path)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "install should succeed: $OUT"

  assert_file_contains "$HOME/.profile" "$(inst_path_dir)"
  assert_no_file "$HOME/.zshrc"
  assert_no_file "$HOME/.bashrc"
}

test_install_path_skips_when_bin_dir_already_on_path() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/usr/bin/zsh
  export PATH
  # Whichever directory this install will actually put on PATH (the bin dir
  # when `ln -s` works here, the physical scripts dir otherwise) -- not
  # unconditionally $(inst_bin): without symlinks install.sh puts the scripts
  # dir on PATH regardless of whether the bin dir is already there, and a
  # fixture that only pre-seeded the bin dir was silently missing that case
  # (CI: a startup file got written that this test expected to stay absent).
  PATH="$(inst_predict_path_dir):$(inst_system_path)"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "install should succeed: $OUT"

  assert_no_file "$HOME/.zshrc"
  assert_no_file "$HOME/.bashrc"
  assert_no_file "$HOME/.profile"
}

test_install_path_skips_when_startup_file_already_mentions_bin_dir() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/usr/bin/zsh
  export PATH
  PATH=$(inst_system_path)
  # Pre-seed the startup file with whatever directory this install will
  # actually put on PATH (see test_install_path_skips_when_bin_dir_already_on_path
  # for why this must not be unconditionally $(inst_bin)).
  # shellcheck disable=SC2016 # $PATH is meant to stay literal in the file
  printf '# manually configured\nexport PATH="%s:$PATH"\n' "$(inst_predict_path_dir)" > "$HOME/.zshrc"
  local before
  before=$(cat "$HOME/.zshrc")

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_eq "$before" "$(cat "$HOME/.zshrc")" "an existing mention must not be duplicated or altered"
}

test_install_no_path_flag_writes_no_startup_file() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/usr/bin/zsh
  export PATH
  PATH=$(inst_system_path)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"

  assert_no_file "$HOME/.zshrc"
  assert_no_file "$HOME/.bashrc"
  assert_no_file "$HOME/.profile"
}

test_install_path_rerun_does_not_duplicate_the_entry() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/usr/bin/zsh
  export PATH
  PATH=$(inst_system_path)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git"
  assert_eq 0 "$RC" "repeat run should succeed: $OUT"

  grep -c -- "$(inst_path_dir)" "$HOME/.zshrc" > "$JIG_TEST_TMP.count"
  assert_eq "1" "$(cat "$JIG_TEST_TMP.count")"
}

# --- AC-00c: failure never touches the caller's project, and never claims success

test_install_from_inside_a_separate_project_leaves_it_untouched() {
  local root="$PWD" bare="$PWD/remote.git" before after
  inst_build_remote "$bare" v0.1.0
  mkdir -p project
  (cd project && fixture_repo)
  before=$(cd project && git status --porcelain)

  cd project
  run bash "$JIG_HOME/install.sh" --repository "$bare" --no-path
  cd "$root"

  assert_eq 0 "$RC" "install should still succeed: $OUT"
  assert_no_file "project/.ai"
  after=$(cd project && git status --porcelain)
  assert_eq "$before" "$after" "the launch directory's project must be untouched"
}

# --- a release of the TypeScript port carries its bundle ---------------------
#
# A release tag of a tree of the port (next/ts/src/cli/main.ts) holds
# scripts/jig.mjs on its release commit (.github/scripts/release-tag.sh);
# the installer refuses one without it, and with it the installed jig runs
# the bundle (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own).

# inst_build_port_remote <bare-dir> <tag> [bundle] — as inst_build_remote with
# one tag, its tree a tree of the port; with `bundle`, scripts/jig.mjs is a
# stand-in bundle that prints the version and marks $HOME/bundle-ran.
inst_build_port_remote() {
  local bare="$1" tag="$2" work="$JIG_TEST_TMP.src"
  git init -q --bare "$bare"
  git -C "$bare" symbolic-ref HEAD refs/heads/main
  inst_fixture_source_tree "$work"
  mkdir -p "$work/next/ts/src/cli"
  printf '// the port\n' > "$work/next/ts/src/cli/main.ts"
  if [ "${3:-}" = bundle ]; then
    {
      printf 'import fs from "node:fs";\n'
      printf 'fs.writeFileSync(process.env.HOME + "/bundle-ran", "");\n'
      printf 'console.log("jig %s");\n' "${tag#v}"
    } > "$work/scripts/jig.mjs"
  fi
  (
    cd "$work" || exit 1
    git init -q .
    git symbolic-ref HEAD refs/heads/main
    git remote add origin "$bare"
    inst_set_version "$work" "${tag#v}"
    git add -A
    git commit -q -m "$tag"
    git tag -a -m "$tag" "$tag"
    git push -q origin main --tags
  )
  rm -rf "$work"
}

# inst_real_node_first — PATH with this machine's own node ahead of the fake
# one every test gets; fails when there is none.
inst_real_node_first() {
  local dir real=""
  local IFS=:
  for dir in $PATH; do
    [ "$dir" != "$INST_FAKE_NODE_DIR" ] || continue
    if [ -x "$dir/node" ] || [ -x "$dir/node.exe" ]; then
      real=$dir
      break
    fi
  done
  [ -n "$real" ] || return 1
  PATH="$real:$PATH"
  export PATH
}

test_install_refuses_a_release_of_the_port_without_its_bundle() {
  inst_build_port_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a release of the port without its bundle must be refused: $OUT"
  assert_contains "$OUT" "v0.1.0 carries the TypeScript port but not its bundle (scripts/jig.mjs); nothing was changed"
  assert_not_contains "$OUT" "jig installed"
  assert_no_file "$(inst_version_dir 0.1.0)"
  assert_no_file "$(inst_bin)/jig"
}

test_install_a_release_of_the_port_runs_its_bundle() {
  inst_real_node_first || skip "no node on PATH besides the stand-in"
  inst_build_port_remote "$PWD/remote.git" v0.1.0 bundle
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_file "$HOME/bundle-ran"
  rm -f "$HOME/bundle-ran"
  run "$(inst_global_jig)" version
  assert_eq 0 "$RC" "$OUT"
  assert_eq "jig 0.1.0" "$OUT"
  assert_file "$HOME/bundle-ran"
  # The compile cache beside the versions (scripts/jig) does not stand in the
  # way of the next run of the installer.
  mkdir -p "$(inst_share)/cache/v0"
  : > "$(inst_share)/cache/v0/entry"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "a second install should succeed: $OUT"
}

test_install_unreachable_repository_fails_without_side_effects() {
  run bash "$JIG_HOME/install.sh" --repository "$HOME/does-not-exist.git" --no-path
  [ "$RC" != 0 ] || fail "an unreachable repository must fail: $OUT"
  assert_not_contains "$OUT" "jig installed"
  assert_no_file "$(inst_share)"
  assert_no_file "$(inst_bin)/jig"
}

test_install_nonexistent_ref_fails_without_side_effects() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref no-such-branch-or-tag --no-path
  [ "$RC" != 0 ] || fail "a ref that does not exist must fail: $OUT"
  assert_not_contains "$OUT" "jig installed"
  assert_no_file "$(inst_share)"
  assert_no_file "$(inst_bin)/jig"
}

# A tag whose commit disagrees with its own name must be caught, not
# silently installed (mirrors self-update's AC-01 tag/version-mismatch case).
test_install_tag_version_mismatch_fails_without_side_effects() {
  local bare="$PWD/remote.git" work="$JIG_TEST_TMP.src"
  git init -q --bare "$bare"
  inst_fixture_source_tree "$work"
  (
    cd "$work" || exit 1
    git init -q .
    git symbolic-ref HEAD refs/heads/main
    git remote add origin "$bare"
    inst_set_version "$work" "0.1.0"
    git add -A
    git commit -q -m v0.1.0
    git tag -a -m v0.1.0 v0.1.0
    # v0.5.0 is the newest tag but its content was never bumped: install.sh
    # must refuse it rather than install a mislabelled release.
    git commit -q --allow-empty -m "v0.5.0 (mislabeled)"
    git tag -a -m v0.5.0 v0.5.0
    git push -q origin main --tags
  )
  rm -rf "$work"

  run bash "$JIG_HOME/install.sh" --repository "$bare" --no-path
  [ "$RC" != 0 ] || fail "a tag/version mismatch must fail: $OUT"
  assert_contains "$OUT" "expected 'jig 0.5.0'"
  assert_not_contains "$OUT" "jig installed"
  assert_no_file "$(inst_share)"
  assert_no_file "$(inst_bin)/jig"
}

# --- AC-00d: release ordering and channel selection --------------------------

test_install_picks_the_numerically_highest_release_tag() {
  inst_build_remote "$PWD/remote.git" v0.1.0 v0.9.0 v0.10.0 v1.0.0-rc1
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.10.0" "$OUT"
}

test_install_with_no_release_tag_fails_naming_ref_main() {
  inst_build_remote_no_tags "$PWD/remote.git"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "no release tag must fail rather than silently install main: $OUT"
  assert_contains "$OUT" "--ref main"
  assert_no_file "$(inst_share)"
}

test_install_ref_main_installs_the_branch() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref main --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"

  git -C "$(inst_checkout)" symbolic-ref --short HEAD > "$JIG_TEST_TMP.branch"
  assert_eq "main" "$(cat "$JIG_TEST_TMP.branch")"
  run "$(inst_global_jig)" version
  case "$OUT" in
    'jig '?*) ;;
    *) fail "branch install must still print jig <version>: $OUT" ;;
  esac
}

# adr-20261106-copy-mode-projects-take-released-code-only: a branch install is
# the development channel, and the installer says what that costs. Off a
# terminal the warning is on stderr, so stdout's last line stays what
# install.ps1 reads.
test_install_ref_main_past_the_tag_warns_about_the_development_channel() {
  inst_build_remote_no_tags "$PWD/remote.git"
  local out_file="$PWD/install-stdout.txt"
  run bash -c 'bash "$JIG_HOME/install.sh" --repository "$1" --ref main --no-path 2>"$2.err" >"$2"; echo $? > "$2.rc"' _ "$PWD/remote.git" "$out_file"
  assert_eq 0 "$(cat "$out_file.rc")" "install should succeed: $(cat "$out_file" "$out_file.err")"
  assert_contains "$(cat "$out_file.err")" "development channel"
  assert_contains "$(cat "$out_file.err")" "without --unreleased"
  assert_not_contains "$(cat "$out_file")" "development channel"
}

# A branch whose tip is the release commit holds the release's bytes.
test_install_ref_main_at_a_release_commit_does_not_warn() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref main --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_not_contains "$OUT" "development channel"
}

test_install_of_a_release_tag_does_not_warn_about_the_development_channel() {
  inst_build_remote "$PWD/remote.git" v0.1.0 v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_not_contains "$OUT" "development channel"
}

test_install_ref_explicit_tag_installs_that_tag() {
  inst_build_remote "$PWD/remote.git" v0.1.0 v0.9.0 v1.0.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.9.0 --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"

  git -C "$(inst_checkout)" describe --tags --exact-match HEAD > "$JIG_TEST_TMP.tag"
  assert_eq "v0.9.0" "$(cat "$JIG_TEST_TMP.tag")"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.9.0" "$OUT"
}

# --ref names what to make current, and with one directory per version a
# repeat run asking for another channel installs it beside the one it has and
# switches to it; the version it leaves stays as it was.
test_install_ref_repeat_run_switches_from_tag_to_branch_beside_it() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  local head_before
  head_before=$(git -C "$(inst_version_dir 0.1.0)" rev-parse HEAD)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref main --no-path
  assert_eq 0 "$RC" "a repeat run naming a branch must install it: $OUT"
  assert_eq "main" "$(git -C "$(inst_version_dir main)" symbolic-ref --short HEAD)"
  assert_eq "$head_before" "$(git -C "$(inst_version_dir 0.1.0)" rev-parse HEAD)" \
    "the version left behind must not move"
  if [ -L "$(inst_bin)/jig" ]; then
    assert_eq "$(cd -P "$(inst_version_dir main)" && pwd -P)" "$(cd -P "$(inst_checkout)" && pwd -P)" \
      "the link must select the branch"
  fi
}

# The reverse: from the branch channel back to a release.
test_install_ref_repeat_run_switches_from_branch_to_tag_beside_it() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref main --no-path
  assert_eq 0 "$RC"
  local head_before
  head_before=$(git -C "$(inst_version_dir main)" rev-parse HEAD)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.1.0 --no-path
  assert_eq 0 "$RC" "a repeat run naming a tag must install it: $OUT"
  assert_dir "$(inst_version_dir 0.1.0)"
  assert_eq "$head_before" "$(git -C "$(inst_version_dir main)" rev-parse HEAD)" \
    "the branch left behind must not move"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.1.0" "$OUT"
}

# An explicit tag pin is never advanced, even to a newer release, as long as
# --ref keeps naming it; dropping --ref resumes the normal forward movement.
test_install_ref_explicit_tag_pin_is_not_advanced_until_ref_dropped() {
  inst_build_remote "$PWD/remote.git" v0.1.0 v0.9.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.9.0 --no-path
  assert_eq 0 "$RC"

  inst_push_tag "$PWD/remote.git" v0.10.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.9.0 --no-path
  assert_eq 0 "$RC" "a repeat run pinned to its own current tag must succeed: $OUT"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.9.0" "$OUT" "an explicit tag pin must not advance even when a newer release exists"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "dropping --ref must resume normal forward movement: $OUT"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.10.0" "$OUT"
}

# --- AC-10: a truncated download executes nothing ----------------------------

# Only true prefixes: a fraction of 1 is the whole file, which is not a
# truncation but a real install. It used to fail early only because no release
# tag existed; once v0.2.0 was published it installed into $HOME/.local over
# the network and the test failed on every machine. git is a recording stub,
# so no prefix can reach the network and "never invoked" is proven, not
# inferred from absent files. The bytes nearest the end are covered by the
# next test.
test_install_truncated_download_executes_nothing() {
  local len frac n stub_log stub_dir
  len=$(wc -c < "$JIG_HOME/install.sh")
  stub_log="$JIG_TEST_TMP.gitstub.log"
  : > "$stub_log"
  stub_dir=$(inst_git_stub_dir "$stub_log")
  for frac in 100 20 4 2; do
    n=$((len / frac))
    [ "$n" -gt 0 ] || n=1
    rm -rf "$HOME/.local" "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"
    : > "$stub_log"
    set +e
    head -c "$n" "$JIG_HOME/install.sh" \
      | env HOME="$HOME" PATH="$stub_dir:$(inst_system_path)" bash >/dev/null 2>&1
    set -e
    assert_no_file "$HOME/.local" "a $n-byte prefix must not create $HOME/.local"
    assert_no_file "$HOME/.zshrc" "a $n-byte prefix must not touch shell startup files"
    assert_no_file "$HOME/.bashrc"
    assert_no_file "$HOME/.profile"
    assert_eq "" "$(cat "$stub_log")" "a $n-byte prefix must never invoke git"
  done
}

# The final `if` guarding main "$@" is the part of the file most exposed to
# an off-by-a-few-bytes truncation: check every prefix length near the very
# end (the whole final `if` block plus a margin before it), not only the
# coarse fractions above, and prove -- not just infer from absent files --
# that git was never invoked, via a PATH-stub that records invocations.
#
# Starts at len-2, not len-1: the file's very last byte is the newline after
# the closing `fi`, and every POSIX shell treats a trailing newline as
# insignificant -- `if ... fi` (no newline) parses and runs identically to
# `if ... fi\n`. Dropping only that byte reproduces the complete script
# byte-for-semantic-byte, so it is not a truncation this installer (or any
# shell script ending in a keyword rather than raw text) could ever detect;
# len-2 is where a real prefix -- missing part of `fi` itself -- begins.
test_install_truncated_download_near_end_never_invokes_git() {
  local len n stub_log stub_dir
  len=$(wc -c < "$JIG_HOME/install.sh")
  stub_log="$JIG_TEST_TMP.gitstub.log"
  : > "$stub_log"
  stub_dir=$(inst_git_stub_dir "$stub_log")

  n=$((len - 2))
  while [ "$n" -ge $((len - 40)) ] && [ "$n" -gt 0 ]; do
    rm -rf "$HOME/.local" "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"
    : > "$stub_log"
    set +e
    head -c "$n" "$JIG_HOME/install.sh" \
      | env HOME="$HOME" PATH="$stub_dir:$(inst_system_path)" bash >/dev/null 2>&1
    set -e
    assert_no_file "$HOME/.local" "a $n-byte prefix must not create $HOME/.local"
    assert_no_file "$HOME/.zshrc" "a $n-byte prefix must not touch shell startup files"
    assert_no_file "$HOME/.bashrc"
    assert_no_file "$HOME/.profile"
    assert_eq "" "$(cat "$stub_log")" "a $n-byte prefix must never invoke git"
    n=$((n - 1))
  done
}

# --- atomic install-dir creation avoids a TOCTOU delete ----------------------
#
# _install_fresh_checkout creates $INSTALL_DIR with a plain `mkdir` (not
# `mkdir -p`) and only marks it as created after that call succeeds, so
# cleanup can never remove something that appeared there after the caller's
# own [ -e ] check.

# The observable guarantee, exercised through the whole installer: something
# already at --install-dir that is not a git checkout is refused untouched.
test_install_refuses_existing_non_git_install_dir_and_leaves_file_intact() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  mkdir -p "$(inst_share)"
  printf 'pre-existing\n' > "$(inst_share)/marker"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a pre-existing non-git install-dir must refuse: $OUT"

  assert_eq "pre-existing" "$(cat "$(inst_share)/marker")" \
    "a pre-existing install-dir's contents must be left untouched"
  assert_no_file "$(inst_bin)/jig"
}

# The unit-level guarantee: _install_fresh_checkout itself, called directly
# with $INSTALL_DIR already occupied, dies at the mkdir and never reaches the
# line that sets CREATED_INSTALL_DIR=1 -- proven by a trap that reports the
# flag's value at exit, since _install_die's `exit` would otherwise skip any
# later statement in this same inline script.
test_install_fresh_checkout_dies_when_install_dir_exists() {
  local dir="$JIG_TEST_TMP.raced-install-dir"
  mkdir -p "$dir"
  printf 'pre-existing\n' > "$dir/marker"
  RACED_DIR="$dir"
  export RACED_DIR

  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'INSTALL_DIR="$RACED_DIR"; REPOSITORY="unused"; INSTALL_REF="unused"
    CREATED_INSTALL_DIR=0; CREATED_INSTALL_PARENT=0; INSTALL_PARENT=""
    trap "echo CREATED_INSTALL_DIR=\$CREATED_INSTALL_DIR" EXIT
    _install_fresh_checkout'

  [ "$RC" != 0 ] || fail "_install_fresh_checkout must die when \$INSTALL_DIR already exists: $OUT"
  assert_contains "$OUT" "CREATED_INSTALL_DIR=0" \
    "a failed mkdir of an already-existing install-dir must never set CREATED_INSTALL_DIR"
  assert_eq "pre-existing" "$(cat "$dir/marker")" \
    "a pre-existing install-dir must be left untouched"
}

# --- AC-12: release ordering (mirrors tests/dispatcher.t.sh) -----------------
#
# install.sh runs before any checkout exists and cannot source common.sh, so
# it carries its own copy of the release-ordering helpers (see install.sh's
# own comment). These are the exact cases from tests/dispatcher.t.sh, run
# against install.sh's copy instead, pinning both to the same behavior.
# JIG_INSTALL_NO_MAIN=1 makes install.sh define its functions without running
# the installer (install.sh's own trailing guard line).

inst_lib_run() {
  run bash -c 'JIG_INSTALL_NO_MAIN=1; . "$JIG_HOME/install.sh"; '"$1"
}

test_install_release_version_accepts_only_three_numeric_fields() {
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'for t in v0.1.0 v10.20.30 v01.2.3 0.1.0 v1.0.0-rc1 v1.0 v1.0.0.0 v1..0 va.b.c ""; do
      if v=$(jig_release_version "$t"); then printf "%s=%s " "$t" "$v"; else printf "%s=no " "$t"; fi
    done'
  assert_eq 0 "$RC"
  assert_eq "v0.1.0=0.1.0 v10.20.30=10.20.30 v01.2.3=01.2.3 0.1.0=no v1.0.0-rc1=no v1.0=no v1.0.0.0=no v1..0=no va.b.c=no =no " "$OUT"
}

test_install_version_newer_compares_fields_as_numbers() {
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'check() { if jig_version_newer "$1" "$2"; then printf "%s>%s " "$1" "$2"; else printf "%s!>%s " "$1" "$2"; fi; }
    check 0.10.0 0.9.0; check 1.0.0 0.99.99; check 0.1.1 0.1.0; check 0.1.0 0.1.0
    check 0.9.0 0.10.0; check 08.0.0 7.0.0; check 1.0.0-rc1 0.1.0; check 0.1.0 junk'
  assert_eq 0 "$RC"
  assert_eq "0.10.0>0.9.0 1.0.0>0.99.99 0.1.1>0.1.0 0.1.0!>0.1.0 0.9.0!>0.10.0 08.0.0>7.0.0 1.0.0-rc1!>0.1.0 0.1.0!>junk " "$OUT"
}

test_install_newest_release_reads_tags_and_ls_remote_lines() {
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'printf "%s\n" \
      "4e41650e	refs/tags/v0.9.0" "0b9ed917	refs/tags/v0.9.0^{}" \
      "v0.10.0" "v1.0.0-rc1" "not-a-release" "refs/tags/v0.2.0" | jig_newest_release'
  assert_eq 0 "$RC"
  assert_eq "v0.10.0" "$OUT"
}

test_install_newest_release_fails_without_a_release_tag() {
  # Unlike common.sh, install.sh itself carries `set -eu -o pipefail` (it is
  # an executable, not a library), which is now active in the sourcing
  # shell too. rc=$? must be captured through a guard, or the failing
  # pipeline would abort this inline script before it ever runs.
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'rc=0; printf "%s\n" v1.0.0-rc1 latest | jig_newest_release || rc=$?; printf "rc=%s" "$rc"'
  assert_eq "rc=1" "$OUT"
}

# --- _install_same_repository ------------------------------------------------
#
# Unit-level, same sourcing pattern as the release-ordering tests above:
# equal strings are true outright, either side matching a URL shape makes
# it false without ever touching the filesystem, and two local paths are
# compared as the physical directories they resolve to (install.sh's own
# comment: Git for Windows stores a converted spelling of a local path).

test_install_same_repository_resolves_local_paths_physically() {
  skip_unless_symlinks
  local dir_a dir_b parent linked
  dir_a="$JIG_TEST_TMP.same-repo-a"
  dir_b="$JIG_TEST_TMP.same-repo-b"
  mkdir -p "$dir_a" "$dir_a/sub" "$dir_b"
  # A symlinked parent: the same directory reached through a differently
  # spelled path, the general case behind "Git for Windows stores a
  # converted spelling", reproducible on macOS/Linux with a plain symlink.
  parent=$(dirname "$dir_a")
  ln -s "$parent" "$JIG_TEST_TMP.same-repo-a-parent-link"
  linked="$JIG_TEST_TMP.same-repo-a-parent-link/$(basename "$dir_a")"

  SAME_A="$dir_a" SAME_A_DOTDOT="$dir_a/sub/.." SAME_A_VIA_LINK="$linked" \
    SAME_B="$dir_b" SAME_MISSING="$dir_a/does-not-exist"
  export SAME_A SAME_A_DOTDOT SAME_A_VIA_LINK SAME_B SAME_MISSING

  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'check() { if _install_same_repository "$1" "$2"; then printf "%s==%s " "$1" "$2"; else printf "%s!=%s " "$1" "$2"; fi; }
    check "$SAME_A" "$SAME_A"
    check "$SAME_A" "$SAME_A_DOTDOT"
    check "$SAME_A" "$SAME_A_VIA_LINK"
    check "$SAME_A" "$SAME_B"
    check "$SAME_A" "$SAME_MISSING"'
  assert_eq 0 "$RC"
  assert_eq \
    "$SAME_A==$SAME_A $SAME_A==$SAME_A_DOTDOT $SAME_A==$SAME_A_VIA_LINK $SAME_A!=$SAME_B $SAME_A!=$SAME_MISSING " \
    "$OUT"
}

test_install_same_repository_treats_urls_literally_never_resolving_them() {
  local dir_b url1 url2
  dir_b="$JIG_TEST_TMP.same-repo-url-b"
  mkdir -p "$dir_b"
  url1="https://example.com/$(basename "$dir_b").git"
  url2="https://example.com/other.git"

  SAME_URL1="$url1" SAME_URL2="$url2" SAME_B="$dir_b"
  export SAME_URL1 SAME_URL2 SAME_B

  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'check() { if _install_same_repository "$1" "$2"; then printf "%s==%s " "$1" "$2"; else printf "%s!=%s " "$1" "$2"; fi; }
    check "$SAME_URL1" "$SAME_URL1"
    check "$SAME_URL1" "$SAME_URL2"
    check "$SAME_URL1" "$SAME_B"'
  assert_eq 0 "$RC"
  # A URL matching the local path's basename still compares false: a URL is
  # compared as written, never resolved against the filesystem.
  assert_eq \
    "$SAME_URL1==$SAME_URL1 $SAME_URL1!=$SAME_URL2 $SAME_URL1!=$SAME_B " \
    "$OUT"
}

# --- the output blocks (adr-20261005-the-installer-speaks-one-form-in-two-shells)
#
# Not a terminal: the bytes install.sh printed before it spoke in blocks,
# compared whole, stdout and stderr apart. A terminal (JIG_TERMINAL=1): what
# needs the person first as a warn block, the closing ok line last, an error
# as a fail block. And install.sh's copy of the block is held byte for byte
# to the shared output layer's form, since it cannot use it.

# inst_installed_line — the closing line this machine's install prints: the
# link form where `ln -s` makes a link, the scripts/ form where it copies.
inst_installed_line() {
  if [ -L "$(inst_bin)/jig" ]; then
    printf 'jig installed: %s/jig -> %s (%s)\n' "$(inst_bin)" "$(inst_version_dir 0.1.0)" "$1"
  else
    printf 'jig installed: %s/scripts/jig (%s)\n' "$(inst_version_dir 0.1.0)" "$1"
  fi
}

test_install_plain_output_is_byte_for_byte_the_report_before_the_blocks() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/bin/bash
  export PATH
  PATH=$(inst_system_path)

  bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" > out.txt 2> err.txt \
    || fail "install should succeed: $(cat out.txt err.txt)"

  local dir
  dir=$(inst_path_dir)
  {
    printf '\n'
    printf 'Added %s to PATH in %s/.bashrc.\n' "$dir" "$HOME"
    printf 'Open a new terminal, or run this in the current one:\n'
    # shellcheck disable=SC2016 # the literal $PATH install.sh prints
    printf '  export PATH="%s:$PATH"\n' "$dir"
    inst_installed_line v0.1.0
  } > expected.txt
  cmp -s expected.txt out.txt \
    || fail "a piped install must print the bytes it printed before: $(cat out.txt)"
  assert_eq "" "$(cat err.txt)" "a successful install writes nothing to stderr"
}

test_install_plain_output_keeps_the_note_about_another_checkout() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_fixture_source_tree "$HOME/other-jig"
  mkdir -p "$(inst_bin)"
  ln -s "$HOME/other-jig/scripts/jig" "$(inst_bin)/jig"

  bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path > out.txt 2> err.txt \
    || fail "install should succeed: $(cat out.txt err.txt)"

  local other
  other=$(cd -P "$HOME/other-jig" && pwd -P)
  {
    printf 'note: %s/jig already selects another Jig checkout (%s); left unchanged.\n' "$(inst_bin)" "$other"
    printf 'jig installed: %s (v0.1.0)\n' "$(inst_version_dir 0.1.0)"
  } > expected.txt
  cmp -s expected.txt out.txt \
    || fail "a piped install must print the bytes it printed before: $(cat out.txt)"
}

test_install_plain_error_is_byte_for_byte_the_error_before_the_blocks() {
  bash "$JIG_HOME/install.sh" --bogus > out.txt 2> err.txt && fail "an unknown argument must fail"
  printf 'install.sh: error: unknown argument: --bogus (see --help)\n' > expected.txt
  cmp -s expected.txt err.txt || fail "a piped error must be the error printed before: $(cat err.txt)"
  assert_eq "" "$(cat out.txt)"
}

test_install_terminal_puts_what_needs_the_person_before_the_closing_line() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  export SHELL=/bin/bash
  export PATH
  PATH=$(inst_system_path)

  JIG_TERMINAL=1 NO_COLOR=1 bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" \
    > out.txt 2> err.txt || fail "install should succeed: $(cat out.txt err.txt)"

  local dir
  dir=$(inst_path_dir)
  {
    printf 'warn  Added %s to PATH in %s/.bashrc.\n' "$dir" "$HOME"
    printf '      Open a new terminal, or run this in the current one:\n'
    # shellcheck disable=SC2016 # the literal $PATH install.sh prints
    printf '        export PATH="%s:$PATH"\n' "$dir"
    printf 'ok    %s\n' "$(inst_installed_line v0.1.0)"
  } > expected.txt
  cmp -s expected.txt out.txt || fail "unexpected terminal form: $(cat out.txt)"
}

test_install_terminal_says_another_checkout_as_a_warn_block() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_fixture_source_tree "$HOME/other-jig"
  mkdir -p "$(inst_bin)"
  ln -s "$HOME/other-jig/scripts/jig" "$(inst_bin)/jig"

  JIG_TERMINAL=1 NO_COLOR=1 bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path \
    > out.txt 2> err.txt || fail "install should succeed: $(cat out.txt err.txt)"

  local other
  other=$(cd -P "$HOME/other-jig" && pwd -P)
  {
    printf 'warn  %s/jig already selects another Jig checkout (%s); left unchanged.\n' "$(inst_bin)" "$other"
    printf 'ok    jig installed: %s (v0.1.0)\n' "$(inst_version_dir 0.1.0)"
  } > expected.txt
  cmp -s expected.txt out.txt || fail "unexpected terminal form: $(cat out.txt)"
}

test_install_terminal_colours_the_level_word_unless_no_color() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  local esc
  esc=$(printf '\033')

  ( unset NO_COLOR; JIG_TERMINAL=1 TERM=xterm bash "$JIG_HOME/install.sh" \
      --repository "$PWD/remote.git" --no-path ) > out.txt 2> err.txt \
    || fail "install should succeed: $(cat out.txt err.txt)"
  # The closing line: without symbolic links (Git Bash), --no-path puts a
  # warn block before it.
  assert_eq "${esc}[32mok${esc}[0m    $(inst_installed_line v0.1.0)" "$(tail -n 1 out.txt)"

  rm -rf "$(inst_share)" "$(inst_bin)"
  JIG_TERMINAL=1 TERM=dumb bash "$JIG_HOME/install.sh" \
    --repository "$PWD/remote.git" --no-path > out.txt 2> err.txt \
    || fail "install should succeed: $(cat out.txt err.txt)"
  assert_eq "ok    $(inst_installed_line v0.1.0)" "$(tail -n 1 out.txt)" "TERM=dumb takes the colour away"
  case "$(cat out.txt)" in *"$esc"*) fail "TERM=dumb must leave no escape code: $(cat out.txt)" ;; esac
}

test_install_terminal_error_is_a_fail_block_on_stderr() {
  JIG_TERMINAL=1 NO_COLOR=1 bash "$JIG_HOME/install.sh" --bogus > out.txt 2> err.txt \
    && fail "an unknown argument must fail"
  printf 'fail  unknown argument: --bogus (see --help)\n' > expected.txt
  cmp -s expected.txt err.txt || fail "unexpected terminal error: $(cat err.txt)"
  assert_eq "" "$(cat out.txt)"
}

test_install_jig_terminal_0_keeps_the_plain_form() {
  JIG_TERMINAL=0 bash "$JIG_HOME/install.sh" --bogus > out.txt 2> err.txt \
    && fail "an unknown argument must fail"
  assert_eq "install.sh: error: unknown argument: --bogus (see --help)" "$(cat err.txt)"
}

# The copy's blocks, every level, with and without colour, and a block's further lines under the text. The
# expected text is what the shared output layer prints for the same level (out_status, next/ts/src/core/output.ts;
# its own tests hold that form), written out: the installer cannot use that layer, so its copy is held to the text.
test_install_block_is_byte_for_byte_out_status() {
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  run bash -c 'JIG_INSTALL_NO_MAIN=1; . "$JIG_HOME/install.sh"
    unset NO_COLOR; TERM=xterm; JIG_TERMINAL=1
    _install_out_init
    esc=$(printf "\\033")
    [ "$(_install_block 1 ok "the text")" = "${esc}[32mok${esc}[0m    the text" ] || { echo "colour differs: ok"; exit 1; }
    [ "$(_install_block 1 warn "the text")" = "${esc}[33mwarn${esc}[0m  the text" ] || { echo "colour differs: warn"; exit 1; }
    [ "$(_install_block 1 fail "the text")" = "${esc}[1;31mfail${esc}[0m  the text" ] || { echo "colour differs: fail"; exit 1; }
    NO_COLOR=1; _install_out_init
    [ "$(_install_block 0 ok "the text")" = "ok    the text" ] || { echo "plain differs: ok"; exit 1; }
    [ "$(_install_block 0 warn "the text")" = "warn  the text" ] || { echo "plain differs: warn"; exit 1; }
    [ "$(_install_block 0 fail "the text")" = "fail  the text" ] || { echo "plain differs: fail"; exit 1; }
    [ "$(_install_block 0 warn "one
  two")" = "warn  one
        two" ] || { echo "further lines differ"; exit 1; }
    echo same'
  assert_eq 0 "$RC" "$OUT"
  assert_eq same "$OUT"
}

# --- the per-user pr-review skill ---------------------------------------------
# (adr-20261112-the-pr-review-skill-is-installed-per-user)

test_install_links_the_pr_review_skill_for_claude_code() {
  skip_unless_symlinks
  inst_use_the_port
  inst_build_remote "$PWD/remote.git" v0.1.0
  mkdir -p "$HOME/.claude"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  # The port prints the home as `cd && pwd` spells it, the `//` a TMPDIR ending in `/` leaves folded.
  assert_contains "$OUT" "pr-review skill: linked $(cd "$HOME" && pwd)/.claude/skills/jig-pr-review"
  assert_symlink "$HOME/.claude/skills/jig-pr-review"
  assert_eq "pr review" "$(cat "$HOME/.claude/skills/jig-pr-review/SKILL.md")"
  assert_no_file "$HOME/.agents" "no Codex here, so no Codex directory"
  # install.ps1 reads the closing line: it stays the last one.
  assert_contains "$(printf '%s\n' "$OUT" | tail -n 1)" "jig installed:"
}

# Where links cannot be made the skill is copied with a marker, and the next release refreshes its own copy: the port
# decides that in-process, and next/ts/test/global-skill.test.ts holds it ("copies with a marker where links cannot be
# made"). A stub `ln` on PATH cannot make the port's own link calls fail, so no installer-level test forces the copy.

test_install_without_a_runtime_places_no_skill() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_not_contains "$OUT" "pr-review skill"
  assert_no_file "$HOME/.claude"
  assert_no_file "$HOME/.agents"
}

# The installer sources nothing of the version it installs: the skill is
# placed by that version's own jig (`self-update --place-skill`), run from /,
# and only its `pr-review skill:` lines reach the installer's output.
test_install_places_the_skill_through_the_installed_jig() {
  mkdir -p "$HOME/.claude"
  local stub
  # shellcheck disable=SC2016 # the stub's own variables, expanded when it runs
  stub='#!/bin/sh
[ "$1" != version ] || { echo "jig 0.1.0"; exit 0; }
printf "%s|%s\n" "$PWD" "$*" >> "$HOME/jig-calls"
printf "jig: notice: noise\n"
printf "pr-review skill: linked somewhere\n"
printf "on stderr\n" >&2'
  INST_JIG_STUB=$stub inst_build_remote "$PWD/remote2.git" v0.1.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote2.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  local version_dir
  version_dir=$(cd -P "$HOME/.local/share/jig/versions/0.1.0" && pwd -P)
  assert_eq "/|self-update --place-skill $version_dir 0.1.0" "$(cat "$HOME/jig-calls")"
  assert_contains "$OUT" "pr-review skill: linked somewhere"
  assert_not_contains "$OUT" "noise"
  assert_not_contains "$OUT" "on stderr"
  assert_contains "$(printf '%s\n' "$OUT" | tail -n 1)" "jig installed:"
}

# A release whose jig predates the step refuses the word: nothing is placed,
# nothing of the refusal is shown, and the install succeeds.
test_install_a_release_without_the_step_places_no_skill() {
  mkdir -p "$HOME/.claude"
  # shellcheck disable=SC2016 # the stub's own variables, expanded when it runs
  INST_JIG_STUB='#!/bin/sh
[ "$1" != version ] || { echo "jig 0.1.0"; exit 0; }
printf "jig: error: self-update: unknown argument: %s\n" "$2" >&2
exit 1' inst_build_remote "$PWD/remote.git" v0.1.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_not_contains "$OUT" "pr-review skill"
  assert_not_contains "$OUT" "unknown argument"
  assert_no_file "$HOME/.claude/skills/jig-pr-review"
}

test_install_elsewhere_than_the_default_places_no_skill() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  mkdir -p "$HOME/.claude"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" \
    --install-dir "$HOME/throwaway/jig" --bin-dir "$HOME/throwaway/bin" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_not_contains "$OUT" "pr-review skill"
  assert_no_file "$HOME/.claude/skills/jig-pr-review"
}


# --- one directory per version (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version) ---

# inst_legacy_install <remote> <tag> — the layout every installer up to
# 0.51.2 left: one checkout at the install root, detached at <tag>, and the
# bin-dir link relative to its scripts/jig where links can be made.
inst_legacy_install() {
  git clone -q --branch "$2" -- "$1" "$(inst_share)" 2>/dev/null
  mkdir -p "$(inst_bin)"
  if ln -s ../share/jig/scripts/jig "$(inst_bin)/jig" 2>/dev/null && [ -L "$(inst_bin)/jig" ]; then
    return 0
  fi
  rm -f "$(inst_bin)/jig"
}

test_install_puts_each_version_in_a_directory_of_its_own() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "install should succeed: $OUT"
  assert_eq "v0.1.0" "$(git -C "$(inst_version_dir 0.1.0)" describe --tags --exact-match HEAD)"
  [ ! -e "$(inst_share)/.git" ] || fail "the install root must not be a checkout itself"

  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "repeat run should succeed: $OUT"
  assert_eq "v0.2.0" "$(git -C "$(inst_version_dir 0.2.0)" describe --tags --exact-match HEAD)"
  assert_eq "v0.1.0" "$(git -C "$(inst_version_dir 0.1.0)" describe --tags --exact-match HEAD)" \
    "the previous version must stay as it was"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.2.0" "$OUT"
  if [ -L "$(inst_bin)/jig" ]; then
    assert_eq "../share/jig/versions/0.2.0/scripts/jig" "$(readlink "$(inst_bin)/jig")" \
      "the link names a file of the version, never a directory"
  fi
}

test_install_keeps_the_current_and_the_previous_version_only() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref main --no-path
  assert_eq 0 "$RC"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.1.0 --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.3.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "a third version should install: $OUT"

  assert_dir "$(inst_version_dir 0.3.0)"
  assert_dir "$(inst_version_dir 0.2.0)"
  assert_no_file "$(inst_version_dir 0.1.0)" "a version older than the previous one is removed"
  assert_contains "$OUT" "Removed the old version $(inst_version_dir 0.1.0)"
  assert_dir "$(inst_version_dir main)" "a branch directory is never removed"
}

test_install_never_removes_an_old_version_with_changes() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  # Someone's git hides untracked files from a plain status: they still count.
  git config --global status.showUntrackedFiles no
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  printf 'mine\n' > "$(inst_version_dir 0.1.0)/notes.txt"
  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.3.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  assert_file "$(inst_version_dir 0.1.0)/notes.txt" "a version with changes must be left alone"
}

# The switch is one rename of a new link over the old: at no moment is there
# no $BIN_DIR/jig. A recording `mv` shows the rename, and no `rm` or `ln -f`
# ever touches the link itself.
test_install_switches_the_link_with_one_rename() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.2.0

  local stub="$HOME/stub-bin" log="$HOME/calls.log" real_mv real_rm real_ln
  real_mv=$(command -v mv); real_rm=$(command -v rm); real_ln=$(command -v ln)
  mkdir -p "$stub"
  printf '#!/bin/sh\nprintf "mv %%s\\n" "$*" >> "%s"\nexec "%s" "$@"\n' "$log" "$real_mv" > "$stub/mv"
  printf '#!/bin/sh\nprintf "rm %%s\\n" "$*" >> "%s"\nexec "%s" "$@"\n' "$log" "$real_rm" > "$stub/rm"
  printf '#!/bin/sh\nprintf "ln %%s\\n" "$*" >> "%s"\nexec "%s" "$@"\n' "$log" "$real_ln" > "$stub/ln"
  chmod +x "$stub/mv" "$stub/rm" "$stub/ln"
  : > "$log"
  run env PATH="$stub:$PATH" bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "repeat run should succeed: $OUT"

  grep -E "^mv -f $(inst_bin)/\.jig\.new-[0-9]+ $(inst_bin)/jig$" "$log" >/dev/null \
    || fail "the link must be switched by renaming a new link over it: $(cat "$log")"
  if grep -E "^(rm|ln) .*$(inst_bin)/jig$" "$log" >/dev/null; then
    fail "the link itself must never be removed or relinked in place: $(cat "$log")"
  fi
  assert_eq "../share/jig/versions/0.2.0/scripts/jig" "$(readlink "$(inst_bin)/jig")"
  for f in "$(inst_bin)"/.jig.new-*; do
    [ ! -e "$f" ] && [ ! -L "$f" ] || fail "no temporary link may be left behind: $f"
  done
}

# A process started on one version finishes on it: the launcher resolves the link to the version's own scripts/
# when it starts (real_dir in scripts/jig), and what it reads later is read from there. That directory is still the
# old version after a switch, since the previous version is always kept.
test_install_a_process_started_before_a_switch_keeps_its_version() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  # What the launcher computes as the directory it runs from, by its own function, at start: the link resolves to
  # the version's scripts/ directory.
  local resolver="$HOME/resolve.sh" dir
  {
    sed -n '/^real_dir() {/,/^}/p' "$(inst_version_dir 0.1.0)/scripts/jig"
    # shellcheck disable=SC2016 # a line of a script, expanded when it runs
    printf '%s\n' 'real_dir "$1"'
  } > "$resolver"
  dir=$(sh "$resolver" "$(inst_bin)/jig")
  assert_file_contains "$dir/VERSION" '0.1.0'

  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  assert_file_contains "$dir/VERSION" '0.1.0' \
    "what a running process reads must still be its own version's"
  assert_file_contains "$(sh "$resolver" "$(inst_bin)/jig")/VERSION" '0.2.0' \
    "a process started after the switch reads the new version"
}

# --- moving an older installer's single checkout into versions/ ---------------

test_install_moves_a_single_checkout_into_versions() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_legacy_install "$PWD/remote.git" v0.1.0
  local head
  head=$(git -C "$(inst_share)" rev-parse HEAD)

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "a repeat run over a single checkout should succeed: $OUT"
  assert_contains "$OUT" "Moved the Jig checkout"
  assert_eq "$head" "$(git -C "$(inst_version_dir 0.1.0)" rev-parse HEAD)" \
    "the checkout moves as it is"
  [ ! -e "$(inst_share)/.git" ] || fail "the install root must no longer be a checkout"
  run "$(inst_global_jig)" version
  assert_eq "jig 0.1.0" "$OUT"
  if [ -L "$(inst_bin)/jig" ]; then
    assert_eq "../share/jig/versions/0.1.0/scripts/jig" "$(readlink "$(inst_bin)/jig")"
  fi
}

test_install_moves_a_single_checkout_and_installs_a_newer_release_beside_it() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_legacy_install "$PWD/remote.git" v0.1.0
  inst_push_tag "$PWD/remote.git" v0.2.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  assert_dir "$(inst_version_dir 0.1.0)"
  assert_eq "v0.2.0" "$(git -C "$(inst_version_dir 0.2.0)" describe --tags --exact-match HEAD)"
  if [ -L "$(inst_bin)/jig" ]; then
    run "$(inst_bin)/jig" version
    assert_eq "jig 0.2.0" "$OUT"
  fi
}

test_install_leaves_a_single_checkout_with_changes_where_it_is() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_legacy_install "$PWD/remote.git" v0.1.0
  printf 'local change\n' >> "$(inst_share)/scripts/lib/version.sh"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a single checkout with changes must not be moved: $OUT"
  assert_contains "$OUT" "has local changes"
  assert_contains "$(git -C "$(inst_share)" status --porcelain)" "version.sh"
  assert_no_file "$(inst_share)/versions"
  if [ -L "$(inst_bin)/jig" ]; then
    assert_eq "../share/jig/scripts/jig" "$(readlink "$(inst_bin)/jig")" "the link must be left as it was"
  fi
}

test_install_leaves_a_single_checkout_of_another_remote_where_it_is() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_remote "$PWD/other-remote.git" v0.1.0
  inst_legacy_install "$PWD/other-remote.git" v0.1.0

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a checkout of another remote must not be moved: $OUT"
  assert_dir "$(inst_share)/.git"
  assert_no_file "$(inst_share)/versions"
}

# --- going back to a version ---------------------------------------------------

# Without the network: the previous version is kept, and pointing the link at
# it is the whole rollback (docs/upgrading.mdx, "Going back to 0.51.2").
test_install_rollback_is_pointing_the_link_at_the_kept_version() {
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  ln -sf "$(inst_version_dir 0.1.0)/scripts/jig" "$(inst_bin)/jig"
  run env PATH="$(inst_bin):$(inst_system_path)" jig version
  assert_eq "jig 0.1.0" "$OUT"
}

# Through the installer: --ref names an older release and it becomes current
# again, from the directory kept for it; the newer one stays beside it.
test_install_ref_an_older_release_goes_back_to_it() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.1.0 --no-path
  assert_eq 0 "$RC" "going back by --ref should succeed: $OUT"
  assert_dir "$(inst_version_dir 0.2.0)"
  if [ -L "$(inst_bin)/jig" ]; then
    run "$(inst_bin)/jig" version
    assert_eq "jig 0.1.0" "$OUT"
  fi
}

# The rolled-back version's own `jig self-update` (0.51.2's code, from the v0.51.2 tag) finds its version directory as
# the global jig and moves it forward in place: the directory named 0.1.0 then holds 0.2.0. The next installer run
# makes the version's own directory current again.
test_install_after_a_rollback_the_old_self_update_and_the_next_install_agree() {
  skip_unless_symlinks
  inst_build_remote_of_0_51_2 "$PWD/remote.git" v0.1.0 || skip "this clone has no v0.51.2 tag"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  inst_push_tag_of_this_tree "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  ln -sf ../share/jig/versions/0.1.0/scripts/jig "$(inst_bin)/jig"

  run env PATH="$(inst_bin):$(inst_system_path)" jig self-update
  assert_eq 0 "$RC" "the old self-update must work on the new layout: $OUT"
  assert_contains "$OUT" "0.1.0 -> 0.2.0"
  assert_eq "v0.2.0" "$(git -C "$(inst_version_dir 0.1.0)" describe --tags --exact-match HEAD)"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "the next install must accept what the old self-update did: $OUT"
  assert_eq "../share/jig/versions/0.2.0/scripts/jig" "$(readlink "$(inst_bin)/jig")"

  # Going back to 0.1.0 by --ref now: its folder holds 0.2.0 and is refused,
  # named; deleted, it is cloned again (docs/upgrading.mdx).
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.1.0 --no-path
  [ "$RC" != 0 ] || fail "a version folder at another release must not be reused: $OUT"
  assert_contains "$OUT" "$(inst_version_dir 0.1.0) is not at v0.1.0"
  rm -rf "$(inst_version_dir 0.1.0)"
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --ref v0.1.0 --no-path
  assert_eq 0 "$RC" "$OUT"
  run "$(inst_bin)/jig" version
  assert_eq "jig 0.1.0" "$OUT"
}

# 0.51.2's own installer expects the install root to be its checkout: on the
# new layout it refuses and changes nothing, so the docs send a rollback
# through the link or --ref instead. Read from the clone this test file is in
# ($JIG_HOME is a copy of the working tree, tagged as its own version), which
# needs the v0.51.2 tag.
test_install_the_0_51_2_installer_refuses_the_new_layout_untouched() {
  local old="$HOME/install-0.51.2.sh" clone
  clone=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  git -C "$clone" show v0.51.2:install.sh > "$old" 2>/dev/null \
    || skip "this clone has no v0.51.2 tag"
  ! grep -q "_install_setup_root" "$old" || skip "v0.51.2 here is not the 0.51.2 release"
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  local before
  before=$(ls -la "$(inst_share)/versions" "$(inst_bin)")

  run bash "$old" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "0.51.2's installer must refuse the new layout: $OUT"
  assert_contains "$OUT" "is not a git checkout; refusing to overwrite it"
  assert_eq "$before" "$(ls -la "$(inst_share)/versions" "$(inst_bin)")" "nothing may change"
}

# The previous version is only known to a run that switched: a repeat run
# that installs nothing new removes nothing, so the version before stays.
test_install_a_repeat_run_with_nothing_new_keeps_the_previous_version() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"

  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  assert_dir "$(inst_version_dir 0.1.0)" "the previous version must survive a run that changed nothing"
  assert_not_contains "$OUT" "Removed the old version"
}

# inst_two_versions_without_a_link — 0.1.0 and 0.2.0 installed, the bin-dir
# link removed (as where links cannot be made), 0.3.0 pushed and not yet
# installed.
inst_two_versions_without_a_link() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  inst_push_tag "$PWD/remote.git" v0.2.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  rm -f "$(inst_bin)/jig"
  inst_push_tag "$PWD/remote.git" v0.3.0
}

# Where no link names the current version, PATH does: a person who went back
# to 0.1.0 has its scripts/ on PATH while 0.2.0 exists, and the next run keeps
# 0.1.0 as the previous version instead of removing the one in use.
test_install_without_a_link_the_version_on_path_is_current() {
  inst_two_versions_without_a_link
  run env PATH="$(inst_version_dir 0.1.0)/scripts:$PATH" \
    bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  assert_dir "$(inst_version_dir 0.3.0)"
  assert_dir "$(inst_version_dir 0.1.0)" "the version on PATH is the previous one and is kept"
  assert_no_file "$(inst_version_dir 0.2.0)" "the newest version was not the current one"
  assert_contains "$OUT" "Removed the old version $(inst_version_dir 0.2.0)"
}

# A PATH entry that names a version directory by another spelling (here a
# link to the install root) still selects it: the comparison is physical.
test_install_without_a_link_the_path_entry_is_compared_physically() {
  skip_unless_symlinks
  inst_two_versions_without_a_link
  ln -s "$(inst_share)" "$HOME/share-alias"
  run env PATH="$HOME/share-alias/versions/0.1.0/scripts:$PATH" \
    bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  assert_dir "$(inst_version_dir 0.1.0)"
  assert_no_file "$(inst_version_dir 0.2.0)"
}

# Without such an entry the newest version stays the current one.
test_install_without_a_link_and_a_path_entry_the_newest_is_current() {
  inst_two_versions_without_a_link
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC" "$OUT"
  assert_dir "$(inst_version_dir 0.3.0)"
  assert_dir "$(inst_version_dir 0.2.0)"
  assert_no_file "$(inst_version_dir 0.1.0)" "the newest version is the previous one; older ones go"
}

# A migration whose step fails puts the checkout back where it was: here the
# rename into versions/ is refused by a stub mv.
test_install_a_failed_migration_puts_the_checkout_back() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_legacy_install "$PWD/remote.git" v0.1.0
  local stub="$HOME/stub-bin" real_mv link_before=""
  real_mv=$(command -v mv)
  mkdir -p "$stub"
  printf '#!/bin/sh\ncase "$*" in */versions/*) exit 1 ;; esac\nexec "%s" "$@"\n' "$real_mv" > "$stub/mv"
  chmod +x "$stub/mv"
  [ -L "$(inst_bin)/jig" ] && link_before=$(readlink "$(inst_bin)/jig")

  run env PATH="$stub:$PATH" bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a migration that cannot move the checkout must fail: $OUT"
  assert_contains "$OUT" "was left as it was"
  assert_dir "$(inst_share)/.git" "the checkout must be back at the install root"
  assert_no_file "$(inst_share)/versions"
  for f in "$(dirname "$(inst_share)")"/.jig-migrating-*; do
    [ ! -e "$f" ] || fail "no checkout may be left under a temporary name: $f"
  done
  if [ -n "$link_before" ]; then
    assert_eq "$link_before" "$(readlink "$(inst_bin)/jig")"
  fi
}

# A version directory that another run made while this one was cloning is
# never taken for this run's own: the run fails, leaves that directory as it
# is, and removes only its own temporary clone.
test_install_a_version_directory_made_meanwhile_is_not_taken() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  run bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  assert_eq 0 "$RC"
  inst_push_tag "$PWD/remote.git" v0.2.0
  local stub="$HOME/stub-bin" real_git
  real_git=$(command -v git)
  mkdir -p "$stub"
  # shellcheck disable=SC2016 # lines of a script, expanded when it runs
  printf '#!/bin/sh\n"%s" "$@" || exit $?\ncase "$1" in clone) mkdir -p "%s/foreign" ;; esac\n' \
    "$real_git" "$(inst_version_dir 0.2.0)" > "$stub/git"
  chmod +x "$stub/git"

  run env PATH="$stub:$PATH" bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path
  [ "$RC" != 0 ] || fail "a version directory made meanwhile must stop the run: $OUT"
  assert_contains "$OUT" "appeared while this run was cloning it"
  assert_dir "$(inst_version_dir 0.2.0)/foreign"
  for f in "$(inst_share)"/versions/.new-* "$(inst_version_dir 0.2.0)"/.new-*; do
    [ ! -e "$f" ] || fail "the temporary clone must be removed: $f"
  done
}

# --- the Node runtime step ---------------------------------------------------
#
# install.sh places Node 24 in <install root>/runtime/ when the system has none
# that is new enough (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version,
# the amendment on the runtime step). Every test here gives it a mirror of its
# own, a directory laid out like nodejs.org/dist, holding a fake node.

# inst_skip_on_windows — install.ps1 places the runtime there; install.sh does nothing.
inst_skip_on_windows() {
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) skip "install.ps1 places the Node runtime on Windows" ;;
  esac
}

# inst_node_platform — the name Node's downloads carry on this machine, from
# the installer's own function; fails (with the reason) where Node has no build.
inst_node_platform() {
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  JIG_INSTALL_NO_MAIN=1 bash -c '. "$JIG_HOME/install.sh"
    if _install_node_is_musl; then m=1; else m=0; fi
    _install_node_platform "$(uname -s)" "$(uname -m)" "$m"'
}

# inst_sha256 <file> — the SHA256 of <file>, by whichever tool this machine has.
inst_sha256() {
  local out
  if command -v sha256sum >/dev/null 2>&1; then
    out=$(sha256sum "$1")
    printf '%s\n' "${out%% *}"
  elif command -v shasum >/dev/null 2>&1; then
    out=$(shasum -a 256 "$1")
    printf '%s\n' "${out%% *}"
  else
    out=$(openssl dgst -sha256 "$1")
    printf '%s\n' "${out##* }"
  fi
}

# inst_build_node_mirror <dir> <log> — <dir>/latest-v24.x/ with a SHASUMS256.txt
# and the one archive it lists for this machine, node-v24.99.0-<platform>.tar.gz.
# Its bin/node answers v24.99.0 to --version and, at anything else, appends its
# arguments to <log>. The sums hold a line for another platform first.
inst_build_node_mirror() {
  local dir="$1" log="$2" platform name root sha
  platform=$(inst_node_platform) || skip "Node publishes no build for this machine: $platform"
  name="node-v24.99.0-$platform"
  root="$dir.build/$name"
  mkdir -p "$root/bin" "$dir/latest-v24.x"
  cat > "$root/bin/node" <<NODE
#!/bin/sh
if [ "\$1" = --version ]; then echo v24.99.0; exit 0; fi
echo "\$*" >> "$log"
NODE
  chmod +x "$root/bin/node"
  COPYFILE_DISABLE=1 tar -czf "$dir/latest-v24.x/$name.tar.gz" -C "$dir.build" "$name"
  rm -rf "$dir.build"
  sha=$(inst_sha256 "$dir/latest-v24.x/$name.tar.gz")
  {
    printf '%s  %s\n' "$(printf '%064d' 0 | tr 0 a)" "node-v24.99.0-aix-ppc64.tar.gz"
    printf '%s  %s.tar.gz\n' "$sha" "$name"
  } > "$dir/latest-v24.x/SHASUMS256.txt"
}

# inst_node_archive_name — the archive inst_build_node_mirror made.
inst_node_archive_name() { printf 'node-v24.99.0-%s.tar.gz\n' "$(inst_node_platform)"; }

# inst_install_with_node <node-dir> <mirror> [install.sh options] — a run of
# install.sh from the fixture remote with <node-dir> first on PATH.
inst_install_with_node() {
  local nodedir="$1" mirror="$2"
  shift 2
  run env PATH="$nodedir:$(inst_system_path)" JIG_NODE_MIRROR="$mirror" \
    bash "$JIG_HOME/install.sh" --repository "$PWD/remote.git" --no-path "$@"
}

# inst_no_node_staging — fails when a run left a staging directory of the Node step.
inst_no_node_staging() {
  local f
  for f in "$(inst_share)"/.runtime.new-*; do
    [ ! -e "$f" ] || fail "the staging directory of the Node step must be removed: $f"
  done
}

test_install_node_runtime_is_placed_when_the_system_node_is_old() {
  inst_skip_on_windows
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local old out err
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  out="$JIG_TEST_TMP.stdout"
  err="$JIG_TEST_TMP.stderr"
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  run env PATH="$old:$(inst_system_path)" JIG_NODE_MIRROR="$PWD/mirror" \
    bash -c 'bash "$JIG_HOME/install.sh" --repository "$1" --no-path >"$2" 2>"$3"' _ "$PWD/remote.git" "$out" "$err"
  assert_eq 0 "$RC" "install should succeed: $(cat "$err")"

  assert_contains "$(cat "$out")" "note: Placed Node v24.99.0 in $(inst_share)/runtime: the system's Node is v20.0.0, older than 24.15 (25.7 on the 25 line)."
  assert_contains "$(tail -n 1 "$out")" "jig installed:" "the closing line stays the last line of stdout"
  assert_eq "" "$(cat "$err")" "a placed runtime says nothing on stderr"
  assert_eq "v24.99.0" "$("$(inst_share)/runtime/bin/node" --version)"
  assert_eq "$(inst_node_archive_name) $(inst_sha256 "$PWD/mirror/latest-v24.x/$(inst_node_archive_name)")" \
    "$(cat "$(inst_share)/runtime/.jig-runtime")" "the marker names the archive and its SHA256"
  inst_no_node_staging
}

test_install_node_runtime_stays_out_when_the_system_node_is_new_enough() {
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_install_with_node "$INST_FAKE_NODE_DIR" "$PWD/no-mirror-at-all"
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "Node" "a new enough system Node leaves nothing to say"
  assert_not_contains "$OUT" "warning"
  assert_no_file "$(inst_share)/runtime"
}

test_install_node_runtime_without_a_line_for_this_platform_warns_and_goes_on() {
  inst_skip_on_windows
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  printf '%s  node-v24.99.0-aix-ppc64.tar.gz\n' "$(printf '%064d' 0 | tr 0 a)" > "$PWD/mirror/latest-v24.x/SHASUMS256.txt"
  local old
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  run env PATH="$old:$(inst_system_path)" JIG_NODE_MIRROR="$PWD/mirror" \
    bash -c 'bash "$JIG_HOME/install.sh" --repository "$1" --no-path 2>"$2"' _ "$PWD/remote.git" "$JIG_TEST_TMP.stderr"
  assert_eq 0 "$RC" "a runtime that cannot be placed must not fail the install: $OUT"
  assert_contains "$OUT" "jig installed:"
  assert_contains "$(cat "$JIG_TEST_TMP.stderr")" "install.sh: warning: Node was not placed in $(inst_share)/runtime: SHASUMS256.txt lists no build for"
  assert_contains "$(cat "$JIG_TEST_TMP.stderr")" "the system's Node is v20.0.0, older than 24.15 (25.7 on the 25 line)"
  assert_no_file "$(inst_share)/runtime"
  inst_no_node_staging
}

test_install_node_runtime_without_a_reachable_mirror_warns_and_goes_on() {
  inst_skip_on_windows
  inst_build_remote "$PWD/remote.git" v0.1.0
  local old
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  inst_install_with_node "$old" "$PWD/no-such-mirror"
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "warning: Node was not placed in $(inst_share)/runtime: could not read"
  assert_contains "$OUT" "jig installed:"
  assert_no_file "$(inst_share)/runtime"
  inst_no_node_staging
}

test_install_node_runtime_that_does_not_match_its_sha256_stops_the_install() {
  inst_skip_on_windows
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_install_with_node "$INST_FAKE_NODE_DIR" "$PWD/no-mirror-at-all"
  assert_eq 0 "$RC" "$OUT"
  inst_push_tag "$PWD/remote.git" v0.2.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local before after name old
  name=$(inst_node_archive_name)
  printf '%s  %s\n' "$(printf '%064d' 0 | tr 0 b)" "$name" > "$PWD/mirror/latest-v24.x/SHASUMS256.txt"
  before=$(cd "$HOME/.local" && find . | sort; readlink "$(inst_bin)/jig")
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")

  inst_install_with_node "$old" "$PWD/mirror"
  [ "$RC" != 0 ] || fail "a download that does not match its SHA256 must stop the install: $OUT"
  assert_contains "$OUT" "install.sh: error: $name does not match its SHA256 in SHASUMS256.txt"
  assert_not_contains "$OUT" "jig installed:"
  after=$(cd "$HOME/.local" && find . | sort; readlink "$(inst_bin)/jig")
  assert_eq "$before" "$after" "the install that was there is left as it was, and nothing of the run stays"
}

test_install_node_runtime_that_is_good_is_kept_and_not_fetched_again() {
  inst_skip_on_windows
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local old marker
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  inst_install_with_node "$old" "$PWD/mirror"
  assert_eq 0 "$RC" "$OUT"
  marker=$(cat "$(inst_share)/runtime/.jig-runtime")

  inst_install_with_node "$old" "$PWD/no-such-mirror"
  assert_eq 0 "$RC" "$OUT"
  assert_not_contains "$OUT" "Node" "a runtime that works is not fetched again, and says nothing"
  assert_not_contains "$OUT" "warning"
  assert_eq "$marker" "$(cat "$(inst_share)/runtime/.jig-runtime")"
}

test_install_node_runtime_that_does_not_run_is_left_as_it_is_with_a_warning() {
  inst_skip_on_windows
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local old
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  inst_install_with_node "$INST_FAKE_NODE_DIR" "$PWD/no-mirror-at-all"
  assert_eq 0 "$RC" "$OUT"
  mkdir -p "$(inst_share)/runtime/bin"
  printf '#!/bin/sh\nexit 1\n' > "$(inst_share)/runtime/bin/node"
  chmod +x "$(inst_share)/runtime/bin/node"
  printf 'mine\n' > "$(inst_share)/runtime/keep.txt"

  inst_install_with_node "$old" "$PWD/mirror"
  assert_eq 0 "$RC" "a runtime that does not run must not fail the install: $OUT"
  assert_contains "$OUT" "warning: Node was not placed in $(inst_share)/runtime: $(inst_share)/runtime holds no Node that runs"
  assert_eq "mine" "$(cat "$(inst_share)/runtime/keep.txt")"
  assert_no_file "$(inst_share)/runtime/.jig-runtime" "what is there is not replaced"
  inst_no_node_staging
}

test_install_prune_leaves_the_runtime_alone() {
  inst_skip_on_windows
  skip_unless_symlinks
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local old marker
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  inst_install_with_node "$old" "$PWD/mirror"
  assert_eq 0 "$RC" "$OUT"
  marker=$(cat "$(inst_share)/runtime/.jig-runtime")
  inst_push_tag "$PWD/remote.git" v0.2.0
  inst_install_with_node "$old" "$PWD/mirror"
  assert_eq 0 "$RC" "$OUT"
  inst_push_tag "$PWD/remote.git" v0.3.0
  inst_install_with_node "$old" "$PWD/mirror"
  assert_eq 0 "$RC" "$OUT"

  assert_contains "$OUT" "Removed the old version $(inst_version_dir 0.1.0)"
  assert_no_file "$(inst_version_dir 0.1.0)"
  assert_eq "$marker" "$(cat "$(inst_share)/runtime/.jig-runtime")" "a run that switches versions and prunes leaves runtime/ alone"
  assert_file "$(inst_share)/runtime/bin/node"
}

test_install_node_runtime_is_removed_when_a_later_step_fails() {
  inst_skip_on_windows
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local old
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  # The link step is the first after the Node step: a file where the bin dir
  # should be makes it fail.
  mkdir -p "$HOME/.local"
  printf 'not a directory\n' > "$HOME/.local/bin"
  inst_install_with_node "$old" "$PWD/mirror"
  [ "$RC" != 0 ] || skip "this run did not fail where it was made to: $OUT"
  assert_contains "$OUT" "note: Placed Node v24.99.0" "the runtime was placed before the step that failed"
  assert_no_file "$(inst_share)/runtime" "a runtime this run placed goes with the run that failed after it"
}

test_install_the_installed_launcher_runs_the_runtime_before_the_node_on_path() {
  inst_skip_on_windows
  inst_build_remote "$PWD/remote.git" v0.1.0
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local old launcher
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  inst_install_with_node "$old" "$PWD/mirror"
  assert_eq 0 "$RC" "$OUT"
  launcher="$(inst_version_dir 0.1.0)/scripts/jig"
  assert_file "$launcher"
  # The release fixture carries no bundle, so that the installer's own `jig version` is answered without Node (the
  # stand-in Node prints nothing). A bundle that is there when the launcher runs makes it start the root's Node.
  : > "$(inst_version_dir 0.1.0)/scripts/jig.mjs"

  : > "$JIG_TEST_TMP.node-log"
  run env PATH="$old:$(inst_system_path)" "$launcher" version
  assert_eq 0 "$RC" "the launcher must run as a program: $OUT"
  assert_contains "$(cat "$JIG_TEST_TMP.node-log")" "scripts/jig version" \
    "the runtime's node, not the old one on PATH, was started with the launcher"
}

# --runtime-only: the Node step alone, on a root that is there; nothing else.
test_install_runtime_only_places_node_in_the_root_and_nothing_else() {
  inst_skip_on_windows
  inst_build_node_mirror "$PWD/mirror" "$JIG_TEST_TMP.node-log"
  local old
  old=$(inst_fake_node 20.0.0 "$JIG_TEST_TMP.node-old")
  run env PATH="$old:$(inst_system_path)" JIG_NODE_MIRROR="$PWD/mirror" bash "$JIG_HOME/install.sh" --runtime-only
  [ "$RC" != 0 ] || fail "a root that is not there must be refused: $OUT"
  assert_contains "$OUT" "--runtime-only places Node in an install that is there"
  assert_no_file "$(inst_share)"

  mkdir -p "$(inst_share)"
  run env PATH="$old:$(inst_system_path)" JIG_NODE_MIRROR="$PWD/mirror" bash "$JIG_HOME/install.sh" --runtime-only
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$OUT" "Placed Node v24.99.0 in $(inst_share)/runtime"
  assert_eq "v24.99.0" "$("$(inst_share)/runtime/bin/node" --version)"
  assert_no_file "$(inst_share)/versions"
  assert_no_file "$(inst_bin)"
  inst_no_node_staging
}

# inst_tools_without_node <dir> — <dir> holding links to the tools install.sh
# and 0.51.2's jig use, and no node: a machine where Node was never installed.
inst_tools_without_node() {
  local t p
  mkdir -p "$1"
  for t in bash sh git sed awk grep find cut sort uniq mktemp cp mv rm rmdir mkdir basename dirname tr date stat \
    paste head tail wc env xargs ln readlink tar gzip uname sha256sum shasum perl openssl cat ls chmod touch \
    id expr cmp diff od tee comm hostname whoami sleep realpath; do
    p=$(env -i PATH="$PATH" /bin/sh -c "command -v $t" 2>/dev/null) || continue
    case "$p" in /*) ;; *) continue ;; esac
    # A wrapper that execs the tool, never a link (conventions/shell.md).
    # shellcheck disable=SC2016 # lines of a script, expanded when it runs
    printf '#!/bin/sh\nexec "%s" "$@"\n' "$p" > "$1/$t"
    chmod +x "$1/$t"
  done
  printf '%s\n' "$1"
}

# 0.51.2's own `jig self-update` on 0.51.2's layout, on a machine without
# Node (machine-upgrade-0512): it moves the single checkout at the root to
# the new release in place, the new release's scripts/lib/globalskill.sh
# places Node in <root>/runtime and nothing else, the checkout stays clean,
# and the next run of jig starts the port with that Node.
test_install_0_51_2_self_update_leaves_a_machine_without_node_on_the_port() {
  inst_skip_on_windows
  skip_unless_symlinks
  local clone work bin log remote="$PWD/remote.git"
  clone=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  git -C "$clone" rev-parse -q --verify 'v0.51.2^{commit}' >/dev/null 2>&1 || skip "this clone has no v0.51.2 tag"
  work="$JIG_TEST_TMP.legacy-src"
  mkdir -p "$work"
  git init -q --bare "$remote"
  git -C "$remote" symbolic-ref HEAD refs/heads/main
  (
    cd "$work" || exit 1
    git init -q .
    git symbolic-ref HEAD refs/heads/main
    git remote add origin "$remote"
    # v0.1.0 is 0.51.2's own code, under another number.
    git -C "$clone" archive v0.51.2 scripts skills templates install.sh .gitignore | tar -xf -
    sed -i.bak 's/^JIG_VERSION=.*/JIG_VERSION="0.1.0"/' scripts/lib/version.sh && rm -f scripts/lib/version.sh.bak
    git add -A
    git commit -q -m v0.1.0
    git tag -a -m v0.1.0 v0.1.0
    # v0.2.0 is this tree's code, with a stand-in bundle as a release carries it.
    rm -rf scripts install.sh install.ps1 .gitignore
    cp -R "$JIG_HOME/scripts" scripts
    cp "$JIG_HOME/install.sh" "$JIG_HOME/install.ps1" "$JIG_HOME/.gitignore" .
    inst_set_version "$work" 0.2.0
    printf 'console.log(process.argv[2] === "version" ? "jig 0.2.0" : "port");\n' > scripts/jig.mjs
    git add -A
    git add -f scripts/jig.mjs
    git commit -q -m v0.2.0
    git tag -a -m v0.2.0 v0.2.0
    git push -q origin main --tags
  )
  inst_legacy_install "$PWD/remote.git" v0.1.0
  [ -L "$(inst_bin)/jig" ] || skip "no link was made"
  log="$JIG_TEST_TMP.node-log"
  inst_build_node_mirror "$PWD/mirror" "$log"
  bin=$(inst_tools_without_node "$JIG_TEST_TMP.tools")

  run env PATH="$(inst_bin):$bin" JIG_NODE_MIRROR="$PWD/mirror" jig self-update
  assert_eq 0 "$RC" "0.51.2's self-update must succeed: $OUT"
  assert_contains "$OUT" "updated 0.1.0 -> 0.2.0"
  # The root as 0.51.2 names it: physically.
  assert_contains "$OUT" "Placed Node v24.99.0 in $(cd -P "$(inst_share)" && pwd -P)/runtime: the system's Node is missing."
  assert_eq "v0.2.0" "$(git -C "$(inst_share)" describe --tags --exact-match HEAD)" "moved in place, as 0.51.2 does"
  assert_no_file "$(inst_share)/versions"
  assert_eq "../share/jig/scripts/jig" "$(readlink "$(inst_bin)/jig")" "the link is not touched"
  assert_eq "" "$(git -C "$(inst_share)" status --porcelain --untracked-files=all)" "the runtime leaves the checkout clean"
  inst_no_node_staging

  # Ignored by the checkout itself too, so a release that does not ignore it
  # (0.51.2, going back) still finds the checkout clean.
  assert_contains "$(cat "$(inst_share)/.git/info/exclude")" "/runtime"
  git -C "$(inst_share)" checkout -q --detach v0.1.0
  assert_eq "" "$(git -C "$(inst_share)" status --porcelain --untracked-files=all)" "clean on 0.51.2's own code too"
  git -C "$(inst_share)" checkout -q --detach v0.2.0

  : > "$log"
  run env PATH="$(inst_bin):$bin" jig status
  assert_eq 0 "$RC" "$OUT"
  assert_contains "$(cat "$log")" "jig status" "the next run starts the port with the root's Node"

  # Reinstalling moves the root into versions/; its Node stays at the root,
  # and is not fetched again (the mirror is gone). The installer runs the
  # version it moved, so the stand-in Node now runs JavaScript: a real Node
  # behind the same answer to --version.
  local real_node="" dir
  # The machine's Node, not the stand-in this file puts first on PATH. Not
  # `A && B || C`: one test per line.
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    [ "$dir" != "${INST_FAKE_NODE_DIR:-}" ] || continue
    [ -x "$dir/node" ] || continue
    real_node="$dir/node"
    break
  done <<PATHS
$(printf '%s\n' "$PATH" | tr ':' '\n')
PATHS
  [ -n "$real_node" ] || skip "no node to run the moved version with"
  # shellcheck disable=SC2016 # lines of a script, expanded when it runs
  printf '#!/bin/sh\nif [ "$1" = --version ]; then echo v24.99.0; exit 0; fi\nexec "%s" "$@"\n' "$real_node" \
    > "$(inst_share)/runtime/bin/node"
  run env PATH="$bin" JIG_NODE_MIRROR="$PWD/no-mirror-at-all" bash "$JIG_HOME/install.sh" --repository "$remote" --no-path
  assert_eq 0 "$RC" "$OUT"
  assert_eq "v24.99.0" "$("$(inst_share)/runtime/bin/node" --version)" "the root's Node moved back up"
  assert_no_file "$(inst_version_dir 0.2.0)/runtime"
  assert_not_contains "$OUT" "Node was not placed"
}

# --- the Node step's functions -----------------------------------------------

# The same lists as next/ts/test/launcher.test.ts, so that the copies of the
# threshold (the launcher's own, and the installers') cannot part.
test_install_node_threshold_is_the_launchers() {
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'for v in 18.20.0 20.11.0 22.0.0 22.17.9 23.0.0 23.5.9 22.18.0 22.99.0 23.6.0 24.0.0 24.14.9 25.0.0 25.6.9 24.15.0 24.99.0 25.7.0 26.0.0 26.9.0 v24.15.0 22 abc 22.x.1 ""; do
      if _install_node_new_enough "$v"; then printf "%s=yes " "$v"; else printf "%s=no " "$v"; fi
    done'
  assert_eq 0 "$RC"
  assert_eq "18.20.0=no 20.11.0=no 22.0.0=no 22.17.9=no 23.0.0=no 23.5.9=no 22.18.0=no 22.99.0=no 23.6.0=no 24.0.0=no 24.14.9=no 25.0.0=no 25.6.9=no 24.15.0=yes 24.99.0=yes 25.7.0=yes 26.0.0=yes 26.9.0=yes v24.15.0=yes 22=no abc=no 22.x.1=no =no " "$OUT"
}

test_install_node_platform_names_what_node_publishes_and_why_not_the_rest() {
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'check() { if p=$(_install_node_platform "$1" "$2" "$3"); then printf "%s/%s/%s=%s\n" "$1" "$2" "$3" "$p"; else printf "%s/%s/%s: %s\n" "$1" "$2" "$3" "$p"; fi; }
    check Linux x86_64 0; check Linux aarch64 0; check Linux ppc64le 0; check Linux s390x 0
    check Linux i686 0; check Linux armv7l 0; check Linux armv6l 0; check Linux riscv64 0
    check Linux x86_64 1; check Darwin x86_64 0; check Darwin arm64 0; check Darwin ppc 0; check FreeBSD amd64 0'
  assert_eq 0 "$RC"
  assert_eq "Linux/x86_64/0=linux-x64
Linux/aarch64/0=linux-arm64
Linux/ppc64le/0=linux-ppc64le
Linux/s390x/0=linux-s390x
Linux/i686/0: Node publishes no build for 32-bit machines (i686)
Linux/armv7l/0: Node publishes no build for 32-bit machines (armv7l)
Linux/armv6l/0: Node publishes no build for 32-bit machines (armv6l)
Linux/riscv64/0: Node publishes no build for the architecture riscv64
Linux/x86_64/1: Node publishes no build for musl libc (Alpine)
Darwin/x86_64/0=darwin-x64
Darwin/arm64/0=darwin-arm64
Darwin/ppc/0: Node publishes no build for the architecture ppc
FreeBSD/amd64/0: Node publishes no build for FreeBSD" "$OUT"
}

test_install_node_pick_takes_the_version_and_sha_of_the_platforms_archive() {
  local sha_a sha_b
  sha_a=$(printf '%064d' 0 | tr 0 a)
  sha_b=$(printf '%064d' 0 | tr 0 b)
  SUMS=$(printf '%s  node-v24.12.0-darwin-x64.tar.gz\n%s  node-v24.12.0-linux-x64.tar.xz\n%s  node-v24.12.0-linux-x64.tar.gz\n%s  node-v24.11.0-linux-x64.tar.gz\nbad  node-v24.13.0-linux-x64.tar.gz\n' \
    "$sha_a" "$sha_a" "$sha_b" "$sha_a")
  export SUMS
  # shellcheck disable=SC2016 # expanded by the inner bash, not here
  inst_lib_run 'printf "%s\n" "$SUMS" | _install_node_pick linux-x64; echo "rc=$?"
    printf "%s\n" "$SUMS" | _install_node_pick darwin-arm64 || echo "none"
    printf "%s\n" "$SUMS" | _install_node_pick darwin-x64'
  assert_eq "24.12.0 $sha_b
rc=0
none
24.12.0 $sha_a" "$OUT"
}
