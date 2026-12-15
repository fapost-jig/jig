// `jig knowledge proposed --json` and `jig knowledge sources --json`, in-process (moved from v0.51.2 tests/knowledge.t.sh,
// task bash-tests-to-ts-4: test_proposed_json_*, test_knowledge_json_in_a_repository_without_jig_*, test_sources_json_*,
// the lists of schemas/json.md). The data of an answer is compared as the text it is, key order included.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { assertOneJsonLine, envelopeData, envelopeRevision, errorCode, track } from "./fixture-helpers.ts";
import { cleanEnv, proc, tmpDir } from "./helpers.ts";
import { jigKnowledge, project, read, write } from "./knowledge-helpers.ts";
import { ok } from "./task-helpers.ts";

/** A stub's source: line replaced by raw bytes (the one thing a person can plant by hand). */
function plant(dir: string, rel: string, from: Buffer, to: Buffer): void {
  const file = path.join(dir, rel);
  const bytes = fs.readFileSync(file);
  const at = bytes.indexOf(from);
  assert.ok(at >= 0, `${rel}: no ${from}`);
  fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, at), to, bytes.subarray(at + from.length)]));
}

test("proposed --json is an empty list when nothing waits", async (t) => {
  const dir = project(t);
  const r = await jigKnowledge(dir, ["proposed", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(envelopeData(r.out), '"data":{"proposals":[],"waiting":null}');
  assert.equal(r.err, "");
  assertOneJsonLine(r.out);
});

test("proposed --json lists each proposal with its facts, and what the text form lists", async (t) => {
  const dir = project(t);
  await ok(dir, ["knowledge", "new", "feature", "alpha", "--proposed", "--domains", "a,b", "--paths", "src/**"]);
  await ok(dir, ["knowledge", "summary", "feature-alpha", "Says: alpha, with a colon"]);
  track(dir, "docs/x.md", "line one");
  await ok(dir, ["knowledge", "new", "convention", "stub", "--source", "docs/x.md", "--proposed", "--domains", "a"]);
  // Not waiting: neither listed.
  await ok(dir, ["knowledge", "new", "feature", "beta", "--domains", "a"]);
  const r = await jigKnowledge(dir, ["proposed", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    envelopeData(r.out),
    '"data":{"proposals":[{"id":"feature-alpha","type":"feature","domains":["a","b"],"path":".ai/knowledge/features/alpha.md","paths":["src/**"],"summary":"Says: alpha, with a colon","source":null,"waiting":null,"decidable":false,"reason":"not-on-base","lossy":false},' +
      '{"id":"convention-stub","type":"convention","domains":["a"],"path":".ai/knowledge/sources/stub.md","paths":[],"summary":null,"source":"docs/x.md","waiting":null,"decidable":false,"reason":"not-on-base","lossy":false}],"waiting":null}',
  );
  assertOneJsonLine(r.out);
  assert.match(envelopeRevision(r.out), /^[0-9]+$/);
  // The text form lists the same two.
  const text = await ok(dir, ["knowledge", "proposed"]);
  assert.ok(text.includes("knowledge proposed: 2 proposed"), text);
  assert.ok(text.includes("proposed:  feature-alpha") && text.includes("proposed:  convention-stub"), text);
});

test("proposed --json refuses an argument with its usage", async (t) => {
  const dir = project(t);
  const r = await jigKnowledge(dir, ["proposed", "bogus", "--json"]);
  assert.equal(r.code, 1);
  assert.equal(errorCode(r.out), "usage");
  assert.ok(r.err.includes("usage: jig knowledge proposed [--json]"), r.err);
});

test("proposed --json and sources --json in a repository without Jig answer not-initialised", async (t) => {
  const dir = tmpDir(t);
  const r = proc("git", ["init", "-q", "-b", "main", "."], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  assert.equal(r.code, 0, r.stderr);
  for (const sub of ["proposed", "sources"]) {
    const a = await jigKnowledge(dir, [sub, "--json"]);
    assert.equal(a.code, 1, sub);
    assert.equal(errorCode(a.out), "not-initialised", sub);
  }
});

test("proposed --json keeps hostile text valid: control bytes and bytes that are not UTF-8 in a summary", async (t) => {
  const dir = project(t);
  await ok(dir, ["knowledge", "new", "feature", "alpha", "--proposed", "--domains", "a"]);
  const file = ".ai/knowledge/features/alpha.md";
  fs.writeFileSync(
    path.join(dir, file),
    Buffer.concat([
      Buffer.from("---\nid: feature-alpha\ntype: feature\nstatus: proposed\nsummary: \"q"),
      Buffer.from([0x01]),
      Buffer.from("z "),
      Buffer.from([0xff]),
      Buffer.from(" "),
      Buffer.from([0xc3]),
      Buffer.from('"\n---\n'),
    ]),
  );
  const r = await jigKnowledge(dir, ["proposed", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes('"id":"feature-alpha"'), r.out);
  const doc = assertOneJsonLine(r.out) as { data: { proposals: { summary: string; lossy: boolean }[] } };
  assert.deepEqual(doc.data.proposals[0], { ...doc.data.proposals[0], summary: "q\u0001z  ", lossy: true });
});

test("proposed --json keeps other letters beside a character of the top plane, and says nothing was lost", async (t) => {
  const dir = project(t);
  await ok(dir, ["knowledge", "new", "feature", "alpha", "--proposed", "--domains", "a"]);
  await ok(dir, ["knowledge", "new", "feature", "beta", "--proposed", "--domains", "a"]);
  for (const [name, summary] of [
    ["alpha", "top \u{10FFFD} plane"],
    ["beta", "Привет"],
  ] as const) {
    const rel = `.ai/knowledge/features/${name}.md`;
    write(dir, rel, read(dir, rel).replace(/^summary:.*\n/m, "").replace(/^status: proposed\n/m, `status: proposed\nsummary: "${summary}"\n`));
  }
  const r = await jigKnowledge(dir, ["proposed", "--json"]);
  assert.equal(r.code, 0, r.err);
  assertOneJsonLine(r.out);
  assert.ok(r.out.includes('"summary":"top \u{10FFFD} plane"'), r.out);
  assert.ok(r.out.includes('"summary":"Привет"'), r.out);
  assert.ok(!r.out.includes('"lossy":true'), r.out);
});

test("sources --json reports every state and the counts, and the text form counts the same", async (t) => {
  const dir = project(t);
  const names = ["ok", "changed", "unrecorded", "gone", "waiting"];
  for (const s of names) {
    track(dir, `docs/${s}.md`, { ok: "fine", changed: "before", unrecorded: "whatever", gone: "soon gone", waiting: "not yet" }[s] as string);
    await ok(dir, ["knowledge", "new", "convention", s, "--source", `docs/${s}.md`, "--proposed", "--domains", "a"]);
  }
  for (const s of ["ok", "changed", "unrecorded", "gone"]) await ok(dir, ["knowledge", "accept", `convention-${s}`]);
  fs.appendFileSync(path.join(dir, "docs/changed.md"), "after\n");
  const unrec = ".ai/knowledge/sources/unrecorded.md";
  write(dir, unrec, read(dir, unrec).replace(/^source_hash:.*\n/m, ""));
  fs.rmSync(path.join(dir, "docs/gone.md"));
  const r = await jigKnowledge(dir, ["sources", "--json"]);
  assert.equal(r.code, 0, r.err);
  const row = (id: string, state: string, status: string, bytes: string): string =>
    `{"id":"convention-${id}","state":"${state}","status":"${status}","path":".ai/knowledge/sources/${id}.md","source":"docs/${id}.md","bytes":${bytes},"waiting":null,"decidable":false,"reason":"not-on-base","lossy":false}`;
  assert.equal(
    envelopeData(r.out),
    `"data":{"sources":[${[row("changed", "changed", "active", "13"), row("gone", "missing", "active", "null"), row("ok", "ok", "active", "5"), row("unrecorded", "unrecorded", "active", "9"), row("waiting", "proposed", "proposed", "8")].join(",")}],` +
      '"counts":{"linked":5,"changed":1,"unrecorded":1,"missing":1,"landed":0},"waiting":null}',
  );
  assertOneJsonLine(r.out);
  const text = await ok(dir, ["knowledge", "sources"]);
  assert.ok(text.includes("knowledge sources: 5 linked, 1 changed, 1 unrecorded, 1 missing"), text);
});

test("sources --json is empty without stubs, and refuses bad arguments with its usage", async (t) => {
  const dir = project(t);
  const r = await jigKnowledge(dir, ["sources", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(envelopeData(r.out), '"data":{"sources":[],"counts":{"linked":0,"changed":0,"unrecorded":0,"missing":0,"landed":0},"waiting":null}');
  for (const args of [["--diff"], ["bogus"], ["--diff", "a", "b"]]) {
    const bad = await jigKnowledge(dir, ["sources", ...args, "--json"]);
    assert.equal(bad.code, 1, args.join(" "));
    assert.equal(errorCode(bad.out), "usage", args.join(" "));
  }
});

test("a source path that is not UTF-8 reads without the byte in sources --json and proposed --json, and only that record says so", async (t) => {
  const dir = project(t);
  track(dir, "docs/x.md", "line one");
  track(dir, "docs/w.md", "another file");
  track(dir, "docs/y.md", "line one");
  await ok(dir, ["knowledge", "new", "convention", "stub", "--source", "docs/x.md", "--proposed", "--domains", "a"]);
  await ok(dir, ["knowledge", "new", "convention", "clean", "--source", "docs/y.md", "--proposed", "--domains", "a"]);
  plant(dir, ".ai/knowledge/sources/stub.md", Buffer.from("source: docs/x.md"), Buffer.concat([Buffer.from("source: docs/w"), Buffer.from([0xff]), Buffer.from(".md")]));
  const sources = await jigKnowledge(dir, ["sources", "--json"]);
  assert.equal(sources.code, 0, sources.err);
  assertOneJsonLine(sources.out);
  assert.ok(sources.out.includes('"linked":2,'), sources.out);
  assert.ok(
    sources.out.includes('"id":"convention-stub","state":"proposed","status":"proposed","path":".ai/knowledge/sources/stub.md","source":"docs/w.md",'),
    sources.out,
  );
  assert.ok(
    sources.out.includes('"source":"docs/y.md","bytes":9,"waiting":null,"decidable":false,"reason":"not-on-base","lossy":false},{"id":"convention-stub",'),
    sources.out,
  );
  assert.ok(sources.out.includes('"source":"docs/w.md","bytes":null,"waiting":null,"decidable":false,"reason":"not-on-base","lossy":true}],'), sources.out);

  const proposed = await jigKnowledge(dir, ["proposed", "--json"]);
  assert.equal(proposed.code, 0, proposed.err);
  assertOneJsonLine(proposed.out);
  assert.ok(proposed.out.includes('"source":"docs/w.md","waiting":null,"decidable":false,"reason":"not-on-base","lossy":true}'), proposed.out);
  assert.ok(proposed.out.includes('"source":"docs/y.md","waiting":null,"decidable":false,"reason":"not-on-base","lossy":false}'), proposed.out);

  const diff = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
  assert.equal(diff.code, 0, diff.err);
  assertOneJsonLine(diff.out);
  assert.equal(envelopeData(diff.out), '"data":{"id":"convention-stub","source":"docs/w.md","state":"proposed","approved_hash":null,"diff":null,"lossy":true}');
});
