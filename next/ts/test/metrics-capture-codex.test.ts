// The capture at the end of a stage of a run that worked in Codex (core/metrics/capture.ts over codex.ts and ships.ts;
// convention-test-layers, layer 2): its tokens, model and effort come from Codex's session logs, and the part of a stretch after
// the task's first ship is read from them too. The run is moved by the core's `taskAutopilot`, which captures after its own line;
// the clock of every call is set, the session logs are synthetic and live in the test's own CODEX_HOME.

import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { recordLines } from "../src/core/metrics/store.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";
import { taskAutopilot } from "../src/core/task/autopilot.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { T0, codexCall, codexCount, codexDir, codexMeta, codexTurn, iso, storeLines, touch, writeRollout } from "./metrics-helpers.ts";

type Args = [number, ...string[]];

const base = repoOnce("capture-codex", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  return dir;
});

/** A copy with the task T-1 started, and a Codex home whose one session log ran T-1's stage mark, with these token counts. */
function scene(t: TestCtx, counts: readonly string[]): { dir: string; env: Record<string, string> } {
  const dir = base(t);
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "task_id: T-1\nclass: T1\nstatus: in-progress\nbranch: main\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/task.md", "# T-1\n");
  const home = codexDir(tmpDir(t));
  touch(writeRollout(home, "root", [codexMeta("root"), codexTurn(0, "gpt-5-codex", "high"), codexCall(1, "jig task autopilot T-1 stage implement"), ...counts]), 600);
  // No Claude Code session: the tokens can only be Codex's.
  return { dir, env: { CODEX_HOME: home } };
}

/** `jig task autopilot T-1 <args>` at an offset from T0, in one command's context. */
async function ap(dir: string, env: Record<string, string>, [offset, ...args]: Args): Promise<void> {
  const ctx = { ...coreCtx(dir, { env }), clock: fixedClock(T0 + offset) };
  let err = "";
  const code = await taskAutopilot(() => Promise.resolve(ctx), ["T-1", ...args], { out: () => {}, err: (s) => void (err += s) });
  assert.equal(code, 0, `${args.join(" ")}: ${err}`);
}

const stages = (dir: string): JournalLine[] => storeLines(dir).filter((l) => l.kind === "stage");

/** A row of gpt-5-codex at high effort, as Codex's logs give it. */
const row = (messages: number, input: number, output: number, cache_read: number): Record<string, unknown> => ({
  model: "gpt-5-codex",
  speed: "standard",
  messages,
  input,
  output,
  cache_read,
  cache_write_5m: 0,
  cache_write_1h: 0,
  runtime: "codex",
  effort: "high",
});

test("a stage marked in a Codex log, with no Claude Code session, is captured with the Codex rows, a codex source and the start context", async (t) => {
  const { dir, env } = scene(t, [
    codexCount(10, { input: 100, cached: 60, output: 10 }),
    codexCount(100, { input: 300, cached: 200, output: 30 }),
    codexCount(500, { input: 900, cached: 800, output: 90 }),
  ]);
  for (const a of [[0, "start"], [60, "stage", "implement"], [180, "end"]] as Args[]) await ap(dir, env, a);
  const got = stages(dir);
  assert.deepEqual(got.map((l) => [l["stage"], l["tokens_source"]]), [["start", "codex: 1 session log"], ["implement", "codex: 1 session log"]]);
  // The stretch 60 s to 180 s holds the request at 100 s: 200 more input, 140 of it cached.
  assert.deepEqual(got[1]?.["tokens"], [row(1, 60, 20, 140)]);
  assert.equal(got[0]?.["context_start"], 100);
  assert.equal(got[0]?.["context_start_source"], "codex");
});

test("a ship inside a stretch of a Codex run splits its Codex tokens too: the part after the ship's start is the requests after it", async (t) => {
  const { dir, env } = scene(t, [codexCount(100, { input: 300, cached: 200, output: 30 }), codexCount(150, { input: 700, cached: 500, output: 40 })]);
  for (const a of [[0, "start"], [60, "stage", "implement"]] as Args[]) await ap(dir, env, a);
  // The ship began at 120, inside the implement stretch (60 to 180): only the request at 150 is after it.
  recordLines({ root: dir, clock: fixedClock(T0 + 130) }, [{ kind: "ship", fields: { task: "T-1", n: 1, from: iso(120), level: "merge", draft: false, pr_url: null, head: null, outcome: "opened", code: null, cause: null, cause_code: null } }]);
  await ap(dir, env, [180, "end"]);
  const implement = stages(dir).find((l) => l["stage"] === "implement");
  assert.equal(implement?.["after_pr_from"], iso(120));
  assert.equal(implement?.["tokens_after_pr_source"], "codex: 1 session log");
  assert.deepEqual(implement?.["tokens_after_pr"], [row(1, 100, 10, 300)]);
});
