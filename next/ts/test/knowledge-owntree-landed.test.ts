// A decision origin's base already holds, in-process (moved from v0.51.2 tests/knowledge.t.sh, task bash-tests-to-ts-4: the
// section "landed", test_knowledge_a_proposal_origin_*, _an_approved_stub_*, _a_document_decided_only_here_*, _a_branch_that_proposes_*,
// _the_counts_of_status_*): this checkout is behind, the decision reached origin's base (another clone, a merged pull request)
// and is not here yet, so what waits for it here is not waiting (adr-20261112-refresh-brings-the-clone-up-to-origin).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { kdRepo } from "./knowledge-owntree-helpers.ts";
import type { Kd } from "./knowledge-owntree-helpers.ts";

const ALPHA = ".ai/knowledge/features/alpha.md";
const BETA = ".ai/knowledge/features/beta.md";
const STUB = ".ai/knowledge/sources/stub.md";

const record = (id: string, rel: string, decidable: string): string =>
  `"id":"feature-${id}","type":"feature","domains":[],"path":"${rel}","paths":[],"summary":null,"source":null,"waiting":null,${decidable},"lossy":false}`;
const LANDED = '"decidable":false,"reason":"landed"';
const OPEN = '"decidable":true,"reason":null';

/** `sed -i 's/^<from>$/<to>/' <rel>` in the clone at `dir`. */
function sedStatus(dir: string, rel: string, from: string, to: string): void {
  const file = path.join(dir, rel);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(new RegExp(`^status: ${from}$`, "m"), `status: ${to}`));
}

/** What `other/` does to approve `text` as the source of the stub: the file and the hash of it the stub records. */
function approve(other: string, text: string): void {
  fs.writeFileSync(path.join(other, "docs/x.md"), text);
  const hash = gitHash(other, "docs/x.md");
  const stub = path.join(other, STUB);
  fs.writeFileSync(stub, fs.readFileSync(stub, "utf8").replace(/^source_hash: .*$/m, `source_hash: ${hash}`));
}

/** `git hash-object <rel>`: the blob hash of the file as it is. */
function gitHash(dir: string, rel: string): string {
  const content = fs.readFileSync(path.join(dir, rel));
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

async function proposedJson(kd: Kd): Promise<string> {
  const r = await kd.k("proposed", "--json");
  assert.equal(r.code, 0, r.err);
  return r.out;
}

async function sourcesJson(kd: Kd): Promise<string> {
  const r = await kd.k("sources", "--json");
  assert.equal(r.code, 0, r.err);
  return r.out;
}

test("a proposal origin already accepted is landed, and the others still wait and are decided as before", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  kd.originMoves("accept alpha", (o) => sedStatus(o, ALPHA, "proposed", "active"));
  assert.match(fs.readFileSync(path.join(kd.dir, ALPHA), "utf8"), /^status: proposed$/m);
  const out = await proposedJson(kd);
  assert.ok(out.includes(record("alpha", ALPHA, LANDED)), out);
  assert.ok(out.includes(record("beta", BETA, OPEN)), out);
});

test("a proposal origin rejected is landed", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  kd.originMoves("reject beta", (o) => sedStatus(o, BETA, "proposed", "rejected"));
  assert.ok((await proposedJson(kd)).includes(record("beta", BETA, LANDED)));
});

test("a proposal that origin still holds proposed is not landed", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  kd.originMoves("touch alpha", (o) => fs.appendFileSync(path.join(o, ALPHA), "\nmore\n"));
  const out = await proposedJson(kd);
  assert.ok(!out.includes('"reason":"landed"'), out);
  assert.ok(out.includes(record("alpha", ALPHA, OPEN)), out);
});

test("a document decided only here is not landed", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  // Decided in this checkout (the text form writes the tree), nothing on origin's base yet.
  sedStatus(kd.dir, ALPHA, "proposed", "active");
  assert.equal((await kd.k("accept", "convention-stub2")).code, 0);
  const sources = await sourcesJson(kd);
  assert.ok(!sources.includes('"reason":"landed"'), sources);
  assert.ok(sources.includes('"counts":{"linked":2,"changed":0,"unrecorded":0,"missing":0,"landed":0}'), sources);
  const proposed = await proposedJson(kd);
  assert.ok(!proposed.includes('"reason":"landed"'), proposed);
  assert.ok(!proposed.includes("feature-alpha"), proposed);
});

test("an approved stub whose new source text origin approved is landed, and counted", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  // The source changes here, and the same text is approved on origin's base.
  kd.write("docs/x.md", "second text\n");
  kd.originMoves("approve the new text of x", (o) => approve(o, "second text\n"));
  const out = await sourcesJson(kd);
  assert.ok(
    out.includes('"id":"convention-stub","state":"changed","status":"active","path":".ai/knowledge/sources/stub.md","source":"docs/x.md","bytes":12,"waiting":null,"decidable":false,"reason":"landed","lossy":false}'),
    out,
  );
  assert.ok(out.includes('"counts":{"linked":2,"changed":1,"unrecorded":0,"missing":0,"landed":1}'), out);
});

test("a branch that proposes an approved document again is not landed", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  // origin's base and the fork point both hold alpha accepted; this branch proposes it again.
  sedStatus(kd.dir, ALPHA, "proposed", "active");
  kd.git("add", "-A", ".ai/knowledge");
  kd.git("commit", "-q", "-m", "accept alpha");
  kd.git("push", "-q", "origin", "main");
  kd.git("fetch", "-q", "origin");
  kd.git("checkout", "-q", "-b", "task/again");
  sedStatus(kd.dir, ALPHA, "active", "proposed");
  const out = await proposedJson(kd);
  assert.ok(out.includes('"id":"feature-alpha"'), out);
  assert.ok(!out.includes('"reason":"landed"'), out);
});

test("an approved stub whose text here is not the one origin approved is not landed", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  // Origin's base approved one text; the source here holds another, which nobody decided.
  kd.write("docs/x.md", "local text\n");
  kd.originMoves("approve the new text of x", (o) => approve(o, "second text\n"));
  const out = await sourcesJson(kd);
  assert.ok(!out.includes('"reason":"landed"'), out);
  assert.ok(out.includes('"landed":0}'), out);
});

test("an approved stub whose source changed on origin without approval is not landed", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  // The source changes here and on origin's base, but nobody approved the text there: the stub's recorded hash on the base is the old one.
  kd.write("docs/x.md", "second text\n");
  kd.originMoves("change x, no approval", (o) => fs.writeFileSync(path.join(o, "docs/x.md"), "third text\n"));
  const out = await sourcesJson(kd);
  assert.ok(!out.includes('"reason":"landed"'), out);
  assert.ok(out.includes('"landed":0}'), out);
});

test("an approved stub that origin rejected is landed", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  kd.write("docs/x.md", "second text\n");
  kd.originMoves("reject the stub", (o) => sedStatus(o, STUB, "active", "rejected"));
  const out = await sourcesJson(kd);
  assert.ok(out.includes('"id":"convention-stub","state":"changed","status":"active"'), out);
  assert.ok(out.includes('"decidable":false,"reason":"landed","lossy":false}'), out);
  assert.ok(out.includes('"landed":1}'), out);
});

test("the counts of the status page leave landed documents out", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  const status = async (): Promise<string> => {
    const r = await kd.jig("status");
    assert.equal(r.code, 0, r.err);
    return r.out;
  };
  assert.ok((await status()).includes("proposals: 3 awaiting decision"));
  // alpha is decided on origin's base, and the stub's text approved there.
  kd.write("docs/x.md", "second text\n");
  kd.originMoves("decide", (o) => {
    sedStatus(o, ALPHA, "proposed", "active");
    approve(o, "second text\n");
  });
  const after = await status();
  assert.ok(after.includes("proposals: 2 awaiting decision"), after);
  assert.ok(!after.includes("sources changed:"), after);
});

test("the counts of the status page keep a source changed only here", async (t) => {
  const kd = await kdRepo(t, "commit", "kl");
  kd.write("docs/x.md", "second text\n");
  const r = await kd.jig("status");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("sources changed: 1"), r.out);
});
