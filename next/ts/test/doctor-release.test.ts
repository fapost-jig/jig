// The newest-release check of `jig doctor` (core/doctor `checkLatestRelease`, core/release.ts `checkNewestRelease`): the machine-wide
// jig is a git checkout whose origin is asked for its newest release tag, and the answer is one of five lines: a newer release,
// up to date, origin unreachable, origin silent past its budget, no origin or no release tag. Every origin is a local bare
// repository, so no scenario touches the network.
//
// Moved from tests/doctor.t.sh (task bash-tests-to-ts-7). The stalled `git ls-remote` a stub `git` stood in for is the process
// runner's own `timedOut` answer, and the test asserts the budget it was given (RELEASE_CHECK_TIMEOUT seconds).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { RELEASE_CHECK_TIMEOUT } from "../src/core/release.ts";
import { tmpDir } from "./helpers.ts";
import { doctorIn } from "./doctor-helpers.ts";
import { onPath, stubGlobal } from "./status-head-helpers.ts";
import { git } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const VERSION = (v: string): string => `JIG_VERSION="${v}"`;

/** The machine-wide jig at `version` (a released checkout of its own), and the run options whose PATH reaches it. */
function global(t: TestCtx, version = "0.1.0"): { root: string; o: ReturnType<typeof onPath> } {
  const g = stubGlobal(t, VERSION(version));
  return { root: g.root, o: onPath(g.path) };
}

/** A bare repository `root`'s main branch and tags are pushed to, set as its origin. */
function withUpstream(t: TestCtx, root: string): string {
  const upstream = tmpDir(t);
  git(upstream, "init", "-q", "--bare", ".");
  git(upstream, "symbolic-ref", "HEAD", "refs/heads/main");
  git(root, "remote", "add", "origin", upstream);
  git(root, "push", "-q", "origin", "main", "--tags");
  return upstream;
}

const latest = (out: string): string => out.split("\n").filter((l) => l.includes("latest release")).join("\n");

test("a newer release at origin is a warning that names both versions and the fix", async (t) => {
  const { root, o } = global(t);
  const upstream = withUpstream(t, root);
  // The newer release is pushed from a second clone, so the checkout doctor reads is never itself touched.
  const newer = tmpDir(t);
  git(newer, "clone", "-q", upstream, ".");
  fs.writeFileSync(path.join(newer, "scripts", "lib", "version.sh"), `${VERSION("0.2.0")}\n`);
  git(newer, "add", "-A");
  git(newer, "commit", "-q", "--no-verify", "-m", "v0.2.0");
  git(newer, "tag", "-a", "v0.2.0", "-m", "v0.2.0");
  git(newer, "push", "-q", "origin", "main", "--tags");

  const r = await doctorIn(tmpDir(t), o);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("warn  latest release: v0.2.0 available (this checkout: v0.1.0)"), r.out);
  assert.ok(r.out.includes("fix: jig self-update, then jig upgrade"), r.out);
});

test("the newest release being this checkout's is an ok line", async (t) => {
  const { root, o } = global(t);
  withUpstream(t, root);
  const r = await doctorIn(tmpDir(t), o);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^ok {4}latest release: up to date \(v0\.1\.0\)$/m);
});

test("an origin that cannot be reached, one with no release tag and a checkout with no origin are each told apart from up to date", async (t) => {
  const { root, o } = global(t);
  git(root, "remote", "add", "origin", path.join(root, "does-not-exist.git"));
  const unreachable = await doctorIn(tmpDir(t), o);
  assert.equal(unreachable.code, 0, unreachable.err);
  assert.match(unreachable.out, /^warn {2}latest release: could not check: git ls-remote origin failed$/m);
  assert.match(unreachable.out, /^ {6}fix: check network access and the origin remote at /m);
  assert.ok(!unreachable.out.includes("up to date"), unreachable.out);
  assert.ok(!/latest release: v/.test(unreachable.out), unreachable.out);

  const empty = tmpDir(t);
  git(empty, "init", "-q", "--bare", ".");
  git(root, "remote", "set-url", "origin", empty);
  assert.ok(latest((await doctorIn(tmpDir(t), o)).out).includes("could not check: origin has no release tag"));

  git(root, "remote", "remove", "origin");
  assert.ok(latest((await doctorIn(tmpDir(t), o)).out).includes("could not check: no origin remote at "));
});

test("a git ls-remote that never answers is given the budget and reported as not answering, not waited for", async (t) => {
  const { root, o } = global(t);
  git(root, "remote", "add", "origin", path.join(root, "unreachable.git"));
  const budgets: Array<number | undefined> = [];
  const r = await doctorIn(tmpDir(t), {
    ...o,
    wrapExec: (inner) => (cmd, args, opts) => {
      if (cmd === "git" && args.includes("ls-remote")) {
        budgets.push(opts?.timeoutMs);
        return Promise.resolve({ code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: true });
      }
      return inner(cmd, args, opts);
    },
  });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`warn  latest release: could not check: origin did not answer within ${RELEASE_CHECK_TIMEOUT}s`), r.out);
  assert.deepEqual(budgets, [RELEASE_CHECK_TIMEOUT * 1000]);
});
