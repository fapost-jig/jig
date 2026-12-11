// `jig knowledge sources --diff <id> --json`, in-process (moved from v0.51.2 tests/knowledge.t.sh, task bash-tests-to-ts-4:
// test_sources_diff_json_*): the difference between the approved text of a stub's source and the source now, as one line of
// JSON whatever the diff holds.

import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { assertOneJsonLine, envelopeData, errorCode, suiteCtx } from "./fixture-helpers.ts";
import { gitIn, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const STUB = ".ai/knowledge/sources/stub.md";
const X = "docs/x.md";

describe("sources --diff --json", () => {
  const ctx = suiteCtx();
  let dir = "";
  let stubText = "";

  /** An accepted stub `convention-stub` over docs/x.md ("line one"), restored before each test. */
  function reset(): void {
    write(dir, X, "line one\n");
    write(dir, STUB, stubText);
  }

  /** The answer of `sources --diff convention-stub --json`, which must be a success and one line of valid JSON. */
  async function diff(env: Record<string, string> = {}): Promise<{ out: string; data: { diff: string | null; lossy: boolean } }> {
    const r = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"], "", env);
    assert.equal(r.code, 0, r.err);
    const doc = assertOneJsonLine(r.out) as { data: { diff: string | null; lossy: boolean } };
    return { out: r.out, data: doc.data };
  }

  const append = (bytes: Buffer): void => fs.appendFileSync(path.join(dir, X), bytes);

  before(async () => {
    dir = project(ctx);
    write(dir, X, "line one\n");
    gitIn(dir, ["add", X]);
    gitIn(dir, ["commit", "-q", "-m", "add docs/x.md"]);
    for (const args of [
      ["new", "convention", "stub", "--source", X, "--proposed", "--domains", "a"],
      ["accept", "convention-stub"],
      ["new", "feature", "plain", "--proposed", "--domains", "a"],
    ]) {
      const r = await jigKnowledge(dir, args);
      assert.equal(r.code, 0, r.err);
    }
    stubText = read(dir, STUB);
  });

  test("gives the diff against the approved text", async () => {
    reset();
    append(Buffer.from("line two\n"));
    const r = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
    assert.equal(r.code, 0, r.err);
    const hash = createHash("sha1").update("blob 9\0line one\n").digest("hex");
    assert.equal(
      envelopeData(r.out),
      `"data":{"id":"convention-stub","source":"docs/x.md","state":"changed","approved_hash":"${hash}","diff":"--- docs/x.md (approved)\\n+++ docs/x.md\\n@@ -1 +1,2 @@\\n line one\\n+line two\\n","lossy":false}`,
    );
    assertOneJsonLine(r.out);
  });

  test("has no diff for an unchanged source, an unrecorded hash, or an approved text git lost", async () => {
    reset();
    const same = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
    assert.equal(same.code, 0, same.err);
    assert.ok(same.out.includes('"state":"ok","approved_hash":"'), same.out);
    assert.ok(same.out.includes('"diff":null,"lossy":false}}'), same.out);

    write(dir, STUB, stubText.replace(/^source_hash:.*\n/m, ""));
    const unrecorded = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
    assert.equal(unrecorded.code, 0, unrecorded.err);
    assert.equal(envelopeData(unrecorded.out), '"data":{"id":"convention-stub","source":"docs/x.md","state":"unrecorded","approved_hash":null,"diff":null,"lossy":false}');

    write(dir, STUB, stubText.replace(/^source_hash:.*$/m, "source_hash: 0000000000000000000000000000000000000000"));
    const lost = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
    assert.equal(lost.code, 0, lost.err);
    assert.equal(
      envelopeData(lost.out),
      '"data":{"id":"convention-stub","source":"docs/x.md","state":"changed","approved_hash":"0000000000000000000000000000000000000000","diff":null,"lossy":false}',
    );
  });

  test("answers a missing source as state missing, where the text form still refuses", async () => {
    reset();
    fs.rmSync(path.join(dir, X));
    const r = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(envelopeData(r.out), '"data":{"id":"convention-stub","source":"docs/x.md","state":"missing","approved_hash":null,"diff":null,"lossy":false}');
    const text = await jigKnowledge(dir, ["sources", "--diff", "convention-stub"]);
    assert.equal(text.code, 1);
    assert.equal(text.err, "jig: error: knowledge sources: convention-stub links docs/x.md, which is missing\n");
  });

  test("refuses an unknown id and a document with no source, with code not-found", async () => {
    reset();
    const unknown = await jigKnowledge(dir, ["sources", "--diff", "nope", "--json"]);
    assert.equal(unknown.code, 1);
    assert.equal(errorCode(unknown.out), "not-found");
    assert.ok(unknown.out.includes("knowledge: no document with id: nope"), unknown.out);
    const plain = await jigKnowledge(dir, ["sources", "--diff", "feature-plain", "--json"]);
    assert.equal(plain.code, 1);
    assert.equal(errorCode(plain.out), "not-found");
    assert.ok(plain.out.includes("knowledge sources: feature-plain links no source"), plain.out);
    const text = await jigKnowledge(dir, ["sources", "--diff", "nope"]);
    assert.equal(text.code, 1);
    assert.equal(text.err, "jig: error: knowledge: no document with id: nope\n");
  });

  test("escapes whatever the diff holds: quotes, backslashes, tabs, carriage returns, control bytes, other scripts", async () => {
    reset();
    append(Buffer.from('say "hi" \\ C:\\temp\\new\ttab\r\ncr\u0001ctl\u001besc Привет €\n'));
    const { out, data } = await diff();
    assert.ok(out.includes('+say \\"hi\\" \\\\ C:\\\\temp\\\\new\\ttab'), out);
    assert.ok(out.includes("\\n+cr\\u0001ctl\\u001besc"), out);
    assert.ok(out.includes("\\ttab\\r\\n+cr"), out);
    assert.ok(out.includes("Привет €"), out);
    assert.ok(out.includes('"lossy":false}'), out);
    assert.ok(data.diff?.includes('+say "hi" \\ C:\\temp\\new\ttab'), data.diff ?? "");
    assert.ok(data.diff?.includes("+cr\u0001ctl\u001besc Привет €\n"), data.diff ?? "");
  });

  test("drops the bytes that are not UTF-8 from the diff, says so, and leaves the rest of it, in any locale", async () => {
    reset();
    append(Buffer.from([...Buffer.from("bad "), 0xff, ...Buffer.from(" byte, cut "), 0xc3, 0x0a, ...Buffer.from("П ok "), 0xc3]));
    for (const env of [{} as Record<string, string>, { LC_ALL: "C" }]) {
      const { out, data } = await diff(env);
      assert.ok(out.includes('"lossy":true}'), out);
      assert.ok(out.includes("+bad  byte, cut "), out);
      assert.ok(out.includes("П ok "), out);
      assert.equal(data.lossy, true);
    }
  });

  test("drops a character above the Unicode range, which iconv builds may accept and JSON parsers do not", async () => {
    reset();
    append(Buffer.from([...Buffer.from("beyond "), 0xf4, 0x90, 0x80, 0x80, ...Buffer.from(" and "), 0xf8, 0x88, 0x80, 0x80, 0x80, ...Buffer.from(" end\n")]));
    const { out } = await diff();
    assert.ok(out.includes('"lossy":true}'), out);
    assert.ok(out.includes("+beyond  and  end"), out);
  });

  test("answers a large diff in one pass", async () => {
    reset();
    let text = "";
    for (let i = 0; i < 3000; i++) text += `line ${i} with "quotes" and \\ backslashes\ttab\n`;
    append(Buffer.from(text));
    const { out } = await diff();
    assert.ok(out.includes('+line 2999 with \\"quotes\\" and \\\\ backslashes\\ttab\\n'), out.slice(-300));
  });

  test("gives a stub that is not accepted its status as its state, and still the diff when it was rejected after approval", async () => {
    reset();
    write(dir, STUB, stubText.replace(/^status:.*$/m, "status: proposed").replace(/^source_hash:.*\n/m, ""));
    const list = await jigKnowledge(dir, ["sources", "--json"]);
    assert.ok(list.out.includes('"id":"convention-stub","state":"proposed",'), list.out);
    const proposed = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
    assert.equal(proposed.code, 0, proposed.err);
    assert.equal(envelopeData(proposed.out), '"data":{"id":"convention-stub","source":"docs/x.md","state":"proposed","approved_hash":null,"diff":null,"lossy":false}');

    // Rejected after it was accepted and its source changed: the state is the status, the diff is still there to read.
    append(Buffer.from("line two\n"));
    write(dir, STUB, stubText.replace(/^status:.*$/m, "status: rejected"));
    const rejectedList = await jigKnowledge(dir, ["sources", "--json"]);
    assert.ok(rejectedList.out.includes('"id":"convention-stub","state":"rejected",'), rejectedList.out);
    const rejected = await jigKnowledge(dir, ["sources", "--diff", "convention-stub", "--json"]);
    assert.equal(rejected.code, 0, rejected.err);
    assert.ok(rejected.out.includes('"state":"rejected","approved_hash":"'), rejected.out);
    assert.ok(rejected.out.includes('+line two\\n","lossy":false}'), rejected.out);
  });
});
