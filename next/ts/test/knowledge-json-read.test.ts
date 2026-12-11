// `jig knowledge read <id> --json`, in-process (moved from v0.51.2 tests/knowledge.t.sh, task bash-tests-to-ts-4:
// test_read_json_*): a document's whole file whatever its status, and for a stub the file it links as it is now.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { assertOneJsonLine, envelopeRevision, errorCode, noSymlinks, suiteCtx } from "./fixture-helpers.ts";
import { gitIn, jigKnowledge, project, read, write } from "./knowledge-helpers.ts";

const STUB = ".ai/knowledge/sources/stub.md";
const X = "docs/x.md";
interface ReadData {
  id: string;
  status: string | null;
  path: string;
  bytes: number;
  content: string;
  lossy: boolean;
  source: { path: string; bytes: number; content: string; lossy: boolean } | null;
}

describe("read --json", () => {
  const ctx = suiteCtx();
  let dir = "";
  let stubText = "";

  /** An accepted stub `convention-stub` over docs/x.md ("line one"), restored before each test. */
  function reset(): void {
    write(dir, X, "line one\n");
    write(dir, STUB, stubText);
  }

  async function readStub(): Promise<{ out: string; data: ReadData }> {
    const r = await jigKnowledge(dir, ["read", "convention-stub", "--json"]);
    assert.equal(r.code, 0, r.err);
    const doc = assertOneJsonLine(r.out) as { data: ReadData };
    return { out: r.out, data: doc.data };
  }

  before(async () => {
    dir = project(ctx);
    write(dir, X, "line one\n");
    gitIn(dir, ["add", X]);
    gitIn(dir, ["commit", "-q", "-m", "add docs/x.md"]);
    for (const args of [
      ["new", "convention", "stub", "--source", X, "--proposed", "--domains", "a"],
      ["accept", "convention-stub"],
    ]) {
      const r = await jigKnowledge(dir, args);
      assert.equal(r.code, 0, r.err);
    }
    stubText = read(dir, STUB);
  });

  test("gives the whole document of any status, frontmatter included, and no source for a document that links none", async (t) => {
    const own = project(t);
    const made = await jigKnowledge(own, ["new", "feature", "alpha", "--proposed", "--domains", "a"]);
    assert.equal(made.code, 0, made.err);
    const file = ".ai/knowledge/features/alpha.md";
    const r = await jigKnowledge(own, ["read", "feature-alpha", "--json"]);
    assert.equal(r.code, 0, r.err);
    const doc = assertOneJsonLine(r.out) as { data: ReadData };
    const bytes = fs.statSync(path.join(own, file)).size;
    assert.ok(
      r.out.includes(`"data":{"id":"feature-alpha","status":"proposed","path":".ai/knowledge/features/alpha.md","bytes":${bytes},"content":"---\\nid: feature-alpha\\n`),
      r.out,
    );
    assert.ok(r.out.includes(',"lossy":false,"source":null}}'), r.out);
    assert.equal(doc.data.content, read(own, file));
    const accepted = await jigKnowledge(own, ["accept", "feature-alpha"]);
    assert.equal(accepted.code, 0, accepted.err);
    const after = await jigKnowledge(own, ["read", "feature-alpha", "--json"]);
    assert.ok(after.out.includes('"status":"active"'), after.out);
  });

  test("gives a stub its source as it is now", async () => {
    reset();
    fs.appendFileSync(path.join(dir, X), Buffer.from('say "hi" \\ é\n'));
    const { out, data } = await readStub();
    const bytes = fs.statSync(path.join(dir, X)).size;
    assert.ok(out.includes(`"source":{"path":"docs/x.md","bytes":${bytes},"content":"line one`), out);
    assert.ok(out.includes('say \\"hi\\" \\\\ é\\n","lossy":false}}}'), out);
    assert.equal(data.source?.content, 'line one\nsay "hi" \\ é\n');
  });

  test("keeps a text without a final newline, an empty one, and trailing blank lines as they are", async () => {
    reset();
    for (const [text, bytes] of [
      ["no newline", 10],
      ["", 0],
      ["two\n\n\n", 6],
    ] as const) {
      write(dir, X, text);
      const { out, data } = await readStub();
      assert.ok(out.includes(`"source":{"path":"docs/x.md","bytes":${bytes},"content":`), out);
      assert.deepEqual(data.source, { path: "docs/x.md", bytes, content: text, lossy: false });
    }
  });

  test("gives a null source when the file is not there", async () => {
    reset();
    fs.rmSync(path.join(dir, X));
    const { out } = await readStub();
    assert.ok(out.includes(',"lossy":false,"source":null}}'), out);
  });

  test("gives a null source for a link Jig does not follow: a path outside the repository, and a symlink", noSymlinks, async () => {
    reset();
    write(dir, STUB, stubText.replace(/^source: .*$/m, "source: ../x.md"));
    const outside = await readStub();
    assert.ok(outside.out.includes(',"lossy":false,"source":null}}'), outside.out);
    fs.symlinkSync("x.md", path.join(dir, "docs/link.md"));
    write(dir, STUB, stubText.replace(/^source: .*$/m, "source: docs/link.md"));
    const linked = await readStub();
    assert.ok(linked.out.includes(',"lossy":false,"source":null}}'), linked.out);
    assert.ok(!linked.out.includes("line one"), linked.out);
    fs.rmSync(path.join(dir, "docs/link.md"));
  });

  test("drops the bytes of the source that are not UTF-8 and says so, and only for the source", async () => {
    reset();
    fs.writeFileSync(path.join(dir, X), Buffer.from([...Buffer.from("bad "), 0xff, ...Buffer.from(" byte "), 0xd0, 0x9f, 0x0a]));
    const { out, data } = await readStub();
    assert.ok(out.includes('"content":"bad  byte П\\n","lossy":true}}}'), out);
    assert.ok(out.includes('"lossy":false,"source":{'), out);
    assert.equal(data.lossy, false);
    assert.equal(data.source?.lossy, true);
  });

  test("refuses with codes: an unknown id, a missing id, two ids, an option, an empty id; and the text form says how it is used", async () => {
    reset();
    const code = async (...args: string[]): Promise<string> => {
      const r = await jigKnowledge(dir, ["read", ...args, "--json"]);
      assert.equal(r.code, 1, args.join(" "));
      return errorCode(r.out);
    };
    assert.equal(await code("nope"), "not-found");
    assert.equal(await code(), "usage");
    assert.equal(await code("convention-stub", "convention-stub"), "usage");
    assert.equal(await code("--bogus"), "usage");
    assert.equal(await code(""), "usage");
    const text = await jigKnowledge(dir, ["read", "convention-stub"]);
    assert.equal(text.code, 1);
    assert.ok(text.err.includes("usage: jig knowledge read <id> --json"), text.err);
  });

  test("writes nothing and moves no revision", async () => {
    reset();
    const revision = async (): Promise<string> => envelopeRevision((await jigKnowledge(dir, ["proposed", "--json"])).out);
    const before = await revision();
    const { out } = await readStub();
    assert.equal(await revision(), before);
    assert.equal(envelopeRevision(out), before);
    assert.equal(read(dir, STUB), stubText);
  });
});
