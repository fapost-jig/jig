// What the capture at the end of a stage writes of a run beyond its tokens (core/metrics/capture.ts over activity.ts and ships.ts;
// convention-test-layers, layer 2): where the stretch comes from and what the transcripts say of it, and the part of a stretch that
// fell after the task's first ship. The run is moved by the core's `taskAutopilot`, which captures after its own line; the clock of
// every call is set, the transcripts are synthetic. The rest of the capture is metrics-capture.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { T0, assistant, configDir, iso, storeLines, toolUse, touch, writeMain } from "./metrics-helpers.ts";

type Args = [number, ...string[]];

const base = repoOnce("capture-ships", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  return dir;
});

/** A copy with the task T-1 started, and a transcript of the session that ran its autopilot. */
function scene(t: TestCtx): { dir: string; env: Record<string, string> } {
  const dir = base(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: in-progress\nbranch: main\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  const tr = configDir(tmpDir(t));
  const main = writeMain(tr, [
    toolUse("l1", 1, [{ id: "toolu_start", command: ".ai/scripts/jig task autopilot T-1 stage implement" }]),
    assistant("m1", "claude-sonnet-5-5", 10, { input: 1 }),
    assistant("m2", "claude-sonnet-5-5", 100, { input: 2 }),
    assistant("m3", "claude-sonnet-5-5", 200, { input: 4 }),
    assistant("m4", "claude-sonnet-5-5", 270, { input: 8 }),
    assistant("m5", "claude-sonnet-5-5", 380, { input: 16 }),
    assistant("m6", "claude-sonnet-5-5", 450, { input: 32 }),
  ]);
  touch(main, 600);
  return { dir, env: { CLAUDE_CODE_SESSION_ID: "sess-1", CLAUDE_CONFIG_DIR: tr.config } };
}

/** `jig task autopilot T-1 <args>` at an offset from T0, in one command's context. */
async function ap(dir: string, env: Record<string, string>, [offset, ...args]: Args): Promise<void> {
  const ctx = { ...coreCtx(dir, { env }), clock: fixedClock(T0 + offset) };
  let err = "";
  const code = await taskAutopilot(() => Promise.resolve(ctx), ["T-1", ...args], { out: () => {}, err: (s) => void (err += s) });
  assert.equal(code, 0, `${args.join(" ")}: ${err}`);
}

const stages = (dir: string): JournalLine[] => storeLines(dir).filter((l) => l.kind === "stage");
const input = (v: unknown): number | null => (Array.isArray(v) ? (v as Array<{ input: number }>).reduce((n, r) => n + r.input, 0) : null);

test("a stretch of a run carries what the transcripts say of it, and says which journal it comes from; without a session they are null with a reason", async (t) => {
  const { dir, env } = scene(t);
  for (const a of [[0, "start"], [60, "stage", "implement"], [180, "end"]] as Args[]) await ap(dir, { ...env, CLAUDE_EFFORT: "medium" }, a);
  const got = stages(dir);
  assert.deepEqual(
    got.map((l) => [l["stage"], l["source"], l["session"], l["subagents"], l["tool_calls"], l["tool_errors"], l["person_seconds"], l["ci_seconds"], l["agent_seconds"], l["effort"]]),
    [
      ["start", "autopilot journal", "sess-1", 0, { Bash: 1 }, 0, 0, 0, 60, "medium"],
      ["implement", "autopilot journal", "sess-1", 0, {}, 0, 0, 0, 120, "medium"],
    ],
  );
  assert.ok(got.every((l) => typeof l["split_source"] === "string" && l["effort_source"] === "CLAUDE_EFFORT of the session that closed the stage; a subagent's effort is not known"));
  // The same run in a process with no session: nothing of the transcripts is known, and the line says so, not 0.
  const bare = scene(t);
  for (const a of [[0, "start"], [60, "stage", "implement"]] as Args[]) await ap(bare.dir, {}, a);
  const [row] = stages(bare.dir);
  assert.deepEqual(
    [row?.["source"], row?.["session"], row?.["subagents"], row?.["tool_calls"], row?.["person_seconds"], row?.["agent_seconds"], row?.["split_source"], row?.["effort"], row?.["tokens_source"]],
    ["autopilot journal", null, null, null, null, null, null, null, "unavailable: no Claude Code session id"],
  );
});

test("a ship splits the stretch it falls in: the part after its start is kept beside the whole; a stretch wholly after it has all its tokens there; no ship, no split", async (t) => {
  const run = async (shipped: boolean): Promise<JournalLine[]> => {
    const { dir, env } = scene(t);
    for (const a of [[0, "start"], [60, "stage", "implement"], [180, "stage", "verify"]] as Args[]) await ap(dir, env, a);
    // The ship began at 300 and ended at 310, in the middle of the verify stretch (180 to 420).
    if (shipped) recordLines({ root: dir, clock: fixedClock(T0 + 310) }, [{ kind: "ship", fields: { task: "T-1", n: 1, from: iso(300), level: "merge", draft: false, pr_url: null, head: null, outcome: "opened", code: null, cause: null, cause_code: null } }]);
    for (const a of [[420, "stage", "consolidate"], [480, "end"]] as Args[]) await ap(dir, env, a);
    return stages(dir);
  };
  const got = await run(true);
  // implement ended before the ship: nothing is split. verify holds m3, m4 and m5 (4, 8, 16); the ship's start at 300 leaves m5.
  assert.deepEqual(got.map((l) => [l["stage"], input(l["tokens"]), "tokens_after_pr" in l]), [["start", 1, false], ["implement", 2, false], ["verify", 28, true], ["consolidate", 32, true]]);
  const verify = got[2] as JournalLine;
  assert.equal(input(verify["tokens_after_pr"]), 16);
  assert.equal(verify["after_pr_from"], iso(300));
  assert.equal(typeof verify["tokens_after_pr_source"], "string");
  const consolidate = got[3] as JournalLine;
  assert.equal(input(consolidate["tokens_after_pr"]), 32);
  assert.equal(consolidate["after_pr_from"], iso(420));
  const none = await run(false);
  assert.ok(none.every((l) => !("tokens_after_pr" in l) && !("after_pr_from" in l)));
});
