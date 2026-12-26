// The pure parts of the housekeeping port (core/housekeeping): the policy table of domains/housekeeping, the grouped
// report, the log trim and the durations. The command's runs were held to bash by the parity replay until it was retired.

import assert from "node:assert/strict";
import { test } from "node:test";
import { housekeepingDecide } from "../src/core/housekeeping/decide.ts";
import { daysSince, durationSeconds } from "../src/core/housekeeping/housekeeping.ts";
import { LOG_KEEP_OUTPUT, trimmedLog } from "../src/core/housekeeping/log.ts";
import { printReport } from "../src/core/housekeeping/report.ts";
import { roadmapOpenIds } from "../src/core/housekeeping/started.ts";

/** `hk_decide <status> <remote> <paused> <age> <abandoned_ttl> <stale_after> [released] [from] [reason] [started]`. */
function decide(st: string, remote: string, paused: string, age: number, ttl: number, stale: number, rel?: string, from?: string, reason?: string, started?: string): string {
  const d = housekeepingDecide({
    status: st,
    remote,
    paused,
    age,
    abandonedTtl: ttl,
    staleAfter: stale,
    released: rel === undefined ? undefined : rel === "true",
    archivedFrom: from,
    archivedReason: reason,
    started: started === undefined ? undefined : started === "true",
  });
  return d.flags === "" ? d.action : `${d.action} ${d.flags}`;
}

test("a consolidated, merged task is purged unless its base is unreleased", () => {
  assert.equal(decide("consolidated", "merged", "", 1, 14, 60), "purge");
  assert.equal(decide("consolidated", "merged", "", 1, 14, 60, "true"), "purge");
  assert.equal(decide("consolidated", "merged", "", 1, 14, 60, "false"), "preserve base-unreleased");
  assert.equal(decide("consolidated", "merged", "true", 1, 14, 60), "purge");
  assert.equal(decide("consolidated", "merged", "", 99, 14, 60), "purge");
});

test("released matters for consolidated and merged only", () => {
  for (const st of ["active", "ready", "consolidated", "abandoned"]) {
    for (const remote of ["open", "closed", "unknown"]) {
      assert.equal(decide(st, remote, "", 1, 14, 60, "true"), decide(st, remote, "", 1, 14, 60, "false"), `${st}/${remote}`);
    }
  }
  assert.equal(decide("active", "merged", "", 1, 14, 60, "false"), "preserve needs-consolidation");
  assert.equal(decide("ready", "merged", "", 1, 14, 60, "false"), "preserve needs-consolidation");
  assert.equal(decide("ready", "merged", "", 1, 14, 60, "true"), "preserve needs-consolidation");
});

test("open and unknown preserve; closed asks whether the task is abandoned", () => {
  for (const st of ["active", "ready", "consolidated", "abandoned"]) assert.equal(decide(st, "open", "", 1, 14, 60), "preserve");
  for (const st of ["active", "ready", "consolidated"]) assert.equal(decide(st, "unknown", "", 1, 14, 60), "preserve");
  assert.equal(decide("active", "closed", "", 1, 14, 60), "preserve abandoned?");
  assert.equal(decide("ready", "closed", "", 1, 14, 60), "preserve abandoned?");
  assert.equal(decide("abandoned", "closed", "", 1, 14, 60), "preserve");
  assert.equal(decide("consolidated", "closed", "", 1, 14, 60), "preserve abandoned?");
});

test("an abandoned task is archived past its ttl, whatever its remote", () => {
  assert.equal(decide("abandoned", "unknown", "", 14, 14, 60), "preserve");
  assert.equal(decide("abandoned", "unknown", "", 15, 14, 60), "archive");
  for (const remote of ["merged", "open", "closed", "unknown"]) assert.equal(decide("abandoned", remote, "", 30, 14, 60), "archive");
  assert.equal(decide("abandoned", "unknown", "", 99, 14, 60), "archive", "past stale_after too: no stale flag");
  assert.equal(decide("abandoned", "merged", "true", 1, 14, 60), "preserve");
  assert.equal(decide("abandoned", "merged", "", 1, 14, 60), "preserve");
});

test("a stale unfinished task with nothing to say is archived; with a flag or a pull request it is only flagged", () => {
  assert.equal(decide("active", "unknown", "", 60, 14, 60), "preserve");
  assert.equal(decide("active", "unknown", "", 61, 14, 60), "archive");
  assert.equal(decide("ready", "unknown", "", 61, 14, 60), "archive");
  assert.equal(decide("active", "unknown", "true", 99, 14, 60), "archive");
  assert.equal(decide("active", "merged", "", 99, 14, 60), "preserve needs-consolidation,STALE_CANDIDATE");
  assert.equal(decide("active", "closed", "", 99, 14, 60), "preserve abandoned?,STALE_CANDIDATE");
  assert.equal(decide("active", "open", "", 99, 14, 60), "preserve STALE_CANDIDATE");
  assert.equal(decide("ready", "open", "true", 99, 14, 60), "preserve STALE_CANDIDATE");
  assert.equal(decide("consolidated", "unknown", "", 99, 14, 60), "preserve STALE_CANDIDATE");
});

test("a closed task that never started is purged", () => {
  assert.equal(decide("consolidated", "unknown", "", 1, 14, 60, "true", "", "", "false"), "purge");
  assert.equal(decide("consolidated", "unknown", "", 99, 14, 60, "true", "", "", "false"), "purge");
  assert.equal(decide("consolidated", "unknown", "", 1, 14, 60, "true", "", "", "true"), "preserve");
  assert.equal(decide("consolidated", "unknown", "", 99, 14, 60, "true", "", "", "true"), "preserve STALE_CANDIDATE");
  // Never started matters for closed and unknown only.
  for (const [st, remote, age] of [["active", "unknown", 99], ["abandoned", "unknown", 99], ["archived", "unknown", 99], ["consolidated", "closed", 1]] as const) {
    assert.equal(decide(st, remote, "", age, 14, 60, "true", "", "", "false"), decide(st, remote, "", age, 14, 60), `${st}/${remote}`);
  }
});

test("an archived task is kept, flagged only when its merge still asks for consolidation", () => {
  for (const remote of ["unknown", "open", "closed"]) assert.equal(decide("archived", remote, "", 999, 14, 60), "preserve");
  assert.equal(decide("archived", "merged", "", 1, 14, 60), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "true", 999, 14, 60), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "active", "stale"), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "ready", "stale"), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "active", "manual"), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "true", 999, 14, 60, "true", "active", "stale"), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "", ""), "preserve needs-consolidation", "an archive from before the keys");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "abandoned", "manual"), "preserve");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "active", "absorbed"), "preserve");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "ready", "absorbed"), "preserve");
  assert.equal(decide("archived", "merged", "true", 999, 14, 60, "true", "active", "absorbed"), "preserve");
  assert.equal(decide("archived", "merged", "true", 999, 14, 60, "true", "abandoned", "abandoned"), "preserve");
});

test("pause never changes the action, and a paused merged task still needs consolidation", () => {
  for (const st of ["active", "ready", "consolidated"]) {
    for (const remote of ["open", "closed", "unknown"]) assert.equal(decide(st, remote, "", 1, 14, 60), decide(st, remote, "true", 1, 14, 60));
  }
  assert.equal(decide("active", "merged", "true", 1, 14, 60), "preserve needs-consolidation");
  assert.equal(decide("ready", "merged", "true", 1, 14, 60), "preserve needs-consolidation");
});

test("durations are days, hours, minutes or seconds, and anything else is refused", () => {
  assert.equal(durationSeconds("7d"), 7 * 86400);
  assert.equal(durationSeconds("14"), 14 * 86400);
  assert.equal(durationSeconds("12h"), 12 * 3600);
  assert.equal(durationSeconds("08d"), 8 * 86400);
  assert.throws(() => durationSeconds("7 days"), /invalid duration: 7 days/);
  assert.throws(() => durationSeconds(""), /invalid duration/);
});

test("days since a date count from its local midnight; a date that does not read is 0", () => {
  const noon = new Date(2026, 10, 20, 12, 0, 0).getTime() / 1000;
  assert.equal(daysSince("2026-11-20", noon), 0);
  assert.equal(daysSince("2026-11-10", noon), 10);
  assert.equal(daysSince("", noon), 0);
  assert.equal(daysSince("yesterday", noon), 0);
});

test("the report groups tasks by outcome and lists those sharing a note together", () => {
  const out = printReport(
    [
      { group: "progress", tid: "b", note: "pull request open" },
      { group: "needs", tid: "a", note: "merged but not consolidated, run jig-consolidate" },
      { group: "progress", tid: "c", note: "" },
      { group: "progress", tid: "d", note: "pull request open" },
    ],
    false,
    "2026-11-20",
    7,
  );
  assert.equal(
    out,
    "needs you (1):\n  merged but not consolidated, run jig-consolidate: a\nin progress (3):\n  c\n  pull request open: b, d\n",
  );
});

test("a long group wraps at 88 columns", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ group: "progress", tid: `task-number-${i}`, note: "" }));
  for (const line of printReport(rows, false, "2026-11-20", 7).split("\n")) assert.ok(Buffer.byteLength(line) <= 88, line);
});

test("a trim keeps the last ten runs and every older purge line", () => {
  let log = "";
  for (let i = 0; i < 12; i++) log += `--- run 2026-11-${10 + i}T00:00:00Z forge=none\n2026-11-${10 + i}T00:00:01Z task=t${i} action=purge\n2026-11-${10 + i}T00:00:01Z task=k${i} action=preserve\n`;
  const out = trimmedLog(log);
  assert.ok(out.startsWith("2026-11-10T00:00:01Z task=t0 action=purge\n2026-11-11T00:00:01Z task=t1 action=purge\n--- run 2026-11-12"));
  assert.ok(!out.includes("task=k1 "));
  assert.ok(out.includes("task=k11 "));
  assert.equal(trimmedLog(out), out);
});

test("a trim caps a run's output and counts what it dropped", () => {
  const noise = Array.from({ length: LOG_KEEP_OUTPUT + 5 }, (_, i) => `noise ${i}\n`).join("");
  const out = trimmedLog(`--- run 2026-11-10T00:00:00Z forge=none\n${noise}`);
  assert.ok(out.endsWith("housekeeping: log trimmed: 5 more lines of output in this run dropped\n"));
  assert.equal(trimmedLog(out), out);
});

test("the open items of a roadmap are the unchecked ones that name a task", () => {
  const md = "- [ ] `a-1` — first\n- [x] `b` — done\n  * [ ] `c` - nested\n- [ ] no id here\n- [ ] `a-1` — again\n- [ ] `.x` — hidden\n";
  assert.deepEqual(roadmapOpenIds(md), ["a-1", "c"]);
});
