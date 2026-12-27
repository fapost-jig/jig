// The tests a running `jig verify` has seen, told in the record it holds (src/core/verify/counts.ts): the record stays what its other
// readers take it for, and the count can neither fail the run nor bring back a record that was given back.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { busyClaim, busyHolder, busyValue } from "../src/core/verify/busy.ts";
import type { BusyIo } from "../src/core/verify/busy.ts";
import { readSteps } from "../src/core/runsteps.ts";
import { COUNTS_ENV, countsIn, countsLine, startCounts, tally, tell } from "../src/core/verify/counts.ts";
import { cmdVerify } from "../src/core/verify/verify.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";

const NOW = Math.floor(Date.now() / 1000);

/** The run's own pid, a clock that stands, and its ticks run by hand. */
function io(pid: number, alive: readonly number[] = []): BusyIo & { tick(): void; ticking(): number } {
  const ticks = new Set<() => void>();
  return {
    now: () => NOW,
    pid,
    alive: (p) => alive.includes(p),
    sleep: () => Promise.resolve(),
    every: (_seconds, fn) => {
      ticks.add(fn);
      return () => void ticks.delete(fn);
    },
    tick: () => ticks.forEach((f) => f()),
    ticking: () => ticks.size,
  };
}

test("the totals are added up from the lines of every test program, a broken line passed over, and read back from the last whole line", () => {
  assert.deepEqual(tally("files 3\npass\npass\nfail\nfiles 2\nxx\npas"), { passed: 2, failed: 1, files: 5 });
  assert.deepEqual(tally("pass\n"), { passed: 1, failed: 0, files: undefined });
  const record = `pid: 7\n${countsLine({ passed: 1, failed: 0, files: undefined })}${countsLine({ passed: 118, failed: 2, files: 222 })}tests: 119 pas`;
  assert.deepEqual(countsIn(record), { passed: 118, failed: 2, files: 222 });
  assert.equal(countsIn("checkout: /x\npid: 7\n"), undefined);
});

test("the record with a count is still read whole by those who wait for the run", (t) => {
  const dir = `${tmpDir(t)}/.ai/runtime/verify`;
  const mine = io(7);
  assert.ok(busyClaim(mine, "/work/a", dir, 60));
  const c = startCounts(mine, dir);
  assert.ok(c !== undefined);
  mine.tick();
  assert.equal(countsIn(fs.readFileSync(`${dir}/busy/run`, "utf8")), undefined, "nothing counted is no zero");
  fs.appendFileSync(c.file, "files 4\npass\n");
  mine.tick();
  mine.tick();
  fs.appendFileSync(c.file, "fail\n");
  mine.tick();
  const text = fs.readFileSync(`${dir}/busy/run`, "utf8");
  assert.deepEqual(countsIn(text), { passed: 1, failed: 1, files: 4 });
  assert.equal(text.match(/^tests:/gm)?.length, 2, "a total that did not change is not told again");
  assert.deepEqual(busyHolder(io(8, [7]), dir, 60), [0, "/work/a"]);
  c.end();
  assert.equal(mine.ticking(), 0);
  assert.equal(fs.existsSync(c.file), false);
});

test("the record names the first test that failed, and its totals read as they did without the name", (t) => {
  const dir = `${tmpDir(t)}/.ai/runtime/verify`;
  const mine = io(7);
  busyClaim(mine, "/work/a", dir, 60);
  const c = startCounts(mine, dir);
  assert.ok(c !== undefined);
  // A line that is cut or says no time is no failure's name; one that came with no name leaves the next to be the first.
  fs.appendFileSync(c.file, "files 4\npass\nfail\nfailed soon x\nfail\nfailed 1700000100 keeps the pid: 9\nfail\nfailed 1700000200 another\n");
  mine.tick();
  const record = fs.readFileSync(`${dir}/busy/run`, "utf8");
  const totals = { passed: 1, failed: 3, files: 4, first: { name: "keeps the pid: 9", at: 1700000100 } };
  assert.deepEqual(countsIn(record), totals);
  assert.match(record, /^tests: 1 passed, 3 failed, of 4 files$/m, "the line an older reader knows");
  assert.equal(busyValue(`${dir}/busy/run`, "pid"), "7");
  assert.deepEqual(c.end(), totals);
  assert.equal(tally("fail\nfailed 1700000100 cut o").first, undefined);
});

test("a record that was given back is not brought back, and one another run took is left alone", (t) => {
  const dir = `${tmpDir(t)}/.ai/runtime/verify`;
  const mine = io(7);
  busyClaim(mine, "/work/a", dir, 60);
  const c = startCounts(mine, dir);
  assert.ok(c !== undefined);
  fs.appendFileSync(c.file, "pass\n");
  fs.rmSync(`${dir}/busy`, { recursive: true });
  assert.equal(tell(mine, dir, c.file, ""), "");
  assert.equal(fs.existsSync(`${dir}/busy`), false);
  busyClaim(io(8), "/work/b", dir, 60);
  const before = fs.readFileSync(`${dir}/busy/run`, "utf8");
  mine.tick();
  assert.equal(fs.readFileSync(`${dir}/busy/run`, "utf8"), before);
  // The file of the count has the other run's numbers now: the end of the first leaves it.
  c.end();
  assert.equal(fs.existsSync(c.file), true);
  assert.equal(startCounts(mine, ""), undefined, "a run that holds no record counts for nobody");
  assert.equal(startCounts(mine, `${dir}/busy`), undefined, "nor does it write in any other directory");
});

const project = repoOnce("verify-counts", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\nprofiles: [alpha]\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const name of ["generic", "alpha"]) {
    writeFile(dir, `.ai/profiles/${name}/profile.yaml`, `detect: always\n${name === "generic" ? "verifies: nothing\n" : "scope: [explain]\n"}`);
    writeFile(dir, `.ai/profiles/${name}/verify.sh`, "#!/usr/bin/env bash\nexit 0\n");
  }
  commitAll(dir, "init");
  return dir;
});

test("a run tells the checks where to count and the clone which part goes on, and both records are gone when it ends; a plan leaves none", async (t) => {
  const root = project(t);
  const mine = io(7);
  const dir = path.join(root, ".ai", "runtime", "verify");
  let seen: ReturnType<typeof countsIn>;
  let out = "";
  let told: unknown;
  const steps: string[] = [];
  const verify = (...args: string[]): Promise<number> => cmdVerify({
    ctx: coreCtx(root),
    args,
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: (x) => (out += x) },
    busyIo: mine,
    onTests: (tests) => (told = tests),
    pending: () => Promise.resolve({ code: 0, lines: [] }),
    runScript: (script, o) => {
      for (const s of readSteps(root, io(1, [7]))) steps.push(`${s.command} in ${s.checkout} at ${s.step}`);
      if (script.includes("alpha") && !args.includes("--explain")) {
        fs.appendFileSync(o.baseEnv[COUNTS_ENV] as string, "pass\npass\n");
        mine.tick();
        // The last ones come after the last look at the file, and are in the totals at the end all the same.
        fs.appendFileSync(o.baseEnv[COUNTS_ENV] as string, "fail\n");
        assert.equal(busyValue(path.join(dir, "busy", "run"), "pid"), "7");
        seen = countsIn(fs.readFileSync(path.join(dir, "busy", "run"), "utf8"));
      }
      return Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
    },
  });
  assert.equal(await verify("--full"), 0, out);
  assert.deepEqual(steps, [`jig verify in ${root} at generic`, `jig verify in ${root} at alpha`]);
  assert.deepEqual(readSteps(root, io(1, [7])), []);
  await verify("--full", "--explain");
  assert.equal(steps.length, 2, "a plan tells nothing");
  assert.deepEqual(seen, { passed: 2, failed: 0, files: undefined });
  assert.deepEqual(told, { passed: 2, failed: 1, files: undefined });
  assert.deepEqual(["counts", "busy"].map((f) => fs.existsSync(path.join(dir, f))), [false, false]);
});
