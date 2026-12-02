// `jig knowledge summary`, in-process (tests/knowledge.t.sh: summary_*), and the refusal of what is not ported.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { doc, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const A = ".ai/knowledge/features/thing.md";

test("summary replaces the line, or appends one before the closing fence, and says where", async (t) => {
  const dir = project(t);
  doc(dir, "features/thing.md", { id: "feature-thing", type: "feature", status: "active" });
  const r = await jigKnowledge(dir, ["summary", "feature-thing", "What the thing is for."]);
  assert.equal(r.code, 0);
  assert.equal(r.out, `summary    ${A}\n`);
  assert.equal(read(dir, A), "---\nid: feature-thing\ntype: feature\nstatus: active\nsummary: What the thing is for.\n---\n");
  await jigKnowledge(dir, ["summary", "feature-thing", "Second."]);
  assert.equal(read(dir, A), "---\nid: feature-thing\ntype: feature\nstatus: active\nsummary: Second.\n---\n");
  assert.deepEqual(fs.readdirSync(path.join(dir, ".ai/knowledge/features")), ["thing.md"]);
});

test("summary quotes what YAML would read as anything but the text, and nothing more", async (t) => {
  const dir = project(t);
  doc(dir, "features/thing.md", { id: "feature-thing", type: "feature", status: "active" });
  const cases: [string, string][] = [
    ["Terms: a, b", 'summary: "Terms: a, b"'],
    ["Ends with:", 'summary: "Ends with:"'],
    ["- a dash first", 'summary: "- a dash first"'],
    ["[bracket] first", 'summary: "[bracket] first"'],
    ["trailing space ", 'summary: "trailing space "'],
    ["2026-09-09", "summary: 2026-09-09"],
    ["plain, with a comma", "summary: plain, with a comma"],
  ];
  for (const [text, line] of cases) {
    await jigKnowledge(dir, ["summary", "feature-thing", text]);
    assert.ok(read(dir, A).split("\n").includes(line), `${text} -> ${line}`);
  }
});

test("summary refuses what it cannot write back unchanged", async (t) => {
  const dir = project(t);
  doc(dir, "features/thing.md", { id: "feature-thing", type: "feature", status: "active" });
  const run = (...a: string[]): ReturnType<typeof jigKnowledge> => jigKnowledge(dir, ["summary", ...a]);
  assert.equal((await run("feature-thing", "")).err, "jig: error: knowledge summary: text may not be empty\n");
  assert.equal((await run("feature-thing", "a # b")).err, "jig: error: knowledge summary: text may not contain '#'\n");
  assert.equal((await run("feature-thing")).err, "jig: error: usage: jig knowledge summary <id> <text>\n");
  assert.equal((await run("feature-thing", "a", "b")).err, "jig: error: knowledge summary: unknown argument: b\n");
  const quote = await run("feature-thing", 'say "x"');
  assert.equal(quote.code, 1);
  assert.equal(quote.err, "jig: error: frontmatter: summary may not contain '#' or '\"': say \"x\"\njig: error: knowledge summary: could not write: feature-thing\n");
  write(dir, ".ai/knowledge/features/list.md", "---\nid: feature-list\ntype: feature\nstatus: active\nsummary: [a]\n---\n");
  const list = await run("feature-list", "x");
  assert.equal(list.err, "jig: error: frontmatter: summary holds a list; use fm_list_set\njig: error: knowledge summary: could not write: feature-list\n");
  assert.equal(read(dir, A).includes("summary"), false);
});

test("summary: an unknown id is refused, and an id ending in -<want> is suggested", async (t) => {
  const dir = project(t);
  doc(dir, "features/thing.md", { id: "feature-thing", type: "feature", status: "active" });
  doc(dir, "conventions/thing.md", { id: "convention-thing", type: "convention", status: "active" });
  const near = await jigKnowledge(dir, ["summary", "thing", "x"]);
  assert.equal(near.code, 1);
  assert.equal(near.err, "jig: error: knowledge: no document with id: thing (ids carry their type; did you mean: convention-thing, feature-thing?)\n");
  assert.equal((await jigKnowledge(dir, ["summary", "feature-nope", "x"])).err, "jig: error: knowledge: no document with id: feature-nope\n");
});

test("a decision in Jig's own tree asks agent.git first, read has no text form, an unknown subcommand gets the usage", async (t) => {
  const dir = project(t);
  const none = "agent.git is none in this clone, so Jig commits nothing; set it with `jig config set --local agent.git commit` (or higher), or make the change in an agent session";
  assert.equal((await jigKnowledge(dir, ["decide", "--accept", "x"])).err, `jig: error: knowledge decide: ${none}\n`);
  assert.equal((await jigKnowledge(dir, ["accept", "x", "--revision", "3"])).err, `jig: error: knowledge accept: ${none}\n`);
  assert.equal((await jigKnowledge(dir, ["decide", "x"])).err, "jig: error: knowledge decide: unexpected argument: x (name each id with --accept, --reject or --reviewed)\n");
  assert.equal((await jigKnowledge(dir, ["read", "x"])).err, "jig: error: usage: jig knowledge read <id> --json\n");
  const u = await jigKnowledge(dir, ["frobnicate"]);
  assert.equal(u.code, 1);
  assert.match(u.err, /^jig: error: usage: jig knowledge check \[--quiet\]\n {7}jig knowledge new /);
  assert.equal((await jigKnowledge(dir, [])).code, 1);
});
