// `jig context guard` at a review stage names the rule documents no reviewer has acknowledged, and `acknowledge` at another
// stage keeps a review acknowledgement (task receipt-needs-review-guard; convention-test-layers, layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { acknowledge } from "../src/core/context/ledger.ts";
import { guardWithRules } from "../src/core/context/rules.ts";
import { resolveSelectors } from "../src/core/context/selectors.ts";
import { coreCtx, readFile, writeFile } from "./kit.ts";
import { quiet } from "./adopted-kit.ts";
import { addTest, ack, BOUND, project, TESTS_DOC } from "./context-ready-kit.ts";

const bound = project({ cls: "T2" });
const broken = project({ cls: "T2", knowledge: "broken" });

const RULES = ".ai/knowledge/RULES.md";
const ADR = ".ai/knowledge/adr/a.md";
const LEDGER = ".ai/workspace/tasks/T-1/context";

interface Run {
  code: number;
  out: string;
  err: string;
}

/** `jig context guard --task <id> --stage <stage> [--files <files>]` through the core. */
async function guard(dir: string, stage: string, files = "", holds = dir): Promise<Run> {
  const r: Run = { code: 0, out: "", err: "" };
  const say = { out: (s: string) => (r.out += s), err: (s: string) => (r.err += s) };
  const ctx = coreCtx(dir);
  const s = await resolveSelectors(ctx, { task: "T-1", noTask: false, stage, filesArg: files, filesStdin: false, domainsArg: "", topics: "", ids: "", catalog: false, all: false }, async () => "", say);
  r.code = await guardWithRules(ctx, s, say, async () => holds);
  return r;
}

/** `jig context acknowledge`, with what it printed. */
async function acked(dir: string, stage: string, files: string, revoke = false): Promise<string> {
  let out = "";
  await acknowledge(coreCtx(dir), { task: "T-1", filesArg: files, filesStdin: false, stage, revoke }, async () => "", { out: (s) => (out += s), err: quiet });
  return out;
}

const stageOf = (dir: string, path: string): string | undefined =>
  readFile(dir, LEDGER).split("\n").find((l) => l.split("\t")[1] === path)?.split("\t")[2];

/** A convention linked by a stub and an ADR, both bound to the tests the change adds. */
function addStubAndAdr(dir: string): void {
  writeFile(dir, "docs/style.md", "# Style\n");
  writeFile(dir, ".ai/knowledge/sources/style.md", '---\nid: convention-style\ntype: convention\nstatus: active\nsource: docs/style.md\npaths:\n  - "tests/**"\n---\n');
  writeFile(dir, ADR, '---\nid: adr-a\ntype: adr\nstatus: accepted\npaths:\n  - "tests/**"\n---\n');
}

test("the guard at review names the rules of the whole change however its files are narrowed, until they are acknowledged there", async (t) => {
  const dir = await bound(t);
  addTest(dir);
  addStubAndAdr(dir);
  await ack(dir, "implement", [...BOUND, "docs/style.md", ADR]);
  const r = await guard(dir, "review", "unrelated.txt");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^context guard: ok/);
  const list = r.out.slice(r.out.indexOf("3 of 3 rule"));
  assert.deepEqual(
    list.split("\n").filter((l) => l.startsWith("  ")).map((l) => l.trim().split("  ")[0]),
    [RULES, TESTS_DOC, "docs/style.md"],
  );
  const command = /--stage review --files (\S+)\n$/.exec(r.out);
  assert.ok(command !== null, r.out);
  await acked(dir, "review", command[1] as string);
  assert.ok(!(await guard(dir, "review", "unrelated.txt")).out.includes("rule document"));
  // ARCHITECTURE.md is asked for at architecture-review, after the acknowledgements at review.
  assert.match((await guard(dir, "architecture-review")).out, /\n1 of 4 rule document\(s\)[^\n]*\n {2}\.ai\/knowledge\/ARCHITECTURE\.md /);
  // Asked from another checkout, the list is of the one that holds the change, and names it.
  const main = await bound(t);
  const there = await guard(main, "architecture-review", "unrelated.txt", dir);
  assert.ok(there.out.includes(`1 of 4 rule document(s)`) && there.out.includes(`read them, then, in ${dir}: `), there.out);
  // Another stage says nothing.
  assert.ok(!(await guard(dir, "implement")).out.includes("rule document"));
});

test("a review acknowledgement of an unchanged document outlives one at another stage", async (t) => {
  const dir = await bound(t);
  await acked(dir, "review", `${RULES},${TESTS_DOC}`);
  assert.equal(await acked(dir, "verify", `${RULES},${TESTS_DOC},.ai/knowledge/GLOSSARY.md`), "acknowledged 1 document(s) for T-1 at verify; 2 kept their review acknowledgement\n");
  assert.equal(stageOf(dir, RULES), "review");
  assert.equal(await acked(dir, "", RULES), "acknowledged 0 document(s) for T-1; 1 kept their review acknowledgement\n");
  // A later review stage takes the line, a changed document must be read again, and a revoke takes it out.
  assert.equal(await acked(dir, "architecture-review", RULES), "acknowledged 1 document(s) for T-1 at architecture-review\n");
  assert.equal(stageOf(dir, RULES), "architecture-review");
  writeFile(dir, RULES, "# RULES\nnew\n");
  assert.equal(await acked(dir, "verify", RULES), "acknowledged 1 document(s) for T-1 at verify\n");
  assert.equal(stageOf(dir, RULES), "verify");
  await acked(dir, "", TESTS_DOC, true);
  assert.equal(stageOf(dir, TESTS_DOC), undefined);
});

test("a list that cannot be made is one line on stderr, and the guard's exit code is its own", async (t) => {
  const dir = await broken(t);
  addTest(dir);
  for (const ackFirst of [false, true]) {
    if (ackFirst) await ack(dir, "implement", BOUND.slice(0, 3));
    const r = await guard(dir, "review", "unrelated.txt");
    assert.equal(r.code, ackFirst ? 0 : 1);
    assert.match(r.err, /(^|\n)context guard: the rule documents with no review acknowledgement could not be listed: [^\n]*convention-gone[^\n]*\n$/);
  }
});
