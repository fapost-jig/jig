// The ship lines of the metrics store (core/metrics/ships.ts): what each `jig task ship` leaves, the cause of a repeated one, and
// the two readings the report makes of them, the count of ships and the cost after the pull request. Temp directories only; the
// ships driven through `jig task ship` use the fake forge of task-prdo-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { exec } from "../src/core/exec.ts";
import { afterPr, causeOf, recordShip, shipsOut } from "../src/core/metrics/ships.ts";
import type { ShipFacts } from "../src/core/metrics/ships.ts";
import { readEventLines, recordLines } from "../src/core/metrics/store.ts";
import type { JournalLine } from "../src/core/metrics/store.ts";
import { PICKUP_SOURCE_PREFIX } from "../src/core/metrics/transcripts.ts";
import { tmpDir } from "./helpers.ts";
import { T0, iso } from "./metrics-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";

type T = { after(fn: () => void): void };

const sonnet = (o: Record<string, number>): Record<string, unknown> => ({ model: "claude-sonnet-5-5", speed: "standard", messages: 1, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });
const ctxAt = (root: string, offset: number) => ({ root, clock: fixedClock(T0 + offset), exec });
const facts = (o: Partial<ShipFacts> = {}): ShipFacts => ({ from: iso(0), level: "merge", draft: false, pr_url: "https://example.test/pr/1", head: "abc", outcome: "opened", code: null, ...o });

test("the cause of a repeated ship comes from the ship before it", () => {
  const cases: Array<[string, string | null, string]> = [
    ["not-merged", "ci-red", "ci"],
    ["not-merged", "ci-none", "ci"],
    ["not-merged", "ci-pending", "ci"],
    ["not-landed", "conflict", "conflict"],
    ["not-merged", "forge-refused", "refused"],
    ["not-merged", "notes-stale", "refused"],
    ["not-landed", "review", "unknown"],
    ["opened", null, "unknown"],
    ["pushed", null, "unknown"],
    ["failed", null, "unknown"],
    ["merged", null, "unknown"],
  ];
  for (const [outcome, code, cause] of cases) assert.equal(causeOf({ outcome, code }).cause, cause, `${outcome} ${code}`);
  // The code is kept as it was; with none, the outcome stands in.
  assert.deepEqual(causeOf({ outcome: "not-merged", code: "ci-red" }), { cause: "ci", cause_code: "ci-red" });
  assert.deepEqual(causeOf({ outcome: "opened", code: null }), { cause: "unknown", cause_code: "opened" });
});

test("recordShip numbers the ships of a task and names the cause of each from the one before; another task starts at 1", async (t) => {
  const root = tmpDir(t);
  await recordShip(ctxAt(root, 10), "T-1", facts({ outcome: "not-merged", code: "ci-red" }));
  await recordShip(ctxAt(root, 20), "T-1", facts({ outcome: "not-landed", code: "conflict" }));
  await recordShip(ctxAt(root, 30), "T-1", facts({ outcome: "merged" }));
  await recordShip(ctxAt(root, 40), "T-2", facts({ outcome: "committed", level: "commit", pr_url: null }));
  const got = readEventLines(ctxAt(root, 50), "ship", "T-1");
  assert.deepEqual(
    got.map((l) => [l.kind, l.at, l["n"], l["outcome"], l["code"], l["cause"], l["cause_code"]]),
    [
      ["ship", iso(10), 1, "not-merged", "ci-red", null, null],
      ["ship", iso(20), 2, "not-landed", "conflict", "ci", "ci-red"],
      ["ship", iso(30), 3, "merged", null, "conflict", "conflict"],
    ],
  );
  assert.deepEqual([got[0]?.["from"], got[0]?.["level"], got[0]?.["draft"], got[0]?.["pr_url"], got[0]?.["head"], got[0]?.["task"]], [iso(0), "merge", false, "https://example.test/pr/1", "abc", "T-1"]);
  const all = readEventLines(ctxAt(root, 50), "ship");
  assert.deepEqual(all.map((l) => [l["task"], l["n"]]), [["T-1", 1], ["T-1", 2], ["T-1", 3], ["T-2", 1]]);
  assert.equal(readEventLines(ctxAt(root, 50), "nothing").length, 0);
});

test("reading ships never creates a store, and recordShip never throws", async (t) => {
  const root = tmpDir(t);
  assert.deepEqual(readEventLines(ctxAt(root, 0), "ship"), []);
  const seen: string[] = [];
  // A project root that is a file cannot hold a store: the failure is one line to the sink, not an exception.
  await recordShip(ctxAt(`${root}/nope/x`, 0), "T-1", facts(), (s) => seen.push(s));
});

const ship = (n: number, at: number, o: Record<string, unknown> = {}): JournalLine =>
  ({ v: 1, kind: "ship", at: iso(at), task: "T-1", n, from: iso(at - 5), level: "merge", draft: false, pr_url: null, head: null, outcome: "opened", code: null, cause: null, cause_code: null, ...o }) as JournalLine;

test("shipsOut counts the ships, the repeated ones and the causes, in the order of n", () => {
  assert.deepEqual(shipsOut([]), { count: 0, repeated: 0, by_cause: { ci: 0, conflict: 0, refused: 0, unknown: 0 }, items: [] });
  const out = shipsOut([
    ship(3, 300, { outcome: "merged", cause: "conflict", cause_code: "conflict" }),
    ship(1, 100, { outcome: "not-merged", code: "ci-red" }),
    ship(2, 200, { outcome: "not-landed", code: "conflict", cause: "ci", cause_code: "ci-red" }),
  ]);
  assert.equal(out["count"], 3);
  assert.equal(out["repeated"], 2);
  assert.deepEqual(out["by_cause"], { ci: 1, conflict: 1, refused: 0, unknown: 0 });
  assert.deepEqual((out["items"] as Array<Record<string, unknown>>).map((i) => [i["n"], i["from"], i["at"], i["outcome"], i["code"], i["cause"], i["cause_code"], i["level"], i["draft"]]), [
    [1, iso(95), iso(100), "not-merged", "ci-red", null, null, "merge", false],
    [2, iso(195), iso(200), "not-landed", "conflict", "ci", "ci-red", "merge", false],
    [3, iso(295), iso(300), "merged", null, "conflict", "conflict", "merge", false],
  ]);
  // One ship is not repeated.
  assert.equal(shipsOut([ship(1, 100)])["repeated"], 0);
});

const stage = (from: number, to: number, tokens: unknown, o: Record<string, unknown> = {}): JournalLine =>
  ({ v: 1, kind: "stage", at: iso(to), task: "T-1", stage: "consolidate", from: iso(from), to: iso(to), seconds: to - from, tokens, tokens_source: "claude-code: 1 transcript", ...o }) as JournalLine;

const million = (o: Record<string, number>): unknown[] => [sonnet({ input: 1e6, ...o })];

test("afterPr: no ship, no number", () => {
  const r = afterPr([stage(0, 100, million({}))], [], iso(0), 3);
  assert.equal(r.value, null);
  assert.deepEqual(r.missing, { after_pr: "no jig task ship was recorded for the task" });
});

test("afterPr: a stretch wholly before the first ship is a measured zero after it", () => {
  const r = afterPr([stage(0, 100, million({}), { tokens_after_pr: undefined })], [ship(1, 200, { outcome: "merged" })], iso(0), 3);
  // The stretch has no split key and ends at or before the ship's start (195): it is before, not after.
  assert.deepEqual(r.missing, {});
  assert.deepEqual(r.value, { from: iso(195), merged: iso(200), seconds_before: 195, seconds: 5, tokens: [], tokens_total: 0, cost_usd: 0, cost_before_usd: 3, cost_share: 0 });
});

test("afterPr: a stretch the ship falls in gives the part after it, and the cost before and the share", () => {
  const stages = [stage(0, 100, million({})), stage(100, 400, million({ input: 4e6 }), { tokens_after_pr: [sonnet({ input: 1e6 })], tokens_after_pr_source: "claude-code: 1 transcript", after_pr_from: iso(195) })];
  const r = afterPr(stages, [ship(1, 200, { outcome: "not-merged", code: "ci-red" }), ship(2, 300, { outcome: "merged" })], iso(10), 6);
  assert.deepEqual(r.missing, {});
  // 1M input tokens of sonnet-5-5 at $2 per million, of a task that cost $6.
  assert.deepEqual(r.value, { from: iso(195), merged: iso(300), seconds_before: 185, seconds: 105, tokens: [sonnet({ input: 1e6 })], tokens_total: 1e6, cost_usd: 2, cost_before_usd: 4, cost_share: 0.333333 });
});

test("afterPr: a stretch wholly after the ship adds its whole tokens when the capture said so, and two stretches add up", () => {
  const stages = [stage(300, 400, million({}), { tokens_after_pr: million({}), tokens_after_pr_source: "s", after_pr_from: iso(300) }), stage(400, 500, million({ output: 5 }), { tokens_after_pr: million({ output: 5 }), tokens_after_pr_source: "s", after_pr_from: iso(400) })];
  const r = afterPr(stages, [ship(1, 100, { outcome: "opened" })], null, null);
  assert.deepEqual(r.value?.["tokens"], [sonnet({ messages: 2, input: 2e6, output: 5 })]);
  assert.equal(r.value?.["tokens_total"], 2000005);
  assert.equal(r.value?.["cost_before_usd"], null);
  assert.equal(r.value?.["cost_share"], null);
  // No run, no merge: each missing with its reason, and the values null.
  assert.equal(r.value?.["seconds_before"], null);
  assert.equal(r.value?.["seconds"], null);
  assert.equal(r.value?.["merged"], null);
  assert.deepEqual(Object.keys(r.missing).sort(), ["after_pr.merged", "after_pr.seconds", "after_pr.seconds_before"]);
  assert.equal(r.missing["after_pr.merged"], "no jig task ship merged the pull request");
  assert.equal(r.missing["after_pr.seconds_before"], "the task has no autopilot run");
});

test("afterPr: a stretch after the ship the capture could not split makes the tokens unknown, never a partial sum", () => {
  const ships = [ship(1, 100, { outcome: "merged" })];
  // Captured by a Jig that did not split it: no key at all.
  let r = afterPr([stage(0, 80, million({})), stage(200, 300, million({}))], ships, iso(0), 3);
  assert.equal(r.value?.["tokens"], null);
  assert.equal(r.value?.["tokens_total"], null);
  assert.equal(r.value?.["cost_usd"], null);
  assert.equal(r.missing["after_pr.tokens"], "a stretch after the first ship was captured by a Jig that did not split it");
  assert.equal(r.missing["after_pr.cost_usd"], r.missing["after_pr.tokens"]);
  // The capture knew the stretch but not its tokens: its own reason.
  r = afterPr([stage(200, 300, null, { tokens_after_pr: null, tokens_after_pr_source: "unavailable: no transcript marked a stage of this task" })], ships, iso(0), 3);
  assert.equal(r.missing["after_pr.tokens"], "unavailable: no transcript marked a stage of this task");
  // A null without a reason has the default one.
  r = afterPr([stage(200, 300, null, { tokens_after_pr: null })], ships, iso(0), 3);
  assert.equal(r.missing["after_pr.tokens"], "tokens after the pull request are not known for a stage");
  // One known and one unknown is unknown.
  r = afterPr([stage(200, 300, million({}), { tokens_after_pr: million({}) }), stage(300, 400, null, { tokens_after_pr: null, tokens_after_pr_source: "why" })], ships, iso(0), 3);
  assert.equal(r.value?.["tokens"], null);
  // No stage at all.
  r = afterPr([], ships, iso(0), 3);
  assert.equal(r.value?.["tokens"], null);
  assert.equal(r.missing["after_pr.tokens"], "no stage was captured");
});

test("afterPr: a stretch closed while the first ship ran (the stage marks' end at its commit) is before the pull request, and one after it is not", () => {
  // The first ship began at 95 and ended at 100; the marks' end at its commit closed a stretch at 97 that could not see the ship's line.
  const ships = [ship(1, 100), ship(2, 300)];
  let r = afterPr([stage(0, 97, million({}), { source: "stage marks" }), stage(150, 300, million({}), { tokens_after_pr: million({}), source: "stage marks" })], ships, null, 4);
  assert.deepEqual(r.value?.["tokens"], million({}));
  assert.equal(r.missing["after_pr.tokens"], undefined);
  // The same stretch with no split ending after the first ship ended is still unknown.
  r = afterPr([stage(0, 101, million({}))], ships, null, 2);
  assert.equal(r.missing["after_pr.tokens"], "a stretch after the first ship was captured by a Jig that did not split it");
});

test("afterPr: a stretch of a pickup is skipped as the task's total skips it", () => {
  const picked = stage(200, 300, null, { tokens_source: `${PICKUP_SOURCE_PREFIX}, whose tokens are not the task's` });
  const r = afterPr([picked, stage(300, 400, million({}), { tokens_after_pr: million({}) })], [ship(1, 100, { outcome: "merged" })], iso(0), 3);
  assert.deepEqual(r.missing, {});
  assert.equal(r.value?.["tokens_total"], 1e6);
});

test("afterPr: the first ship's start is the boundary; a landed ship is the merge; times are compared as instants", () => {
  const r = afterPr([stage(0, 10, million({}))], [ship(2, 500, { outcome: "landed" }), ship(1, 100, { outcome: "not-landed", code: "review" })], "2026-11-27T14:00:00Z", 0);
  assert.equal(r.value?.["from"], iso(95));
  assert.equal(r.value?.["merged"], iso(500));
  assert.equal(r.value?.["seconds"], 405);
  // A total cost of zero has no share.
  assert.equal(r.value?.["cost_share"], null);
  // A run that started after the first ship gives no time before.
  const late = afterPr([], [ship(1, 100)], iso(500), 1);
  assert.equal(late.value?.["seconds_before"], null);
  assert.equal(late.missing["after_pr.seconds_before"], "the last autopilot run started after the first ship");
  // A time zone offset is the same instant as its UTC form.
  const off = afterPr([], [ship(1, 100, { from: "2026-11-27T15:01:20+01:00" })], iso(0), 1);
  assert.equal(off.value?.["seconds_before"], 80);
});

// --- through `jig task ship` ---------------------------------------------------------------------------------------------------

const SHIP = ["task", "ship", "T-1", "--message-file", "msg.txt"];

test("a ship at the commit level leaves a ship line, and the second a numbered one; a refusal before the commit leaves none", async (t: T) => {
  const s = await shipSetup(t, "commit", "");
  const root = s.dir;
  const refused = await s.run("task", "ship", "T-1", "--message-file", "missing.txt");
  assert.notEqual(refused.code, 0);
  assert.equal(readEventLines(ctxAt(root, 0), "ship").length, 0);
  const first = await s.run(...SHIP);
  assert.equal(first.code, 0, first.all);
  fs.writeFileSync(path.join(root, "more.txt"), "more\n");
  s.git("add", "more.txt");
  const second = await s.run(...SHIP);
  assert.equal(second.code, 0, second.all);
  const got = readEventLines(ctxAt(root, 0), "ship", "T-1");
  assert.deepEqual(got.map((l) => [l["n"], l["level"], l["draft"], l["outcome"], l["code"], l["pr_url"], l["cause"]]), [
    [1, "commit", false, "committed", null, null, null],
    [2, "commit", false, "committed", null, null, "unknown"],
  ]);
  assert.match(String(got[0]?.["head"]), /^[0-9a-f]{40}$/);
  assert.match(String(got[0]?.["from"]), /^\d{4}-\d\d-\d\dT/);
});

test("a ship whose CI is red is not-merged with ci-red, and the ship after it names CI as its cause", async (t: T) => {
  const s = await shipSetup(t, "merge", "");
  s.stub.checks = "fail";
  const first = await s.run(...SHIP);
  assert.equal(first.code, 0, first.all);
  assert.ok(first.out.includes("not merged: a check failed"), first.out);
  s.stub.checks = "pass";
  const second = await s.run(...SHIP);
  assert.equal(second.code, 0, second.all);
  const got = readEventLines(ctxAt(s.dir, 0), "ship", "T-1");
  assert.deepEqual(got.map((l) => [l["n"], l["level"], l["outcome"], l["code"], l["cause"], l["cause_code"]]), [
    [1, "merge", "not-merged", "ci-red", null, null],
    [2, "merge", "merged", null, "ci", "ci-red"],
  ]);
  assert.equal(got[0]?.["pr_url"], "https://github.com/example/example/pull/99");
});

// recordLines of another kind is not a ship: a ship line is told by its kind.
test("only lines of kind ship are ships", (t) => {
  const root = tmpDir(t);
  recordLines(ctxAt(root, 0), [{ kind: "other", fields: { task: "T-1" } }]);
  assert.deepEqual(readEventLines(ctxAt(root, 0), "ship"), []);
});
