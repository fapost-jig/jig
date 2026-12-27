// How `jig task ship` writes its line when it ends (convention-test-layers, layer 2): only past the commit, whatever ends the
// ship, and `failed` for a ship cut short after it, unless a merge or a landing already stands. The phases are stood in for by
// hand, so only `run()`'s own handling is under test; what the phases themselves tell is ship-metrics-commit, -send, -merge, -land.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { readEventLines } from "../src/core/metrics/store.ts";
import type { ShipOutcome } from "../src/core/metrics/ships.ts";
import { Shipment, Temps, shipArgs } from "../src/core/task/ship.ts";
import type { ShipFacts, ShipLevel, ShipMessage, ShipSent, ShipStop } from "../src/core/task/ship.ts";
import { coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const repo = repoOnce("ship-run-repo", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/runtime/\n");
  writeFile(dir, "msg.txt", "Ship it\n");
  return dir;
});

/** A ship whose phases do nothing but what `script` says of the trail, and then throw when it names an error. */
interface Script {
  readonly commit?: boolean;
  readonly head?: string;
  readonly url?: string;
  readonly outcome?: ShipOutcome;
  readonly code?: string;
  readonly fails?: boolean;
}

class Staged extends Shipment {
  script: Script = {};
  override async level(): Promise<ShipLevel | ShipStop> {
    return { level: "merge", key: "agent.git" };
  }
  override async gates(): Promise<ShipFacts | ShipStop> {
    return { id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "", land: "" };
  }
  override async message(): Promise<ShipMessage> {
    return { messageFile: "msg.txt", bodyFile: "", title: "", through: "" };
  }
  override async commit(): Promise<void> {
    if (this.script.commit === false) throw new Error("refused");
    this.trail.committed = true;
    this.trail.level = "merge";
    this.trail.head = this.script.head ?? "";
  }
  override async send(): Promise<ShipSent | ShipStop> {
    this.trail.url = this.script.url ?? "";
    this.trail.outcome = this.script.outcome ?? this.trail.outcome;
    this.trail.code = this.script.code ?? "";
    if (this.script.fails === true) throw new Error("late");
    return { rc: 7 };
  }
}

async function run(dir: string, script: Script, extra: string[] = []): Promise<number | string> {
  const ctx = coreCtx(dir);
  const s = new Staged(ctx, shipArgs(["T-1", "--message-file", "msg.txt", ...extra], dir), dir, new Temps(ctx.env), () => undefined, () => undefined);
  s.script = script;
  return s.run().catch((e: Error) => e.message);
}

const lines = (dir: string) => readEventLines(coreCtx(dir), "ship", "T-1").map((l) => [l["n"], l["outcome"], l["code"], l["pr_url"], l["head"], l["draft"], l["level"]]);

test("a ship that ends before its commit leaves no line, by a refusal or otherwise", async (t) => {
  const dir = repo(t);
  assert.equal(await run(dir, { commit: false }), "refused");
  // Only the folder of its step (src/core/runsteps.ts), empty again.
  assert.deepEqual(fs.readdirSync(`${dir}/.ai/runtime`, { recursive: true }), ["steps"], "no store was made");
  assert.deepEqual(lines(dir), []);
});

test("past the commit the line has what the trail says; what it does not know is null", async (t) => {
  const dir = repo(t);
  assert.equal(await run(dir, { outcome: "committed" }, ["--draft"]), 7);
  assert.equal(await run(dir, { head: "abc", url: "https://example.test/pr/1", outcome: "not-merged", code: "ci-red" }), 7);
  assert.deepEqual(lines(dir), [
    [1, "committed", null, null, null, true, "merge"],
    [2, "not-merged", "ci-red", "https://example.test/pr/1", "abc", false, "merge"],
  ]);
  assert.match(String(readEventLines(coreCtx(dir), "ship")[0]?.["from"]), /^2026-11-27T14:03:00Z$/);
});

test("a ship cut short after its commit is failed, but a merge or a landing that was already made stands", async (t) => {
  const dir = repo(t);
  assert.equal(await run(dir, { outcome: "opened", url: "u", code: "x", fails: true }), "late");
  assert.equal(await run(dir, { outcome: "merged", url: "u", fails: true }), "late");
  assert.equal(await run(dir, { outcome: "landed", url: "u", code: "kept", fails: true }), "late");
  assert.deepEqual(lines(dir).map((l) => l.slice(0, 4)), [
    [1, "failed", null, "u"],
    [2, "merged", null, "u"],
    [3, "landed", "kept", "u"],
  ]);
});
