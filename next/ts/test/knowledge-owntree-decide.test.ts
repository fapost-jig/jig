// `jig knowledge decide`: several kinds of decision as one write in Jig's own tree, in-process (moved from v0.51.2
// tests/knowledge.t.sh, task bash-tests-to-ts-4: test_knowledge_decide_*): one fetch, one claim, one commit, one push.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { errorCode } from "./fixture-helpers.ts";
import { kdRepo } from "./knowledge-owntree-helpers.ts";

const BRANCH = "knowledge/decisions";
const STUB = ".ai/knowledge/sources/stub.md";

test("decide: mixed kinds are one commit, in the order given, and the commit says what each decision was", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.write("docs/x.md", "second text\n");
  kd.publishDocs("source changed");
  const before = kd.snapshot();
  const r = await kd.k("decide", "--reject", "feature-beta", "--accept", "feature-alpha", "--reviewed", "convention-stub", "--revision", await kd.rev(), "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(
    r.out.includes(
      '"data":{"decisions":[{"id":"feature-beta","decision":"rejected","path":".ai/knowledge/features/beta.md"},{"id":"feature-alpha","decision":"accepted","path":".ai/knowledge/features/alpha.md"},{"id":"convention-stub","decision":"reviewed","path":".ai/knowledge/sources/stub.md"}],"write":{"target":"knowledge","branch":"knowledge/decisions"',
    ),
    r.out,
  );
  assert.ok(r.out.includes('"commits":1'), r.out);
  assert.equal(kd.snapshot(), before);
  assert.equal(kd.alpha(), "active");
  assert.equal(kd.statusAt(BRANCH, ".ai/knowledge/features/beta.md"), "rejected");
  assert.ok(kd.show(BRANCH, STUB).includes("reviewed_at: "));
  assert.equal(kd.git("rev-list", "--count", `main..${BRANCH}`).trim(), "1");
  assert.equal(kd.subject(BRANCH), "Decide knowledge: 3 decisions");
  assert.equal(
    kd
      .git("log", "-1", "--format=%b", BRANCH)
      .split("\n")
      .filter((l) => l !== "")
      .join("\n"),
    "accept: feature-alpha\nreject: feature-beta\nreviewed: convention-stub",
  );
  kd.gone();
});

test("decide of one kind keeps that kind's subject", async (t) => {
  const kd = await kdRepo(t, "commit");
  const r = await kd.k("decide", "--accept", "feature-alpha", "--accept", "feature-beta", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(kd.subject(BRANCH), "Accept knowledge: feature-alpha, feature-beta");
  kd.gone();
});

test("decide with a reject of a changed stub judges that row on its own, and refuses the whole call until it is pushed", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.write("docs/x.md", "second text\n");
  kd.git("add", "docs");
  kd.git("commit", "-q", "-m", "source changed, not pushed");
  // The stub's change is only here: its drop is refused, and the accept with it.
  const refused = await kd.k("decide", "--accept", "feature-alpha", "--reject", "convention-stub", "--json");
  assert.equal(refused.code, 1);
  assert.equal(errorCode(refused.out), "not-on-base");
  assert.ok(refused.out.includes("convention-stub, as this checkout has it"), refused.out);
  assert.equal(kd.hasBranch(BRANCH), false, "a refused decision cut a branch");
  kd.git("push", "-q", "origin", "main");
  const r = await kd.k("decide", "--accept", "feature-alpha", "--reject", "convention-stub", "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(kd.alpha(), "active");
  assert.equal(kd.statusAt(BRANCH, STUB), "rejected");
  kd.gone();
});

test("decide: one refusal refuses the whole call and claims nothing", async (t) => {
  const kd = await kdRepo(t, "commit");
  const rev = await kd.rev();
  const refused = await kd.k("decide", "--accept", "feature-alpha", "--reject", "nope", "--revision", rev, "--json");
  assert.equal(refused.code, 1);
  assert.equal(errorCode(refused.out), "not-found");
  assert.equal(kd.hasBranch(BRANCH), false, "a refused decision cut a branch");
  // The revision was not claimed: the same one still writes.
  const again = await kd.k("decide", "--accept", "feature-alpha", "--revision", rev, "--json");
  assert.equal(again.code, 0, again.err + again.out);
  // Decided already on the branch: refused, and the other decision with it.
  const decided = await kd.k("decide", "--reject", "feature-beta", "--accept", "feature-alpha", "--json");
  assert.equal(decided.code, 1);
  assert.equal(errorCode(decided.out), "not-proposed");
  assert.equal(kd.statusAt(BRANCH, ".ai/knowledge/features/beta.md"), "proposed");
  kd.gone();
});

test("decide refuses what it cannot read, with code usage, before anything is cut", async (t) => {
  const kd = await kdRepo(t, "commit");
  const call = async (...argv: string[]): Promise<string> => (await kd.k(...argv, "--json")).out;
  assert.equal(errorCode(await call("decide")), "usage");
  const twice = await call("decide", "--accept", "feature-alpha", "--reject", "feature-alpha");
  assert.equal(errorCode(twice), "usage");
  assert.ok(twice.includes("feature-alpha is given twice"), twice);
  assert.equal(errorCode(await call("decide", "--accept", "feature-alpha", "--accept", "feature-alpha")), "usage");
  assert.equal(errorCode(await call("decide", "feature-alpha")), "usage");
  assert.equal(errorCode(await call("decide", "--accept")), "usage");
  const dated = await call("decide", "--accept", "feature-alpha", "--date", "2026-01-01");
  assert.equal(errorCode(dated), "usage");
  assert.ok(dated.includes("--date dates a --reviewed decision"), dated);
  assert.equal(errorCode(await call("decide", "--accept", "feature-alpha", "--revision", "1")), "stale-revision");
  assert.equal(errorCode(await call("accept", "feature-alpha", "--reject", "feature-beta")), "usage");
  assert.equal(kd.hasBranch(BRANCH), false, "a refused decision cut a branch");
  kd.gone();
});

test("decide in the text form writes in the tree and names each kind", async (t) => {
  const kd = await kdRepo(t, "commit");
  const r = await kd.k("decide", "--accept", "feature-alpha", "--reject", "feature-beta");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("knowledge decide: accept feature-alpha; reject feature-beta"), r.out);
  assert.match(fs.readFileSync(path.join(kd.dir, ".ai/knowledge/features/alpha.md"), "utf8"), /^status: proposed$/m);
  assert.equal(kd.alpha(), "active");
  assert.equal(kd.git("symbolic-ref", "--short", "HEAD").trim(), "main");
  kd.gone();
});
