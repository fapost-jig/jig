// A document the YAML reader refuses is read as bash reads it, never refused (a port reads any file 0.51.2 reads, exactly
// as 0.51.2 does). Each case is one the frontmatter reader's own tests list as refused (fixtures/frontmatter-differences.md);
// the last test runs bash's `jig context` on the same project and compares the answers. The process runner is a fake, except
// in that last test, which runs the real git beside bash.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { getList, getScalar, scanBlock } from "../src/core/storage/frontmatter-bash.ts";
import { jigContext, knowledgeProject, task, write } from "./context-helpers.ts";
import { baselineJig } from "./helpers.ts";

const CASES: ReadonlyArray<readonly [string, string, string]> = [
  ["a colon in a plain scalar", "id: c\nstatus: active\nsummary: Text with: a colon\npaths:\n  - x\n", "paths: x"],
  ["a duplicate key", "id: first\nid: second\nstatus: active\npaths: [x]\n", "paths: x"],
  ["an unclosed inline list", "id: u\nstatus: active\npaths: [y, z\ndomains: [d]\n", "domains: d"],
  ["a non-map value", "- id\n- status\n", ""],
];

test("the bash reader's pieces: block, scalar, list", () => {
  const text = "---\nid: a # c\nstatus: \"active\"\nflag: [x\npaths: [a, \"b\", , c#d]\ndomains:\n  - p # n\n  - \"q\"\nother: 1\n\n\n---\nbody\n";
  const s = scanBlock(text);
  assert.ok(s?.closed);
  assert.equal(getScalar(s.block, "id"), "a");
  assert.equal(getScalar(s.block, "status"), "active");
  assert.equal(getScalar(s.block, "paths"), "");
  assert.deepEqual(getList(s.block, "paths"), ["a", "b", "c#d"]);
  assert.deepEqual(getList(s.block, "domains"), ["p", "q"]);
  assert.equal(scanBlock("---\nid: a\n")?.closed, false);
  assert.equal(scanBlock("id: a\n"), undefined);
});

for (const [name, front, expect] of CASES) {
  test(`context answers for a document with ${name}, as bash does`, async (t) => {
    const dir = knowledgeProject(t);
    write(dir, ".ai/knowledge/features/doc.md", `---\n${front}---\n# body\n`);
    const r = await jigContext(dir, ["--files", "x", "--domains", "d", "--all"]);
    assert.equal(r.code, 0, r.err);
    if (expect === "") assert.doesNotMatch(r.out, /matched/);
    else assert.match(r.out, new RegExp(`matched: {3}\\.ai/knowledge/features/doc\\.md {2}\\(${expect}\\)`));
    const resolved = await jigContext(dir, ["resolve", "--no-task", "--files", "x", "--domains", "d", "--all"]);
    assert.equal(resolved.code, 0, resolved.err);
  });
}

test("the answers equal bash's on documents the YAML reader refuses (real git, next to bash `jig context`)", async (t) => {
  const dir = knowledgeProject(t, undefined, true);
  for (const [i, [, front]] of CASES.entries()) write(dir, `.ai/knowledge/features/d${i}.md`, `---\n${front}---\n# body\n`);
  write(dir, ".ai/knowledge/features/ok.md", "---\nid: ok\nstatus: active\npaths:\n  - x\n---\n");
  const args = ["--files", "x,y", "--domains", "d", "--all"];
  const port = await jigContext(dir, args);
  const bash = baselineJig(dir, ["context", ...args]);
  assert.equal(bash.code, 0, bash.stderr);
  assert.equal(port.out, bash.stdout);
  const resolveArgs = ["resolve", "--no-task", ...args, "--catalog"];
  assert.equal((await jigContext(dir, resolveArgs)).out, baselineJig(dir, ["context", ...resolveArgs]).stdout);
});

// --- the warning: the document is still read as bash reads it, and is named ---

const warnings = (err: string): string[] => err.split("\n").filter((l) => l.startsWith("jig: warning: context:"));
const WARN_DUP = /^jig: warning: context: \.ai\/knowledge\/features\/doc\.md: invalid frontmatter, line 3: Map keys must be unique; a field may be missing or wrong; fix the document \(jig knowledge check names every fault\)$/;

function warnProject(t: Parameters<typeof knowledgeProject>[0]): string {
  const dir = knowledgeProject(t);
  write(dir, ".ai/knowledge/features/doc.md", "---\nid: first\nid: second\nstatus: active\npaths: [x]\n---\n# body\n");
  write(dir, ".ai/knowledge/features/ok.md", "---\nid: ok\nstatus: active\npaths: [x]\n---\n");
  // a retired document is named too: whatever its status
  write(dir, ".ai/knowledge/features/old.md", "---\nid: old\nstatus: superseded\npaths: [x\n---\n");
  return dir;
}

test("the stateless form names each malformed document once, and stdout is what it was", async (t) => {
  const dir = warnProject(t);
  const r = await jigContext(dir, ["--files", "x", "--domains", "d"]);
  assert.equal(r.code, 0, r.err);
  const w = warnings(r.err);
  assert.equal(w.length, 2, r.err);
  assert.match(w[0] as string, WARN_DUP);
  assert.match(w[1] as string, /^jig: warning: context: \.ai\/knowledge\/features\/old\.md: invalid frontmatter, line 4: Flow sequence in block collection must be sufficiently indented and end with a \]; a field may be missing/);
  assert.doesNotMatch(r.out, /warning/);
  const paths = await jigContext(dir, ["--files", "x", "--domains", "d", "--format", "paths"]);
  assert.equal(paths.out, `.ai/knowledge/GLOSSARY.md\n.ai/knowledge/ARCHITECTURE.md\n.ai/knowledge/RULES.md\n.ai/knowledge/features/doc.md\n.ai/knowledge/features/ok.md\n`);
  assert.equal(warnings(paths.err).length, 2);
});

test("resolve, pending and guard each warn once per malformed document", async (t) => {
  const dir = warnProject(t);
  task(dir, "t1", { status: "active", branch: "elsewhere" });
  for (const cmd of ["resolve", "pending", "guard"]) {
    const r = await jigContext(dir, [cmd, "--no-task", "--files", "x"]);
    assert.equal(warnings(r.err).length, 2, `${cmd}: ${r.err}`);
  }
  for (const cmd of ["resolve", "pending", "guard"]) {
    const r = await jigContext(dir, [cmd, "--task", "t1", "--files", "x"]);
    assert.equal(warnings(r.err).filter((l) => WARN_DUP.test(l)).length, 1, `${cmd} --task: ${r.err}`);
  }
});

test("two resolve --task runs in a row both warn: the set is not cached", async (t) => {
  const dir = warnProject(t);
  task(dir, "t1", { status: "active", branch: "elsewhere" });
  const first = await jigContext(dir, ["resolve", "--task", "t1", "--files", "x"]);
  const second = await jigContext(dir, ["resolve", "--task", "t1", "--files", "x"]);
  assert.equal(warnings(first.err).length, 2, first.err);
  assert.equal(warnings(second.err).length, 2, second.err);
  assert.equal(second.out, first.out);
  assert.equal(fs.existsSync(path.join(dir, ".ai/workspace/tasks/t1/context-cache")), false);
});

test("an unquoted glob is no fault: it matches, with no warning", async (t) => {
  const dir = knowledgeProject(t);
  // Only the YAML reader takes an item that is not indented by two spaces: the glob must not send the document to the other one.
  write(dir, ".ai/knowledge/features/flat.md", "---\nid: flat\nstatus: active\npaths:\n- *.md\n---\n");
  write(dir, ".ai/knowledge/features/star.md", "---\nid: star\nstatus: active\npaths: [**]\n---\n");
  write(dir, ".ai/knowledge/features/inline.md", "---\nid: inl\nstatus: active\npaths: [*.md]\n---\n");
  write(dir, ".ai/knowledge/features/block.md", "---\nid: blk\nstatus: active\npaths:\n  - **/*.ts\n---\n");
  write(dir, ".ai/knowledge/features/at.md", "---\nid: at\nstatus: active\nsummary: @home\npaths: [x]\n---\n");
  const r = await jigContext(dir, ["--files", "README.md,src/a.ts"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /features\/inline\.md {2}\(paths: \*\.md\)/);
  assert.match(r.out, /features\/flat\.md {2}\(paths: \*\.md\)/);
  assert.match(r.out, /features\/star\.md {2}\(paths: \*\*\)/);
  assert.match(r.out, /features\/block\.md {2}\(paths: \*\*\/\*\.ts\)/);
  assert.equal(r.err, "");
  const resolved = await jigContext(dir, ["resolve", "--no-task", "--files", "README.md,src/a.ts"]);
  assert.equal(resolved.code, 0, resolved.err);
  assert.equal(resolved.err, "");
});

test("a path YAML would take for a tag, an anchor or a map is read whole, and the document is named", async (t) => {
  for (const glob of ["!gen/**", "!!gen/**", "&gen/**"]) {
    for (const list of [`paths: [${glob}, b]`, `paths:\n  - ${glob}`]) {
      const dir = knowledgeProject(t);
      write(dir, ".ai/knowledge/features/doc.md", `---\nid: doc\nstatus: active\n${list}\n---\n`);
      const r = await jigContext(dir, ["--files", `${glob.slice(0, -2)}q`]);
      assert.ok(r.out.includes(`features/doc.md  (paths: ${glob})`), `${list}: ${r.out}`);
      assert.equal(warnings(r.err).length, 1, r.err);
    }
  }
  const dir = knowledgeProject(t);
  write(dir, ".ai/knowledge/features/doc.md", "---\nid: doc\nstatus: active\npaths: [a: b, x]\n---\n");
  write(dir, ".ai/knowledge/features/ref.md", "---\nid: &a x\nstatus: active\npaths: [*a]\n---\n");
  const r = await jigContext(dir, ["--files", "x"]);
  assert.match(r.out, /features\/doc\.md {2}\(paths: x\)/);
  assert.doesNotMatch(r.out, /features\/ref\.md/);
  assert.equal(warnings(r.err).length, 2, r.err);
});

test("a frontmatter that is never closed is named", async (t) => {
  const dir = knowledgeProject(t);
  write(dir, ".ai/knowledge/features/doc.md", "---\nid: doc\nstatus: active\npaths: [x]\n# body\n");
  const r = await jigContext(dir, ["--files", "x"]);
  assert.equal(r.code, 0);
  assert.match(r.err, /features\/doc\.md: invalid frontmatter, line 1: the frontmatter is never closed;/);
});
