// `jig self-update` on a global jig that is a git checkout (core/install/self-update.ts): the channels (a release tag, a
// branch), what a run refuses and leaves untouched, the network without a prompt, the origin of the old organisation, the
// per-user skill, and where the run starts from (a copy-mode or link-mode project's own jig).
//
// Moved from tests/self-update.t.sh (task bash-tests-to-ts-7). The world is self-update-helpers.ts: a bare repository of
// fake releases, the real git, the command in-process, the installer and `jig version` answered by fakes that record the
// call (self-update.test.ts runs the real installers). Rests on adr-20261208-the-machine-wide-install-keeps-one-directory-per-version
// (0.51.2's single checkout is moved in place, the layout beside it is the installer's), adr-20261106-copy-mode-projects-take-released-code-only
// (a pull on a branch names the development channel), adr-20261112-the-pr-review-skill-is-installed-per-user and
// adr-20261118-jig-lives-in-its-own-organisation.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { branchVersion, gitIn, legacyAt, plainCommit, real, release, root, selfUpdate, share, bin, world } from "./self-update-helpers.ts";

const SKIP_WIN = "the install layouts these runs act on are built with symbolic links, which Windows does not give an unprivileged test";
import type { Call, World } from "./self-update-helpers.ts";

const head = (w: World, dir: string): string => gitIn(w, dir, "rev-parse", "HEAD");
const describe = (w: World, dir: string): string => gitIn(w, dir, "describe", "--tags", "--exact-match", "HEAD");
const fetchCall = (calls: readonly Call[]): Call | undefined => calls.find((c) => c.args.includes("fetch") && c.args.includes("--tags") && c.args.includes("origin"));
const pullCall = (calls: readonly Call[]): Call | undefined => calls.find((c) => c.args.includes("pull") && c.args.includes("--ff-only"));

// --- the release channel ------------------------------------------------------------------------------------------

test("a tag older by number or a prerelease tag is never chosen, however the names sort", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.10.0");
  const g = legacyAt(w, "v0.10.0");
  release(w, "0.9.0"); // 0.9.0 sorts after 0.10.0 as text, and is older
  gitIn(w, w.work, "tag", "v0.11.0-rc1");
  gitIn(w, w.work, "push", "-q", "origin", "--tags");
  const before = head(w, g);
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split("\n")[0], "self-update: already current at 0.10.0");
  assert.equal(head(w, g), before, "HEAD stays on the release it was on");
  assert.equal(describe(w, g), "v0.10.0");
});

test("a release that answers another number than its tag is not kept, and a repeat run says so again", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "v0.1.0");
  release(w, "0.3.0", { said: "9.9.9" });
  const before = head(w, g);
  const r = await selfUpdate(w);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.err, "jig: error: self-update: v0.3.0 reports version 9.9.9 (expected 0.3.0); staying at 0.1.0\n");
  assert.equal(head(w, g), before, "the checkout goes back to the release it came from: left on the bad tag, the next run would read it as current");
  const again = await selfUpdate(w);
  assert.equal(again.code, 1, again.out);
  assert.match(again.err, /v0\.3\.0 reports version 9\.9\.9 \(expected 0\.3\.0\); staying at 0\.1\.0/);
  assert.doesNotMatch(again.out, /already current/);
  assert.equal(head(w, g), before);
  // A release that is not there is named with the origin it was looked for at.
  const none = await selfUpdate(w, ["--version", "9.9.9"]);
  assert.deepEqual([none.code, none.err, head(w, g), none.installs.length], [1, `jig: error: self-update: no release v9.9.9 at ${w.bare}\n`, before, 0]);
});

// --- the network never waits for a prompt --------------------------------------------------------------------------

test("the fetch of a release run, and the installer's own, carry no terminal prompt and a batch-mode ssh", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  legacyAt(w, "v0.1.0");
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  const fetched = fetchCall(r.calls);
  assert.ok(fetched !== undefined, "git fetch --tags origin was asked");
  assert.equal(fetched.env?.["GIT_TERMINAL_PROMPT"], "0");
  assert.equal(fetched.env?.["GIT_SSH_COMMAND"], "ssh -o BatchMode=yes");
  assert.equal(r.installs[0]?.env["GIT_TERMINAL_PROMPT"], "0", "the installer inherits it");
});

test("the pull of a branch run and its fetch carry the SSH command of Jig's own tree, not the project's", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "main");
  release(w, "0.2.0");
  fs.writeFileSync(path.join(w.home, ".gitconfig-test"), "[core]\n\tsshCommand = ssh -i /keys/project\n");
  gitIn(w, g, "config", "core.sshCommand", "ssh -i /keys/source");
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  const pulled = pullCall(r.calls);
  assert.ok(pulled !== undefined, "git pull --ff-only was asked");
  assert.equal(pulled.env?.["GIT_TERMINAL_PROMPT"], "0");
  assert.equal(pulled.env?.["GIT_SSH_COMMAND"], "ssh -i /keys/source -o BatchMode=yes");
  assert.equal(fetchCall(r.calls)?.env?.["GIT_SSH_COMMAND"], "ssh -i /keys/source -o BatchMode=yes");
  assert.ok(!JSON.stringify(r.calls).includes("/keys/project"));
});

// --- the branch channel ---------------------------------------------------------------------------------------------

test("a branch checkout is fast-forwarded to a release commit, stays on its branch and does not warn", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "main");
  release(w, "0.2.0");
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0 \([0-9a-f]+\)$/m);
  assert.equal(head(w, g), head(w, w.work), "fast-forwarded to the pushed commit");
  assert.equal(gitIn(w, g, "symbolic-ref", "HEAD"), "refs/heads/main", "still on the branch");
  assert.doesNotMatch(r.out + r.err, /development channel/, "the code is a release's");
  assert.deepEqual(r.installs.map((i) => i.args), [["--runtime-only"]], "Node is placed with the installer of the code now in the root");
});

test("a branch that moved past its release says the number is unchanged and names the development channel on standard error", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "main");
  const before = gitIn(w, g, "rev-parse", "--short", "HEAD");
  plainCommit(w, "unrelated");
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, `a warning is not a failure: ${r.err}`);
  assert.ok(r.out.startsWith(`self-update: source updated, version unchanged at 0.1.0 (${before} -> `), r.out);
  assert.doesNotMatch(r.out, /0\.1\.0\+/, "the update line names the plain number, never the build");
  assert.match(r.err, /^jig: warning: self-update: the global jig is on the development channel \(on branch main at [0-9a-f]{7}\), not a release; copy-mode projects will not take files from it without --unreleased$/m);
  assert.doesNotMatch(r.out, /development channel/, "whatever reads the update line is not handed the warning");
  assert.equal(head(w, g), head(w, w.work));
});

test("a version folder on its branch names the development channel too", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const dir = branchVersion(w);
  plainCommit(w, "unrelated");
  // The installer of the upstream is what brings the folder to the branch's head.
  const r = await selfUpdate(w, [], { installer: () => void gitIn(w, dir, "pull", "-q", "--ff-only") });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: source updated, version unchanged at 0\.1\.0 \(/m);
  assert.match(r.err, /^jig: warning: self-update: the global jig is on the development channel \(on branch main at /m);
  assert.deepEqual(r.installs.map((i) => i.args.slice(0, 2)), [["--repository", w.bare]]);
});

test("a checkout detached at a commit that is no release is refused with nothing moved", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "main");
  fs.writeFileSync(path.join(g, "untagged.txt"), "untagged\n");
  gitIn(w, g, "add", "untagged.txt");
  gitIn(w, g, "commit", "-q", "-m", "untagged");
  gitIn(w, g, "checkout", "-q", "--detach", "HEAD");
  const before = { head: head(w, g), status: gitIn(w, g, "status", "--porcelain") };
  const r = await selfUpdate(w);
  assert.equal(r.code, 1);
  assert.equal(r.err, `jig: error: self-update: detached at a commit that is not a release tag: ${g}\n`);
  assert.deepEqual({ head: head(w, g), status: gitIn(w, g, "status", "--porcelain") }, before, "HEAD and the working tree do not change");
  assert.deepEqual(r.installs, []);
});

test("a branch with no upstream is refused with HEAD where it was", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "main");
  gitIn(w, g, "branch", "--unset-upstream");
  const before = head(w, g);
  const r = await selfUpdate(w);
  assert.equal(r.code, 1);
  assert.equal(r.err, `jig: error: self-update: branch has no upstream; nothing to update from: ${g}\n`);
  assert.equal(head(w, g), before);
  assert.deepEqual(r.installs, []);
});

test("a branch that diverged from its upstream fails the pull without a merge, and an unreachable origin fails the fetch", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "main");
  plainCommit(w, "remote-change");
  fs.writeFileSync(path.join(g, "local.txt"), "local\n");
  gitIn(w, g, "add", "local.txt");
  gitIn(w, g, "commit", "-q", "-m", "local change");
  const before = head(w, g);
  const diverged = await selfUpdate(w);
  assert.notEqual(diverged.code, 0, diverged.out);
  assert.match(diverged.err, /^jig: error: self-update: git pull --ff-only failed$/m);
  assert.equal(head(w, g), before, "HEAD does not move");
  assert.equal(gitIn(w, g, "rev-list", "--parents", "-n1", "HEAD").split(" ").length, 2, "no merge commit: HEAD has one parent");

  gitIn(w, g, "remote", "set-url", "origin", path.join(w.tmp, "does-not-exist.git"));
  const unreachable = await selfUpdate(w);
  assert.notEqual(unreachable.code, 0, unreachable.out);
  assert.match(unreachable.err, /^jig: error: self-update: git fetch --tags origin failed$/m);
  assert.equal(head(w, g), before);
  assert.deepEqual(unreachable.installs, []);
});

// --- what a checkout with changes, or no checkout, is refused for ---------------------------------------------------

test("a tracked change, an untracked file, and an untracked file hidden by git's own configuration all refuse the run untouched", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  const g = legacyAt(w, "v0.1.0");
  const before = head(w, g);
  const refused = (r: Awaited<ReturnType<typeof selfUpdate>>): void => {
    assert.equal(r.code, 1, r.out);
    assert.equal(r.err, `jig: error: self-update: framework checkout has uncommitted changes; commit or stash before self-update: ${g}\n`);
    assert.equal(head(w, g), before, "HEAD must not move");
    assert.deepEqual(r.installs, []);
  };
  const version = path.join(g, "scripts", "lib", "version.sh");
  fs.appendFileSync(version, "# dirty\n");
  refused(await selfUpdate(w));
  assert.match(fs.readFileSync(version, "utf8"), /# dirty/, "the change is still there");
  gitIn(w, g, "checkout", "--", "scripts/lib/version.sh");

  fs.writeFileSync(path.join(g, "scratch.txt"), "scratch\n");
  refused(await selfUpdate(w));
  assert.ok(fs.existsSync(path.join(g, "scratch.txt")));

  // status.showUntrackedFiles=no makes a plain `git status --porcelain` print nothing for it: the check must not inherit that.
  gitIn(w, g, "config", "status.showUntrackedFiles", "no");
  refused(await selfUpdate(w));
});

test("a global jig that is no git checkout, or sits inside another worktree, is not a machine-wide install", { skip: real ? false : SKIP_WIN }, async (t) => {
  const refusal = (g: string): string => `jig: error: self-update: the global jig at ${g} is not a machine-wide install; update that checkout with git, or install a release with install.sh\n`;
  const tree = (w: World, dir: string): void => {
    for (const rel of ["skills/.keep", "templates/.keep", "scripts/jig", "scripts/lib/version.sh"]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), rel.endsWith("version.sh") ? 'JIG_VERSION="0.1.0"\n' : "#!/usr/bin/env bash\n", { mode: 0o755 });
    }
    fs.mkdirSync(bin(w), { recursive: true });
    fs.symlinkSync(path.join(dir, "scripts", "jig"), path.join(bin(w), "jig"));
  };

  const plain = world(t);
  tree(plain, root(plain));
  const none = await selfUpdate(plain);
  assert.equal(none.code, 1);
  assert.equal(none.err, refusal(fs.realpathSync(root(plain))));
  assert.deepEqual(none.installs, []);

  const nested = world(t);
  fs.mkdirSync(share(nested), { recursive: true });
  gitIn(nested, share(nested), "init", "-q", "-b", "main", ".");
  tree(nested, root(nested));
  const inside = await selfUpdate(nested);
  assert.equal(inside.code, 1);
  assert.equal(inside.err, refusal(fs.realpathSync(root(nested))));
  assert.deepEqual(inside.installs, []);
});

// --- the origin an install made before the move still has -----------------------------------------------------------

test("an origin of the old organisation is repointed with its transport kept, once, and any other is left alone", { skip: real ? false : SKIP_WIN }, async (t) => {
  // No network: the checkout's own url.<bare>.insteadOf sends the GitHub address to the local bare repository, and the raw
  // remote.origin.url shows what self-update wrote.
  const point = (w: World, g: string, url: string, served: string): void => {
    gitIn(w, g, "config", `url.${w.bare}.insteadOf`, served);
    gitIn(w, g, "remote", "set-url", "origin", url);
  };
  const url = (w: World, g: string): string => gitIn(w, g, "config", "--get", "remote.origin.url");

  const https = world(t);
  release(https, "0.1.0");
  const gh = legacyAt(https, "v0.1.0");
  point(https, gh, "https://github.com/fapost-lab/jig.git", "https://github.com/fapost-jig/jig.git");
  release(https, "0.2.0");
  const a = await selfUpdate(https);
  assert.equal(a.code, 0, a.err);
  assert.ok(a.out.includes("self-update: origin moved: https://github.com/fapost-lab/jig.git -> https://github.com/fapost-jig/jig.git\n"), a.out);
  assert.match(a.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.equal(url(https, gh), "https://github.com/fapost-jig/jig.git");

  const ssh = world(t);
  release(ssh, "0.1.0");
  // A folder of versions/, today's layout: its origin moves too.
  const gs = branchVersion(ssh);
  point(ssh, gs, "git@github.com:fapost-lab/jig.git", "git@github.com:fapost-jig/jig.git");
  release(ssh, "0.2.0");
  const b = await selfUpdate(ssh);
  assert.equal(b.code, 0, b.err);
  assert.ok(b.out.includes("self-update: origin moved: git@github.com:fapost-lab/jig.git -> git@github.com:fapost-jig/jig.git\n"), b.out);
  assert.equal(url(ssh, gs), "git@github.com:fapost-jig/jig.git");
  const again = await selfUpdate(ssh);
  assert.equal(again.code, 0, again.err);
  assert.doesNotMatch(again.out, /origin moved/, "a repointed origin is not moved again");

  const other = world(t);
  release(other, "0.1.0");
  const go = legacyAt(other, "v0.1.0");
  point(other, go, "https://github.com/someone/jig.git", "https://github.com/someone/jig.git");
  const c = await selfUpdate(other);
  assert.equal(c.code, 0, c.err);
  assert.doesNotMatch(c.out, /origin moved/);
  assert.equal(url(other, go), "https://github.com/someone/jig.git");
});

// --- the per-user skill ---------------------------------------------------------------------------------------------

test("the jig-pr-review skill is linked for a runtime that has none and a foreign one is left alone", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "v0.1.0");
  release(w, "0.2.0");
  fs.mkdirSync(path.join(w.home, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(w.home, ".codex"), { recursive: true });
  const mine = path.join(w.home, ".agents", "skills", "jig-pr-review");
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, "SKILL.md"), "mine\n");
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  const linked = path.join(w.home, ".claude", "skills", "jig-pr-review");
  assert.ok(r.out.includes(`pr-review skill: linked ${linked}\n`), r.out);
  assert.ok(r.out.includes(`pr-review skill: left alone ${mine} (not installed by Jig)\n`), r.out);
  assert.ok(fs.lstatSync(linked).isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(linked, "SKILL.md"), "utf8"), "skill of 0.2.0\n", "the link reaches the release now in the root");
  assert.equal(fs.realpathSync(linked), path.join(g, "skills", "jig-pr-review"));
  assert.equal(fs.readFileSync(path.join(mine, "SKILL.md"), "utf8"), "mine\n");
});

// --- where the run starts from --------------------------------------------------------------------------------------

/** One hash of every file under `dir`, with its path: what a copy-mode project's installed files are, before and after. */
function digest(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${path.relative(dir, p)}\n${fs.readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out.join("\n--\n");
}

test("a copy-mode project's own jig updates the global one and leaves the project's files pinned", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "v0.1.0");
  // The installed copy of a project that took 0.1.0: its scripts, never read by a run that acts on the global jig.
  const scripts = path.join(w.tmp, "project", ".ai", "scripts");
  fs.mkdirSync(path.join(scripts, "lib"), { recursive: true });
  fs.writeFileSync(path.join(scripts, "jig"), "#!/usr/bin/env bash\n", { mode: 0o755 });
  fs.writeFileSync(path.join(scripts, "lib", "version.sh"), 'JIG_VERSION="0.1.0"\n');
  const pinned = digest(scripts);
  release(w, "0.2.0");
  const r = await selfUpdate(w, [], { lib: path.join(scripts, "lib") });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.doesNotMatch(r.err, /handing the run/, "nothing newer to hand the run to");
  assert.equal(describe(w, g), "v0.2.0", "the global jig moved");
  assert.equal(digest(scripts), pinned, "a copy-mode project's files must stay pinned until jig upgrade");
});

test("a link-mode project's jig is the global one: the run acts directly and the project sees the new release", { skip: real ? false : SKIP_WIN }, async (t) => {
  const w = world(t);
  release(w, "0.1.0");
  const g = legacyAt(w, "v0.1.0");
  const ai = path.join(w.tmp, "project", ".ai");
  fs.mkdirSync(ai, { recursive: true });
  fs.symlinkSync(path.join(g, "scripts"), path.join(ai, "scripts"));
  assert.equal(fs.realpathSync(path.join(ai, "scripts", "jig")), path.join(g, "scripts", "jig"), "link mode resolves to the same executable as the global");
  release(w, "0.2.0");
  const r = await selfUpdate(w, [], { lib: path.join(ai, "scripts", "lib") });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.doesNotMatch(r.err, /handing the run/);
  assert.match(fs.readFileSync(path.join(ai, "scripts", "lib", "version.sh"), "utf8"), /JIG_VERSION="0\.2\.0"/);
});
