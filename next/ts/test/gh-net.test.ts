// A call that reaches the network under a deadline (core/forge/net.ts `net`, `Forge.gh`): gh runs under the token of the
// clone's account for that call only, a silent gh is cut off at the call's limit (exit 124, one line naming it) and does not
// outlive the cut, the stored token is read outside the bound, and no token lands in a file.
//
// Moved from tests/gh.t.sh (task bash-tests-to-ts-7): test_gh_under_a_deadline_*, test_gh_the_stored_token_is_read_outside_jig_net
// (the jig_net / jig_gh library functions: the port's counterparts are `net` and `Forge.gh`).
// Rests on adr-20261111-git-over-https-asks-gh-for-the-clones-account and adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { exec } from "../src/core/exec.ts";
import { realNow } from "../src/core/forge/net.ts";
import { called, forgeWorld } from "./gh-helpers.ts";
import { tmpDir } from "./helpers.ts";

const ALICE_BOB = [{ login: "alice", active: true }, { login: "bob" }];

/** Every file under `dir`, with its text. */
function files(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else out.push({ file: p, text: fs.readFileSync(p, "latin1") });
  }
  return out;
}

test("under a deadline a silent gh is cut off at the call's limit, with the line that says so and none of its answer", async (t) => {
  const w = forgeWorld(t, { accounts: ALICE_BOB, pushers: ["bob"], silent: true });
  const forge = w.forge({ at: realNow() + 600 }, { JIG_NET_CALL: "1" });
  const r = await forge.gh(["pr", "create", "--title", "x"], true);
  assert.equal(r.code, 124);
  assert.equal(r.stderr, "gh: no answer within 1s; cut off\n");
  assert.equal(r.stdout, "");
  const pr = called(w.calls, "pr", "create")[0];
  assert.ok(pr !== undefined, "the gh of the pull request never ran");
  assert.equal(pr.token, "tok-bob", "the call ran under the account of the clone");
});

test("a program cut off at its limit is the process itself that ends: it does not outlive the cut or finish its work", async (t) => {
  const dir = tmpDir(t);
  const pidFile = path.join(dir, "pid");
  const marker = path.join(dir, "marker");
  // A program that records its pid, sleeps, and would write a marker if it were still alive.
  const script = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => { require("fs").writeFileSync(${JSON.stringify(marker)}, ""); }, 4000);`;
  const r = await exec("node", ["-e", script], { timeoutMs: 3000 });
  assert.equal(r.timedOut, true);
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.ok(pid > 0);
  const alive = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 20 && alive(); i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal(alive(), false, `pid ${pid} outlived the cut-off`);
  await new Promise((res) => setTimeout(res, 1600));
  assert.equal(fs.existsSync(marker), false, "the program went on after it was cut off and finished its work");
});

test("under a deadline gh sees the token of the account, and no file of the clone holds it afterwards", async (t) => {
  for (const named of [false, true]) {
    const w = forgeWorld(t, { accounts: ALICE_BOB, pushers: ["bob"] });
    if (named) w.local("github.account: bob");
    const r = await w.forge({ at: realNow() + 600 }).gh(["pr", "list"], true);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "ran:pr list\n");
    assert.equal(called(w.calls, "pr", "list")[0]?.token, "tok-bob", `named: ${named}`);
    assert.ok(!r.stdout.includes("tok-"));
    for (const f of files(path.join(w.dir, ".ai"))) assert.ok(!f.text.includes("tok-"), `a token lies in ${f.file}`);
  }
});

test("the stored token is read outside the deadline: past it nothing that goes through the network starts, and the token is still found", async (t) => {
  const w = forgeWorld(t, { accounts: ALICE_BOB });
  w.local("github.account: bob");
  const forge = w.forge({ at: realNow() - 1 });
  assert.equal(await forge.ghResolve(), true);
  assert.equal(forge.ghLogin, "bob");
  assert.equal(called(w.calls, "auth", "token").length, 1);
  const bounded = await forge.gh(["pr", "list"], true);
  assert.equal(bounded.code, 124);
  assert.equal(bounded.stderr, "gh: not started, no time left for the network under the lock\n");
  assert.deepEqual(called(w.calls, "pr", "list"), [], "a call went out past the deadline");
  // Unbounded, the same account's token is what gh sees.
  const free = await forge.gh(["pr", "list"], false);
  assert.equal(free.code, 0);
  assert.equal(called(w.calls, "pr", "list")[0]?.token, "tok-bob");
});
