// A stretch another runtime's process worked in, captured at its end (core/metrics/capture.ts and marks.ts over executor.ts;
// convention-test-layers, layer 2): the coordinator's own tokens are not given as the stretch's whole. The run is moved by the
// core's `taskAutopilot`, a task without a run is marked by `markStage`; the Claude Code transcripts are synthetic and Codex keeps
// no log of the task.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { EXECUTOR_SOURCE_PREFIX } from "../src/core/metrics/executor.ts";
import { markStage } from "../src/core/metrics/marks.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { T0, assistant, codexCall, codexCount, codexDir, codexMeta, configDir, iso, storeLines, toolUse, touch, writeMain, writeRollout } from "./metrics-helpers.ts";

const base = repoOnce("capture-executor", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  return dir;
});

/** A copy with the task T-1 whose implement stage goes to `runtime`, and a coordinator's session that ran `command` and spent in every stretch. */
function scene(t: TestCtx, runtime: string, command: string): { dir: string; env: Record<string, string> } {
  const dir = base(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T2\nstatus: in-progress\nbranch: main\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\nexecutor_implement_runtime: ${runtime}\nexecutor_implement_runtime_source: task\n`);
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  const tr = configDir(tmpDir(t));
  touch(writeMain(tr, [toolUse("c", 1, [{ id: "b1", command }]), ...[30, 100, 200, 260].map((s) => assistant(`m${s}`, "claude-x", s, { input: 10, output: 5 }))]), 600);
  return { dir, env: { CLAUDE_CONFIG_DIR: tr.config, CLAUDE_CODE_SESSION_ID: "sess-1", CODEX_HOME: codexDir(tmpDir(t)) } };
}

const at = (dir: string, env: Record<string, string>, offset: number) => ({ ...coreCtx(dir, { env }), clock: fixedClock(T0 + offset) });

async function ap(dir: string, env: Record<string, string>, offset: number, ...args: string[]): Promise<void> {
  const ctx = at(dir, env, offset);
  let err = "";
  const code = await taskAutopilot(() => Promise.resolve(ctx), ["T-1", ...args], { out: () => {}, err: (s) => void (err += s) });
  assert.equal(code, 0, `${args.join(" ")}: ${err}`);
}

const stages = (dir: string): JournalLine[] => storeLines(dir).filter((l) => l.kind === "stage");
const read = (l: JournalLine | undefined): [unknown, boolean] => [l?.["stage"], Array.isArray(l?.["tokens"])];
const unread = (l: JournalLine | undefined): boolean => typeof l?.["tokens_source"] === "string" && l["tokens_source"].startsWith(EXECUTOR_SOURCE_PREFIX);
const STAGE = "jig task autopilot T-1 stage implement";

test("an implement stretch that went to Codex is unknown, after the pull request too; the rest of the run is counted", async (t) => {
  const { dir, env } = scene(t, "codex", STAGE);
  await ap(dir, env, 0, "start");
  await ap(dir, env, 60, "stage", "implement");
  recordLines({ root: dir, clock: fixedClock(T0 + 130) }, [{ kind: "ship", fields: { task: "T-1", n: 1, from: iso(120), level: "merge", draft: false, pr_url: null, head: null, outcome: "opened", code: null, cause: null, cause_code: null } }]);
  await ap(dir, env, 180, "end");
  const [start, implement] = stages(dir);
  assert.deepEqual(read(start), ["start", true]);
  assert.deepEqual(read(implement), ["implement", false]);
  assert.ok(unread(implement), String(implement?.["tokens_source"]));
  assert.equal(implement?.["tokens_after_pr"], null);
});

test("an executor that is the coordinator's own runtime is counted", async (t) => {
  const { dir, env } = scene(t, "claude", STAGE);
  await ap(dir, env, 0, "start");
  await ap(dir, env, 60, "stage", "implement");
  await ap(dir, env, 180, "end");
  assert.deepEqual(read(stages(dir)[1]), ["implement", true]);
});

test("in a Codex session an executor of codex is found by its own logs, so the stretch is counted", async (t) => {
  const { dir, env } = scene(t, "codex", STAGE);
  const home = codexDir(tmpDir(t));
  touch(writeRollout(home, "root", [codexMeta("root"), codexCall(1, STAGE), codexCount(100, { input: 10, cached: 0, output: 5 })]), 600);
  // No Claude Code session: the coordinator is the Codex agent itself.
  const codex = { CODEX_HOME: home, CLAUDE_CONFIG_DIR: env["CLAUDE_CONFIG_DIR"] as string };
  await ap(dir, codex, 0, "start");
  await ap(dir, codex, 60, "stage", "implement");
  await ap(dir, codex, 180, "end");
  const implement = stages(dir)[1];
  assert.deepEqual([implement?.["stage"], implement?.["tokens_source"]], ["implement", "codex: 1 session log"]);
});

test("a fix after a repair is the executor's too, in the stretches until the next stage, a stop and resume between them", async (t) => {
  const { dir, env } = scene(t, "codex", STAGE);
  await ap(dir, env, 0, "start");
  await ap(dir, env, 60, "stage", "review");
  await ap(dir, env, 100, "repair", "--reason", "a finding");
  await ap(dir, env, 120, "stop", "--reason", "a question");
  await ap(dir, env, 140, "resume", "--answer", "go on");
  await ap(dir, env, 180, "stage", "verify");
  await ap(dir, env, 260, "end");
  const got = stages(dir).filter((l) => l["stage"] !== "start");
  assert.deepEqual(got.map((l) => [l["stage"], unread(l)]), [["review", true], ["review", true], ["verify", false]]);
});

test("a task without a run whose implement went to Codex has that stretch unknown in its marks too", async (t) => {
  const { dir, env } = scene(t, "codex", "jig context resolve --task T-1 --stage implement");
  await markStage(at(dir, env, 10), "T-1", "implement");
  await markStage(at(dir, env, 180), "T-1", "review");
  const [implement] = stages(dir);
  assert.equal(implement?.["stage"], "implement");
  assert.ok(unread(implement), String(implement?.["tokens_source"]));
});
