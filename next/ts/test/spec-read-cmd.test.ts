// `jig spec read <id> spec|roadmap [--json]` (moved from v0.51.2 tests/spec.t.sh, and the unreadable-file scenario of the
// live tests/spec.t.sh, task bash-tests-to-ts-4): the document byte for byte in the envelope and in text, the roadmap of
// an open epic from the epic's ref (ADR-0040), every refusal with its code, and a read that leaves the revision alone.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { commitAll, plainRepo, suiteCtx, unreadableFiles } from "./fixture-helpers.ts";
import { envelope, jigBytes } from "./spec-json-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";

/** `_sr_json <args>`: `jig spec read <args> --json`. */
const readJson = (dir: string, ...args: string[]): ReturnType<typeof envelope> => envelope(dir, ["spec", "read", ...args, "--json"]);

describe("a read of a spec in a plain project", () => {
  const ctx = suiteCtx();
  let dir = "";
  before(() => {
    dir = plainRepo(ctx);
    writeFile(dir, ".ai/specs/r-one/spec.md", '# T\n\nBody "q" \\ end.\n\n');
    writeFile(dir, ".ai/specs/r-one/roadmap.md", "");
    writeFile(dir, ".ai/specs/r-two/spec.md", "# T\n");
    writeFile(dir, ".ai/specs/r-two/roadmap.md", "## Phase 1 — One\n\n- [ ] item\n\n");
    writeFile(dir, ".ai/specs/r-e/spec.md", "");
    writeFile(dir, ".ai/specs/r-e/roadmap.md", "");
    writeFile(dir, ".ai/specs/r-t/spec.md", "# T\n\nline\n\n\n");
    writeFile(dir, ".ai/specs/r-t/roadmap.md", "no newline at the end");
    writeFile(dir, ".ai/specs/r-bad/roadmap.md", "");
    fs.writeFileSync(path.join(dir, ".ai/specs/r-bad/spec.md"), Buffer.from("caf\xc3\xa9 \xe9 x\n", "latin1"));
    writeFile(dir, ".ai/specs/r-u/spec.md", "# U\n");
    writeFile(dir, ".ai/specs/half/spec.md", "# Half\n");
    writeFile(dir, ".ai/specs/r-v/spec.md", "# V\n");
    writeFile(dir, ".ai/specs/r-v/roadmap.md", "- [ ] one\n");
  });

  test("the spec is given byte for byte", async () => {
    const e = await readJson(dir, "r-one", "spec");
    assert.equal(e.r.code, 0, e.r.err);
    assert.equal(
      e.out,
      '{"schema":1,"revision":"R","generated_at":"T","data":{"spec":"r-one","kind":"spec","path":".ai/specs/r-one/spec.md","ref":null,"bytes":22,"content":"# T\\n\\nBody \\"q\\" \\\\ end.\\n\\n","lossy":false}}\n',
    );
  });

  test("the roadmap is given with its trailing newlines", async () => {
    const e = await readJson(dir, "r-two", "roadmap");
    assert.equal(e.r.code, 0, e.r.err);
    assert.equal(
      e.out,
      '{"schema":1,"revision":"R","generated_at":"T","data":{"spec":"r-two","kind":"roadmap","path":".ai/specs/r-two/roadmap.md","ref":null,"bytes":32,"content":"## Phase 1 — One\\n\\n- [ ] item\\n\\n","lossy":false}}\n',
    );
  });

  test("--json is accepted anywhere, and an empty file is read as empty", async () => {
    const r = await jig(dir, ["spec", "read", "--json", "r-e", "spec"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes('"bytes":0,"content":"","lossy":false}}'), r.out);
  });

  test("the text form prints the bytes as they are, with or without a final newline", async () => {
    const spec = await jigBytes(dir, ["spec", "read", "r-t", "spec"]);
    assert.deepEqual(spec.out, fs.readFileSync(path.join(dir, ".ai/specs/r-t/spec.md")));
    const roadmap = await jigBytes(dir, ["spec", "read", "r-t", "roadmap"]);
    assert.deepEqual(roadmap.out, fs.readFileSync(path.join(dir, ".ai/specs/r-t/roadmap.md")));
  });

  test("a byte that is not UTF-8 is dropped from the envelope, which says so, and kept in the text form", async () => {
    const r = await jigBytes(dir, ["spec", "read", "r-bad", "spec", "--json"]);
    assert.equal(r.code, 0, r.out.toString());
    const raw = r.out.toString("utf8");
    assert.deepEqual(Buffer.from(raw, "utf8"), r.out, "the envelope is not valid UTF-8");
    assert.ok(raw.includes('"bytes":10,"content":"café  x\\n","lossy":true}}'), raw);
    const text = await jigBytes(dir, ["spec", "read", "r-bad", "spec"]);
    assert.equal(text.code, 0);
    assert.deepEqual(text.out, fs.readFileSync(path.join(dir, ".ai/specs/r-bad/spec.md")));
  });

  test("a missing spec and a missing file are refused as not found, in the envelope and in text", async () => {
    const nope = await readJson(dir, "nope", "spec");
    assert.equal(nope.r.code, 1);
    assert.ok(nope.out.includes('"error":{"code":"not-found","message":"spec read: no spec nope"}'), nope.out);
    const half = await readJson(dir, "half", "roadmap");
    assert.equal(half.r.code, 1);
    assert.ok(half.out.includes('"error":{"code":"not-found","message":"spec read: half has no roadmap.md"}'), half.out);
    const text = await jig(dir, ["spec", "read", "nope", "spec"]);
    assert.equal(text.code, 1);
    assert.match(text.err, /no spec nope/);
    // The spec file gone too: the same refusal for it.
    writeFile(dir, ".ai/specs/gone/roadmap.md", "");
    const gone = await readJson(dir, "gone", "spec");
    assert.equal(gone.r.code, 1);
    assert.ok(gone.out.includes('"code":"not-found"'), gone.out);
  });

  test("bad arguments are refused as usage, naming the usage line", async () => {
    const usage = "usage: jig spec read <id> spec|roadmap [--json]";
    let e = await readJson(dir, "r-u", "notes");
    assert.equal(e.r.code, 1);
    assert.ok(e.out.includes('"error":{"code":"usage","message":"spec read: unknown document: notes'), e.out);
    e = await readJson(dir, "r-u");
    assert.equal(e.r.code, 1);
    assert.ok(e.out.includes('"code":"usage"') && e.out.includes(usage), e.out);
    e = await readJson(dir);
    assert.equal(e.r.code, 1);
    assert.ok(e.out.includes('"code":"usage"'), e.out);
    e = await readJson(dir, "r-u", "spec", "extra");
    assert.equal(e.r.code, 1);
    assert.ok(e.out.includes('"code":"usage"') && e.out.includes(usage), e.out);
    e = await readJson(dir, "../x", "spec");
    assert.equal(e.r.code, 1);
    assert.ok(e.out.includes('"error":{"code":"usage","message":"spec read: invalid spec id: ../x"}'), e.out);
    const flag = `"error":{"code":"usage","message":"spec read: unexpected argument: -x (${usage})"}`;
    e = await readJson(dir, "-x", "spec");
    assert.equal(e.r.code, 1);
    assert.ok(e.out.includes(flag), e.out);
    e = await readJson(dir, "r-u", "-x");
    assert.equal(e.r.code, 1);
    assert.ok(e.out.includes(flag), e.out);
    const text = await jig(dir, ["spec", "read", "r-u", "notes"]);
    assert.equal(text.code, 1);
    assert.match(text.err, /unknown document: notes/);
  });

  test("a read leaves the revision as it was", async () => {
    const before = (await envelope(dir, ["spec", "list", "--json"])).revision;
    await readJson(dir, "r-v", "spec");
    const last = await readJson(dir, "r-v", "roadmap");
    await readJson(dir, "r-v", "nope");
    await jig(dir, ["spec", "read", "r-v", "spec"]);
    assert.equal((await envelope(dir, ["spec", "list", "--json"])).revision, before);
    assert.equal(last.revision, before);
  });
});

/** idea-x with an open epic: the roadmap says `Epic: epic/idea-x`, committed on main and on the epic branch. */
function epicSpec(dir: string): void {
  writeFile(dir, ".ai/specs/idea-x/spec.md", "# Idea X\n");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "Epic: epic/idea-x\n\n## Phase 1 — One\n\n- [ ] `t-1` — first\n");
  commitAll(dir, "spec");
  git(dir, "checkout", "-q", "-b", "epic/idea-x");
}

test("the roadmap of an open epic comes from the epic's ref, and the spec is always the checkout's", async (t) => {
  // Off an open epic the checkout's roadmap is stale by design (ADR-0040): the read gives the epic's, and names its ref.
  const dir = plainRepo(t);
  epicSpec(dir);
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "Epic: epic/idea-x\n\n## Phase 1 — One\n\n- [x] `t-1` — first\n\n");
  git(dir, "commit", "-q", "-am", "check t-1");
  git(dir, "checkout", "-q", "main");

  const e = await readJson(dir, "idea-x", "roadmap");
  assert.equal(e.r.code, 0, e.r.err);
  assert.equal(
    e.out,
    '{"schema":1,"revision":"R","generated_at":"T","data":{"spec":"idea-x","kind":"roadmap","path":".ai/specs/idea-x/roadmap.md","ref":"refs/heads/epic/idea-x","bytes":62,"content":"Epic: epic/idea-x\\n\\n## Phase 1 — One\\n\\n- [x] `t-1` — first\\n\\n","lossy":false}}\n',
  );
  assert.ok((await jig(dir, ["spec", "read", "idea-x", "roadmap"])).out.includes("- [x] `t-1` — first"));
  const spec = await readJson(dir, "idea-x", "spec");
  assert.ok(spec.out.includes('"ref":null,"bytes":9,"content":"# Idea X\\n"'), spec.out);
});

test("on the epic branch itself the roadmap is the checkout's", async (t) => {
  const dir = plainRepo(t);
  epicSpec(dir);
  const e = await readJson(dir, "idea-x", "roadmap");
  assert.equal(e.r.code, 0, e.r.err);
  assert.ok(e.out.includes('"ref":null,'), e.out);
});

test("the roadmap of an open epic whose branch is missing is refused, and the spec does not depend on the epic", async (t) => {
  const dir = plainRepo(t);
  writeFile(dir, ".ai/specs/idea-x/spec.md", "# Idea X\n");
  writeFile(dir, ".ai/specs/idea-x/roadmap.md", "Epic: epic/idea-x\n\n- [ ] `t-1` — first\n");
  const e = await readJson(dir, "idea-x", "roadmap");
  assert.equal(e.r.code, 1);
  assert.ok(e.out.includes('"error":{"code":"epic-missing","message":"spec read: '), e.out);
  assert.ok(!e.out.includes('"data"'), e.out);
  const spec = await readJson(dir, "idea-x", "spec");
  assert.equal(spec.r.code, 0, spec.r.err);
});

test("an epic whose roadmap is gone on its ref is refused as not found, naming the ref", async (t) => {
  const dir = plainRepo(t);
  epicSpec(dir);
  git(dir, "rm", "-q", ".ai/specs/idea-x/roadmap.md");
  git(dir, "commit", "-q", "-m", "drop roadmap on the epic");
  git(dir, "checkout", "-q", "main");
  const e = await readJson(dir, "idea-x", "roadmap");
  assert.equal(e.r.code, 1);
  assert.ok(e.out.includes('"code":"not-found"'), e.out);
  assert.ok(e.out.includes("refs/heads/epic/idea-x"), e.out);
});

// A file that exists and cannot be read is a refusal, not cat's own error and a success; it holds in the text form as in the
// envelope. chmod 000 blocks no read as root or on Windows.
test(
  "a file that cannot be read is refused in the text form and in the envelope",
  unreadableFiles,
  async (t) => {
    const dir = plainRepo(t);
    writeFile(dir, ".ai/specs/r-nr/spec.md", "# NR\n");
    writeFile(dir, ".ai/specs/r-nr/roadmap.md", "");
    const file = path.join(dir, ".ai/specs/r-nr/spec.md");
    fs.chmodSync(file, 0o000);
    try {
      const text = await jig(dir, ["spec", "read", "r-nr", "spec"]);
      const json = await readJson(dir, "r-nr", "spec");
      assert.equal(text.code, 1, text.out + text.err);
      assert.ok((text.out + text.err).includes("spec read: cannot read .ai/specs/r-nr/spec.md"), text.out + text.err);
      assert.equal(json.r.code, 1, json.r.out);
      assert.ok(json.r.out.includes("spec read: cannot read .ai/specs/r-nr/spec.md"), json.r.out);
      assert.ok(json.r.err.includes("jig: error: spec read: cannot read .ai/specs/r-nr/spec.md"), json.r.err);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  },
);
