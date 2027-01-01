// `exemplars:` of a knowledge document: the shape of a path, `jig knowledge check`, and the command that writes the list
// (test layers 1 and 2, core/knowledge).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { knowledgeCheck } from "../src/core/knowledge/check.ts";
import { exemplarProblem } from "../src/core/knowledge/docs.ts";
import { knowledgeExemplars } from "../src/core/knowledge/exemplars.ts";
import { symlinkSupported } from "../src/core/os/files.ts";
import { makeProject, tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, readFile, repoOnce, writeFile } from "./kit.ts";

const DIR = ".ai/knowledge/conventions";

test("the shape of a path: a plain file of the repository, brackets and spaces included", () => {
  for (const good of ["src/a.ts", "app/[id]/(shop)/page.tsx", "a b/ü.ts", ".github/x.yml", "a?.ts", "{x}/y"]) assert.equal(exemplarProblem(good), "", good);
  for (const bad of ["", "/abs.ts", "C:/abs.ts", "c:x", "../a.ts", "a/../b.ts", "./a.ts", "a//b.ts", "src/", "src\\a.ts", 'a".ts', "a#.ts", "src/*.ts", "a\tb", "a\nb", "a\rb"]) {
    assert.notEqual(exemplarProblem(bad), "", JSON.stringify(bad));
  }
});

/** A document `convention-<name>` whose frontmatter has the lines `fields` after its status. */
function doc(dir: string, name: string, fields: string, status = "active"): void {
  writeFile(dir, `${DIR}/${name}.md`, `---\nid: convention-${name}\ntype: convention\nstatus: ${status}\ndomains: [a]\n${fields}summary: ${name}.\n---\n# ${name}\n\nBody.\n`);
}

const named = (...items: string[]): string => `exemplars:\n${items.map((i) => `  - ${i}\n`).join("")}`;

const repo = repoOnce("knowledge-exemplars", (t) => {
  const dir = makeProject(tmpDir(t));
  writeFile(dir, ".gitignore", ".ai/runtime/\nsrc/ignored.ts\n");
  for (const f of ["src/a.ts", "src/b.ts", "src/Case.ts", "src/dir/x.ts", "src/deleted.ts", "src/ignored.ts", "app/[id]/(shop)/page.tsx"]) writeFile(dir, f, "x\n");
  commitAll(dir, "fixture");
  fs.rmSync(`${dir}/src/deleted.ts`);
  return dir;
});

async function check(dir: string): Promise<{ code: number; fails: string[]; text: string }> {
  let text = "";
  const code = await knowledgeCheck(coreCtx(dir), [], { out: (s) => void (text += s), err: (s) => void (text += s) });
  return { code, fails: text.split("\n").filter((l) => l.startsWith("FAIL ")), text };
}

test("check fails every broken pointer and says how to mend it", async (t) => {
  const dir = repo(t);
  const cases: Record<string, string> = {
    gone: "src/nope.ts",
    deleted: "src/deleted.ts",
    directory: "src/dir",
    case: "src/case.ts",
    ignored: "src/ignored.ts",
    absolute: "/abs.ts",
    drive: "C:/abs.ts",
    dots: "../a.ts",
    backslash: "src\\a.ts",
    star: '"src/*.ts"',
    slash: "src/dir/",
  };
  for (const [name, p] of Object.entries(cases)) doc(dir, name, named(p));
  const r = await check(dir);
  assert.equal(r.code, 1);
  for (const [name, written] of Object.entries(cases)) {
    const p = written.replaceAll('"', "");
    const own = r.fails.filter((l) => l.startsWith(`FAIL ${DIR}/${name}.md: `));
    assert.equal(own.length, 1, `${name}: ${r.text}`);
    assert.ok(own[0]?.includes("exemplar") && own[0].includes(`; if it is gone: jig knowledge exemplars remove convention-${name} `) && own[0].endsWith(", and add its new path if it moved"), own[0]);
    assert.ok(own[0]?.includes(p), own[0]);
  }
  assert.ok(r.fails.includes(`FAIL ${DIR}/gone.md: exemplar is not a file of the repository with this exact case: src/nope.ts; if it is gone: jig knowledge exemplars remove convention-gone src/nope.ts, and add its new path if it moved`), r.text);
});

test("check fails a symlink", async (t) => {
  if (!symlinkSupported(tmpDir(t))) return t.skip("this machine makes no symlinks");
  const dir = repo(t);
  fs.symlinkSync("a.ts", `${dir}/src/link.ts`);
  doc(dir, "link", named("src/link.ts"));
  const r = await check(dir);
  assert.equal(r.fails.length, 1, r.text);
  assert.match(r.fails[0] ?? "", /this exact case: src\/link\.ts;/);
});

test("check passes what is sound: brackets, a new file, an empty list, and a file gone under a retired document", async (t) => {
  const dir = repo(t);
  writeFile(dir, "src/new.ts", "x\n");
  doc(dir, "brackets", named('"app/[id]/(shop)/page.tsx"', "src/new.ts"));
  doc(dir, "inline", "exemplars: [src/a.ts, src/b.ts]\n");
  doc(dir, "empty", "exemplars: []\n");
  doc(dir, "rejected", named("src/nope.ts"), "rejected");
  doc(dir, "superseded", named("src/nope.ts"), "superseded");
  doc(dir, "successor", "supersedes: convention-superseded\n");
  const r = await check(dir);
  assert.deepEqual(r.fails, [], r.text);
  assert.equal(r.code, 0);
});

test("the mending command can be copied: an apostrophe is quoted, and a document with no id gets none", async (t) => {
  const dir = repo(t);
  doc(dir, "quote", named("src/it's.ts"));
  writeFile(dir, `${DIR}/noid.md`, `---\ntype: convention\nstatus: active\ndomains: [a]\n${named("src/nope.ts")}summary: x.\n---\n# X\n`);
  const r = await check(dir);
  assert.ok(r.text.includes("remove convention-quote 'src/it'\\''s.ts', and"), r.text);
  assert.ok(r.text.includes("noid.md: exemplar is not a file of the repository with this exact case: src/nope.ts\n"), r.text);
});

/** Lists the line reader does not read as YAML does. */
const UNREADABLE: Record<string, string> = {
  scalar: "exemplars: src/a.ts\n",
  flush: "exemplars:\n- src/a.ts\n",
  deep: "exemplars:\n    - src/a.ts\n",
  comment: "exemplars:\n  - src/a.ts\n  # more\n  - src/b.ts\n",
  blank: "exemplars:\n",
  quoted: "exemplars:\n  - 'src/a.ts'\n",
  "spaced-key": "exemplars :\n  - src/nope.ts\n",
  "quoted-key": '"exemplars":\n  - src/nope.ts\n',
};

test("check fails a list it cannot read whole, naming the form wanted", async (t) => {
  const dir = repo(t);
  for (const [name, fields] of Object.entries(UNREADABLE)) doc(dir, name, fields);
  const r = await check(dir);
  for (const name of Object.keys(UNREADABLE)) {
    const own = r.fails.filter((l) => l.startsWith(`FAIL ${DIR}/${name}.md: `));
    assert.equal(own.length, 1, `${name}: ${r.text}`);
    assert.match(own[0] ?? "", /: exemplars: expected a list of paths.* no comment, blank line or single quotes/, name);
  }
});

async function edit(dir: string, ...args: string[]): Promise<string> {
  let text = "";
  assert.equal(await knowledgeExemplars(coreCtx(dir), args, { out: (s) => void (text += s), err: (s) => void (text += s) }), 0, text);
  return text;
}

test("add writes a sound path and nothing else changes; remove takes a broken one out", async (t) => {
  const dir = repo(t);
  doc(dir, "a", "topics: [x]\n");
  const rel = `${DIR}/a.md`;
  const before = readFile(dir, rel);
  for (const bad of ["src/nope.ts", "src/dir", "src/*.ts", "../a.ts", "src/case.ts"]) await assert.rejects(edit(dir, "add", "convention-a", bad), /knowledge exemplars: /, bad);
  assert.equal(readFile(dir, rel), before);
  assert.equal(await edit(dir, "add", "convention-a", "src/a.ts"), `added      ${rel}  src/a.ts\n`);
  await edit(dir, "add", "convention-a", "app/[id]/(shop)/page.tsx");
  const both = before.replace("summary: a.\n", 'summary: a.\nexemplars:\n  - src/a.ts\n  - "app/[id]/(shop)/page.tsx"\n');
  assert.equal(readFile(dir, rel), both);
  assert.equal(await edit(dir, "add", "convention-a", "src/a.ts"), `unchanged  ${rel}  src/a.ts (already listed)\n`);
  assert.equal(await edit(dir, "remove", "convention-a", "src/b.ts"), `unchanged  ${rel}  src/b.ts (not listed)\n`);
  assert.equal(readFile(dir, rel), both);
  assert.deepEqual((await check(dir)).fails, []);
  fs.rmSync(`${dir}/src/a.ts`);
  assert.equal(await edit(dir, "remove", "convention-a", "src/a.ts"), `removed    ${rel}  src/a.ts\n`);
  await edit(dir, "remove", "convention-a", "app/[id]/(shop)/page.tsx");
  assert.equal(readFile(dir, rel), before.replace("summary: a.\n", "summary: a.\nexemplars: []\n"));
});

test("add writes to a document with CRLF line ends, and check reads it back", async (t) => {
  const dir = repo(t);
  doc(dir, "a", "");
  const rel = `${DIR}/a.md`;
  const crlf = readFile(dir, rel).replaceAll("\n", "\r\n");
  writeFile(dir, rel, crlf);
  await edit(dir, "add", "convention-a", "src/a.ts");
  assert.equal(readFile(dir, rel), crlf.replace("summary: a.\r\n", "summary: a.\r\nexemplars:\r\n  - src/a.ts\r\n"));
  assert.deepEqual((await check(dir)).fails, []);
});

test("add and remove refuse a list they cannot read whole and write nothing; an unknown word is the usage", async (t) => {
  const dir = repo(t);
  // A key the line reader does not see as `exemplars:` would otherwise get a second key beside it.
  for (const name of ["comment", "spaced-key", "quoted-key"]) {
    doc(dir, "a", UNREADABLE[name] as string);
    const before = readFile(dir, `${DIR}/a.md`);
    for (const op of ["add", "remove"]) await assert.rejects(edit(dir, op, "convention-a", "src/a.ts"), /expected a list of paths/, `${name} ${op}`);
    assert.equal(readFile(dir, `${DIR}/a.md`), before, name);
  }
  await assert.rejects(edit(dir, "list", "convention-a", "src/a.ts"), /usage: jig knowledge exemplars add\|remove <id> <path>/);
  await assert.rejects(edit(dir, "add", "convention-a"), /usage: jig knowledge exemplars/);
});
