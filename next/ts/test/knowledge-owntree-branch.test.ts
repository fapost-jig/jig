// `jig knowledge accept|reject|reviewed` in Jig's own tree, in-process (moved from v0.51.2 tests/knowledge.t.sh, task
// bash-tests-to-ts-4: "decisions in Jig's own tree", test_knowledge_decisions_*, test_knowledge_decision_*,
// test_knowledge_reviewed_*): the decision goes on the branch `knowledge/decisions` and the person's checkout stays as it was.
// Each test is a copy of a clone with two proposals and an accepted stub on main and a bare origin (knowledge-owntree-helpers.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { errorCode } from "./fixture-helpers.ts";
import { kdRepo } from "./knowledge-owntree-helpers.ts";

const ALPHA = ".ai/knowledge/features/alpha.md";
const STATUS = /^status: (.*)$/m;

test("a decision goes on its own branch, as one commit, and the checkout stays exactly as it was", async (t) => {
  const kd = await kdRepo(t, "commit");
  fs.appendFileSync(path.join(kd.dir, "docs/x.md"), "mine\n");
  const before = kd.snapshot();
  const r = await kd.k("accept", "feature-alpha", "--revision", await kd.rev(), "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.equal(kd.snapshot(), before);
  assert.ok(
    r.out.includes(
      '"data":{"decisions":[{"id":"feature-alpha","decision":"accepted","path":".ai/knowledge/features/alpha.md"}],"write":{"target":"knowledge","branch":"knowledge/decisions","base":"main","commit":"',
    ),
    r.out,
  );
  assert.ok(r.out.includes('"committed":true'), r.out);
  assert.equal(kd.alpha(), "active");
  assert.equal(STATUS.exec(fs.readFileSync(path.join(kd.dir, ALPHA), "utf8"))?.[1], "proposed");
  assert.equal(kd.subject("knowledge/decisions"), "Accept knowledge: feature-alpha");
  assert.equal(kd.git("diff", "--name-only", "main", "knowledge/decisions").trim(), ALPHA);
  kd.gone();
});

test("decisions in a row share a branch and one pull request, and show as waiting in what lists the proposals", async (t) => {
  const kd = await kdRepo(t, "pr");
  const first = await kd.k("accept", "feature-alpha", "--revision", await kd.rev(), "--json");
  assert.equal(first.code, 0, first.err + first.out);
  const second = await kd.k("reject", "feature-beta", "--revision", await kd.rev(), "--json");
  assert.equal(second.code, 0, second.err + second.out);
  assert.ok(second.out.includes('"commits":2'), second.out);
  assert.ok(second.out.includes('"pr":"https://github.com/example/example/pull/42"'), second.out);
  assert.equal(kd.gh?.bases, 1);
  assert.deepEqual(kd.gh?.creates[0]?.slice(0, 6), ["--base", "main", "--head", "knowledge/decisions", "--title", "Knowledge decisions"]);
  const list = await kd.k("proposed", "--json");
  assert.equal(list.code, 0, list.err);
  // Still proposed here, and decided on the way.
  assert.ok(list.out.includes('"id":"feature-alpha"'), list.out);
  const pr = '"pr":"https://github.com/example/example/pull/42"';
  assert.ok(list.out.includes(`"source":null,"waiting":{"decision":"accepted","branch":"knowledge/decisions",${pr}},"decidable":true,"reason":null,"lossy":false}`), list.out);
  assert.ok(list.out.includes(`"source":null,"waiting":{"decision":"rejected","branch":"knowledge/decisions",${pr}},"decidable":true,"reason":null,"lossy":false}`), list.out);
  const tip = kd.tip("knowledge/decisions");
  assert.ok(
    list.out.includes(`"waiting":{"target":"knowledge","branch":"knowledge/decisions","base":"main","commit":"${tip}","commits":2,"pushed":true,${pr},"merged":false}}`),
    list.out,
  );
});

test("proposed --json says nothing waits when nothing does, and what is on the base is decidable", async (t) => {
  const kd = await kdRepo(t, "commit");
  const r = await kd.k("proposed", "--json");
  assert.ok(r.out.includes('"source":null,"waiting":null,"decidable":true,"reason":null,"lossy":false}'), r.out);
  assert.ok(r.out.includes('],"waiting":null}'), r.out);
});

test("a decision on what is already decided is refused, and the decision on the branch stays", async (t) => {
  const kd = await kdRepo(t, "commit");
  assert.equal((await kd.k("accept", "feature-alpha", "--json")).code, 0);
  const r = await kd.k("reject", "feature-alpha", "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "not-proposed");
  assert.equal(kd.alpha(), "active");
});

test("refusals are codes, and a refused call refuses the whole batch and writes nothing", async (t) => {
  const kd = await kdRepo(t, "commit");
  const code = async (...argv: string[]): Promise<string> => errorCode((await kd.k(...argv, "--json")).out);
  const missing = await kd.k("accept", "feature-alpha", "nope", "--json");
  assert.equal(missing.code, 1);
  assert.equal(errorCode(missing.out), "not-found");
  assert.equal(kd.hasBranch("knowledge/decisions"), false);
  assert.equal(await code("accept"), "usage");
  assert.equal(await code("accept", "feature-alpha", "--bogus"), "usage");
  assert.equal(await code("accept", "feature-alpha", "--revision", "abc"), "usage");
  assert.equal(await code("accept", "feature-alpha", "--revision", "1"), "stale-revision");
  assert.equal(await code("reviewed", "feature-alpha", "--date", "someday"), "usage");
  assert.equal(await code("reject", "feature-alpha", "--date", "2026-01-01"), "usage");
  assert.equal(kd.hasBranch("knowledge/decisions"), false);
  kd.gone();
});

test("at agent.git none the --json decision is refused, and the text form still writes the working tree", async (t) => {
  const kd = await kdRepo(t, "none");
  const refused = await kd.k("accept", "feature-alpha", "--json");
  assert.equal(refused.code, 1);
  assert.equal(errorCode(refused.out), "git-not-allowed");
  assert.equal(STATUS.exec(fs.readFileSync(path.join(kd.dir, ALPHA), "utf8"))?.[1], "proposed");
  const text = await kd.k("accept", "feature-alpha");
  assert.equal(text.code, 0, text.err);
  assert.ok(text.out.includes("accepted   .ai/knowledge/features/alpha.md  (status: active)"), text.out);
  assert.equal(STATUS.exec(fs.readFileSync(path.join(kd.dir, ALPHA), "utf8"))?.[1], "active");
  assert.equal(kd.git("symbolic-ref", "--short", "HEAD").trim(), "main");
});

test("a stub whose source is gone from the base is refused to accept and to review, with code source-missing", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.write("docs/y.md", "other text\n");
  kd.git("add", "docs");
  kd.git("commit", "-q", "-m", "other");
  await kd.must("knowledge", "new", "convention", "second", "--source", "docs/y.md", "--proposed");
  kd.git("add", "-A", ".ai/knowledge");
  kd.git("commit", "-q", "-m", "second");
  kd.git("rm", "-q", "docs/x.md", "docs/y.md");
  kd.git("commit", "-q", "-m", "gone");
  kd.git("push", "-q", "origin", "main");
  const accept = await kd.k("accept", "convention-second", "--json");
  assert.equal(accept.code, 1);
  assert.equal(errorCode(accept.out), "source-missing");
  const reviewed = await kd.k("reviewed", "convention-stub", "--json");
  assert.equal(reviewed.code, 1);
  assert.equal(errorCode(reviewed.out), "source-missing");
});

test("reviewed takes several documents, records the hash of the source, and a changed source shows as waiting", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.write("docs/x.md", "second text\n");
  kd.publishDocs("source changed");
  const before = await kd.k("sources", "--json");
  assert.ok(before.out.includes('"state":"changed"'), before.out);
  assert.ok(before.out.includes('"bytes":12,"waiting":null,"decidable":true,"reason":null,"lossy":false}'), before.out);
  assert.ok(before.out.includes('},"waiting":null}'), before.out);
  const r = await kd.k("reviewed", "convention-stub", "feature-alpha", "--date", "2026-01-02", "--revision", await kd.rev(), "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(
    r.out.includes(
      '{"id":"convention-stub","decision":"reviewed","path":".ai/knowledge/sources/stub.md"},{"id":"feature-alpha","decision":"reviewed","path":".ai/knowledge/features/alpha.md"}',
    ),
    r.out,
  );
  assert.equal(/^reviewed_at: (.*)$/m.exec(kd.show("knowledge/decisions", ALPHA))?.[1], "2026-01-02");
  assert.equal(/^source_hash: (.*)$/m.exec(kd.show("knowledge/decisions", ".ai/knowledge/sources/stub.md"))?.[1], kd.git("rev-parse", "HEAD:docs/x.md").trim());
  const after = await kd.k("sources", "--json");
  assert.ok(after.out.includes('"bytes":12,"waiting":{"decision":"reviewed","branch":"knowledge/decisions","pr":null},"decidable":true,"reason":null,"lossy":false}'), after.out);
  assert.ok(after.out.includes('"state":"changed"'), after.out);
});

test("the text form of reviewed takes several in the working tree, and refuses an unknown id and no id", async (t) => {
  const kd = await kdRepo(t, "none");
  const r = await kd.k("reviewed", "feature-alpha", "feature-beta", "--date", "2026-01-02");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("reviewed   .ai/knowledge/features/alpha.md  2026-01-02"), r.out);
  assert.ok(r.out.includes("reviewed   .ai/knowledge/features/beta.md  2026-01-02"), r.out);
  assert.equal((await kd.k("reviewed", "feature-alpha", "nope")).code, 1);
  assert.equal((await kd.k("reviewed", "--date", "2026-01-02")).code, 1);
});

test("a decision with --revision in the text form says where it went", async (t) => {
  const kd = await kdRepo(t, "commit");
  const r = await kd.k("accept", "feature-alpha", "feature-beta", "--revision", await kd.rev());
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(r.out.includes("knowledge accept: feature-alpha, feature-beta"), r.out);
  assert.ok(r.out.includes("branch: knowledge/decisions (into main)"), r.out);
  assert.ok(r.out.includes("pushed: no"), r.out);
  assert.equal(kd.subject("knowledge/decisions"), "Accept knowledge: feature-alpha, feature-beta");
});
