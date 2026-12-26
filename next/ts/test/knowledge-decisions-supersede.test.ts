// `jig knowledge supersede`, in-process: what it writes to the two documents, and every refusal that leaves both as they
// were. Moved from v0.51.2 tests/knowledge.t.sh (task bash-tests-to-ts-4): test_supersede_*.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { lines, readOnlyDirs } from "./fixture-helpers.ts";
import { edit } from "./knowledge-decisions-helpers.ts";
import { doc, jigKnowledge, project, read } from "./knowledge-helpers.ts";
import { ok } from "./task-helpers.ts";

const OLD = ".ai/knowledge/features/old.md";
const NEW = ".ai/knowledge/features/new.md";

const FEATURE = { type: "feature", status: "active", domains: ["core"], summary: "S." };

/** `ks_pair`: an active pair of features, feature-old and feature-new. */
function pair(t: { after(fn: () => void): void }): string {
  const dir = project(t);
  doc(dir, "features/old.md", { id: "feature-old", ...FEATURE });
  doc(dir, "features/new.md", { id: "feature-new", ...FEATURE });
  return dir;
}

test("supersede on a pair of adrs marks the old one, names it on the new one, and leaves the check clean", async (t) => {
  const dir = project(t);
  const adr = { type: "adr", status: "accepted", date: "2026-11-27", domains: ["core"], summary: "S." };
  doc(dir, "adr/20261127-old.md", { id: "adr-20261127-old", ...adr });
  doc(dir, "adr/20261127-new.md", { id: "adr-20261127-new", ...adr });
  const [oldId, newId] = ["adr-20261127-old", "adr-20261127-new"];
  const oldf = ".ai/knowledge/adr/20261127-old.md";
  const newf = ".ai/knowledge/adr/20261127-new.md";
  const r = await jigKnowledge(dir, ["supersede", oldId, "--by", newId]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, `superseded ${oldf}  by ${newId}\nsupersedes ${newf}  ${oldId}\n`);
  assert.match(read(dir, oldf), /status: superseded/);
  assert.match(read(dir, newf), new RegExp(`supersedes: ${oldId}`));
  const check = await jigKnowledge(dir, ["check"]);
  assert.equal(check.code, 0);
  assert.match(check.out, /0 failures/);
});

test("supersede refuses a self reference, an unknown id on either side and a draft, and writes nothing", async (t) => {
  const dir = pair(t);
  doc(dir, "features/draft.md", { id: "feature-draft", ...FEATURE, status: "proposed" });
  doc(dir, "adr/x.md", { id: "adr-x", type: "adr", status: "accepted" });
  assert.equal(
    (await jigKnowledge(dir, ["supersede", "feature-old", "--by", "adr-x"])).err,
    "jig: error: knowledge supersede: feature-old is type feature but adr-x is type adr; a document is replaced by one of its own type\n",
  );
  const same = await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-old"]);
  assert.equal(same.code, 1);
  assert.equal(same.err, "jig: error: knowledge supersede: a document cannot supersede itself: feature-old\n");
  const nope = "jig: error: knowledge: no document with id: feature-nope\n";
  assert.equal((await jigKnowledge(dir, ["supersede", "feature-nope", "--by", "feature-new"])).err, nope);
  assert.equal((await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-nope"])).err, nope);
  const oldDraft = await jigKnowledge(dir, ["supersede", "feature-draft", "--by", "feature-new"]);
  assert.equal(oldDraft.code, 1);
  assert.equal(oldDraft.err, "jig: error: knowledge supersede: feature-draft is proposed; only an active or accepted document is superseded\n");
  const newDraft = await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-draft"]);
  assert.equal(newDraft.code, 1);
  assert.equal(
    newDraft.err,
    "jig: error: knowledge supersede: feature-draft is proposed; the replacing document must be active or accepted (accept it first)\n",
  );
  assert.match(read(dir, OLD), /status: active/);
  assert.doesNotMatch(read(dir, NEW), /supersedes:/);
  assert.doesNotMatch(read(dir, ".ai/knowledge/features/draft.md"), /supersedes:/);
});

test("supersede refuses an old document already superseded and a new one that already replaces another", async (t) => {
  const dir = pair(t);
  doc(dir, "features/third.md", { id: "feature-third", ...FEATURE });
  await ok(dir, ["knowledge", "supersede", "feature-old", "--by", "feature-new"]);
  const again = await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-third"]);
  assert.equal(again.code, 1);
  assert.equal(again.err, "jig: error: knowledge supersede: feature-old is already superseded\n");
  assert.doesNotMatch(read(dir, ".ai/knowledge/features/third.md"), /supersedes:/);
  const two = await jigKnowledge(dir, ["supersede", "feature-third", "--by", "feature-new"]);
  assert.equal(two.code, 1);
  assert.equal(two.err, "jig: error: knowledge supersede: feature-new already supersedes feature-old; one document replaces one\n");
  assert.match(read(dir, ".ai/knowledge/features/third.md"), /status: active/);
});

test("supersede refuses a cycle: the old document already names the new one as replaced", async (t) => {
  const dir = pair(t);
  edit(dir, OLD, /^status:.*$/m, "$&\nsupersedes: feature-new");
  const r = await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-new"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: knowledge supersede: feature-old already supersedes feature-new; that would be a cycle\n");
  assert.match(read(dir, OLD), /status: active/);
});

test("supersede rolls back the first write when the second one fails", async (t) => {
  const dir = pair(t);
  // A list-form `supersedes` reads as empty to the precheck, but the writer refuses to write over it: the second write
  // fails after the first has landed.
  edit(dir, NEW, /^status:.*$/m, "$&\nsupersedes:\n  - feature-x");
  const r = await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-new"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /knowledge supersede: could not write: feature-new\n$/);
  assert.match(read(dir, OLD), /status: active/);
});

test("supersede whose first write is refused leaves both documents", readOnlyDirs, async (t) => {
  const dir = pair(t);
  const features = path.join(dir, ".ai/knowledge/features");
  fs.chmodSync(features, 0o555);
  let r;
  try {
    r = await jigKnowledge(dir, ["supersede", "feature-old", "--by", "feature-new"]);
  } finally {
    fs.chmodSync(features, 0o755);
  }
  assert.equal(r.code, 1);
  assert.match(r.err, /knowledge supersede: could not write: feature-old\n$/);
  assert.match(read(dir, OLD), /status: active/);
  assert.doesNotMatch(read(dir, NEW), /supersedes:/);
});

test("supersede: the usage and every bad argument, with the documents untouched", async (t) => {
  const dir = pair(t);
  const usage = "jig: error: usage: jig knowledge supersede <old-id> --by <new-id>\n";
  const err = async (...a: string[]): Promise<string> => {
    const r = await jigKnowledge(dir, ["supersede", ...a]);
    assert.equal(r.code, 1);
    return r.err;
  };
  assert.equal(await err(), usage);
  assert.equal(await err("feature-old"), usage);
  assert.equal(await err("feature-old", "--by"), "jig: error: knowledge supersede: --by requires an id\n");
  assert.equal(await err("feature-old", "--by", "feature-new", "extra"), "jig: error: knowledge supersede: unknown argument: extra\n");
  assert.equal(await err("feature-old", "--by", "feature-new", "--bogus"), "jig: error: knowledge supersede: unknown argument: --bogus\n");
  assert.match(read(dir, OLD), /status: active/);
  assert.deepEqual(lines((await jigKnowledge(dir, ["check", "--quiet"])).out), []);
});
