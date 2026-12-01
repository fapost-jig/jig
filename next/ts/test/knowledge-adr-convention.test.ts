// `jig knowledge adr-convention`, in-process (tests/knowledge.t.sh: test_adr_convention_*).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commitAll, jigKnowledge, project, write } from "./knowledge-helpers.ts";

function stub(dir: string, name: string, source: string, extra = "status: proposed"): void {
  write(dir, `.ai/knowledge/sources/${name}.md`, `---\nid: adr-${name}\ntype: adr\n${extra}\nsource: ${source}\nsummary: S.\ndomains: [x]\n---\n`);
}

async function convention(dir: string): Promise<string> {
  const r = await jigKnowledge(dir, ["adr-convention"]);
  assert.equal(r.code, 0, r.err);
  return r.out;
}

test("adr-convention reports none without ADR stubs, and refuses arguments", async (t) => {
  const dir = project(t);
  assert.equal(await convention(dir), "adr-dir: none (use jig knowledge new adr)\n");
  const r = await jigKnowledge(dir, ["adr-convention", "extra"]);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: usage: jig knowledge adr-convention\n");
});

test("adr-convention reports the next number, the width and the example", async (t) => {
  const dir = project(t);
  write(dir, "docs/adr/0001-a.md", "a\n");
  write(dir, "docs/adr/0002-b.md", "b\n");
  write(dir, "docs/adr/0012-c.md", "c\n");
  stub(dir, "linkme", "docs/adr/0001-a.md");
  commitAll(dir);
  assert.equal(await convention(dir), "adr-dir: docs/adr  next 0013  width 4  example docs/adr/0012-c.md\n");
});

test("adr-convention: a tie on the width takes the larger one", async (t) => {
  const dir = project(t);
  write(dir, "docs/adr2/007-x.md", "x\n");
  write(dir, "docs/adr2/0100-y.md", "y\n");
  stub(dir, "tieme", "docs/adr2/007-x.md");
  assert.equal(await convention(dir), "adr-dir: docs/adr2  next 0101  width 4  example docs/adr2/0100-y.md\n");
});

test("adr-convention: unnumbered, missing, a source at the root, several directories in byte order", async (t) => {
  const dir = project(t);
  write(dir, "docs/unnumbered/readme.md", "x\n");
  stub(dir, "unnum", "docs/unnumbered/readme.md");
  stub(dir, "gone", "docs/gone/note.md");
  write(dir, "0001-root.md", "x\n");
  stub(dir, "root", "0001-root.md");
  write(dir, "docs/zzz/0001-a.md", "x\n");
  stub(dir, "za", "docs/zzz/0001-a.md");
  write(dir, "docs/aaa/0001-b.md", "x\n");
  stub(dir, "ab", "docs/aaa/0001-b.md", "status: active");
  stub(dir, "retired", "docs/retired/0005-r.md", "status: superseded");
  write(dir, "docs/retired/0005-r.md", "x\n");
  assert.equal(
    await convention(dir),
    [
      "adr-dir: .  next 0002  width 4  example ./0001-root.md",
      "adr-dir: docs/aaa  next 0002  width 4  example docs/aaa/0001-b.md",
      "adr-dir: docs/gone  (missing)",
      "adr-dir: docs/unnumbered  unnumbered  example docs/unnumbered/readme.md",
      "adr-dir: docs/zzz  next 0002  width 4  example docs/zzz/0001-a.md",
      "",
    ].join("\n"),
  );
});

test("adr-convention never reads a hand-edited source outside the repository", async (t) => {
  const dir = project(t);
  stub(dir, "linkme", "../outside/0099-x.md");
  assert.equal(await convention(dir), "adr-dir: none for ../outside/0099-x.md  (invalid source path, not read)\n");
});

test("adr-convention treats a symlinked directory as missing and ignores long digit runs and symlinked files", async (t) => {
  const dir = project(t);
  const outside = fs.mkdtempSync(path.join(path.dirname(dir), "outside-adr-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  write(outside, "0042-secret-name.md", "x\n");
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, "docs/adr"));
  stub(dir, "linkme", "docs/adr/0001-a.md");
  assert.equal(await convention(dir), "adr-dir: docs/adr  (missing)\n");

  fs.rmSync(path.join(dir, "docs/adr"));
  write(dir, "docs/adr/0001-a.md", "a\n");
  write(dir, "docs/adr/12345678901234567890123456789-junk.md", "x\n");
  fs.symlinkSync(path.join(outside, "0042-secret-name.md"), path.join(dir, "docs/adr/0099-link.md"));
  assert.equal(await convention(dir), "adr-dir: docs/adr  next 0002  width 4  example docs/adr/0001-a.md\n");
});
