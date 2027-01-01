// A refusal in the middle of a write moves no branch (adr-20261104-a-write-goes-in-jigs-own-tree): a person who switches
// to the branch mid-write, and a writer overtaken at the claim.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { revisionRead } from "../src/core/storage/revision.ts";
import { BRANCH, clone, mergedAndMovedOn } from "./writes-kit.ts";
import type { CoreCtxOpts } from "./kit.ts";
import { git } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

/** `fire` once, the first time the write asks origin about its branches: after it looked for a holder, before it acts. */
function inTheWindow(fire: () => void): { wrapExec: NonNullable<CoreCtxOpts["wrapExec"]>; fired: () => boolean } {
  let fired = false;
  return {
    fired: () => fired,
    wrapExec: (inner) => (cmd, args, o) => {
      if (cmd === "git" && args.includes("ls-remote") && !fired) {
        fired = true;
        fire();
      }
      return inner(cmd, args, o);
    },
  };
}

test("a person switching to the branch mid-write keeps it where it was, and the write is refused", async (t) => {
  const c = clone(t);
  const old = mergedAndMovedOn(c);
  const person = tmpDir(t);
  fs.rmSync(person, { recursive: true, force: true });
  c.git("worktree", "add", "-q", "--detach", person, "HEAD");
  t.after(() => fs.rmSync(person, { recursive: true, force: true }));
  const w = inTheWindow(() => git(person, "switch", "-q", BRANCH));

  const r = await c.opened("main", { wrapExec: w.wrapExec });

  assert.ok(w.fired());
  assert.equal(r.code, "branch-checked-out", r.message);
  assert.equal(git(person, "symbolic-ref", "--short", "HEAD").trim(), BRANCH);
  assert.equal(c.rev(BRANCH), old);
});

test("a write overtaken at the claim leaves the branch where it was, and no tree", async (t) => {
  const c = clone(t);
  const old = mergedAndMovedOn(c);
  const revision = String(revisionRead(c.dir));
  const w = inTheWindow(() => {
    fs.mkdirSync(path.join(c.dir, ".ai/runtime/revision"), { recursive: true });
    fs.writeFileSync(path.join(c.dir, ".ai/runtime/revision/99999999999"), "");
  });

  // The whole command: it is the one that hands `--revision` on and claims the clone before it writes.
  const r = await c.add("Second", { revision, wrapExec: w.wrapExec });

  assert.ok(w.fired());
  assert.equal(r.code, "stale-revision", r.message);
  assert.equal(c.rev(BRANCH), old);
  c.gone();
});
