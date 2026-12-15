// `jig knowledge new --copy`: every refusal, in-process (moved from v0.51.2 tests/knowledge.t.sh, task bash-tests-to-ts-4:
// test_new_copy_refuses_* and test_new_copy_rejects_*). A refused call writes nothing, so one project serves them all.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { noSymlinks, suiteCtx } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, jigKnowledge, project, write } from "./knowledge-helpers.ts";
import type { Result } from "./knowledge-helpers.ts";

const STUB = ".ai/knowledge/conventions/copystub.md";
describe("new --copy refusals", () => {
  let dir = "";
  const outside: string[] = [];

  const ctx = suiteCtx();
  before(() => {
    dir = project(ctx);
    // `new` finds the templates of the framework when the project has none installed.
    write(dir, "docs/sub/inner.md", "x\n");
    write(dir, "docs/tracked.md", "tracked\n");
    write(dir, "notes/rules.md", "rules\n");
    commitAll(dir, "track docs/tracked.md");
    if (process.platform !== "win32") {
      write(dir, "docs/target.md", "target\n");
      fs.symlinkSync("target.md", path.join(dir, "docs/link.md"));
      const ext = tmpDir(ctx, "jig-copy-outside-");
      write(ext, "inside.md", "x\n");
      fs.symlinkSync(ext, path.join(dir, "outside"));
      outside.push(ext);
    }
  });

  /** `km_assert_copy_refused`: the call fails with this error, and no document was built. */
  async function refused(src: string, expect: string, type = "convention"): Promise<Result> {
    const r = await jigKnowledge(dir, ["new", type, "copystub", "--copy", src, "--domains", "a"]);
    assert.equal(r.code, 1, `copy: ${src}`);
    assert.equal(r.out, "", `copy: ${src}`);
    assert.equal(r.err, `jig: error: ${expect}\n`, `copy: ${src}`);
    assert.equal(fs.existsSync(path.join(dir, STUB)), false, `copy: ${src}`);
    return r;
  }

  test("--source with --copy, and --secrets-reviewed without --copy, are refused", async () => {
    const both = await jigKnowledge(dir, ["new", "convention", "both", "--source", "docs/tracked.md", "--copy", "docs/plain.md", "--proposed", "--domains", "a"]);
    assert.equal(both.code, 1);
    assert.equal(both.err, "jig: error: knowledge new: --source links a tracked file and --copy copies an untracked one; give one of them\n");
    const reviewed = await jigKnowledge(dir, ["new", "convention", "x", "--source", "docs/tracked.md", "--proposed", "--secrets-reviewed", "--domains", "a"]);
    assert.equal(reviewed.code, 1);
    assert.equal(reviewed.err, "jig: error: knowledge new: --secrets-reviewed goes with --copy\n");
  });

  test("a domain, glossary or rule document is not made by --copy", async () => {
    for (const type of ["domain", "glossary", "rule"]) {
      const r = await jigKnowledge(dir, ["new", type, "plain", "--copy", "docs/plain.md"]);
      assert.equal(r.code, 1, `type: ${type}`);
      assert.equal(r.err, `jig: error: knowledge new: --copy makes adr, convention or feature documents, not: ${type}\n`, `type: ${type}`);
    }
  });

  test("an absolute path, dot segments and a double slash are refused by shape", async () => {
    await refused("/docs/plain.md", "knowledge new: invalid --copy '/docs/plain.md': must be repository-relative");
    for (const src of ["docs/../plain.md", "docs/./plain.md", "docs//plain.md"]) {
      await refused(src, `knowledge new: invalid --copy '${src}': must be a plain file path without dot segments`);
    }
  });

  test("a path under .ai/ or under a .git directory, in any case, is refused, and so is CLAUDE.local.md", async () => {
    await refused(".ai/notes.md", "knowledge new: invalid --copy '.ai/notes.md': may not point inside .ai/");
    for (const src of [".git/config", ".GIT/config", "vendor/lib/.git/config"]) {
      await refused(src, `knowledge new: invalid --copy '${src}': may not point inside .git/`);
    }
    for (const src of ["CLAUDE.local.md", "docs/claude.local.md"]) {
      await refused(src, `knowledge new: invalid --copy '${src}': CLAUDE.local.md is never linked`);
    }
  });

  test("a missing path and a directory are not regular files", async () => {
    await refused("docs/missing.md", "knowledge new: --copy is not a regular file (symlinks are refused): docs/missing.md");
    await refused("docs/sub", "knowledge new: --copy is not a regular file (symlinks are refused): docs/sub");
  });

  test("a symlink is refused", noSymlinks, async () => {
    await refused("docs/link.md", "knowledge new: --copy is not a regular file (symlinks are refused): docs/link.md");
  });

  test("a file reached through a symlinked directory leaves the repository and is refused", noSymlinks, async () => {
    await refused("outside/inside.md", "knowledge new: --copy leaves the repository through a symlinked directory: outside/inside.md");
  });

  // A hard link needs no privilege on NTFS, so this one runs on Windows too.
  test("a hard link is refused", async () => {
    fs.linkSync(path.join(dir, "notes/rules.md"), path.join(dir, "notes/twin.md"));
    try {
      await refused(
        "notes/twin.md",
        "knowledge new: --copy is a hard link (2 links); a hard link can be a file outside the repository: notes/twin.md",
      );
    } finally {
      fs.rmSync(path.join(dir, "notes/twin.md"));
    }
  });

  test("a file git tracks is to be linked with --source, not copied", async () => {
    await refused("docs/tracked.md", "knowledge new: docs/tracked.md is tracked by git; link it in place with --source instead");
  });

  test("an existing document is not overwritten", async () => {
    write(dir, STUB, "# existing\n");
    write(dir, "docs/fresh.md", "body\n");
    const r = await jigKnowledge(dir, ["new", "convention", "copystub", "--copy", "docs/fresh.md", "--domains", "a"]);
    assert.equal(r.code, 1);
    // The file passed the copy's checks (and its secret scan said so) before the existing document stopped it.
    assert.equal(
      r.err,
      "jig: warning: knowledge new: no obvious secrets in docs/fresh.md; the check finds obvious ones only, so read the file before it is committed\n" +
        "jig: error: knowledge: document already exists: .ai/knowledge/conventions/copystub.md\n",
    );
    assert.equal(fs.readFileSync(path.join(dir, STUB), "utf8"), "# existing\n");
    fs.rmSync(path.join(dir, STUB));
    fs.rmSync(path.join(dir, "docs/fresh.md"));
  });
});
