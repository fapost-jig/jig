// The life of a linked-source stub after `new --source`, in-process (ADR-0036 as amended by linked-sources-reach-agents):
// `accept` records the source's hash and refuses a whole batch whose stub cannot be accepted, `reject`, `reviewed` rewrites
// the hash, `sources` and `sources --diff` say where each source stands, `stale` counts the changed ones, and the status
// page is redrawn with the new counts. Moved from v0.51.2 tests/knowledge.t.sh (task bash-tests-to-ts-4): the accept, reject,
// reviewed, sources, sources --diff and stale tests that name a stub.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { track, windowsLinkCheck } from "./fixture-helpers.ts";
import { hashOf } from "./knowledge-decisions-helpers.ts";
import { commitAll, doc, gitIn, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";
import { bundledCheckout } from "./status-head-helpers.ts";
import { jig } from "./task-helpers.ts";

const STUBS = ".ai/knowledge/sources";

/** A stub file written as `new --source` and `accept` leave it, without running them; `hash` is the recorded `source_hash`. */
function stubFile(dir: string, slug: string, status: string, hash?: string, link = `docs/${slug}.md`): void {
  const recorded = hash === undefined ? "" : `source_hash: ${hash}\n`;
  write(
    dir,
    `${STUBS}/${slug}.md`,
    `---\nid: convention-${slug}\ntype: convention\nstatus: ${status}\ndomains:\n  - a\npaths: []\nsource: ${link}\n${recorded}---\n# T\n\nLinked source: [${link}](../../../${link}).\n`,
  );
}

/** `docs/<slug>.md` tracked with `content`, and a stub of it: proposed, or accepted at that text. */
function stub(dir: string, slug: string, accepted: boolean, content = "line one"): void {
  track(dir, `docs/${slug}.md`, content);
  stubFile(dir, slug, accepted ? "active" : "proposed", accepted ? hashOf(dir, `docs/${slug}.md`) : undefined);
}

test("accept of a batch with a stub records the source's blob hash and makes both documents active", async (t) => {
  const dir = project(t);
  stub(dir, "x", false);
  doc(dir, "features/normal.md", { id: "feature-normal", type: "feature", status: "proposed", domains: ["a"] });
  const r = await jigKnowledge(dir, ["accept", "convention-x", "feature-normal"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`accepted   ${STUBS}/x.md  (status: active)\n`));
  assert.ok(r.out.includes("accepted   .ai/knowledge/features/normal.md  (status: active)\n"));
  const lines = read(dir, `${STUBS}/x.md`).split("\n");
  assert.ok(lines.includes("status: active"));
  assert.ok(lines.includes(`source_hash: ${hashOf(dir, "docs/x.md")}`));
  assert.ok(read(dir, ".ai/knowledge/features/normal.md").split("\n").includes("status: active"));
});

test("accept refuses the whole batch when a stub's source is missing, untracked or in another case, and writes nothing", async (t) => {
  const dir = project(t);
  track(dir, "Mixed/a.md");
  stub(dir, "gone", false);
  stub(dir, "untracked", false);
  stubFile(dir, "casey", "proposed", undefined, "Mixed/a.md");
  doc(dir, "features/normal.md", { id: "feature-normal", type: "feature", status: "proposed", domains: ["a"] });
  gitIn(dir, ["rm", "-q", "docs/gone.md"]);
  gitIn(dir, ["commit", "-q", "-m", "remove source"]);
  gitIn(dir, ["rm", "-q", "--cached", "docs/untracked.md"]);
  // The link now names the path in another case, which git does not track.
  stubFile(dir, "casey", "proposed", undefined, "mixed/a.md");
  const refuse = (id: string, src: string): string =>
    `jig: error: knowledge accept: ${id} links ${src}, which is missing, invalid or not tracked by git with this exact case; fix the link or reject it\n`;
  for (const [id, src] of [["convention-gone", "docs/gone.md"], ["convention-untracked", "docs/untracked.md"], ["convention-casey", "mixed/a.md"]] as const) {
    const r = await jigKnowledge(dir, ["accept", id, "feature-normal"]);
    assert.equal(r.code, 1, id);
    assert.equal(r.err, refuse(id, src));
    assert.match(read(dir, `${STUBS}/${id.slice("convention-".length)}.md`), /^status: proposed$/m);
    assert.match(read(dir, ".ai/knowledge/features/normal.md"), /^status: proposed$/m);
  }
});

test("check fails a stub whose source was renamed, and one whose source left the index", windowsLinkCheck, async (t) => {
  const dir = project(t);
  stub(dir, "moved", false);
  stub(dir, "x", false);
  gitIn(dir, ["mv", "docs/moved.md", "docs/renamed.md"]);
  gitIn(dir, ["commit", "-q", "-m", "rename"]);
  gitIn(dir, ["rm", "-q", "--cached", "docs/x.md"]);
  const r = await jigKnowledge(dir, ["check", "--quiet"]);
  assert.equal(r.code, 1);
  const why = "source is missing, a symlink, or not tracked by git with this exact case";
  // The renamed file is gone from the work tree too, so its link in the body is broken as well.
  assert.equal(
    r.out,
    `FAIL ${STUBS}/moved.md: ${why}: docs/moved.md\nFAIL ${STUBS}/moved.md: broken link: ../../../docs/moved.md\nFAIL ${STUBS}/x.md: ${why}: docs/x.md\n`,
  );
});

test("reject works on a stub", async (t) => {
  const dir = project(t);
  stub(dir, "stub", false);
  const r = await jigKnowledge(dir, ["reject", "convention-stub"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`rejected   ${STUBS}/stub.md  (status: rejected)\n`));
  assert.match(read(dir, `${STUBS}/stub.md`), /^status: rejected$/m);
});

test("reviewed rewrites a stub's source_hash to the source as it is now, and stamps the date", async (t) => {
  const dir = project(t);
  stub(dir, "stub", true);
  const approved = hashOf(dir, "docs/stub.md");
  fs.appendFileSync(path.join(dir, "docs/stub.md"), "line two\n");
  const r = await jigKnowledge(dir, ["reviewed", "convention-stub", "--date", "2026-01-01"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(`reviewed   ${STUBS}/stub.md  2026-01-01\n`));
  const now = hashOf(dir, "docs/stub.md");
  assert.notEqual(now, approved);
  const lines = read(dir, `${STUBS}/stub.md`).split("\n");
  assert.ok(lines.includes(`source_hash: ${now}`));
  assert.ok(!lines.includes(`source_hash: ${approved}`));
  assert.ok(lines.includes("reviewed_at: 2026-01-01"));
});

test("reviewed refuses a stub whose source is gone", async (t) => {
  const dir = project(t);
  stub(dir, "x", true);
  fs.rmSync(path.join(dir, "docs/x.md"));
  const r = await jigKnowledge(dir, ["reviewed", "convention-x"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: knowledge reviewed: convention-x links docs/x.md, which is missing; fix the link or reject it\n");
});

test("accept and reviewed redraw the status page with the new counts", async (t) => {
  const dir = project(t);
  const init = await jig(dir, ["init", "--from", bundledCheckout(), "--unreleased"]);
  assert.equal(init.code, 0, init.err);
  commitAll(dir, "init");
  const page = (): string => read(dir, ".ai/runtime/status.html");
  const k = (args: string[]): Promise<{ code: number; err: string }> => jig(dir, ["knowledge", ...args]);
  assert.equal((await k(["new", "feature", "normal", "--proposed", "--domains", "a"])).code, 0);
  assert.equal((await jig(dir, ["status", "--html"])).code, 0);
  assert.ok(page().includes("<dt>Knowledge awaiting decision</dt><dd>1</dd>"));
  assert.equal((await k(["accept", "feature-normal"])).code, 0);
  assert.ok(page().includes("<dt>Knowledge awaiting decision</dt><dd>none</dd>"));
  stub(dir, "stub", true);
  fs.appendFileSync(path.join(dir, "docs/stub.md"), "line two\n");
  assert.equal((await jig(dir, ["status", "--html"])).code, 0);
  assert.ok(page().includes("<dt>Linked sources changed</dt><dd>1</dd>"));
  assert.equal((await k(["reviewed", "convention-stub"])).code, 0);
  assert.ok(page().includes("<dt>Linked sources changed</dt><dd>none</dd>"));
});

describe("sources, sources --diff and stale over stubs in every state", () => {
  let dir = "";
  // Built once: the commands below only read it.
  const cleanups: (() => void)[] = [];
  after(() => cleanups.forEach((fn) => fn()));
  before(() => {
    dir = project({ after: (fn) => void cleanups.push(fn) });
    for (const slug of ["ok", "changed", "unrecorded", "gone", "blob", "proposed"]) write(dir, `docs/${slug}.md`, "line one\n");
    commitAll(dir, "sources");
    for (const slug of ["ok", "changed", "unrecorded", "gone"]) stubFile(dir, slug, "active", hashOf(dir, `docs/${slug}.md`));
    stubFile(dir, "blob", "active", "0000000000000000000000000000000000000000");
    stubFile(dir, "proposed", "proposed");
    // The states: edited after it was approved, no hash recorded, source removed.
    fs.appendFileSync(path.join(dir, "docs/changed.md"), "line two\n");
    stubFile(dir, "unrecorded", "active");
    fs.rmSync(path.join(dir, "docs/gone.md"));
    doc(dir, "features/plain.md", { id: "feature-plain", type: "feature", status: "proposed", domains: ["a"] });
  });

  const size = (slug: string): number => fs.statSync(path.join(dir, `docs/${slug}.md`)).size;

  test("sources: one line per stub with its state and the source's size, a missing source without one, and the counts", async () => {
    const r = await jigKnowledge(dir, ["sources"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(
      r.out,
      [
        `changed     ${STUBS}/blob.md -> docs/blob.md (${size("blob")} bytes)`,
        `changed     ${STUBS}/changed.md -> docs/changed.md (${size("changed")} bytes)`,
        `missing     ${STUBS}/gone.md -> docs/gone.md`,
        `ok          ${STUBS}/ok.md -> docs/ok.md (${size("ok")} bytes)`,
        `proposed    ${STUBS}/proposed.md -> docs/proposed.md (${size("proposed")} bytes)`,
        `unrecorded  ${STUBS}/unrecorded.md -> docs/unrecorded.md (${size("unrecorded")} bytes)`,
        "knowledge sources: 6 linked, 2 changed, 1 unrecorded, 1 missing",
        "",
      ].join("\n"),
    );
    assert.equal((await jigKnowledge(dir, ["sources", "bogus"])).err, "jig: error: usage: jig knowledge sources [--diff <id>]\n");
  });

  test("sources --diff: a unified diff against the approved text, or the sentence that says why there is none", async () => {
    const diff = async (id: string): Promise<{ code: number; out: string; err: string }> => jigKnowledge(dir, ["sources", "--diff", id]);
    const changed = await diff("convention-changed");
    assert.equal(changed.code, 0);
    assert.ok(changed.out.includes("--- docs/changed.md (approved)\n+++ docs/changed.md\n"));
    assert.ok(changed.out.split("\n").includes("+line two"));
    assert.equal((await diff("convention-ok")).out, "knowledge sources: docs/ok.md is unchanged since it was approved\n");
    assert.equal(
      (await diff("convention-unrecorded")).out,
      "knowledge sources: convention-unrecorded has no recorded source_hash; review docs/unrecorded.md whole\n",
    );
    // The recorded hash names a blob git does not have: a stub accepted while its source was uncommitted, whose blob a
    // later `git gc` pruned. Set by hand, since reproducing the sequence depends on gc timing.
    assert.equal(
      (await diff("convention-blob")).out,
      "knowledge sources: no stored text for 0000000000000000000000000000000000000000; review docs/blob.md whole\n",
    );
    const plain = await diff("feature-plain");
    assert.equal(plain.code, 1);
    assert.equal(plain.err, "jig: error: knowledge sources: feature-plain links no source\n");
  });

  test("stale lists the changed and unrecorded sources, counts them, and does not count a missing one", async () => {
    const r = await jigKnowledge(dir, ["stale"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(
      r.out,
      [
        `changed:    ${STUBS}/blob.md  (source docs/blob.md differs from the approved text)`,
        `changed:    ${STUBS}/changed.md  (source docs/changed.md differs from the approved text)`,
        `changed:    ${STUBS}/unrecorded.md  (source docs/unrecorded.md has no approved text recorded)`,
        "knowledge stale: 0 documents with paths, 0 stale, 0 unreviewed, 0 orphaned, 0 planned, 3 changed sources",
        "",
      ].join("\n"),
    );
    assert.equal((await jigKnowledge(dir, ["stale", "--strict"])).code, 1);
  });
});

test("stale --strict does not fail on a source that is missing: knowledge check already says so", async (t) => {
  const dir = project(t);
  stub(dir, "x", true);
  fs.rmSync(path.join(dir, "docs/x.md"));
  const r = await jigKnowledge(dir, ["stale", "--strict"]);
  assert.equal(r.code, 0);
  assert.ok(!r.out.includes("changed:"));
  assert.ok(r.out.includes(", 0 changed sources"));
});

test("sources lists a stub nobody accepted yet as proposed, with its counts", async (t) => {
  const dir = project(t);
  stub(dir, "stub", false);
  const r = await jigKnowledge(dir, ["sources"]);
  assert.equal(r.out, `proposed    ${STUBS}/stub.md -> docs/stub.md (9 bytes)\nknowledge sources: 1 linked, 0 changed, 0 unrecorded, 0 missing\n`);
});
