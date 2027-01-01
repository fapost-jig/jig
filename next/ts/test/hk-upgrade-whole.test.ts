// `jig housekeeping` of the core, whole, on a superseded upgrade branch with an open pull request at agent.git pr: the dry
// run writes nothing; the run closes the pull request, deletes the branch here and on origin with one push, and logs it.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { housekeeping } from "../src/core/housekeeping/housekeeping.ts";
import { URL, baseAt, branches, ghRules, scene, shaOf, upgradeName, upgradeOn } from "./hk-upgrade-kit.ts";
import { programsEnv } from "./upgrade-kit.ts";
import { coreCtx, forge } from "./kit.ts";

const B = upgradeName("1.5.0");

const repo = scene("whole", "pr", (h) => {
  upgradeOn(h, B, "1.5.0");
  baseAt(h, "2.0.0");
});

test("a dry run names the branch and its pull request and changes nothing; the run closes it and deletes the branch in both places", async (t) => {
  const dir = repo(t);
  const remote = path.join(dir, "origin.git");
  const sha = shaOf(dir, B);
  const f = forge([{ cmd: "gh", match: /^pr list --state (all|open)/, answer: { code: 0, stdout: "" } }, ...ghRules({ rows: [[B, "main", sha, URL]] })]);
  const run = async (args: string[]): Promise<{ code: number; text: string; pushes: string[] }> => {
    const ctx = coreCtx(dir, { forge: f, env: programsEnv() });
    let text = "";
    const code = await housekeeping(ctx, args, { out: (s) => (text += s), err: (s) => (text += s) });
    return { code, text, pushes: ctx.gitCalls.filter((c) => /(^| )push /.test(c)) };
  };
  const log = (): string => {
    const file = path.join(dir, ".ai/runtime/housekeeping.log");
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  };

  const dry = await run(["--dry-run"]);
  assert.equal(dry.code, 0, dry.text);
  assert.ok(dry.text.includes(`would delete superseded branch ${B}\n`), dry.text);
  assert.ok(dry.text.includes(`would close pull request ${URL}\nwould delete superseded branch ${B} on origin, if it is still at the checked commit\n`), dry.text);
  assert.deepEqual(branches(dir), [B, "main"]);
  assert.deepEqual(branches(remote).sort(), [B, "main"]);
  assert.deepEqual(dry.pushes, []);
  assert.equal(log(), "");

  const real = await run([]);
  assert.equal(real.code, 0, real.text);
  assert.ok(real.text.includes(`housekeeping: closed pull request ${URL}: superseded by Jig 2.0.0\n`), real.text);
  assert.ok(real.text.includes(`housekeeping: deleted branch ${B} on origin\n`), real.text);
  assert.equal(real.pushes.length, 1, real.pushes.join("\n"));
  assert.deepEqual(branches(dir), ["main"]);
  assert.deepEqual(branches(remote), ["main"]);
  assert.ok(log().includes(`branch=${B} where=origin action=close-pr`), log());
  assert.ok(log().includes(`branch=${B} where=origin action=delete`), log());
});
