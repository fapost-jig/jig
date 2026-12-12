// `jig spec new <id>`: a spec is created from the templates on a branch of its own, `spec/<id>`, cut from the default
// branch on a clean tree. Moved from v0.51.2 tests/spec.t.sh (task bash-tests-to-ts-4); the last two tests moved from the
// live tests/spec.t.sh, where they ran through the installed dispatcher.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { exists, head, plainRepo, unreadableFiles } from "./fixture-helpers.ts";
import { repoRoot } from "./helpers.ts";
import { append, jigInstalled, spec, specProject } from "./spec-cmd-helpers.ts";
import { git, ok, readFile } from "./task-helpers.ts";

const sameBytes = (a: string, b: string): boolean => fs.readFileSync(a).equals(fs.readFileSync(b));

describe("spec new: the first minute of a spec", () => {
  test("creates spec.md and roadmap.md as byte copies of the templates, on spec/<id>, and lists the spec", async (t) => {
    const dir = specProject(t);
    const r = await spec(dir, ["new", "idea-x"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, ".ai/specs/idea-x/spec.md\n.ai/specs/idea-x/roadmap.md\nswitched to spec/idea-x\n");
    for (const f of ["spec.md", "roadmap.md"]) {
      assert.ok(sameBytes(path.join(dir, ".ai/specs/idea-x", f), path.join(dir, ".ai/templates/spec", f)), `${f} is not a byte copy of the template`);
    }
    assert.equal(head(dir), "spec/idea-x");
    const list = await spec(dir, ["list"]);
    assert.equal(list.code, 0);
    assert.ok(list.out.includes("idea-x"), list.out);
  });

  test("a new spec appears on the status page, which `spec new` redraws", async (t) => {
    // The bash original: fixture_jig_repo; jig status --html; jig spec new my-idea; the page holds <code>my-idea</code>.
    const dir = specProject(t);
    // The page is redrawn only in a project that has installed the framework's launcher.
    fs.mkdirSync(path.join(dir, ".ai/scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".ai/scripts/jig"), "");
    await ok(dir, ["status", "--html"]);
    const page = path.join(dir, ".ai/runtime/status.html");
    assert.ok(!readFile(dir, ".ai/runtime/status.html").includes("<code>my-idea</code>"));
    const r = await spec(dir, ["new", "my-idea"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(fs.readFileSync(page, "utf8").includes("<code>my-idea</code>"), "the page does not show the new spec");
  });

  test("a tracked change in the working tree refuses, an untracked file does not", async (t) => {
    const dir = specProject(t);
    append(dir, "README.md", "dirty\n");
    const r = await spec(dir, ["new", "idea-x"]);
    assert.equal(r.code, 1);
    assert.ok(
      r.err.includes("spec new: uncommitted changes in the working tree; commit or stash them yourself, then run `spec new` again"),
      r.err,
    );
    assert.equal(head(dir), "main");
    assert.ok(!exists(dir, ".ai/specs/idea-x"));
    // Untracked files are not work in progress (the rule `task start` uses); only a tracked change is.
    git(dir, "checkout", "--", "README.md");
    fs.writeFileSync(path.join(dir, "untracked.txt"), "scratch\n");
    const ok = await spec(dir, ["new", "idea-x"]);
    assert.equal(ok.code, 0, ok.err);
    assert.equal(head(dir), "spec/idea-x");
  });

  test("it starts only from the default branch", async (t) => {
    const dir = specProject(t);
    git(dir, "switch", "--quiet", "-c", "other");
    const r = await spec(dir, ["new", "idea-x"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec new: switch to main first"), r.err);
    assert.equal(head(dir), "other");
    assert.ok(!exists(dir, ".ai/specs/idea-x"));
  });

  test("an invalid id is refused before anything is made, and before the check that the project is initialised", async (t) => {
    const dir = specProject(t);
    for (const id of ["My idea", ".x", "-x", "a/b"]) {
      const r = await spec(dir, ["new", id]);
      assert.equal(r.code, 1, id);
      assert.ok(r.err.includes(`spec new: invalid spec id: ${id}`), `${id}: ${r.err}`);
    }
    // Every id above was refused before the mkdir: nothing at all under .ai/specs.
    assert.ok(!exists(dir, ".ai/specs"));
    const bare = plainRepo(t);
    const r = await spec(bare, ["new", "-x"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("invalid spec id"), r.err);
    assert.ok(!r.err.includes("not initialised"), r.err);
  });

  test("an existing spec is refused and left as it is", async (t) => {
    const dir = specProject(t);
    assert.equal((await spec(dir, ["new", "idea-x"])).code, 0);
    // Back on main, where a second `spec new` for the same id is tried from; the directory rode along untracked.
    git(dir, "switch", "--quiet", "main");
    fs.writeFileSync(path.join(dir, ".ai/specs/idea-x/spec.md"), "custom content\n");
    fs.writeFileSync(path.join(dir, ".ai/specs/idea-x/roadmap.md"), "custom roadmap\n");
    const r = await spec(dir, ["new", "idea-x"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec new: spec already exists: .ai/specs/idea-x"), r.err);
    assert.equal(readFile(dir, ".ai/specs/idea-x/spec.md"), "custom content\n");
    assert.equal(readFile(dir, ".ai/specs/idea-x/roadmap.md"), "custom roadmap\n");
  });

  test("a project that is not initialised is refused", async (t) => {
    const dir = plainRepo(t);
    const r = await spec(dir, ["new", "idea-x"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("not initialised"), r.err);
    assert.ok(!exists(dir, ".ai/specs"));
  });

  test("the id is required and nothing else is accepted", async (t) => {
    const dir = specProject(t);
    const missing = await spec(dir, ["new"]);
    assert.equal(missing.code, 1);
    assert.ok(missing.err.includes("spec new: missing spec id"), missing.err);
    const extra = await spec(dir, ["new", "idea-x", "extra"]);
    assert.equal(extra.code, 1);
    assert.ok(extra.err.includes("spec new: unexpected argument: extra"), extra.err);
    assert.ok(!exists(dir, ".ai/specs/idea-x"));
  });
});

describe("spec new: where the templates come from", () => {
  test("a project without the installed copy takes the framework checkout's templates", async (t) => {
    const dir = specProject(t);
    fs.rmSync(path.join(dir, ".ai/templates/spec"), { recursive: true });
    const r = await spec(dir, ["new", "idea-x"]);
    assert.equal(r.code, 0, r.err);
    for (const f of ["spec.md", "roadmap.md"]) {
      assert.ok(sameBytes(path.join(dir, ".ai/specs/idea-x", f), path.join(repoRoot, "templates/spec", f)), `${f} was not instantiated from the framework checkout`);
    }
  });

  test("with neither the installed copy nor a framework checkout it dies naming the missing file and points at jig upgrade", async (t) => {
    const dir = specProject(t);
    fs.rmSync(path.join(dir, ".ai/templates/spec"), { recursive: true });
    const r = await jigInstalled(dir, ["spec", "new", "idea-x"]);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec new: no template spec.md; run: jig upgrade"), r.err);
    assert.ok(!exists(dir, ".ai/specs/idea-x"));
  });

  test(
    "a template that cannot be copied leaves no half-made spec directory, and a retry after the fix works",
    unreadableFiles,
    async (t) => {
      const dir = specProject(t);
      const roadmapTemplate = path.join(dir, ".ai/templates/spec/roadmap.md");
      fs.chmodSync(roadmapTemplate, 0o000);
      const r = await jigInstalled(dir, ["spec", "new", "partial"]);
      fs.chmodSync(roadmapTemplate, 0o644);
      assert.equal(r.code, 1);
      assert.ok(r.err.includes("spec new: could not copy the templates into .ai/specs/partial"), r.err);
      assert.ok(!exists(dir, ".ai/specs/partial"));
      const again = await jigInstalled(dir, ["spec", "new", "partial"]);
      assert.equal(again.code, 0, again.err);
      assert.ok(exists(dir, ".ai/specs/partial/spec.md"));
      assert.ok(exists(dir, ".ai/specs/partial/roadmap.md"));
    },
  );
});
