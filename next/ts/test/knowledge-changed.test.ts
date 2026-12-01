// `jig knowledge changed`, against a real repository (tests/knowledge.t.sh: knowledge_changed_*). The command is called
// directly, not through the CLI: it is the report these tests are about.

import assert from "node:assert/strict";
import { test } from "node:test";
import { exec } from "../src/core/exec.ts";
import type { JigCtx } from "../src/core/context.ts";
import { knowledgeChanged } from "../src/core/knowledge/changed.ts";
import { JigError } from "../src/core/errors.ts";
import fs from "node:fs";
import path from "node:path";
import { cleanEnv, makeProject, proc, tmpDir } from "./helpers.ts";

// Not knowledge-helpers.ts: that one loads the whole CLI, and this command is called directly.
function write(dir: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

function project(t: { after(fn: () => void): void }): string {
  const dir = makeProject(tmpDir(t), "git.base_branch: main\n");
  for (const g of ["GLOSSARY.md", "ARCHITECTURE.md", "RULES.md"]) write(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
  return dir;
}

function doc(dir: string, rel: string, front: Record<string, string>): void {
  const lines = ["---", ...Object.entries(front).map(([k, v]) => `${k}: ${v}`), "---", ""];
  write(dir, `.ai/knowledge/${rel}`, lines.join("\n"));
}

function task(dir: string, id: string, state: Record<string, string>): void {
  write(dir, `.ai/workspace/tasks/${id}/state`, Object.entries(state).map(([k, v]) => `${k}: ${v}\n`).join(""));
  write(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

function gitIn(dir: string, args: readonly string[]): void {
  const r = proc("git", args, { cwd: dir, env: cleanEnv({ HOME: dir }) });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function commitAll(dir: string, message: string): void {
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["commit", "-q", "-m", message]);
}

interface Result {
  code: number;
  out: string;
  err: string;
}

async function changed(dir: string, args: readonly string[]): Promise<Result> {
  const ctx: JigCtx = { root: dir, exec, clock: { epoch: () => 0 }, env: {}, keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
  let out = "";
  let err = "";
  try {
    const code = await knowledgeChanged(ctx, args, { out: (x) => (out += x), err: (x) => (err += x) });
    return { code, out, err };
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    return { code: 1, out, err: `${err}jig: error: ${e.message}\n` };
  }
}

const SUMMARY = (c: number, m: number, r: number, d: number, s: number): string =>
  `knowledge changed: ${c} created, ${m} modified, ${r} renamed, ${d} deleted, ${s} source edits\n`;

function baseline(dir: string): void {
  doc(dir, "adr/0001-base.md", { id: "adr-0001-base", type: "adr", status: "accepted" });
  commitAll(dir, "knowledge baseline");
}

test("changed: created (untracked and staged), modified, deleted, and nothing for non-markdown", async (t) => {
  const dir = project(t);
  baseline(dir);
  doc(dir, "adr/0002-new.md", { id: "adr-0002-new", type: "adr", status: "accepted" });
  write(dir, ".ai/knowledge/features/notes.txt", "not markdown\n");
  write(dir, "somewhere.sh", "code\n");
  write(dir, ".ai/knowledge/RULES.md", "# Rules\n\n- another\n");
  gitIn(dir, ["add", ".ai/knowledge/features/notes.txt"]);
  const r = await changed(dir, ["--base", "HEAD"]);
  assert.equal(r.code, 0);
  assert.equal(r.out, `modified   .ai/knowledge/RULES.md\ncreated    .ai/knowledge/adr/0002-new.md\n${SUMMARY(1, 1, 0, 0, 0)}`);
  assert.equal(r.err, "");
});

test("changed: deleted, a rename as a rename, and a file removed from the index but kept counts once", async (t) => {
  const dir = project(t);
  baseline(dir);
  doc(dir, "adr/0003-two.md", { id: "adr-0003-two", type: "adr", status: "accepted" });
  commitAll(dir, "two");
  gitIn(dir, ["rm", "-q", "--cached", ".ai/knowledge/adr/0001-base.md"]);
  gitIn(dir, ["mv", ".ai/knowledge/adr/0003-two.md", ".ai/knowledge/adr/0003-renamed.md"]);
  const r = await changed(dir, ["--base", "HEAD"]);
  assert.equal(
    r.out,
    `deleted    .ai/knowledge/adr/0001-base.md\nrenamed    .ai/knowledge/adr/0003-two.md -> .ai/knowledge/adr/0003-renamed.md\n${SUMMARY(0, 0, 1, 1, 0)}`,
  );
});

test("changed: tracked changes are ordered by path alone (sort -k2,2), then by the whole line", async (t) => {
  const dir = project(t);
  baseline(dir);
  write(dir, ".ai/knowledge/b-d.md", "x\n");
  write(dir, ".ai/knowledge/b d.md", "x\n");
  write(dir, ".ai/knowledge/b c.md", "x\n");
  write(dir, ".ai/knowledge/b.md", "x\n");
  gitIn(dir, ["add", "-A"]);
  const r = await changed(dir, ["--base", "HEAD"]);
  // "b c.md" and "b d.md" tie on field 2 ("\t.ai/knowledge/b"), so the whole lines decide.
  assert.equal(
    r.out,
    [".ai/knowledge/b c.md", ".ai/knowledge/b d.md", ".ai/knowledge/b-d.md", ".ai/knowledge/b.md"].map((p) => `created    ${p}\n`).join("") +
      SUMMARY(4, 0, 0, 0, 0),
  );
});

function stub(dir: string, id: string, type: string, status: string, source: string): void {
  doc(dir, `sources/${id}.md`, { id, type, status, source });
}

test("changed: edits to the sources of stubs, with the note of the first stub, and retired stubs ignored", async (t) => {
  const dir = project(t);
  write(dir, "docs/a.md", "a\n");
  write(dir, "docs/b.md", "l1\nl2\n");
  write(dir, "docs/d.md", "d\n");
  stub(dir, "s-a", "rule", "active", "docs/a.md");
  stub(dir, "s-a2", "rule", "active", "docs/a.md");
  stub(dir, "s-b", "adr", "accepted", "docs/b.md");
  stub(dir, "s-d", "rule", "rejected", "docs/d.md");
  commitAll(dir, "base");
  write(dir, "docs/a.md", "a\nmore\n");
  write(dir, "docs/b.md", "");
  gitIn(dir, ["rm", "-q", "-f", "docs/b.md"]);
  write(dir, "docs/d.md", "changed\n");
  stub(dir, "s-e", "adr", "proposed", "docs/e.md");
  write(dir, "docs/e.md", "q\nw\n");
  const r = await changed(dir, ["--base", "HEAD"]);
  assert.equal(
    r.out,
    [
      "created    .ai/knowledge/sources/s-e.md",
      "modified   docs/a.md  (source of s-a)",
      "deleted    docs/b.md  (source of s-b, a decision record)",
      "created    docs/e.md  (source of s-e, a decision record)",
      SUMMARY(1, 0, 0, 0, 3),
    ].join("\n"),
  );
});

test("changed --to-review: the block of linked sources that wait for a human, with their sizes", async (t) => {
  const dir = project(t);
  write(dir, "docs/a.md", "a\n");
  write(dir, "docs/b.md", "l1\nl2\n");
  write(dir, "docs/c.md", "c\n");
  stub(dir, "s-a", "rule", "active", "docs/a.md");
  stub(dir, "s-b", "adr", "accepted", "docs/b.md");
  stub(dir, "s-c", "rule", "active", "docs/c.md");
  commitAll(dir, "base");
  write(dir, "docs/a.md", "a\nmore\nlines\n");
  gitIn(dir, ["rm", "-q", "-f", "docs/b.md"]);
  stub(dir, "s-e", "adr", "proposed", "docs/e.md");
  write(dir, "docs/e.md", "q\nw\ne\n");
  const r = await changed(dir, ["--base", "HEAD", "--to-review"]);
  assert.equal(
    r.out,
    [
      "Changed linked sources — need your review (jig-accept):",
      "- s-a: docs/a.md (modified, +2 -0) — jig knowledge sources --diff s-a",
      "- s-b: docs/b.md (deleted, a decision record) — jig knowledge sources --diff s-b",
      "- s-e: docs/e.md (created, +3, a decision record) — jig knowledge sources --diff s-e",
      "",
    ].join("\n"),
  );
});

test("changed --to-review: nothing when no linked source changed", async (t) => {
  const dir = project(t);
  write(dir, "docs/a.md", "a\n");
  stub(dir, "s-a", "rule", "active", "docs/a.md");
  commitAll(dir, "base");
  const r = await changed(dir, ["--base", "HEAD", "--to-review"]);
  assert.deepEqual(r, { code: 0, out: "", err: "" });
});

test("changed: refusals name the command", async (t) => {
  const dir = project(t);
  baseline(dir);
  const usage = "jig: error: usage: jig knowledge changed --base <ref> | --task <id> [--to-review]\n";
  assert.equal((await changed(dir, [])).err, usage);
  assert.equal((await changed(dir, ["--loud"])).err, usage);
  assert.equal((await changed(dir, ["--base"])).err, "jig: error: knowledge changed: --base requires a value\n");
  assert.equal((await changed(dir, ["--task"])).err, "jig: error: knowledge changed: --task requires a value\n");
  assert.equal((await changed(dir, ["--base", "no-such-ref"])).err, "jig: error: knowledge changed: cannot resolve commit: no-such-ref\n");
  assert.equal((await changed(dir, ["--base", "-x"])).err, "jig: error: knowledge changed: invalid base: -x\n");
  assert.equal((await changed(dir, ["--task", "nope"])).err, "jig: error: knowledge changed: unknown task: nope\n");
  assert.equal(
    (await changed(dir, ["--task", "../x"])).err,
    "jig: error: invalid task id: ../x\njig: error: knowledge changed: unknown task: ../x\n",
  );
});

test("changed: --task supplies the base, and --base wins over it", async (t) => {
  const dir = project(t);
  baseline(dir);
  task(dir, "T-1", { status: "x" });
  task(dir, "T-2", { base_commit: "HEAD" });
  doc(dir, "adr/0002-new.md", { id: "adr-0002-new", type: "adr", status: "accepted" });
  assert.equal((await changed(dir, ["--task", "T-1"])).err, "jig: error: knowledge changed: task T-1 has no base_commit; pass --base <ref>\n");
  const want = `created    .ai/knowledge/adr/0002-new.md\n${SUMMARY(1, 0, 0, 0, 0)}`;
  assert.equal((await changed(dir, ["--task", "T-2"])).out, want);
  assert.equal((await changed(dir, ["--task", "T-1", "--base", "HEAD"])).out, want);
  assert.equal((await changed(dir, ["--task", "T-2", "--base", "no-such-ref"])).code, 1);
});
