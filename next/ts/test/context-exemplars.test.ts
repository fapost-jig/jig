// The `exemplar:` lines of `jig context` and `jig context resolve`: the files of the project a knowledge document names in
// `exemplars:` as examples to follow (test layer 2, core/context and core/knowledge/docs.ts).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { guard, pending } from "../src/core/context/ledger.ts";
import { resolveContext } from "../src/core/context/resolve.ts";
import { resolveSelectors } from "../src/core/context/selectors.ts";
import type { RawSelectors } from "../src/core/context/selectors.ts";
import { statelessContext } from "../src/core/context/stateless.ts";
import type { StatelessOptions } from "../src/core/context/stateless.ts";
import { symlinkSupported } from "../src/core/os/files.ts";
import { makeProject, tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, repoOnce, writeFile } from "./kit.ts";

const K = ".ai/knowledge";

/** A knowledge document; `fields` are whole frontmatter lines. */
function doc(dir: string, rel: string, id: string, fields: string, status = "active"): void {
  writeFile(dir, `${K}/${rel}`, `---\nid: ${id}\ntype: convention\nstatus: ${status}\n${fields}summary: ${id}.\n---\n# ${id}\n`);
}

const paths = (glob: string): string => `paths:\n  - "${glob}"\n`;
const named = (...items: string[]): string => `exemplars:\n${items.map((i) => `  - ${i}\n`).join("")}`;

/** The globals, two conventions of `src/adapters/**`, one nothing selects, one proposed and one rejected; `fields` says whether they name exemplars. */
function build(dir: string, fields: boolean): void {
  makeProject(dir);
  for (const g of ["GLOSSARY", "ARCHITECTURE", "RULES"]) writeFile(dir, `${K}/${g}.md`, `# ${g}\n`);
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  for (const f of ["src/adapters/ftp.ts", "src/adapters/base.ts", "src/other.ts", "src/draft.ts", "src/old.ts"]) writeFile(dir, f, "x\n");
  const ex = (...items: string[]): string => (fields ? named(...items) : "");
  doc(dir, "conventions/adapters.md", "convention-adapters", paths("src/adapters/**") + ex("src/adapters/ftp.ts"));
  doc(dir, "conventions/shared.md", "convention-shared", paths("src/adapters/**") + ex("src/adapters/ftp.ts", "src/adapters/base.ts"));
  doc(dir, "conventions/other.md", "convention-other", `domains: [x]\n${paths("src/never/**")}${ex("src/other.ts")}`);
  doc(dir, "conventions/draft.md", "convention-draft", paths("src/adapters/**") + ex("src/draft.ts"), "proposed");
  doc(dir, "conventions/old.md", "convention-old", paths("src/adapters/**") + ex("src/old.ts"), "rejected");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", "id: T-1\nstatus: active\n");
  commitAll(dir, "fixture");
}

const repoOf = (fields: boolean) =>
  repoOnce(fields ? "exemplars" : "no-exemplars", (t) => {
    const dir = tmpDir(t);
    build(dir, fields);
    return dir;
  });
const repo = repoOf(true);
const bare = repoOf(false);

const FILE = "src/adapters/sftp.ts";

async function stateless(dir: string, o: Partial<StatelessOptions> = {}): Promise<string> {
  let text = "";
  const full: StatelessOptions = { task: "", noTask: true, filesArg: FILE, filesStdin: false, domainsArg: "", all: false, format: "list", ...o };
  await statelessContext(coreCtx(dir), full, () => Promise.resolve(""), { out: (s) => void (text += s), err: () => undefined });
  return text;
}

const raw = (o: Partial<RawSelectors>): RawSelectors => ({ task: "", noTask: true, stage: "", filesArg: FILE, filesStdin: false, domainsArg: "", topics: "", ids: "", catalog: false, all: false, ...o });

async function selected(dir: string, o: Partial<RawSelectors>, run: typeof resolveContext | typeof pending | typeof guard = resolveContext): Promise<string> {
  let text = "";
  const io = { out: (s: string) => void (text += s), err: (s: string) => void (text += s) };
  const ctx = coreCtx(dir);
  await run(ctx, await resolveSelectors(ctx, raw(o), () => Promise.resolve(""), io), io);
  return text;
}

const exemplarRows = (text: string): string[] => text.split("\n").filter((l) => l.startsWith("exemplar:"));

const GLOBALS = `global:    ${K}/GLOSSARY.md\nglobal:    ${K}/ARCHITECTURE.md\nglobal:    ${K}/RULES.md\n`;
const ROWS = [
  "exemplar:  src/adapters/base.ts  (example to follow for convention-shared)",
  "exemplar:  src/adapters/ftp.ts  (example to follow for convention-adapters, convention-shared)",
];
const matched = (label: string): string => ["adapters", "shared"].map((n) => `${label} ${K}/conventions/${n}.md  (paths: src/adapters/**)\n`).join("");

test("both forms name the exemplars of the selected documents after them: once per file, with every id", async (t) => {
  const dir = repo(t);
  assert.equal(await stateless(dir), `${GLOBALS}${matched("matched:  ")}${ROWS.join("\n")}\n`);
  assert.equal(await selected(dir, { catalog: true, domainsArg: "x" }), `${GLOBALS}${matched("required: ")}${ROWS.join("\n")}\ncatalog:   ${K}/conventions/other.md  [convention-other] convention-other.\n`);
});

test("--all shows a proposed and a rejected document and still not their exemplars", async (t) => {
  const dir = repo(t);
  for (const text of [await stateless(dir, { all: true }), await selected(dir, { all: true })]) {
    assert.match(text, /conventions\/draft\.md/);
    assert.match(text, /conventions\/old\.md/);
    assert.deepEqual(exemplarRows(text), ROWS);
  }
});

test("without the field both forms print what they printed before", async (t) => {
  const dir = bare(t);
  assert.equal(await stateless(dir), `${GLOBALS}${matched("matched:  ")}`);
  assert.equal(await selected(dir, {}), `${GLOBALS}${matched("required: ")}`);
});

test("guard, pending and --format paths name no exemplar: it is code, not a document to read", async (t) => {
  const dir = repo(t);
  const texts = [
    await selected(dir, { task: "T-1", noTask: false }, guard),
    await selected(dir, { task: "T-1", noTask: false }, pending),
    await stateless(dir, { format: "paths" }),
  ];
  for (const text of texts) {
    assert.match(text, /conventions\/adapters\.md/);
    assert.ok(!/exemplar|\.ts\b/.test(text), text);
  }
});

test("a second call of the task answers the same, and sees a file that has gone", async (t) => {
  const dir = repo(t);
  const call = (): Promise<string> => selected(dir, { task: "T-1", noTask: false });
  const first = await call();
  assert.deepEqual(exemplarRows(first), ROWS);
  assert.equal(await call(), first);
  fs.rmSync(`${dir}/src/adapters/ftp.ts`);
  assert.deepEqual(exemplarRows(await call()), [ROWS[0], "exemplar:  src/adapters/ftp.ts  (missing; named by convention-adapters, convention-shared)"]);
});

test("a stub's exemplar is named beside its source", async (t) => {
  const dir = bare(t);
  writeFile(dir, "docs/rules.md", "# Rules\n");
  doc(dir, "sources/rules.md", "convention-rules", `source: docs/rules.md\n${paths("lib/**")}${named("src/other.ts")}`);
  for (const text of [await stateless(dir, { filesArg: "lib/a.ts" }), await selected(dir, { filesArg: "lib/a.ts" })]) {
    assert.match(text, /docs\/rules\.md {2}\(paths: lib\/\*\*; linked by convention-rules\)/);
    assert.deepEqual(exemplarRows(text), ["exemplar:  src/other.ts  (example to follow for convention-rules)"]);
  }
});

test("a broken pointer is said to be missing and stops nothing; no path can forge a row", async (t) => {
  const dir = bare(t);
  doc(dir, "conventions/broken.md", "convention-broken", paths("lib/**") + named("../out.ts", "src", "src/adapters/nope.ts", '"a\\nmatched: forged"'));
  const expected = ["../out.ts", "a matched: forged", "src", "src/adapters/nope.ts"].map((p) => `exemplar:  ${p}  (missing; named by convention-broken)`);
  for (const text of [await stateless(dir, { filesArg: "lib/a.ts" }), await selected(dir, { filesArg: "lib/a.ts" })]) assert.deepEqual(exemplarRows(text), expected);
});

test("a symlink is not an exemplar", async (t) => {
  if (!symlinkSupported(tmpDir(t))) return t.skip("this machine makes no symlinks");
  const dir = bare(t);
  fs.symlinkSync("other.ts", `${dir}/src/link.ts`);
  doc(dir, "conventions/link.md", "convention-link", paths("lib/**") + named("src/link.ts"));
  assert.deepEqual(exemplarRows(await stateless(dir, { filesArg: "lib/a.ts" })), ["exemplar:  src/link.ts  (missing; named by convention-link)"]);
});

test("a document YAML refuses is read line by line and keeps its exemplars", async (t) => {
  const dir = bare(t);
  doc(dir, "conventions/twice.md", "convention-twice", `summary: first.\n${paths("lib/**")}${named("src/other.ts")}`);
  assert.deepEqual(exemplarRows(await stateless(dir, { filesArg: "lib/a.ts" })), ["exemplar:  src/other.ts  (example to follow for convention-twice)"]);
});
