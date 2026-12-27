// Which installer `jig self-update` runs, with which arguments, and what the run says, per layout of the global jig
// (core/install/self-update.ts; convention-test-layers, layer 2): one directory per version, and 0.51.2's single checkout, moved in
// place. The world is self-update-helpers.ts: a network of fake releases, the real git, an installer that records its call. What a
// checkout is refused for is self-update-checkout.test.ts, whom a run is refused or handed to self-update-global.test.ts; the real
// installer is run by scenario/self-update*.test.ts.
// Rests on adr-20261208-the-machine-wide-install-keeps-one-directory-per-version.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { answers, bin, gitIn, legacyAt, machine, real, release, root, selfUpdate, versionAt } from "./self-update-helpers.ts";
import type { Result, World } from "./self-update-helpers.ts";

const skip = real ? false : "the install layouts these runs act on are built with symbolic links, which Windows does not give an unprivileged test";
type T = { after(fn: () => void): void };

/** A machine on the network of two releases, 0.1.0 and 0.2.0. */
const two = (t: T): World =>
  machine(t, "two", (w) => {
    release(w, "0.1.0", { jig: answers("0.1.0") });
    release(w, "0.2.0", { jig: answers("0.2.0") });
  });

/** Each installer that ran: the release whose it is, then its arguments. */
const ran = (r: Result): string[] => r.installs.map((i) => [i.of, ...i.args].join(" "));
const at = (w: World, dir: string): string => gitIn(w, dir, "describe", "--tags", "--exact-match", "HEAD");
const link = (w: World): string => fs.readlinkSync(path.join(bin(w), "jig"));

test("the installer of the newer release runs: forward the target's, and on the newest already the current one's", { skip }, async (t) => {
  const w = two(t);
  versionAt(w, "v0.1.0");
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "self-update: updated 0.1.0 -> 0.2.0\n");
  assert.deepEqual(ran(r), [`0.2.0 --repository ${w.bare} --ref v0.2.0 --no-path`], "the explicit arguments and no directories");
  assert.deepEqual(fs.readdirSync(w.scratch), [], "the installer was taken into a directory that is gone");

  const newest = two(t);
  versionAt(newest, "v0.2.0");
  const same = await selfUpdate(newest);
  assert.equal(same.code, 0, same.err);
  assert.equal(same.out, "self-update: already current at 0.2.0\n");
  assert.deepEqual(ran(same), [`0.2.0 --repository ${newest.bare} --ref v0.2.0 --no-path`]);
});

test("--version goes back with the installer of the CURRENT version, not the old release's", { skip }, async (t) => {
  const w = two(t);
  versionAt(w, "v0.2.0");
  const r = await selfUpdate(w, ["--version", "v0.1.0"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "self-update: moved back 0.2.0 -> 0.1.0\n");
  assert.deepEqual(ran(r), [`0.2.0 --repository ${w.bare} --ref v0.1.0 --no-path`]);
});

test("an installer that fails is the run's failure: its status, whose it was, and no word of an update", { skip }, async (t) => {
  const w = two(t);
  versionAt(w, "v0.1.0");
  const r = await selfUpdate(w, [], { installer: () => 3 });
  assert.equal(r.code, 3);
  assert.equal(r.err, "jig: error: self-update: the installer of v0.2.0 failed; it put back what it had changed\n");
  assert.equal(r.out, "");
  assert.deepEqual(fs.readdirSync(w.scratch), []);
});

test("an install in directories of its own is given them", { skip }, async (t) => {
  const w = two(t);
  const place = { root: path.join(w.tmp, "opt", "jig"), bin: path.join(w.tmp, "opt", "bin") };
  versionAt(w, "v0.1.0", place);
  const r = await selfUpdate(w, [], { env: { PATH: place.bin } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(ran(r), [`0.2.0 --repository ${w.bare} --ref v0.2.0 --no-path --install-dir ${place.root} --bin-dir ${place.bin}`]);
});

test("a version on a branch is brought forward with the installer of its upstream, and is named by the branch when its code declares none", { skip }, async (t) => {
  const w = machine(t, "branch", (n) => {
    release(n, "0.0.1", { untagged: true, undeclared: true });
    release(n, "0.0.2", { untagged: true, undeclared: true });
  });
  const dir = versionAt(w, "main");
  const head = (): string => gitIn(w, dir, "rev-parse", "--short", "HEAD");
  const upstream = head();
  gitIn(w, dir, "reset", "-q", "--hard", "HEAD~1");
  const before = head();
  // The installer is what brings the folder to the branch's head.
  const r = await selfUpdate(w, [], { installer: () => void gitIn(w, dir, "pull", "-q", "--ff-only") });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `self-update: source updated, version unchanged at main (${before} -> ${upstream})\n`);
  assert.deepEqual(ran(r), [`0.0.2 --repository ${w.bare} --ref main --no-path`], "the upstream's code, not the folder's");
  const again = await selfUpdate(w);
  assert.equal(again.out, `self-update: already current at main (${upstream})\n`);
});

test("0.51.2's single checkout is moved in place, never renamed, and the release now in it places Node there", { skip }, async (t) => {
  const w = two(t);
  const g = legacyAt(w, "v0.1.0");
  // A runtime/ git ignores is no change of the checkout.
  fs.mkdirSync(path.join(g, "runtime"));
  fs.writeFileSync(path.join(g, "runtime", ".jig-runtime"), "x\n");
  fs.appendFileSync(path.join(g, ".git", "info", "exclude"), "/runtime\n");
  const r = await selfUpdate(w, [], { probe: true });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.equal(at(w, g), "v0.2.0", "the root itself is at the release");
  assert.equal(fs.existsSync(path.join(root(w), "versions")), false);
  assert.equal(link(w), "../share/jig/scripts/jig", "the link is not touched");
  assert.deepEqual(ran(r), ["0.2.0 --runtime-only"]);
  assert.deepEqual(fs.readdirSync(w.scratch), []);

  const again = await selfUpdate(w);
  assert.match(again.out, /^self-update: already current at 0\.2\.0$/m);
  assert.deepEqual(ran(again), ["0.2.0 --runtime-only"], "an already current root still gets its Node");

  const back = await selfUpdate(w, ["--version", "0.1.0"]);
  assert.equal(back.code, 0, back.err);
  assert.match(back.out, /^self-update: moved back 0\.2\.0 -> 0\.1\.0$/m);
  assert.equal(at(w, g), "v0.1.0");
  assert.deepEqual(ran(back), [], "an older release is asked for no Node");
});
