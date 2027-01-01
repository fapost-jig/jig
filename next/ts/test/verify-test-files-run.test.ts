// `jig verify --files` with verify.test_files_skip_wait, run through the core on a project built once: which runs go beside a run of
// another checkout that holds the clone, and what the profile, the records and the caller are told.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { readSteps } from "../src/core/runsteps.ts";
import type { BusyIo } from "../src/core/verify/busy.ts";
import { cmdVerify } from "../src/core/verify/verify.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

const NOW = Math.floor(Date.now() / 1000);
const ME = 7;
const HOLDER = 11;

const project = repoOnce("verify-test-files-run", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\ngit.base_branch: main\nprofiles: [alpha]\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  writeFile(dir, ".ai/profiles/generic/profile.yaml", "detect: always\nverifies: nothing\n");
  writeFile(dir, ".ai/profiles/alpha/profile.yaml", "detect: always\nscope: [changed, environment]\n");
  for (const name of ["generic", "alpha"]) writeFile(dir, `.ai/profiles/${name}/verify.sh`, "#!/usr/bin/env bash\nexit 0\n");
  writeFile(dir, "a.test.ts", "");
  writeFile(dir, "src.ts", "");
  writeFile(dir, "wide.test.ts", "");
  writeFile(dir, ".ai/verify/alpha.map", "wide.test.ts ALL\n");
  commitAll(dir, "init");
  return dir;
});

interface Seen {
  readonly root: string;
  readonly dir: string;
  readonly out: string;
  readonly slept: number;
  /** JIG_VERIFY_BUSY_HELD as the profile got it, and whether the run's step was marked while it ran. */
  readonly held: string | undefined;
  readonly marked: boolean;
  readonly named: boolean | undefined;
  readonly skipped: boolean | undefined;
  /** The holder's record and its counts file, as they are after the run. */
  readonly record: string;
  readonly counts: string;
}

const RECORD = (checkout: string): string => `checkout: ${checkout}\npid: ${HOLDER}\nttl: 1800\nsince: ${NOW}\n`;

/** One run of `jig verify` while a run of another checkout holds the clone; it gives the clone back when it is first waited for. */
async function verified(t: TestCtx, local: string, args: readonly string[], env: Record<string, string> = {}): Promise<Seen> {
  const root = paths.fromOs(project(t));
  const dir = `${root}/.ai/runtime/verify`;
  writeFile(root, ".ai/config.local.yaml", local);
  writeFile(root, ".ai/runtime/verify/busy/run", RECORD(`${root}-other`));
  writeFile(root, ".ai/runtime/verify/counts", "files 3\npass\n");
  let slept = 0;
  let out = "";
  let held: string | undefined;
  let marked = false;
  let named: boolean | undefined;
  let skipped: boolean | undefined;
  let record = "";
  let counts = "";
  // With a container, its record is the only one a run may wait for here; else the clone's.
  const cache = env["XDG_CACHE_HOME"];
  const holders = cache === undefined ? path.join(dir, "busy", "run") : path.join(cache, "jig/verify-env/box/busy/run");
  const io: BusyIo = {
    now: () => NOW,
    pid: ME,
    alive: (p) => p === ME || p === HOLDER,
    sleep: () => {
      if (++slept > 5) return Promise.reject(new Error("the run did not stop waiting"));
      // What the holder left is read before it gives the clone back.
      record = fs.readFileSync(path.join(dir, "busy", "run"), "utf8");
      fs.rmSync(holders, { force: true });
      return Promise.resolve();
    },
    every: () => () => undefined,
  };
  const ctx = coreCtx(root, { env });
  const code = await cmdVerify({
    ctx,
    args,
    stdin: () => Promise.resolve(""),
    out: { out: (x) => (out += x), err: (x) => (out += x) },
    busyIo: io,
    runEnvIo: { exec: ctx.exec, onPath: () => false, environment: () => Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) },
    pending: () => Promise.resolve({ code: 0, lines: [] }),
    runScript: (script, o) => {
      if (script.includes("alpha")) {
        held = o.baseEnv["JIG_VERIFY_BUSY_HELD"];
        marked = readSteps(root, { ...io, pid: 1 }).length === 1 && fs.readFileSync(path.join(root, ".ai/runtime/steps", String(ME)), "utf8").includes("\nskips: clone\n");
        if (slept === 0) {
          record = fs.readFileSync(path.join(dir, "busy", "run"), "utf8");
          counts = fs.readFileSync(path.join(dir, "counts"), "utf8");
        }
      }
      return Promise.resolve({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
    },
    onNamed: (only) => (named = only),
    onClone: (_seconds, skip) => (skipped = skip),
  });
  assert.equal(code, 0, out);
  assert.deepEqual(readSteps(root, io), [], "no step is left");
  return { root, dir, out, slept, held, marked, named, skipped, record, counts };
}

const ON = "verify.test_files_skip_wait: true\n";

test("with the key, a run of test files alone goes beside the holder and leaves its record and its counts as they were", async (t) => {
  const s = await verified(t, ON, ["--files", "a.test.ts"]);
  assert.equal(s.slept, 0, s.out);
  assert.deepEqual([s.record, s.counts], [RECORD(`${s.root}-other`), "files 3\npass\n"]);
  assert.deepEqual([s.held, s.marked, s.named, s.skipped], [s.dir, true, true, true]);
  assert.match(s.out, /^verify: only test files are named, so this run does not wait for the one in .*-other \(verify\.test_files_skip_wait\)$/m);
});

test("with the key, a list with a code file waits", async (t) => {
  const s = await verified(t, ON, ["--files", "a.test.ts,src.ts"]);
  assert.deepEqual([s.slept, s.named, s.skipped, s.marked], [1, false, false, false], s.out);
});

test("with the key, a test file the project's map sends to the full set waits", async (t) => {
  const s = await verified(t, ON, ["--files", "wide.test.ts"]);
  assert.deepEqual([s.slept, s.named, s.skipped, s.marked], [1, false, false, false], s.out);
});

test("without the key a run of test files waits as it did, and is still told to name only test files", async (t) => {
  const s = await verified(t, "", ["--files", "a.test.ts"]);
  assert.deepEqual([s.slept, s.named, s.skipped, s.marked], [1, true, false, false], s.out);
});

test("with the key, a run with no --files waits", async (t) => {
  const s = await verified(t, ON, ["--full"]);
  assert.deepEqual([s.slept, s.named, s.skipped, s.marked], [1, undefined, false, false], s.out);
});

test("the record of a shared container is still taken", async (t) => {
  const cache = paths.fromOs(tmpDir(t));
  const box = `${cache}/jig/verify-env/box`;
  writeFile(cache, "jig/verify-env/box/busy/run", RECORD("/other/clone"));
  const s = await verified(t, `${ON}run.exec: docker exec -i box\n`, ["--files", "a.test.ts"], { XDG_CACHE_HOME: cache });
  assert.equal(s.skipped, true);
  assert.match(s.out, /waited 2s for the run in \/other\/clone \(environment box\)/);
  assert.equal(fs.existsSync(`${box}/busy/run`), false, "taken and given back");
});
