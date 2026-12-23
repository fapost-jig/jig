// The GitHub account `jig task ship` asks as (convention-test-layers, layer 2): every gh call of a ship is made as the account the clone
// names; a ship that cannot tell it refuses before it pushes, with the commit left on this machine; a pull request GitHub refuses to
// create names the account it asked as, without printing a token. Moved from task-ship-git.test.ts.
// The behaviour rests on adr-20261110-a-clone-names-its-github-account.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { PR, landBase, localSet, refusal } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { accounts, headOf, openPr, originHas } from "./ship-kit.ts";

const direct = landBase("direct");
const WHO = "task ship";

test("every gh call is made as the account the clone names; a ship that cannot tell it refuses before it pushes", async (t) => {
  const dir = await direct(t);
  const as = accounts(t, dir);
  const before = headOf(dir);
  const created = (): string[] => as.tokenLog.slice().filter((l) => l.startsWith("pr create"));

  // At commit and at push the ship never asks which GitHub account is the clone's: a whole push ship asks gh nothing.
  for (const level of ["commit", "push"]) await as.forgeRun().forge.shipAccount(WHO, level);
  localSet(dir, "agent.git", "push");
  let r = await as.run([]);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "pushed task/T-1");
  lacks(r.all, "several gh accounts");
  assert.equal(as.tokenLog.length, 0, "gh was asked something");
  git(dir, "push", "-q", "origin", "--delete", "task/T-1");

  // At pr, with several accounts that may push, it refuses before it pushes; the commit stays on this machine.
  localSet(dir, "agent.git", "pr");
  r = await as.run([]);
  assert.equal(r.rc, 1, r.all);
  has(r.all, "several gh accounts may push");
  has(r.all, "github.account");
  has(r.all, "Nothing was sent; the commit is on this machine");
  assert.equal(git(dir, "rev-parse", "HEAD~1").trim(), before, "the refusal left more or less than the one local commit");
  assert.ok(!originHas(dir, "task/T-1"), "origin got a new branch");
  assert.equal(created().length, 0, "a pull request was opened");

  // A github.account the machine does not hold refuses too.
  localSet(dir, "github.account", "dave");
  const dave = await refusal(as.forgeRun().forge.shipAccount(WHO, "pr"));
  has(dave.message, "github.account is dave");
  has(dave.message, "Nothing was sent; the commit is on this machine");
  assert.equal(created().length, 0);

  // Naming one is the way out: the pull request is opened, and listed, as the clone's account.
  localSet(dir, "github.account", "bob");
  const mark = as.tokenLog.length;
  r = await as.run([]);
  assert.equal(r.rc, 0, r.all);
  has(r.out, `pr ${PR}`);
  has(created().join("\n"), "GH_TOKEN=tok-bob");
  has(as.tokenLog.filter((l) => l.startsWith("pr list")).join("\n"), "GH_TOKEN=tok-bob");
  lacks(r.all, "tok-");
  lacks(as.tokenLog.slice(mark).join("\n"), "GH_TOKEN=tok-alice");

  // A pull request GitHub refuses to create names the account it asked as: the clone's github.account, or the environment's token.
  const refused = accounts(t, dir, { refuse: true });
  const ask = async (env?: Record<string, string>): Promise<string> => {
    const run = refused.forgeRun(env);
    await run.forge.shipAccount(WHO, "pr");
    return (await refusal(openPr(run, dir))).message;
  };
  let said = await ask();
  has(said, "gh pr create failed");
  has(said, "must be a collaborator");
  has(said, "It asked GitHub as bob (github.account).");
  lacks(said, "tok-");

  // The environment's token overrides every account of gh, and the message says so without printing it.
  said = await ask({ GH_TOKEN: "from-a-direnv-envrc" });
  has(said, "must be a collaborator");
  has(said, "It asked GitHub as carol: GH_TOKEN is set in the environment Jig runs in");
  has(said, "Remove GH_TOKEN from that environment");
  lacks(said, "from-a-direnv-envrc");
});
