// The sweep of processes a run leaves in its environment (core/verify/runenv.ts Sweeper, SWEEP_SCRIPT), run for real: the
// "environment" is this machine (`env` as the prefix), so the processes are this machine's /proc. Linux only: where /proc has
// no environ of processes (macOS, Windows) the scenario skips.
// Moved from tests/verify-bash.t.sh (task bash-tests-to-ts-6): test_verify_orphans_the_helper_ends_only_the_exact_token and
// test_verify_orphans_the_helper_kills_what_ignores_term.
// Rests on adr-20261125-verify-ends-the-processes-it-started.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { realRunEnvIo, Sweeper } from "../src/core/verify/runenv.ts";
import { makeProject, tmpDir } from "./helpers.ts";

const skipWithoutProc = {
  skip: process.platform === "win32" ? "Windows has no /proc environ of processes" : !fs.existsSync(`/proc/${process.pid}/environ`) ? "no readable /proc here (macOS): the processes of an environment cannot be walked" : false,
};

type T = { after(fn: () => void): void };

interface Started {
  readonly child: ChildProcess;
  readonly gone: Promise<void>;
  isGone(): boolean;
}

/** A process of its own that lives until it is killed; stopped with the test. */
function start(t: T, command: string, args: readonly string[]): Started {
  const child = spawn(command, [...args], { stdio: "ignore" });
  let ended = false;
  const gone = new Promise<void>((resolve) => {
    child.on("exit", () => {
      ended = true;
      resolve();
    });
  });
  t.after(() => {
    child.kill("SIGKILL");
  });
  return { child, gone, isGone: () => ended };
}

function sweeper(t: T): Sweeper {
  const root = makeProject(tmpDir(t), "profiles: [generic]\n");
  const ctx: JigCtx = { root, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: undefined };
  return new Sweeper(realRunEnvIo(ctx), ctx, { exec: "env", where: "the test", path: "", refusal: "" }, () => {});
}

/** Wait until `list()` holds every token in `want`, polling; the processes need a moment to be the ones that carry the variable. */
async function listed(s: Sweeper, want: readonly string[]): Promise<string[]> {
  const end = Date.now() + 30_000;
  for (;;) {
    const got = (await s.list()) ?? [];
    if (want.every((w) => got.includes(w)) || Date.now() > end) return got;
    await new Promise((r) => setTimeout(r, 100));
  }
}

test("the sweep ends only the exact token: not a longer one, not another variable, not a word inside a value", skipWithoutProc, async (t) => {
  const s = sweeper(t);
  const h = "sweeptest";
  const a = start(t, "env", [`JIG_VERIFY_RUN=${h}-111-222`, "sleep", "120"]);
  const b = start(t, "env", [`JIG_VERIFY_RUN=${h}-111-2222`, "sleep", "120"]);
  const c = start(t, "env", [`JIG_VERIFY_RUN_TOKEN=${h}-111-222`, "sleep", "120"]);
  const d = start(t, "env", [`X=JIG_VERIFY_RUN=${h}-111-222`, "sleep", "120"]);
  const e = start(t, "sleep", ["120"]);
  const tokens = await listed(s, [`${h}-111-222`, `${h}-111-2222`]);
  // Each token is listed whole, so 111-222 is not read out of 111-2222, and the look-alikes are no token at all.
  assert.deepEqual(tokens.filter((x) => x.startsWith(h)).sort(), [`${h}-111-222`, `${h}-111-2222`]);
  assert.equal(await s.end(`${h}-111-222`), 1);
  await a.gone;
  await new Promise((r) => setTimeout(r, 300));
  for (const other of [b, c, d, e]) assert.equal(other.isGone(), false);
});

test("the sweep kills what ignores TERM, after its grace, and the token is no longer listed", skipWithoutProc, async (t) => {
  const s = sweeper(t);
  const token = "sweeptest-333-444";
  const a = start(t, "env", [`JIG_VERIFY_RUN=${token}`, "sh", "-c", 'trap "" TERM; sleep 120; sleep 120']);
  await listed(s, [token]);
  const n = await s.end(token, "1");
  assert.ok(n !== undefined && n > 0, `ended ${String(n)}`);
  await a.gone;
  assert.ok(!((await s.list()) ?? []).includes(token));
});
