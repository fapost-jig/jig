// The clock seam of the port (core/clock.ts): what a pinned and an unpinned JIG_NOW answer, the decimal reading of a pinned
// number, the rule against a malformed one, and a day counted from its midnight.
//
// Moved from tests/clock.t.sh (task bash-tests-to-ts-7). The rule is 0.51.2's (`jig_now_valid`), its answers written out here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkJigNow, fixedClock, nowUtc, systemClock, today } from "../src/core/clock.ts";
import { JigError } from "../src/core/errors.ts";
import { daysSince } from "../src/core/housekeeping/housekeeping.ts";

/** Runs `fn` with the process in time zone `tz`, as bash's tests run a command under TZ=<zone>. */
function inZone<T>(tz: string, fn: () => T): T {
  const saved = process.env["TZ"];
  process.env["TZ"] = tz;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env["TZ"];
    else process.env["TZ"] = saved;
  }
}

test("an unpinned clock reads the real time, as a UTC stamp and a local date", () => {
  const before = Math.floor(Date.now() / 1000);
  const clock = systemClock({ JIG_NOW: "" });
  const at = clock.epoch();
  const after = Math.floor(Date.now() / 1000);
  assert.ok(at >= before - 2 && at <= after + 2, `epoch ${at} is not within 2 s of the real clock`);
  assert.ok(systemClock({}).epoch() >= before, "with no JIG_NOW at all the clock is the real one too");
  assert.match(nowUtc(clock), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.match(today(clock), /^\d{4}-\d\d-\d\d$/);
});

test("a pinned clock answers that instant: the UTC stamp as it is, the date in the local zone", () => {
  inZone("UTC", () => {
    const clock = systemClock({ JIG_NOW: "1700000000" });
    assert.equal(clock.epoch(), 1700000000);
    assert.equal(nowUtc(clock), "2023-11-14T22:13:20Z");
    assert.equal(today(clock), "2023-11-14");
  });
  // 22:13 UTC on the 14th is already the 15th at UTC+9.
  inZone("Asia/Tokyo", () => {
    const clock = systemClock({ JIG_NOW: "1700000000" });
    assert.equal(today(clock), "2023-11-15");
    assert.equal(nowUtc(clock), "2023-11-14T22:13:20Z");
  });
});

test("a pinned number with leading zeros is decimal", () => {
  // 08 and 09 are not octal digits; a leading zero must not turn them into errors.
  assert.equal(systemClock({ JIG_NOW: "0000000009" }).epoch(), 9);
  assert.equal(systemClock({ JIG_NOW: "08" }).epoch(), 8);
  assert.equal(systemClock({ JIG_NOW: "007" }).epoch(), 7);
  assert.equal(systemClock({ JIG_NOW: "0" }).epoch(), 0);
  assert.equal(systemClock({ JIG_NOW: "12345678901234" }).epoch(), 12345678901234, "14 digits are the most");
});

test("a JIG_NOW that is not plain seconds is refused whatever reads the clock: signs, fractions, spaces, hex and too many digits", () => {
  for (const bad of ["abc", "-5", "1.5", " 1700000000", "12 3", "123456789012345", "17000000000000000", "0x10", "1e9"]) {
    assert.throws(
      () => systemClock({ JIG_NOW: bad }),
      (e: unknown) => e instanceof JigError && e.code === "usage" && e.message === `JIG_NOW must be seconds since the epoch, got '${bad}'`,
      bad,
    );
    assert.throws(() => checkJigNow({ JIG_NOW: bad }), JigError, bad);
  }
});

test("the days since a date are counted from its midnight, whatever the real hour of a pinned run", () => {
  inZone("UTC", () => {
    // 2023-11-14 00:30 UTC: one day after the 13th, not yet one after its noon.
    assert.equal(daysSince("2023-11-13", 1699921800), 1);
    assert.equal(daysSince("2023-11-14", 1699921800), 0);
    // 2023-11-14 23:30 UTC: still one day after the 13th.
    assert.equal(daysSince("2023-11-13", 1700004600), 1);
    assert.equal(daysSince("2023-11-13", fixedClock(1700004600).epoch()), 1);
  });
});
