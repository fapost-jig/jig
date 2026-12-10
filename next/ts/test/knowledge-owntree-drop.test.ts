// Dropping the link of a stub whose source changed, and what a decision cannot take yet, in-process (moved from v0.51.2
// tests/knowledge.t.sh, task bash-tests-to-ts-4, the section of adr-20261106-a-changed-link-is-dropped-by-reject:
// test_reject_*, test_check_passes_a_rejected_proposal_whose_source_was_deleted, and test_knowledge_decision_drops_*,
// test_knowledge_a_source_changed_only_here_*, test_knowledge_a_proposal_only_in_local_commits_*).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { errorCode } from "./fixture-helpers.ts";
import { gitIn, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";
import { kdRepo } from "./knowledge-owntree-helpers.ts";

const STATUS = /^status: (.*)$/m;

/** `_kdl_accepted <name>...`: an accepted stub on docs/<name>.md for each name, its source committed. */
async function accepted(dir: string, ...names: string[]): Promise<void> {
  for (const s of names) {
    write(dir, `docs/${s}.md`, `text of ${s}\n`);
    gitIn(dir, ["add", `docs/${s}.md`]);
    gitIn(dir, ["commit", "-q", "-m", `add docs/${s}.md`]);
    for (const args of [
      ["new", "convention", s, "--source", `docs/${s}.md`, "--proposed", "--domains", "a"],
      ["accept", `convention-${s}`],
    ]) {
      const r = await jigKnowledge(dir, args);
      assert.equal(r.code, 0, r.err);
    }
  }
}

test("reject drops the link of a stub whose source changed, has no recorded hash or is gone, and the checks pass after", async (t) => {
  const dir = project(t);
  await accepted(dir, "changed", "unrecorded", "gone");
  fs.appendFileSync(path.join(dir, "docs/changed.md"), "after\n");
  const unrecorded = ".ai/knowledge/sources/unrecorded.md";
  write(dir, unrecorded, read(dir, unrecorded).replace(/^source_hash:.*\n/m, ""));
  gitIn(dir, ["rm", "-q", "docs/gone.md"]);
  const r = await jigKnowledge(dir, ["reject", "convention-changed", "convention-unrecorded", "convention-gone"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("rejected   .ai/knowledge/sources/changed.md  (status: rejected; link to docs/changed.md dropped)"), r.out);
  assert.ok(r.out.includes("rejected   .ai/knowledge/sources/gone.md  (status: rejected; link to docs/gone.md dropped)"), r.out);
  assert.ok(r.out.includes("knowledge reject: 3 rejected"), r.out);
  for (const s of ["changed", "unrecorded", "gone"]) assert.equal(STATUS.exec(read(dir, `.ai/knowledge/sources/${s}.md`))?.[1], "rejected", s);
  // A dropped link is not a changed source any more, and a gone source fails no check.
  const sources = await jigKnowledge(dir, ["sources"]);
  assert.ok(sources.out.includes("knowledge sources: 3 linked, 0 changed, 0 unrecorded, 0 missing"), sources.out);
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0, check.out + check.err);
});

test("reject refuses a stub whose source is unchanged, and the whole batch with it; a proposal and a changed link go together", async (t) => {
  const dir = project(t);
  await accepted(dir, "ok", "changed");
  fs.appendFileSync(path.join(dir, "docs/changed.md"), "after\n");
  assert.equal((await jigKnowledge(dir, ["new", "feature", "alpha", "--proposed", "--domains", "a"])).code, 0);
  const refused = await jigKnowledge(dir, ["reject", "feature-alpha", "convention-changed", "convention-ok"]);
  assert.equal(refused.code, 1);
  assert.equal(refused.err, "jig: error: knowledge: not a proposed document, nor a linked source that needs a decision: convention-ok (status: active, source: ok)\n");
  assert.equal(STATUS.exec(read(dir, ".ai/knowledge/features/alpha.md"))?.[1], "proposed");
  assert.equal(STATUS.exec(read(dir, ".ai/knowledge/sources/changed.md"))?.[1], "active");
  const both = await jigKnowledge(dir, ["reject", "feature-alpha", "convention-changed"]);
  assert.equal(both.code, 0, both.err);
  assert.ok(both.out.includes("knowledge reject: 2 rejected"), both.out);
});

test("check passes a rejected proposal whose source was deleted, and still checks the shape of its path", async (t) => {
  const dir = project(t);
  write(dir, "docs/x.md", "linked source\n");
  gitIn(dir, ["add", "docs/x.md"]);
  gitIn(dir, ["commit", "-q", "-m", "add docs/x.md"]);
  for (const args of [
    ["new", "convention", "stub", "--source", "docs/x.md", "--proposed", "--domains", "a"],
    ["reject", "convention-stub"],
  ]) {
    const r = await jigKnowledge(dir, args);
    assert.equal(r.code, 0, r.err);
  }
  gitIn(dir, ["rm", "-q", "docs/x.md"]);
  const ok = await jigKnowledge(dir, ["check"]);
  assert.equal(ok.code, 0, ok.out + ok.err);
  const stub = ".ai/knowledge/sources/stub.md";
  write(dir, stub, read(dir, stub).replace(/^source: .*$/m, "source: /etc/passwd"));
  const bad = await jigKnowledge(dir, ["check"]);
  assert.equal(bad.code, 1, bad.out + bad.err);
  assert.ok(bad.out.includes("invalid source '/etc/passwd': must be repository-relative"), bad.out);
});

test("a decision that drops a changed link goes on the branch, shows as waiting, and cannot be made twice", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.write("docs/x.md", "second text\n");
  kd.publishDocs("source changed");
  const before = kd.snapshot();
  const r = await kd.k("reject", "convention-stub", "--revision", await kd.rev(), "--json");
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(
    r.out.includes('"data":{"decisions":[{"id":"convention-stub","decision":"rejected","path":".ai/knowledge/sources/stub.md"}],"write":{"target":"knowledge"'),
    r.out,
  );
  assert.equal(kd.snapshot(), before);
  assert.equal(kd.statusAt("knowledge/decisions", ".ai/knowledge/sources/stub.md"), "rejected");
  assert.equal(STATUS.exec(fs.readFileSync(path.join(kd.dir, ".ai/knowledge/sources/stub.md"), "utf8"))?.[1], "active");
  assert.equal(kd.subject("knowledge/decisions"), "Reject knowledge: convention-stub");
  const sources = await kd.k("sources", "--json");
  assert.ok(sources.out.includes('"state":"changed","status":"active"'), sources.out);
  assert.ok(sources.out.includes('"waiting":{"decision":"rejected","branch":"knowledge/decisions","pr":null}'), sources.out);
  // Dropped already, on the branch.
  const again = await kd.k("reject", "convention-stub", "--json");
  assert.equal(again.code, 1);
  assert.equal(errorCode(again.out), "not-proposed");
  kd.gone();
});

test("a source changed only here is not decidable and its drop is refused until it is pushed", async (t) => {
  const kd = await kdRepo(t, "commit");
  kd.write("docs/x.md", "second text\n");
  kd.git("add", "docs");
  kd.git("commit", "-q", "-m", "source changed, not pushed");
  const sources = await kd.k("sources", "--json");
  assert.ok(
    sources.out.includes(
      '"state":"changed","status":"active","path":".ai/knowledge/sources/stub.md","source":"docs/x.md","bytes":12,"waiting":null,"decidable":false,"reason":"not-on-base","lossy":false}',
    ),
    sources.out,
  );
  const refused = await kd.k("reject", "convention-stub", "--json");
  assert.equal(refused.code, 1);
  assert.equal(errorCode(refused.out), "not-on-base");
  assert.ok(refused.out.includes("convention-stub, as this checkout has it, is not on main as origin/main has it"), refused.out);
  assert.equal(kd.hasBranch("knowledge/decisions"), false, "a refused decision cut a branch");
  // Once pushed, it is.
  kd.git("push", "-q", "origin", "main");
  const pushed = await kd.k("sources", "--json");
  assert.ok(pushed.out.includes('"decidable":true,"reason":null,"lossy":false}'), pushed.out);
  assert.equal((await kd.k("reject", "convention-stub", "--json")).code, 0);
  kd.gone();
});

test("a proposal only in local commits is not decidable, and is refused with its own code naming what to do", async (t) => {
  const kd = await kdRepo(t, "commit");
  await kd.must("knowledge", "new", "feature", "gamma", "--proposed");
  kd.git("add", "-A", ".ai/knowledge");
  kd.git("commit", "-q", "-m", "gamma");
  const list = await kd.k("proposed", "--json");
  assert.ok(
    list.out.includes('"id":"feature-alpha","type":"feature","domains":[],"path":".ai/knowledge/features/alpha.md","paths":[],"summary":null,"source":null,"waiting":null,"decidable":true,"reason":null,"lossy":false}'),
    list.out,
  );
  assert.ok(
    list.out.includes('"id":"feature-gamma","type":"feature","domains":[],"path":".ai/knowledge/features/gamma.md","paths":[],"summary":null,"source":null,"waiting":null,"decidable":false,"reason":"not-on-base","lossy":false}'),
    list.out,
  );
  const r = await kd.k("accept", "feature-gamma", "--revision", await kd.rev(), "--json");
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "not-on-base");
  // The refusal names the branch it judged on and why, never a bare "no document".
  assert.ok(r.out.includes("feature-gamma, as this checkout has it, is not on main as origin/main has it"), r.out);
  assert.ok(r.out.includes("commit and push it, then decide"), r.out);
  assert.ok(!r.out.includes("no document with id"), r.out);
  assert.equal(kd.hasBranch("knowledge/decisions"), false, "a refused decision cut a branch");
  // The whole batch goes with it, and a typo is still a typo.
  assert.equal(errorCode((await kd.k("accept", "feature-alpha", "feature-gamma", "--json")).out), "not-on-base");
  assert.equal(errorCode((await kd.k("accept", "feature-nope", "--json")).out), "not-found");
  kd.gone();
});
