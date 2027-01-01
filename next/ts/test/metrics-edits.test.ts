// The edits of a stretch, counted by the model that made them (core/metrics/activity.ts; convention-test-layers, layer 1): a transcript
// written in the test, and `activityFields` over it, the function a capture calls, where the count meets `tool_calls`. The tool_use
// lines name real models: the helpers of metrics-helpers.ts stamp `<synthetic>`.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { activityFields } from "../src/core/metrics/activity.ts";
import { tmpDir } from "./helpers.ts";
import { configDir, iso, toolResult, writeMain, writeSub } from "./metrics-helpers.ts";

const OPUS = "claude-opus-5-5";
const SONNET = "claude-sonnet-5-5";

/** A line of one assistant message holding one tool_use; `model: null` leaves the message without one. */
function use(offset: number, id: string, name: string, input: Record<string, unknown>, model: string | null = SONNET): string {
  const content = [{ type: "tool_use", id, name, input }];
  return JSON.stringify({ type: "assistant", timestamp: iso(offset).replace("Z", ".000Z"), message: { id: `msg-${id}`, ...(model === null ? {} : { model }), role: "assistant", content } });
}

const edit = (offset: number, id: string, file = "/w/a.ts", model?: string | null): string => use(offset, id, "Edit", { file_path: file }, model);
const failed = (offset: number, id: string): string => toolResult(offset, id, true);
const ok = (offset: number, id: string): string => toolResult(offset, id);

/** The edits of one transcript of these lines in the window [100, 200), as a capture reads them. */
function counter(t: TestContext): (...lines: string[]) => Record<string, { calls: number; repeated: number }> {
  const tr = configDir(tmpDir(t));
  return (...lines) => activityFields({ env: {} }, { task: "T-1", from: iso(100), to: iso(200) }, 100, { files: [writeMain(tr, lines)] })["edits"] as Record<string, { calls: number; repeated: number }>;
}
const sonnet = (calls: number, repeated: number): Record<string, unknown> => ({ [SONNET]: { calls, repeated } });

test("an edit is repeated only after the same tool failed on the same file, other calls between them or not", (t) => {
  const count = counter(t);
  assert.deepEqual(count(edit(110, "a"), failed(111, "a"), edit(112, "b")), sonnet(2, 1), "the retry");
  assert.deepEqual(count(edit(110, "a"), failed(111, "a"), use(112, "r", "Read", { file_path: "/w/a.ts" }), edit(113, "b")), sonnet(2, 1), "a Read between them");
  assert.deepEqual(count(use(110, "a", "Write", { file_path: "/w/a.ts" }), failed(111, "a"), edit(112, "b")), sonnet(2, 0), "another tool");
  assert.deepEqual(count(edit(110, "a"), failed(111, "a"), edit(112, "b", "/w/b.ts")), sonnet(2, 0), "another file");
  assert.deepEqual(count(edit(110, "a"), ok(111, "a"), edit(112, "b")), sonnet(2, 0), "no error");
  assert.deepEqual(count(edit(110, "a"), failed(111, "a"), edit(112, "b"), ok(113, "b"), edit(114, "c")), sonnet(3, 1), "only the previous edit of the file counts");
  assert.deepEqual(count(edit(110, "a"), edit(111, "b"), failed(112, "a"), ok(113, "b")), sonnet(2, 0), "a parallel call was made before the error was known");
});

test("the four editing tools count, by their path; a call without one counts but neither repeats nor is repeated", (t) => {
  const count = counter(t);
  const all = [
    use(110, "a", "Edit", { file_path: "/w/a.ts" }),
    use(111, "b", "MultiEdit", { file_path: "/w/b.ts" }),
    use(112, "c", "Write", { file_path: "/w/c.ts" }),
    use(113, "d", "NotebookEdit", { notebook_path: "/w/n.ipynb" }),
    failed(114, "d"),
    use(115, "e", "NotebookEdit", { notebook_path: "/w/n.ipynb" }),
    use(116, "f", "Read", { file_path: "/w/a.ts" }),
    use(117, "g", "Bash", { command: "ls" }),
  ];
  assert.deepEqual(count(...all), sonnet(5, 1));
  assert.deepEqual(count(use(110, "a", "Edit", {}), failed(111, "a"), use(112, "b", "Edit", {})), sonnet(2, 0));
});

test("an edit counts in the window [from, to) of its line, and a retry counts there though the failed call was before", (t) => {
  const count = counter(t);
  assert.deepEqual(count(edit(90, "a"), failed(91, "a"), edit(110, "b"), edit(200, "c", "/w/c.ts")), sonnet(1, 1));
  assert.deepEqual(count(edit(99, "a"), edit(100, "b", "/w/b.ts"), edit(199, "c", "/w/c.ts"), edit(200, "d", "/w/d.ts")), sonnet(2, 0));
  assert.deepEqual(count(edit(90, "a")), {}, "no edit in the window is a measured nothing");
});

test("the model is the one of the line: synthetic and absent ones are unknown, and the keys are in byte order", (t) => {
  const count = counter(t);
  const got = count(edit(110, "a", "/w/a.ts", SONNET), edit(111, "b", "/w/b.ts", OPUS), edit(112, "c", "/w/c.ts", "<synthetic>"), edit(113, "d", "/w/d.ts", null), edit(114, "e", "/w/e.ts", "Zeta"));
  assert.deepEqual(got, { Zeta: { calls: 1, repeated: 0 }, [OPUS]: { calls: 1, repeated: 0 }, [SONNET]: { calls: 1, repeated: 0 }, unknown: { calls: 2, repeated: 0 } });
  assert.deepEqual(Object.keys(got), ["Zeta", OPUS, SONNET, "unknown"]);
});

test("over files: each call once, a repeat only within its own transcript, the calls equal to tool_calls of the editing tools", (t) => {
  const tr = configDir(tmpDir(t));
  const main = writeMain(tr, [
    edit(110, "a", "/w/a.ts", OPUS),
    failed(111, "a"),
    use(112, "s", "Agent", { prompt: "x" }, OPUS),
    use(150, "b", "Write", { file_path: "/w/b.ts" }, OPUS),
  ]);
  // The subagent's Edit of the same file is another transcript's, and the copy of call `b` in it is the same call.
  const sub = writeSub(tr, "one", "s", [edit(120, "c"), failed(121, "c"), edit(122, "d"), use(150, "b", "Write", { file_path: "/w/b.ts" }, OPUS)]);
  const got = activityFields({ env: {} }, { task: "T-1", from: iso(100), to: iso(200) }, 100, { files: [main, sub] });
  assert.deepEqual(got["edits"], { [OPUS]: { calls: 2, repeated: 0 }, [SONNET]: { calls: 2, repeated: 1 } });
  const calls = got["tool_calls"] as Record<string, number>;
  const total = Object.values(got["edits"] as Record<string, { calls: number }>).reduce((n, e) => n + e.calls, 0);
  assert.equal(total, (calls["Edit"] ?? 0) + (calls["Write"] ?? 0));
  // The failed call was before the window: the retry in it is still a repeat.
  const early = writeMain(tr, [edit(90, "x"), failed(91, "x"), edit(130, "y")], "sess-2");
  assert.deepEqual(activityFields({ env: {} }, { task: "T-1", from: iso(100), to: iso(200) }, 100, { files: [early] })["edits"], sonnet(1, 1));
});

test("edits are {} in a window with none and null when the transcripts are not known", (t) => {
  const tr = configDir(tmpDir(t));
  const main = writeMain(tr, [use(110, "r", "Read", { file_path: "/w/a.ts" })]);
  const q = { task: "T-1", from: iso(100), to: iso(200) };
  assert.deepEqual(activityFields({ env: {} }, q, 100, { files: [main] })["edits"], {});
  const unknown = activityFields({ env: {} }, q, 100, { source: "unavailable: no session" });
  assert.equal(unknown["edits"], null);
  assert.equal("edits" in unknown, true);
});
