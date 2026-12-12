// The clone's revision as every --json read reports it (core/storage/revision.ts: jig_revision_read, jig_revision_bump,
// jig_revision_claim of scripts/lib/common.sh) and the writes that raise it. Moved from tests/json.t.sh (task
// bash-tests-to-ts-7). Rests on adr-20261016-the-clone-revision-is-a-claimed-name (one counter per clone, the highest
// numeric name; a raise claims the next one by an exclusive create), adr-20261023-a-claim-is-an-exclusive-create and
// adr-20261019-the-queue-is-one-file-written-against-a-revision (a claim stands only on the revision the caller read).
// A stall between a scan and a claim cannot be staged in-process but through the clock the port reads in between: a
// seed is the clock's seconds, and the clock here makes the other writer's claim at that moment.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Clock } from "../src/core/clock.ts";
import { fixedClock } from "../src/core/clock.ts";
import { KEEP, revisionBump, revisionClaim, revisionDir, revisionRead } from "../src/core/storage/revision.ts";
import { packageRoot, makeProject, tmpDir } from "./helpers.ts";
import { jig, taskProject } from "./task-helpers.ts";

const NOW = 1790000000;
const clock = fixedClock(NOW);

function project(t: { after(fn: () => void): void }): { root: string; dir: string } {
  const root = makeProject(tmpDir(t));
  return { root, dir: revisionDir(root) };
}

const names = (dir: string): string => fs.readdirSync(dir).sort().join(" ");

/** A clock whose first reading first runs `before`: the other writer's claim, made while this one stalled after its scan. */
function stalledClock(seconds: number, before: () => void): Clock {
  let done = false;
  return {
    epoch: () => {
      if (!done) {
        done = true;
        before();
      }
      return seconds;
    },
  };
}

test("the revision is zero before the first write; a first raise seeds with the time and each next one counts", (t) => {
  const { root, dir } = project(t);
  assert.equal(revisionRead(root), 0);
  assert.equal(revisionBump(root, clock).raised, true);
  assert.equal(revisionRead(root), NOW, "the seed is the time, so a counter lost with .ai/runtime starts again above any value a consumer still holds");
  assert.equal(revisionBump(root, clock).raised, true);
  assert.equal(revisionRead(root), NOW + 1);
  assert.equal(names(dir), `${NOW} ${NOW + 1}`);
});

test("a counter lost with .ai/runtime reads 0 and starts again above the lost one", (t) => {
  const { root, dir } = project(t);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "5"), "");
  assert.equal(revisionRead(root), 5);
  fs.rmSync(dir, { recursive: true });
  assert.equal(revisionRead(root), 0);
  revisionBump(root, clock);
  assert.ok(revisionRead(root) > 5, "the counter did not come round again");
});

test("two names at once read as the highest, and the next raise goes above it", (t) => {
  const { root, dir } = project(t);
  fs.mkdirSync(dir, { recursive: true });
  for (const n of ["7", "12"]) fs.writeFileSync(path.join(dir, n), "");
  assert.equal(revisionRead(root), 12);
  revisionBump(root, clock);
  assert.equal(revisionRead(root), 13);
});

test("leftovers (directories of the first version, a name that is no number) never change what is read; the next raise clears those more than 16 below it", (t) => {
  const { root, dir } = project(t);
  for (const n of ["10", "11", "40", "45"]) fs.mkdirSync(path.join(dir, n), { recursive: true });
  fs.writeFileSync(path.join(dir, "20"), "");
  fs.writeFileSync(path.join(dir, "notes"), "");
  assert.equal(revisionRead(root), 45);
  revisionBump(root, clock);
  assert.equal(revisionRead(root), 46);
  // 10, 11 and the file 20 are more than 16 below 46; 40 stays, and so does what is no number.
  assert.equal(names(dir), "40 45 46 notes");
  assert.ok(fs.statSync(path.join(dir, "46")).isFile(), "a claim is a file now (adr-20261023-a-claim-is-an-exclusive-create)");
});

test("a seed made stale by a stall is withdrawn and made again above the counter that ran ahead of the clock", (t) => {
  const { root, dir } = project(t);
  const ahead = NOW + 1000;
  // This writer found the directory empty and stalled before it seeded; meanwhile the counter ran ahead of the clock.
  const stalled = stalledClock(NOW, () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, String(ahead)), "");
  });
  assert.equal(revisionBump(root, stalled).raised, true);
  assert.equal(revisionRead(root), ahead + 1);
  assert.equal(names(dir), `${ahead} ${ahead + 1}`, "the stale seed left nothing behind");
});

test("no increment is lost to writers racing in separate processes", async (t) => {
  const WRITERS = 3;
  const BUMPS = 30;
  const BASE = 100;
  const { root, dir } = project(t);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, String(BASE)), "");
  const writer = path.join(packageRoot, "test", "json-revision-writer.ts");
  const runs = Array.from(
    { length: WRITERS },
    () =>
      new Promise<{ code: number | null; err: string }>((resolve) => {
        const p = spawn(process.execPath, [writer, root, String(BUMPS)], { stdio: ["ignore", "ignore", "pipe"] });
        let err = "";
        p.stderr.on("data", (d: Buffer) => (err += d.toString()));
        p.on("close", (code) => resolve({ code, err }));
      }),
  );
  for (const r of await Promise.all(runs)) assert.deepEqual([r.code, r.err], [0, ""]);
  // The count as a reader sees it: leftovers below it are clutter the design accepts, not part of the answer.
  // No increment is lost, so at least base + all raises. An extra one is the direction adr-20261016 accepts: a writer
  // stalled between its claim and its rescan while the other two raise more than KEEP times takes its counted claim for
  // stale and claims again (seen on macOS CI, run 49032565237: 191). Each extra needs more than KEEP raises of the others
  // inside one writer's stall, so this bound still catches a raise that counts twice every time. The writers themselves
  // check that each raise is seen by a reader, which is exact under any schedule.
  const floor = BASE + WRITERS * BUMPS;
  const got = revisionRead(root);
  assert.ok(got >= floor, `an increment was lost: ${got} < ${floor}`);
  const extraAtMost = WRITERS * Math.floor((WRITERS * BUMPS) / (KEEP + 1));
  assert.ok(got <= floor + extraAtMost, `counted too often: ${got}`);
});

// --- the claim (adr-20261019-the-queue-is-one-file-written-against-a-revision) -------------------------------------------

test("a claim stands only on the revision the caller read", (t) => {
  const { root, dir } = project(t);
  fs.mkdirSync(path.join(dir, "100"), { recursive: true });
  // 99: stale (100 is above it); 100: claims 101; 100 again: 101 is taken.
  assert.equal(revisionClaim(root, clock, 99), "stale");
  assert.equal(revisionClaim(root, clock, 100), "claimed");
  assert.equal(revisionClaim(root, clock, 100), "stale");
  assert.equal(revisionRead(root), 101);
  assert.equal(names(dir), "100 101", "nothing but what was there and 101");
});

test("a claim is stale when the revision read is gone: a cleared name, a revision above the clone's, a counter lost with .ai/runtime", (t) => {
  const { root, dir } = project(t);
  fs.mkdirSync(path.join(dir, "300"), { recursive: true });
  assert.equal(revisionClaim(root, clock, 250), "stale");
  assert.equal(revisionClaim(root, clock, 300), "claimed");
  assert.equal(names(dir), "300 301");
  // A revision above the clone's claims nothing: the counter never goes up past a name nobody counted, nor down.
  assert.equal(revisionClaim(root, clock, 400), "stale");
  assert.equal(revisionRead(root), 301);
  assert.equal(names(dir), "300 301");
  // A counter lost with .ai/runtime: a claim of what was read is stale, a claim of 0 takes the time.
  fs.rmSync(dir, { recursive: true });
  assert.equal(revisionClaim(root, clock, 301), "stale");
  assert.equal(revisionClaim(root, clock, 0), "claimed");
  assert.equal(revisionRead(root), NOW, "revision 0 claims the time, the seed a first raise would make");
  // And 0 is stale once anything was written.
  assert.equal(revisionClaim(root, clock, 0), "stale");
  assert.equal(names(dir), String(NOW));
});

test("a claim of 0 stands only alone: another writer's seed of the second before makes it stale, and stays as the highest name", (t) => {
  const { root, dir } = project(t);
  const other = stalledClock(NOW, () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, String(NOW - 1)), "");
  });
  assert.equal(revisionClaim(root, other, 0), "stale");
  assert.equal(revisionRead(root), NOW);
  assert.equal(names(dir), `${NOW - 1} ${NOW}`);
});

// --- what raises it ---------------------------------------------------------------------------------------------------------

test("every Jig write raises the revision, a read and a file written by hand never do, and the --json read reports it", async (t) => {
  const dir = taskProject(t);
  const at = (): number => revisionRead(dir);
  assert.equal(at(), 0);
  const run = async (argv: string[], stdin = ""): Promise<void> => {
    const before = at();
    const r = await jig(dir, argv, { stdin });
    assert.equal(r.code, 0, `${argv.join(" ")}: ${r.err}`);
    assert.ok(at() > before, `${argv.join(" ")} did not raise the revision (${before} -> ${at()})`);
  };
  const quiet = async (argv: string[]): Promise<void> => {
    const before = at();
    await jig(dir, argv);
    assert.equal(at(), before, `${argv.join(" ")} raised the revision`);
  };
  await run(["spec", "new", "idea-x"]);
  await run(["task", "new", "t-1", "--class", "T3"]);
  await run(["task", "artifact", "write", "t-1", "design", "--from", "-"], "the design\n");
  await run(["task", "artifact", "append", "t-1", "design", "--from", "-"], "more\n");
  await run(["task", "gate", "t-1", "approved"]);
  await run(["task", "set", "t-1", "domains", "task"]);
  await run(["task", "pause", "t-1", "--reason", "later"]);
  await run(["task", "resume", "t-1"]);
  await run(["task", "autopilot", "t-1", "start"]);
  await run(["task", "finding", "add", "t-1", "--severity", "P2", "--where", "-", "--summary", "a nit"]);
  await run(["task", "finding", "set", "t-1", "F1", "fixed"]);
  const byHand = at();
  fs.writeFileSync(path.join(dir, ".ai", "specs", "idea-x", "roadmap.md"), "# Roadmap\n\n## Phase 1 — First\n\n- [ ] `t-1` — the task\n");
  assert.equal(at(), byHand, "a file written by hand");
  await run(["spec", "link", "idea-x", "t-1"]);
  await run(["knowledge", "new", "convention", "c-1", "--proposed"]);
  await run(["knowledge", "reject", "convention-c-1"]);
  await run(["config", "set", "agent.git", "pr", "--local"]);
  await run(["config", "unset", "agent.git", "--local"]);
  await run(["queue", "set", "t-1", "--priority", "1"]);

  for (const read of [["task", "list"], ["task", "show", "t-1"], ["task", "findings", "t-1"], ["spec", "list"], ["queue"], ["knowledge", "proposed"]]) await quiet(read);
  // The envelope reports the counter, whole.
  const env = JSON.parse((await jig(dir, ["task", "list", "--json"])).out) as { revision: number };
  assert.equal(env.revision, at());
});

test("a housekeeping run raises the revision once, and --dry-run not at all", async (t) => {
  const dir = taskProject(t);
  await jig(dir, ["task", "new", "t-1"]);
  const before = revisionRead(dir);
  const r = await jig(dir, ["housekeeping"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(revisionRead(dir), before + 1);
  await jig(dir, ["housekeeping", "--dry-run"]);
  assert.equal(revisionRead(dir), before + 1);
});
