// `jig knowledge stages`, `sources` (text, --diff, --json), `read --json` and `proposed --json`, in-process
// (tests/knowledge.t.sh: stages_*, sources_*, read_json_*, proposed_json_*), and the unified diff they print.

import assert from "node:assert/strict";
import { test } from "node:test";
import { unifiedDiff } from "../src/core/knowledge/udiff.ts";
import { cleanEnv, proc } from "./helpers.ts";
import { commitAll, doc, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const STUB = ".ai/knowledge/sources/stub.md";

/** The data of an envelope. */
function data(out: string): unknown {
  return (JSON.parse(out) as { data: unknown }).data;
}

/** A stub linking docs/x.md, accepted at its current text when `hash` is given. */
function stub(dir: string, status: string, hash?: string): void {
  const extra = hash === undefined ? "" : `source_hash: ${hash}\n`;
  write(dir, STUB, `---\nid: convention-stub\ntype: convention\nstatus: ${status}\ndomains:\n  - a\nsource: docs/x.md\n${extra}---\n\nSee [docs/x.md](../../../docs/x.md).\n`);
}

/** `git hash-object <rel>` in the project. */
function blobOf(dir: string, rel: string): string {
  const r = proc("git", ["hash-object", rel], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  if (r.code !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

test("unified diff: context, ranges, merged hunks and a last line without a newline", () => {
  assert.equal(unifiedDiff("line one\n", "line one\nline two\n", "a (approved)", "a"), "--- a (approved)\n+++ a\n@@ -1 +1,2 @@\n line one\n+line two\n");
  assert.equal(unifiedDiff("", "x\n", "a", "b"), "--- a\n+++ b\n@@ -0,0 +1 @@\n+x\n");
  assert.equal(unifiedDiff("x", "x\n", "a", "b"), "--- a\n+++ b\n@@ -1 +1 @@\n-x\n\\ No newline at end of file\n+x\n");
  const old = Array.from({ length: 20 }, (_, i) => `l${i}\n`).join("");
  const now = old.replace("l2\n", "L2\n").replace("l16\n", "L16\n");
  assert.equal(
    unifiedDiff(old, now, "a", "b"),
    "--- a\n+++ b\n@@ -1,6 +1,6 @@\n l0\n l1\n-l2\n+L2\n l3\n l4\n l5\n@@ -14,7 +14,7 @@\n l13\n l14\n l15\n-l16\n+L16\n l17\n l18\n l19\n",
  );
  assert.equal(unifiedDiff("same\n", "same\n", "a", "b"), "");
});

test("stages add and remove keep one block list, and say where", async (t) => {
  const dir = project(t);
  doc(dir, "features/thing.md", { id: "feature-thing", type: "feature", status: "active" });
  const A = ".ai/knowledge/features/thing.md";
  let r = await jigKnowledge(dir, ["stages", "add", "feature-thing", "review"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, `stages     ${A}\n`);
  await jigKnowledge(dir, ["stages", "add", "feature-thing", "implement"]);
  await jigKnowledge(dir, ["stages", "add", "feature-thing", "review"]);
  assert.equal(read(dir, A), "---\nid: feature-thing\ntype: feature\nstatus: active\nstages:\n  - review\n  - implement\n---\n");
  await jigKnowledge(dir, ["stages", "remove", "feature-thing", "review"]);
  await jigKnowledge(dir, ["stages", "remove", "feature-thing", "implement"]);
  assert.equal(read(dir, A), "---\nid: feature-thing\ntype: feature\nstatus: active\nstages: []\n---\n");
  r = await jigKnowledge(dir, ["stages", "add", "feature-thing", "nope"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: knowledge stages: invalid stage: nope\n");
  r = await jigKnowledge(dir, ["stages", "move", "feature-thing", "review"]);
  assert.equal(r.err, "jig: error: knowledge stages: invalid operation: move\n");
});

test("sources lists each stub's state, and --diff shows the approved text against the source now", async (t) => {
  const dir = project(t);
  write(dir, "docs/x.md", "line one\n");
  commitAll(dir);
  stub(dir, "active", blobOf(dir, "docs/x.md"));
  let r = await jigKnowledge(dir, ["sources"]);
  assert.equal(r.out, `ok          ${STUB} -> docs/x.md (9 bytes)\nknowledge sources: 1 linked, 0 changed, 0 unrecorded, 0 missing\n`);
  r = await jigKnowledge(dir, ["sources", "--diff", "convention-stub"]);
  assert.equal(r.out, "knowledge sources: docs/x.md is unchanged since it was approved\n");
  write(dir, "docs/x.md", "line one\nline two\n");
  r = await jigKnowledge(dir, ["sources", "--diff", "convention-stub"]);
  assert.equal(r.out, "--- docs/x.md (approved)\n+++ docs/x.md\n@@ -1 +1,2 @@\n line one\n+line two\n");
  r = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
  assert.deepEqual(data(r.out), {
    id: "convention-stub",
    source: "docs/x.md",
    state: "changed",
    approved_hash: read(dir, STUB).match(/source_hash: (\w+)/)?.[1],
    diff: "--- docs/x.md (approved)\n+++ docs/x.md\n@@ -1 +1,2 @@\n line one\n+line two\n",
    lossy: false,
  });
  r = await jigKnowledge(dir, ["sources", "--json"]);
  const d = data(r.out) as { sources: { state: string; reason: string; bytes: number }[]; counts: Record<string, number>; waiting: unknown };
  assert.equal(d.sources[0]?.state, "changed");
  assert.equal(d.sources[0]?.reason, "not-on-base");
  assert.equal(d.sources[0]?.bytes, 18);
  assert.deepEqual(d.counts, { linked: 1, changed: 1, unrecorded: 0, missing: 0, landed: 0 });
  assert.equal(d.waiting, null);
  r = await jigKnowledge(dir, ["sources", "--diff"]);
  assert.equal(r.err, "jig: error: usage: jig knowledge sources [--diff <id>]\n");
});

test("read --json gives the whole document and the file a stub links; proposed --json lists the proposals", async (t) => {
  const dir = project(t);
  write(dir, "docs/x.md", "no newline");
  stub(dir, "proposed");
  let r = await jigKnowledge(dir, ["read", "convention-stub", "--json"]);
  assert.equal(r.code, 0);
  const d = data(r.out) as { id: string; status: string; path: string; bytes: number; content: string; lossy: boolean; source: unknown };
  assert.equal(d.status, "proposed");
  assert.equal(d.content, read(dir, STUB));
  assert.deepEqual(d.source, { path: "docs/x.md", bytes: 10, content: "no newline", lossy: false });
  r = await jigKnowledge(dir, ["read", "convention-stub"]);
  assert.equal(r.err, "jig: error: usage: jig knowledge read <id> --json\n");
  r = await jigKnowledge(dir, ["read", "nope", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /"error":\{"code":"not-found","message":"knowledge: no document with id: nope"\}\}\n$/);
  r = await jigKnowledge(dir, ["proposed", "--json"]);
  assert.deepEqual(data(r.out), {
    proposals: [
      {
        id: "convention-stub",
        type: "convention",
        domains: ["a"],
        path: STUB,
        paths: [],
        summary: null,
        source: "docs/x.md",
        waiting: null,
        decidable: false,
        reason: "not-on-base",
        lossy: false,
      },
    ],
    waiting: null,
  });
});

test("proposed --json: a proposal the base holds is decidable", async (t) => {
  const dir = project(t);
  doc(dir, "features/alpha.md", { id: "feature-alpha", type: "feature", status: "proposed" });
  commitAll(dir);
  const r = await jigKnowledge(dir, ["proposed", "--json"]);
  const d = data(r.out) as { proposals: { decidable: boolean; reason: unknown }[] };
  assert.equal(d.proposals[0]?.decidable, true);
  assert.equal(d.proposals[0]?.reason, null);
});

test("read --json gives a null source for a file it cannot read", async (t) => {
  const dir = project(t);
  write(dir, "docs/x.md", "secret\n");
  stub(dir, "proposed");
  const file = `${dir}/docs/x.md`;
  const fs = await import("node:fs");
  fs.chmodSync(file, 0o000);
  const restore = (): void => fs.chmodSync(file, 0o644);
  try {
    fs.readFileSync(file);
    restore();
    t.skip("files stay readable here");
    return;
  } catch {
    // unreadable, as wanted
  }
  const r = await jigKnowledge(dir, ["read", "convention-stub", "--json"]);
  restore();
  assert.equal(r.code, 0);
  assert.equal((data(r.out) as { source: unknown }).source, null);
});

test("read --json reads a linked file whose name is not UTF-8 by its bytes, and says it lost them", async (t) => {
  const dir = project(t);
  const fs = await import("node:fs");
  const name = Buffer.concat([Buffer.from(`${dir}/docs/w`), Buffer.from([0xff]), Buffer.from(".md")]);
  fs.mkdirSync(`${dir}/docs`, { recursive: true });
  try {
    fs.writeFileSync(name, "its own\n");
  } catch {
    t.skip("this file system refuses a name that is not UTF-8");
    return;
  }
  write(dir, "docs/w.md", "another file\n");
  const head = "---\nid: convention-stub\ntype: convention\nstatus: proposed\ndomains:\n  - a\nsource: docs/w";
  fs.mkdirSync(`${dir}/.ai/knowledge/sources`, { recursive: true });
  fs.writeFileSync(`${dir}/${STUB}`, Buffer.concat([Buffer.from(head), Buffer.from([0xff]), Buffer.from(".md\n---\n")]));
  const r = await jigKnowledge(dir, ["read", "convention-stub", "--json"]);
  assert.equal(r.code, 0);
  assert.deepEqual((data(r.out) as { source: unknown }).source, { path: "docs/w.md", bytes: 8, content: "its own\n", lossy: true });
});
