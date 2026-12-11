// `jig task pr-status`, and the readers prdo shares with the forge cache: the pull request read once, its checks, review
// and protection, what holds the merge back; GitLab's compact arrays; the forge cache found by a whole address. Moved from
// tests/prdo.t.sh (task bash-tests-to-ts-3); the forge is the fake of prdo-world.ts. Rests on
// adr-20261114-a-persons-pull-request-action-does-not-read-agent-git.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cacheEntryUrl } from "../src/core/staging/forgecache.ts";
import { glabFields } from "../src/core/forge/forge.ts";
import { proc } from "./helpers.ts";
import { codeOf, GL_MR, GH_PR, PrdoWorld } from "./prdo-world.ts";

const contains = (all: string, s: string): void => assert.ok(all.includes(s), `${JSON.stringify(s)} is not in:\n${all}`);
const lacks = (all: string, s: string): void => assert.ok(!all.includes(s), `${JSON.stringify(s)} is in:\n${all}`);

const status = (w: PrdoWorld): Promise<{ code: number; all: string; out: string }> => w.jig("task", "pr-status", "T-1", "--json");

test("pr-status reads a GitHub pull request whole, and a read raises no revision", async (t) => {
  const w = PrdoWorld.open(t, "github");
  const revision = path.join(w.dir, ".ai", "runtime", "revision");
  const before = fs.existsSync(revision) ? fs.readFileSync(revision, "utf8") : "";
  const head = w.head();
  const r = await status(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `"data":{"task_id":"T-1","pull_request":{"url":"${GH_PR}","state":"open","draft":false,"base":"main","head":"${head}","mergeable":"clean",`);
  contains(r.out, '"checks":{"state":"green","list":[{"name":"test","state":"pass","url":"https://ci.example/1","started_at":"2026-11-13T10:00:00Z","completed_at":"2026-11-13T10:07:00Z","duration_s":420}]},');
  contains(r.out, '"review":{"state":"none","waiting_for":[]},"protection":{"merge_state":"clean","required_approvals":1,"required_checks":["test"]},"blockers":[]}}');
  assert.equal(fs.existsSync(revision) ? fs.readFileSync(revision, "utf8") : "", before, "a read raises no revision");
});

test("pr-status names what holds the merge back, and reads red and missing checks", async (t) => {
  const w = PrdoWorld.open(t, "github");
  w.checks = "test\tpending\thttps://ci.example/1\t2026-11-13T10:00:00Z\t0001-01-01T00:00:00Z\nlint\tpending\t-\t-\t-\nbuild\tskipping\t-\t-\t-";
  w.review = "|COMMENTED|alice";
  w.view = `OPEN|true|main|${w.head()}|CONFLICTING|DIRTY`;
  let r = await status(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"draft":true');
  contains(r.out, '"mergeable":"conflict"');
  contains(r.out, '"checks":{"state":"pending"');
  contains(r.out, '"name":"test","state":"pending","url":"https://ci.example/1","started_at":"2026-11-13T10:00:00Z","completed_at":null,"duration_s":');
  lacks(r.out, '"name":"test","state":"pending","url":"https://ci.example/1","started_at":"2026-11-13T10:00:00Z","completed_at":null,"duration_s":null');
  contains(r.out, '"name":"lint","state":"pending","url":null,"started_at":null,"completed_at":null,"duration_s":null');
  contains(r.out, '"name":"build","state":"skipped"');
  contains(r.out, '"review":{"state":"waiting","waiting_for":["alice"]}');
  contains(r.out, '"protection":{"merge_state":"dirty"');
  contains(r.out, '"blockers":["draft","conflict","ci-pending","not-approved"]');

  const v = PrdoWorld.open(t, "github");
  v.checks = "test\tfail\t-\t-\t-\nold\tcancel\t-\t-\t-";
  v.checksPending = true;
  r = await status(v);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"checks":{"state":"red"');
  contains(r.out, '"name":"old","state":"cancel"');
  contains(r.out, '"blockers":["ci-red"]');
  v.checks = "";
  r = await status(v);
  contains(r.out, '"checks":{"state":"none","list":[]}');
  contains(r.out, '"blockers":["ci-none"]');
});

test("pr-status gives null for rules the forge will not say, and no blockers for a merged pull request", async (t) => {
  const w = PrdoWorld.open(t, "github");
  w.rulesFail = true;
  let r = await status(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"required_approvals":null,"required_checks":null}');

  const m = PrdoWorld.open(t, "github");
  m.view = "MERGED|false|main|abc|UNKNOWN|UNKNOWN";
  r = await status(m);
  assert.equal(r.code, 0, r.all);
  contains(r.out, '"state":"merged"');
  contains(r.out, '"blockers":[]}}');
});

test("pr-status reads a GitLab merge request", async (t) => {
  const w = PrdoWorld.open(t, "gitlab");
  w.jobs =
    '[{"id":1,"name":"test","status":"success","web_url":"https://gitlab.example/j/1","started_at":"2026-11-13T10:00:00.123Z","finished_at":"2026-11-13T10:07:00.456Z","user":{"state":"active"}},{"id":2,"name":"deploy","status":"manual","web_url":"https://gitlab.example/j/2","started_at":null,"finished_at":null}]';
  w.approvals = '{"approved":false,"approvals_required":2,"approved_by":[]}';
  const r = await status(w);
  assert.equal(r.code, 0, r.all);
  contains(r.out, `"url":"${GL_MR}","state":"open","draft":false,"base":"main","head":"${w.head()}","mergeable":"clean",`);
  contains(
    r.out,
    '"checks":{"state":"green","list":[{"name":"test","state":"pass","url":"https://gitlab.example/j/1","started_at":"2026-11-13T10:00:00Z","completed_at":"2026-11-13T10:07:00Z","duration_s":420},{"name":"deploy","state":"skipped","url":"https://gitlab.example/j/2","started_at":null,"completed_at":null,"duration_s":null}]}',
  );
  contains(r.out, '"review":{"state":"none","waiting_for":[]}');
  contains(r.out, '"protection":{"merge_state":"mergeable","required_approvals":2,"required_checks":null}');
  contains(r.out, '"blockers":[]}}');
});

test("pr-status says when the forge cannot be asked, and refuses text, an unknown task and a task with no pull request", async (t) => {
  const w = PrdoWorld.open(t, "github");
  w.viewFails = true;
  let r = await status(w);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r.out), "forge-unavailable");
  contains(r.out, "bad gateway");
  w.viewFails = false;
  r = await w.jig("task", "pr-status", "T-1");
  assert.equal(r.code, 1);
  contains(r.all, "data only");
  r = await w.jig("task", "pr-status", "nosuch", "--json");
  assert.equal(codeOf(r.out), "not-found");
  w.dropState("pr_url");
  r = await status(w);
  assert.equal(codeOf(r.out), "no-pull-request");
});

test("the protection filter prints the approvals and the checks a base requires", { skip: proc("jq", ["--version"]).code === 0 ? false : "jq is not here to run gh's filters" }, async (t) => {
  const w = PrdoWorld.open(t, "github");
  const r = await status(w);
  assert.equal(r.code, 0, r.all);
  const call = w.calls.find((c) => c.startsWith("gh api repos/{owner}/{repo}/rules/branches/main"));
  assert.ok(call !== undefined, w.calls.join("\n"));
  const filter = call.slice(call.indexOf("--jq ") + "--jq ".length);
  assert.ok(filter.includes("required_approving_review_count"), filter);
  const run = (json: string): string => proc("jq", ["-r", filter], { input: json }).stdout.replace(/\r/g, "").replace(/\n$/, "");
  // The most approvals any rule asks and the check contexts, sorted and once each; no pull_request rule, or none at all,
  // asks for no approval.
  assert.equal(
    run('[{"type":"pull_request","parameters":{"required_approving_review_count":2}},{"type":"pull_request","parameters":{"required_approving_review_count":1}},{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"b"},{"context":"a"},{"context":"a"}]}},{"type":"required_status_checks","parameters":{}}]'),
    "2|a,b",
  );
  assert.equal(run('[{"type":"required_status_checks","parameters":{"required_status_checks":[{"context":"ci"}]}},{"type":"deletion"}]'), "0|ci");
  assert.equal(run("[]"), "0|");
  assert.equal(run('[{"type":"pull_request","parameters":{"required_approving_review_count":0}}]'), "0|");
});

test("glabFields keeps a merge request with several assignees whole, and reads a single object and an array across lines", () => {
  const json =
    '[{"iid":1,"title":"fix {a} and \\"}{\\" too \\\\","state":"opened","target_branch":"main","assignees":[{"id":1,"web_url":"https://g.example/ann"},{"id":2,"web_url":"https://g.example/bob"}],"reviewers":[{"id":3,"web_url":"https://g.example/cy"},{"id":4,"web_url":"https://g.example/di"}],"author":{"id":9,"web_url":"https://g.example/joe"},"merged_at":"2026-06-01","web_url":"https://g.example/p/-/merge_requests/1"}, {"iid":2,"state":"merged","target_branch":"dev","assignees":[{"id":1}],"author":{"id":9,"web_url":"https://g.example/joe"},"merged_at":"2026-06-02","web_url":"https://g.example/p/-/merge_requests/2"}]';
  assert.deepEqual(glabFields(json, ["target_branch", "web_url@/merge_requests/", "merged_at"]), [
    "main\thttps://g.example/p/-/merge_requests/1\t2026-06-01",
    "dev\thttps://g.example/p/-/merge_requests/2\t2026-06-02",
  ]);
  assert.deepEqual(glabFields('{"state":"merged","reviewers":[{"id":1},{"id":2}],"web_url":"https://g.example/p/-/merge_requests/5"}', ["state", "web_url"]), ["merged\thttps://g.example/p/-/merge_requests/5"]);
  assert.deepEqual(glabFields('[\n{"state":"x",\n"a":[{"q":1},{"q":2}],"web_url":"w1"},\n{"state":"y","web_url":"w2"}\n]', ["state", "web_url"]), ["x\tw1", "y\tw2"]);
});

test("the forge cache finds a pull request by its whole address: pull/1 is not the line of pull/12, and a line ending at its url is found", () => {
  const cache = [
    "task/b\tstaging\topen\tgreen\t2026-11-14T00:00:00Z\tbbb\thttps://f.test/pull/12\tmergeable\tapproved\t-",
    "task/a\tstaging\topen\tred\t2026-11-14T00:00:00Z\taaa\thttps://f.test/pull/1",
  ];
  const one = cacheEntryUrl(cache, "https://f.test/pull/1");
  assert.deepEqual([one.head, one.base, one.ci, one.review, one.mergeable], ["task/a", "staging", "red", "", ""]);
  const twelve = cacheEntryUrl(cache, "https://f.test/pull/12");
  assert.deepEqual([twelve.head, twelve.ci, twelve.review, twelve.mergeable], ["task/b", "green", "approved", "mergeable"]);
  const none = cacheEntryUrl(cache, "https://f.test/pull/2");
  assert.equal(`${none.head}${none.state}`, "");
});
