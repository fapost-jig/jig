// Which global jig `jig self-update` acts on, and what a failed or an old release leaves (core/install/self-update.ts;
// convention-test-layers, layer 2): a run is handed to a newer jig that has a port, a checkout of someone's own is refused, a release
// that does not answer is not kept, and one whose installer knows no Node step alone is not asked for it. The world is
// self-update-helpers.ts; the installers that run otherwise are self-update-installs.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { answers, bin, gitIn, legacyAt, machine, real, release, root, selfUpdate, versionAt, world } from "./self-update-helpers.ts";
import type { World } from "./self-update-helpers.ts";

const skip = real ? false : "the install layouts these runs act on are built with symbolic links, which Windows does not give an unprivileged test";
type T = { after(fn: () => void): void };

const two = (t: T): World =>
  machine(t, "two", (w) => {
    release(w, "0.1.0");
    release(w, "0.2.0");
  });
const at = (w: World, dir: string): string => gitIn(w, dir, "describe", "--tags", "--exact-match", "HEAD");

// --- the hand-off to a newer global jig ---------------------------------------------------------------------------

/** The newer jig's launcher: it writes what it was given to $STUB_OUT and exits 7; not a byte on a stream, which is the test's own. */
const STUB = `require("node:fs").writeFileSync(process.env.STUB_OUT, JSON.stringify({ argv: process.argv.slice(2), handed: process.env.JIG_SELF_UPDATE_HANDED_OFF }));
process.exit(7);
`;

/** The global jig's folder at release 0.1.0, its code declaring 9.9.9 with a port that is STUB; and the older jig that runs. */
function newerGlobal(t: T): { w: World; g: string; lib: string; env: Record<string, string>; given(): unknown } {
  const w = two(t);
  const g = versionAt(w, "v0.1.0");
  fs.writeFileSync(path.join(g, "scripts", "lib", "version.sh"), 'JIG_VERSION="9.9.9"\n');
  fs.writeFileSync(path.join(g, "scripts", "jig"), STUB);
  fs.writeFileSync(path.join(g, "scripts", "jig.mjs"), "");
  const lib = path.join(w.tmp, "running", "scripts", "lib");
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(path.join(lib, "version.sh"), 'JIG_VERSION="0.0.5"\n');
  const out = path.join(w.tmp, "given.json");
  return { w, g, lib, env: { STUB_OUT: out }, given: () => (fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : undefined) };
}

test("a newer global jig with a port is given the run, and its exit status is the command's", { skip }, async (t) => {
  const { w, g, lib, env, given } = newerGlobal(t);
  const r = await selfUpdate(w, ["--version", "0.1.0"], { lib, env });
  assert.equal(r.code, 7);
  assert.deepEqual(given(), { argv: ["self-update", "--version", "0.1.0"], handed: "0.0.5" }, "marked with the version of the jig that handed it over");
  assert.equal(r.err, `self-update: this jig is 0.0.5; handing the run to 9.9.9 from ${g}\n`);
  assert.deepEqual([r.installs, r.calls], [[], []], "this run changed nothing");
});

test("a run handed over already works where it is, and a newer global jig without a port is never given the run", { skip }, async (t) => {
  const { w, g, lib, env, given } = newerGlobal(t);
  const here = async (more: Record<string, string>): Promise<void> => {
    const r = await selfUpdate(w, [], { lib, env: { ...env, ...more } });
    assert.equal(r.code, 0, r.err);
    assert.equal(given(), undefined);
    assert.doesNotMatch(r.err, /handing the run/);
    assert.match(r.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
    assert.equal(r.installs.length, 1);
  };
  await here({ JIG_SELF_UPDATE_HANDED_OFF: "0.0.1" });
  fs.rmSync(path.join(g, "scripts", "jig.mjs"));
  await here({});
});

// --- a global jig that is no install ---------------------------------------------------------------------------------

test("no global jig on the PATH is refused with the way to install one", { skip }, async (t) => {
  const r = await selfUpdate(two(t));
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: self-update: no global jig on PATH; install it with: curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash\n");
  assert.deepEqual(r.calls, []);
});

test("a checkout of someone's own is refused and left as it was, one in a directory called versions/ too", { skip }, async (t) => {
  for (const [place, ref] of [["dev", "main"], ["work/versions/dev", "v0.1.0"]] as const) {
    const w = two(t);
    const dev = path.join(w.tmp, place);
    fs.mkdirSync(path.dirname(dev), { recursive: true });
    fs.mkdirSync(bin(w), { recursive: true });
    gitIn(w, w.tmp, "clone", "-q", "--branch", ref, w.bare, dev);
    fs.symlinkSync(path.join(dev, "scripts", "jig"), path.join(bin(w), "jig"));
    const head = gitIn(w, dev, "rev-parse", "HEAD");
    const r = await selfUpdate(w);
    assert.equal(r.code, 1, place);
    assert.equal(r.err, `jig: error: self-update: the global jig at ${dev} is not a machine-wide install; update that checkout with git, or install a release with install.sh\n`);
    assert.deepEqual([gitIn(w, dev, "rev-parse", "HEAD"), gitIn(w, dev, "status", "--porcelain")], [head, ""], place);
    assert.deepEqual(fs.readdirSync(path.dirname(dev)).filter((n) => /^(dev|versions|\d)/.test(n)), ["dev"], "nothing is installed beside it");
    assert.equal(fs.existsSync(root(w)), false);
    assert.deepEqual(r.installs, []);
  }
});

// --- a release that does not answer, and one from before the Node step -------------------------------------------------

test("a release whose jig fails is not kept, whatever it printed: 0.51.2's checkout goes back to its release, or to its branch", { skip }, async (t) => {
  const silent = (n: World): void => {
    release(n, "0.1.0");
    release(n, "0.2.0", { jig: answers("0.2.0", 1) });
  };
  const w = machine(t, "silent", silent);
  const g = legacyAt(w, "v0.1.0");
  const r = await selfUpdate(w, [], { probe: true });
  assert.equal(r.code, 1, r.out);
  assert.equal(r.err, "jig: error: self-update: v0.2.0 reports version unknown (expected 0.2.0); staying at 0.1.0\n");
  assert.equal(at(w, g), "v0.1.0");
  assert.deepEqual(r.installs, []);

  gitIn(w, g, "checkout", "-q", "-B", "main", "v0.1.0");
  const branch = await selfUpdate(w, ["--version", "0.2.0"], { probe: true });
  assert.equal(branch.code, 1, branch.out);
  assert.equal(gitIn(w, g, "symbolic-ref", "--short", "HEAD"), "main", "on its branch again");
  assert.equal(at(w, g), "v0.1.0");
});

test("a release whose installer knows no --runtime-only (0.51.2) is not asked to place Node", { skip }, async (t) => {
  const w = world(t);
  release(w, "0.1.0", { installSh: "#!/usr/bin/env bash\nexit 2\n" });
  legacyAt(w, "v0.1.0");
  const r = await selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: already current at 0\.1\.0$/m);
  assert.deepEqual(r.installs, [], "its installer is not run");
  assert.doesNotMatch(r.err, /could not place Node/);
});
