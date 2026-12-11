// `jig task request-review` on GitHub and GitLab: the named people added to the open pull request, the author left out,
// each refusal with its code. Moved from tests/prdo.t.sh (task bash-tests-to-ts-3); the forge is the fake of
// prdo-world.ts. Rests on adr-20261114-a-persons-pull-request-action-does-not-read-agent-git.

import assert from "node:assert/strict";
import { test } from "node:test";
import { codeOf, GH_PR, PrdoWorld } from "./prdo-world.ts";

const contains = (all: string, s: string): void => assert.ok(all.includes(s), `${JSON.stringify(s)} is not in:\n${all}`);
const lacks = (all: string, s: string): void => assert.ok(!all.includes(s), `${JSON.stringify(s)} is in:\n${all}`);

test("request-review adds the named people on GitHub, resolves a name and leaves the author out", async (t) => {
  const w = PrdoWorld.open(t, "github");
  let r = await w.jig("task", "request-review", "T-1", "--reviewer", "alice", "--reviewer", "bob", "--by", "human", "--json");
  assert.equal(r.code, 0, r.all);
  contains(r.out, `"review_request":{"pull_request":"${GH_PR}","requested":["alice","bob"],"author_left_out":false}`);
  contains(r.out, '"task":{"id":"T-1"');
  assert.equal(w.editArgv, `${GH_PR}\n--add-reviewer\nalice,bob\n`);

  r = await w.jig("task", "request-review", "T-1", "--reviewer", "Sikora", "--reviewer", "me", "--by", "human", "--json");
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"requested":["bob"],"author_left_out":true');
  contains(r.err, "me opens the pull request");
  contains(r.err, "--reviewer Sikora: bob");
});

test("request-review adds with a plus on GitLab", async (t) => {
  const w = PrdoWorld.open(t, "gitlab");
  const r = await w.jig("task", "request-review", "T-1", "--reviewer", "alice", "--reviewer", "bob", "--by", "human", "--json");
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"requested":["alice","bob"],"author_left_out":false');
  assert.equal(w.glabUpdateArgv, "99\n--reviewer\n+alice\n--reviewer\n+bob\n");
});

test("request-review refuses when only the author is named, a name nobody has, a closed pull request, a forge that cannot be asked, a forge refusal", async (t) => {
  const w = PrdoWorld.open(t, "github");
  const refused = async (code: string, ...reviewer: string[]): Promise<string> => {
    const r = await w.jig("task", "request-review", "T-1", ...reviewer.flatMap((x) => ["--reviewer", x]), "--by", "human", "--json");
    assert.equal(r.code, 1, r.all);
    assert.equal(codeOf(r.out), code, r.out);
    return r.out;
  };
  await refused("usage", "me");
  await refused("reviewer-unknown", "zed");
  await refused("reviewer-unknown", "team/devs");
  w.view = "CLOSED|false|main|abc|MERGEABLE|CLEAN";
  await refused("pull-request-closed", "alice");
  w.view = "MERGED|false|main|abc|UNKNOWN|UNKNOWN";
  await refused("pull-request-closed", "alice");
  w.view = undefined;
  w.viewFails = true;
  await refused("forge-unavailable", "alice");
  assert.equal(w.editArgv, undefined);
  w.viewFails = false;
  w.editRc = 1;
  contains(await refused("forge-refused", "alice"), "Resource not accessible");
});

test("request-review refuses a stale revision before sending, and while the agent is on the task", async (t) => {
  let w = PrdoWorld.open(t, "github");
  let r = await w.jig("task", "request-review", "T-1", "--reviewer", "alice", "--by", "human", "--revision", "999", "--json");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r.out), "stale-revision");
  assert.equal(w.editArgv, undefined);

  w = PrdoWorld.open(t, "github", "autopilot:on");
  r = await w.jig("task", "request-review", "T-1", "--reviewer", "alice", "--by", "human", "--json");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r.out), "autopilot-running");
  assert.equal(w.editArgv, undefined);
});

test("request-review without --by human reads the agent git level, and does not hand an agent the person's flag", async (t) => {
  const w = PrdoWorld.open(t, "github");
  let r = await w.jig("task", "request-review", "T-1", "--reviewer", "alice", "--json");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r.out), "git-level");
  assert.equal(w.editArgv, undefined);
  lacks(r.all, "--by human");
  w.local("agent.git", "pr");
  r = await w.jig("task", "request-review", "T-1", "--reviewer", "alice");
  assert.equal(r.code, 0, r.all);
  contains(r.out, `requested review of ${GH_PR} from alice`);
  assert.notEqual(w.editArgv, undefined);
});

test("request-review needs a pull request, a task and a reviewer", async (t) => {
  const w = PrdoWorld.open(t, "github");
  w.dropState("pr_url");
  let r = await w.jig("task", "request-review", "T-1", "--reviewer", "alice", "--by", "human", "--json");
  assert.equal(codeOf(r.out), "no-pull-request");
  r = await w.jig("task", "request-review", "nosuch", "--reviewer", "alice", "--by", "human", "--json");
  assert.equal(codeOf(r.out), "not-found");
  r = await w.jig("task", "request-review", "T-1", "--by", "human", "--json");
  assert.equal(codeOf(r.out), "usage");
});
