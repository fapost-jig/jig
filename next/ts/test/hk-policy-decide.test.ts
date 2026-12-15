// The housekeeping policy table as the port decides it (core/housekeeping/decide.ts), one TS test for each test of
// tests/housekeeping.t.sh that called bash's `housekeeping_decide` directly (task bash-tests-to-ts-5, block HK1). The
// bash tests stay in that file as long as the bash library ships; these hold the port's own decision to the same table.
// The pure function of its strings: no repository, no workspace.

import assert from "node:assert/strict";
import { test } from "node:test";
import { housekeepingDecide } from "../src/core/housekeeping/decide.ts";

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

test("decide: a consolidated, merged task is purged", () => {
  assert.equal(decide("consolidated", "merged", "", 1, 14, 60), "purge");
});

test("decide: released true is the same as released omitted, and purges", () => {
  assert.equal(decide("consolidated", "merged", "", 1, 14, 60, "true"), "purge");
});

test("decide: a consolidated, merged task on an unreleased base is kept and flagged", () => {
  assert.equal(decide("consolidated", "merged", "", 1, 14, 60, "false"), "preserve base-unreleased");
});

test("decide: an active or ready merged task needs consolidation whatever its base", () => {
  assert.equal(decide("active", "merged", "", 1, 14, 60, "false"), "preserve needs-consolidation");
  assert.equal(decide("ready", "merged", "", 1, 14, 60, "false"), "preserve needs-consolidation");
});

test("decide: released changes nothing but the consolidated and merged pair", () => {
  for (const st of ["active", "ready", "consolidated", "abandoned"]) {
    for (const remote of ["open", "closed", "unknown"]) {
      assert.equal(decide(st, remote, "", 1, 14, 60, "true"), decide(st, remote, "", 1, 14, 60, "false"), `released changed ${st}/${remote}`);
    }
  }
});

test("decide: an active merged task needs consolidation", () => {
  assert.equal(decide("active", "merged", "", 1, 14, 60), "preserve needs-consolidation");
});

test("decide: a ready merged task needs consolidation", () => {
  assert.equal(decide("ready", "merged", "", 1, 14, 60), "preserve needs-consolidation");
});

test("decide: an open pull request preserves every status", () => {
  for (const st of ["active", "ready", "consolidated", "abandoned"]) assert.equal(decide(st, "open", "", 1, 14, 60), "preserve", `status ${st} on open`);
});

test("decide: a closed pull request asks whether an active or ready task is abandoned", () => {
  assert.equal(decide("active", "closed", "", 1, 14, 60), "preserve abandoned?");
  assert.equal(decide("ready", "closed", "", 1, 14, 60), "preserve abandoned?");
});

test("decide: an unknown remote preserves every status", () => {
  for (const st of ["active", "ready", "consolidated"]) assert.equal(decide(st, "unknown", "", 1, 14, 60), "preserve", `status ${st} on unknown`);
});

test("decide: an abandoned task is archived only past the ttl", () => {
  assert.equal(decide("abandoned", "unknown", "", 14, 14, 60), "preserve", "at the ttl");
  assert.equal(decide("abandoned", "unknown", "", 15, 14, 60), "archive", "past the ttl");
});

test("decide: an abandoned task past the ttl is archived whatever its remote", () => {
  for (const remote of ["merged", "open", "closed", "unknown"]) assert.equal(decide("abandoned", remote, "", 30, 14, 60), "archive", `abandoned on ${remote}`);
});

test("decide: a stale unfinished task is archived", () => {
  assert.equal(decide("active", "unknown", "", 60, 14, 60), "preserve", "at stale_after");
  assert.equal(decide("active", "unknown", "", 61, 14, 60), "archive", "past stale_after");
  assert.equal(decide("ready", "unknown", "", 61, 14, 60), "archive");
  assert.equal(decide("active", "unknown", "true", 99, 14, 60), "archive", "paused or not");
});

test("decide: a stale task with a flag or a pull request is flagged, not archived", () => {
  assert.equal(decide("active", "merged", "", 99, 14, 60), "preserve needs-consolidation,STALE_CANDIDATE");
  assert.equal(decide("active", "closed", "", 99, 14, 60), "preserve abandoned?,STALE_CANDIDATE");
  assert.equal(decide("active", "open", "", 99, 14, 60), "preserve STALE_CANDIDATE");
  assert.equal(decide("ready", "open", "true", 99, 14, 60), "preserve STALE_CANDIDATE");
});

test("decide: a consolidated task is never archived", () => {
  assert.equal(decide("consolidated", "unknown", "", 99, 14, 60), "preserve STALE_CANDIDATE");
  assert.equal(decide("consolidated", "merged", "", 99, 14, 60), "purge");
});

test("decide: a consolidated task that never started is purged, and only when its remote is unknown", () => {
  // The arguments: status remote paused age ttl stale released from reason started.
  assert.equal(decide("consolidated", "unknown", "", 1, 14, 60, "true", "", "", "false"), "purge");
  assert.equal(decide("consolidated", "unknown", "", 99, 14, 60, "true", "", "", "false"), "purge", "no stale flag");
  assert.equal(decide("consolidated", "unknown", "", 1, 14, 60, "true", "", "", "true"), "preserve");
  assert.equal(decide("consolidated", "unknown", "", 1, 14, 60), "preserve", "started omitted");
  assert.equal(decide("consolidated", "unknown", "", 99, 14, 60, "true", "", "", "true"), "preserve STALE_CANDIDATE");
  assert.equal(decide("consolidated", "closed", "", 1, 14, 60), decide("consolidated", "closed", "", 1, 14, 60, "true", "", "", "false"));
  assert.equal(decide("active", "unknown", "", 99, 14, 60), decide("active", "unknown", "", 99, 14, 60, "true", "", "", "false"));
  assert.equal(decide("abandoned", "unknown", "", 99, 14, 60), decide("abandoned", "unknown", "", 99, 14, 60, "true", "", "", "false"));
  assert.equal(decide("archived", "unknown", "", 99, 14, 60), decide("archived", "unknown", "", 99, 14, 60, "true", "", "", "false"));
});

test("decide: an archive carries no stale flag", () => {
  assert.equal(decide("abandoned", "unknown", "", 99, 14, 60), "archive");
  assert.equal(decide("active", "unknown", "", 99, 14, 60), "archive");
});

test("decide: an archived task is preserved and never stale", () => {
  assert.equal(decide("archived", "unknown", "", 1, 14, 60), "preserve");
  assert.equal(decide("archived", "unknown", "", 999, 14, 60), "preserve");
  assert.equal(decide("archived", "open", "", 999, 14, 60), "preserve");
  assert.equal(decide("archived", "closed", "", 999, 14, 60), "preserve");
});

test("decide: an archived task whose work merged needs consolidation", () => {
  assert.equal(decide("archived", "merged", "", 1, 14, 60), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "true", 999, 14, 60), "preserve needs-consolidation");
});

test("decide: a task archived while unfinished and merged needs consolidation", () => {
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "active", "stale"), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "ready", "stale"), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "active", "manual"), "preserve needs-consolidation");
  // Paused changes nothing, and neither does an archive from before the keys.
  assert.equal(decide("archived", "merged", "true", 999, 14, 60, "true", "active", "stale"), "preserve needs-consolidation");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "", ""), "preserve needs-consolidation");
});

test("decide: an archived abandoned or absorbed task whose work merged is not flagged", () => {
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "abandoned", "abandoned"), "preserve");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "abandoned", "manual"), "preserve");
  assert.equal(decide("archived", "merged", "true", 999, 14, 60, "true", "abandoned", "abandoned"), "preserve");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "active", "absorbed"), "preserve");
  assert.equal(decide("archived", "merged", "", 1, 14, 60, "true", "ready", "absorbed"), "preserve");
  assert.equal(decide("archived", "merged", "true", 999, 14, 60, "true", "active", "absorbed"), "preserve");
});

test("decide: an abandoned task is never flagged for consolidation", () => {
  assert.equal(decide("abandoned", "merged", "true", 1, 14, 60), "preserve");
  assert.equal(decide("abandoned", "merged", "", 1, 14, 60), "preserve");
});

test("decide: a closed pull request asks only a task that is not abandoned yet", () => {
  assert.equal(decide("abandoned", "closed", "", 1, 14, 60), "preserve");
  assert.equal(decide("consolidated", "closed", "", 1, 14, 60), "preserve abandoned?");
});

test("decide: pause never changes the action", () => {
  for (const st of ["active", "ready", "consolidated"]) {
    for (const remote of ["open", "closed", "unknown"]) assert.equal(decide(st, remote, "", 1, 14, 60), decide(st, remote, "true", 1, 14, 60), `paused changed ${st}/${remote}`);
  }
});

test("decide: a paused, merged active or ready task still needs consolidation", () => {
  assert.equal(decide("active", "merged", "true", 1, 14, 60), "preserve needs-consolidation");
  assert.equal(decide("ready", "merged", "true", 1, 14, 60), "preserve needs-consolidation");
});

test("decide: a paused, consolidated, merged task is still purged", () => {
  assert.equal(decide("consolidated", "merged", "true", 1, 14, 60), "purge");
});

test("decide: a paused task is still reported stale", () => {
  assert.equal(decide("active", "open", "true", 99, 14, 60), "preserve STALE_CANDIDATE");
});
