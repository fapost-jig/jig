// The shell module (core/verify/profiles/shell.ts): which filters tests/run.sh is started with when several changed paths ask for
// some. One start a filter, so a filter whose tests another one selects too would run them twice.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { distinctFilters, hiddenTests, shell } from "../src/core/verify/profiles/shell.ts";
import type { ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

test("a filter whose tests another filter selects too is dropped, the first of two equal ones stays, and one that shares only some stays", () => {
  const names = ["a::test_one", "a::test_two", "b::test_one", "b::test_three", "c::test_c"];
  const kept = (...filters: string[]): string[] => distinctFilters(filters, { names, hidden: false });
  const union = (filters: readonly string[]): string[] => names.filter((n) => filters.some((f) => n.includes(f)));

  assert.deepEqual(kept("a::", "a::test_one"), ["a::"]);
  assert.deepEqual(kept("a::test_one", "a::"), ["a::"]);
  // By what they select, not by their text: neither contains the other.
  assert.deepEqual(kept("three", "b::"), ["b::"]);
  assert.deepEqual(kept("c::", "test_c"), ["c::"]);
  assert.deepEqual(kept("test_c", "c::"), ["test_c"]);
  // `a::` and `test_one` share a::test_one, and each has one of its own.
  assert.deepEqual(kept("a::", "test_one"), ["a::", "test_one"]);
  // Two filters that together select a third's tests do not each cover it.
  assert.deepEqual(kept("a::test_one", "b::test_one", "test_one"), ["test_one"]);
  assert.deepEqual(kept("a::", "b::", "test_one"), ["a::", "b::", "test_one"]);
  const words = ["a::", "a::test_one", "b::", "c::", "test_c", "test_one", "test_t", "three"];
  for (let set = 1; set < 1 << words.length; set++) {
    const given = words.filter((_, i) => (set >> i) & 1);
    assert.deepEqual(union(kept(...given)), union(given), given.join(" "));
  }
});

test("where a test file may define a test its text does not show, only a filter that contains another is dropped", () => {
  const tests = { names: ["c::test_c"], hidden: true };
  assert.deepEqual(distinctFilters(["c::", "test_c"], tests), ["c::", "test_c"]);
  assert.deepEqual(distinctFilters(["c::", "c::test_c"], tests), ["c::"]);
});

/** A project of tests/*.t.sh files and a tests/run.sh that logs what it is started with; no repository and no linter, which this never asks. */
function project(t: { after(fn: () => void): void }, files: Record<string, string>): { root: string; log: string } {
  const root = tmpDir(t);
  const log = path.join(root, "run.log");
  fs.mkdirSync(path.join(root, "tests"));
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(root, "tests", rel), text);
  fs.writeFileSync(path.join(root, "tests", "run.sh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`, { mode: 0o755 });
  return { root, log };
}

/** What the plan and the run say and start for changed paths the map decides as `decisions`. */
async function filters(p: { root: string; log: string }, ...decisions: string[]): Promise<{ plan: string; ran: string; verdict: string }> {
  const run = (explain: boolean): Promise<ProfileResult> =>
    shell(
      {
        name: "shell",
        dir: "",
        explain,
        scope: { files: decisions.map((_, i) => `f${i}`), base: "", fullRun: "ci" },
        mapped: { changed: decisions.map((d, i) => `f${i}\t${d}`), all: [] },
        covered: "lint=other",
        checks: [{ role: "tests", field: "narrowed", value: "{selection}" }],
        streams: "merged",
      },
      { root: p.root, env: { PATH: "/usr/bin:/bin", HOME: p.root }, tmpDir: p.root },
    );
  const plan = (await run(true)).output;
  const r = await run(false);
  assert.equal(r.code, 0, r.output);
  return {
    plan: /tests \(tests\/run\.sh\): filtered \(([^)]*)\)/.exec(plan)?.[1] ?? plan,
    ran: fs.readFileSync(p.log, "utf8").trim().split("\n").join(","),
    verdict: /tests \(tests\/run\.sh\): (.*)/.exec(r.output)?.[1] ?? r.output,
  };
}

test("the plan and the run start tests/run.sh for the same filters, each test once", { skip: process.platform === "win32" ? "tests/run.sh is a POSIX script" : false }, async (t) => {
  const plain = { "a.t.sh": "test_one() { :; }\ntest_two() { :; }\n", "b.t.sh": "test_b() { :; }\n" };
  assert.deepEqual(await filters(project(t, plain), "a::", "a::test_one"), { plan: "test filters: a::", ran: "a::", verdict: "pass (scope: 1 filters)" });
  assert.deepEqual(await filters(project(t, plain), "a::test_one", "b:: test_b", "ALL"), { plan: "test filters, full set left to CI: a::test_one,b::", ran: "a::test_one,b::", verdict: "pass (scope: 2 filters, full set left to CI)" });
  // One file holds a definition the profile does not read, so its filter may run a test the other does not.
  assert.deepEqual(await filters(project(t, { "z.t.sh": "test_one() { :; }\ntest_two-b() { :; }\n" }), "z::", "test_one"), { plan: "test filters: test_one,z::", ran: "test_one,z::", verdict: "pass (scope: 2 filters)" });
});

test("a definition the profile does not read, a sourced file and an eval may hide a test; a comment line does not", () => {
  const unread = ["test_two-b() { :; }", "if true; then test_two() { :; }; fi", "test_one() { :; }; test_two() { :; }", "test_two ( ) { :; }", "function test_two-b {", "test_two{b}() { :; }", '\\. "$HOME/lib.sh"', '\\eval "$more"', '[ $# -gt 9 ] || . "$HOME/lib.sh"', 'then eval "$more"', "source lib.sh"];
  for (const line of unread) assert.equal(hiddenTests(`test_one() { :; }\n${line}\n`, new Set(["test_one"])), true, line);
  for (const line of ["  # source of it: . lib.sh", "test_one || exit 1", "my_test_two() { :; }"]) assert.equal(hiddenTests(`test_one() { :; }\n${line}\n`, new Set(["test_one"])), false, line);
});
