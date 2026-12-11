// `jig knowledge accept` and `jig knowledge reject` on documents that are not stubs, in-process: the status each writes,
// several ids in one call, and every refusal, none of which writes anything. Moved from v0.51.2 tests/knowledge.t.sh (task
// bash-tests-to-ts-4): test_accept_* and test_reject_*.

import assert from "node:assert/strict";
import { test } from "node:test";
import { doc, jigKnowledge, project, read } from "./knowledge-helpers.ts";

const F = ".ai/knowledge/features";
const BASE = { type: "feature", domains: ["core"], summary: "S." };

function feature(dir: string, name: string, status: string): void {
  doc(dir, `features/${name}.md`, { id: `feature-${name}`, ...BASE, status });
}

test("accept writes active to a feature and accepted to an adr, takes several ids, counts a repeated one once", async (t) => {
  const dir = project(t);
  feature(dir, "smoke", "proposed");
  doc(dir, "adr/20261127-my-decision.md", { id: "adr-20261127-my-decision", type: "adr", status: "proposed", date: "2026-11-27", domains: ["core"] });
  feature(dir, "one", "proposed");
  feature(dir, "two", "proposed");
  feature(dir, "x", "proposed");
  const single = await jigKnowledge(dir, ["accept", "feature-smoke"]);
  assert.equal(single.code, 0, single.err);
  assert.equal(single.out, `accepted   ${F}/smoke.md  (status: active)\nknowledge accept: 1 accepted\n`);
  assert.match(read(dir, `${F}/smoke.md`), /^status: active$/m);
  const adr = await jigKnowledge(dir, ["accept", "adr-20261127-my-decision"]);
  assert.equal(adr.out, "accepted   .ai/knowledge/adr/20261127-my-decision.md  (status: accepted)\nknowledge accept: 1 accepted\n");
  assert.match(read(dir, ".ai/knowledge/adr/20261127-my-decision.md"), /^status: accepted$/m);
  const many = await jigKnowledge(dir, ["accept", "feature-one", "feature-two"]);
  assert.equal(many.code, 0);
  assert.equal(many.out, `accepted   ${F}/one.md  (status: active)\naccepted   ${F}/two.md  (status: active)\nknowledge accept: 2 accepted\n`);
  const twice = await jigKnowledge(dir, ["accept", "feature-x", "feature-x"]);
  assert.equal(twice.code, 0);
  assert.equal(twice.out, `accepted   ${F}/x.md  (status: active)\nknowledge accept: 1 accepted\n`);
  assert.match(read(dir, `${F}/x.md`), /^status: active$/m);
});

test("accept refuses what is not proposed, an unknown id and a missing id", async (t) => {
  const dir = project(t);
  feature(dir, "smoke", "proposed");
  feature(dir, "old", "superseded");
  doc(dir, "features/nostat.md", { id: "feature-nostat", type: "feature", domains: ["core"] });
  const err = async (...ids: string[]): Promise<string> => {
    const r = await jigKnowledge(dir, ["accept", ...ids]);
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    return r.err;
  };
  assert.equal((await jigKnowledge(dir, ["accept", "feature-smoke"])).code, 0);
  assert.equal(await err("feature-smoke"), "jig: error: knowledge: not a proposed document: feature-smoke (status: active)\n");
  assert.equal(await err("feature-old"), "jig: error: knowledge: not a proposed document: feature-old (status: superseded)\n");
  assert.equal(await err("feature-nostat"), "jig: error: knowledge: not a proposed document: feature-nostat (status: none)\n");
  assert.equal(await err("no-such-id"), "jig: error: knowledge: no document with id: no-such-id\n");
  assert.equal(await err(), "jig: error: usage: jig knowledge accept <id>...\n");
});

test("accept of several ids changes nothing when one is unknown or not proposed", async (t) => {
  const dir = project(t);
  feature(dir, "one", "proposed");
  feature(dir, "two", "proposed");
  feature(dir, "three", "active");
  const unknown = await jigKnowledge(dir, ["accept", "feature-one", "feature-two", "no-such-id"]);
  assert.equal(unknown.code, 1);
  assert.equal(unknown.err, "jig: error: knowledge: no document with id: no-such-id\n");
  const notProposed = await jigKnowledge(dir, ["accept", "feature-one", "feature-three"]);
  assert.equal(notProposed.code, 1);
  assert.equal(notProposed.err, "jig: error: knowledge: not a proposed document: feature-three (status: active)\n");
  assert.match(read(dir, `${F}/one.md`), /^status: proposed$/m);
  assert.match(read(dir, `${F}/two.md`), /^status: proposed$/m);
});

test("reject writes rejected and keeps the file, takes several ids, counts a repeated one once", async (t) => {
  const dir = project(t);
  feature(dir, "smoke", "proposed");
  feature(dir, "one", "proposed");
  feature(dir, "two", "proposed");
  feature(dir, "x", "proposed");
  const single = await jigKnowledge(dir, ["reject", "feature-smoke"]);
  assert.equal(single.code, 0, single.err);
  assert.equal(single.out, `rejected   ${F}/smoke.md  (status: rejected)\nknowledge reject: 1 rejected\n`);
  assert.match(read(dir, `${F}/smoke.md`), /^status: rejected$/m);
  const many = await jigKnowledge(dir, ["reject", "feature-one", "feature-two"]);
  assert.equal(many.out, `rejected   ${F}/one.md  (status: rejected)\nrejected   ${F}/two.md  (status: rejected)\nknowledge reject: 2 rejected\n`);
  const twice = await jigKnowledge(dir, ["reject", "feature-x", "feature-x"]);
  assert.equal(twice.out, `rejected   ${F}/x.md  (status: rejected)\nknowledge reject: 1 rejected\n`);
  assert.match(read(dir, `${F}/x.md`), /^status: rejected$/m);
});

test("reject refuses an active document, an accepted adr, an unknown id and a missing id", async (t) => {
  const dir = project(t);
  feature(dir, "smoke", "active");
  doc(dir, "adr/20261127-my-decision.md", { id: "adr-20261127-my-decision", type: "adr", status: "accepted", date: "2026-11-27", domains: ["core"] });
  const err = async (...ids: string[]): Promise<string> => {
    const r = await jigKnowledge(dir, ["reject", ...ids]);
    assert.equal(r.code, 1);
    return r.err;
  };
  assert.equal(await err("feature-smoke"), "jig: error: knowledge: not a proposed document: feature-smoke (status: active)\n");
  assert.equal(await err("adr-20261127-my-decision"), "jig: error: knowledge: not a proposed document: adr-20261127-my-decision (status: accepted)\n");
  assert.equal(await err("no-such-id"), "jig: error: knowledge: no document with id: no-such-id\n");
  assert.equal(await err(), "jig: error: usage: jig knowledge reject <id>...\n");
  assert.match(read(dir, `${F}/smoke.md`), /^status: active$/m);
});

test("reject of several ids changes nothing when one is unknown or not proposed", async (t) => {
  const dir = project(t);
  feature(dir, "one", "proposed");
  feature(dir, "two", "active");
  const unknown = await jigKnowledge(dir, ["reject", "feature-one", "no-such-id"]);
  assert.equal(unknown.code, 1);
  assert.equal(unknown.err, "jig: error: knowledge: no document with id: no-such-id\n");
  const notProposed = await jigKnowledge(dir, ["reject", "feature-one", "feature-two"]);
  assert.equal(notProposed.code, 1);
  assert.equal(notProposed.err, "jig: error: knowledge: not a proposed document: feature-two (status: active)\n");
  assert.match(read(dir, `${F}/one.md`), /^status: proposed$/m);
});
