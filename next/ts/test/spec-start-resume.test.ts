// `jig spec resume <id>`: a second session on an existing spec takes up its branch `spec/<id>`, or cuts a fresh one,
// and brings a branch left behind up to date with the default branch. Moved from v0.51.2 tests/spec.t.sh (task
// bash-tests-to-ts-4). An origin is a local bare repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { addOrigin, commitAll, head, rev } from "./fixture-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { append, mergedProject, spec, tracked } from "./spec-cmd-helpers.ts";
import { git, localConfig, readFile } from "./task-helpers.ts";

const T9 = "- [x] `T-9` — shipped since\n";

/** `sresume_left`: the merged project with spec/idea-x kept at the merged tip, here and on origin, and main moved on past it. */
async function left(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await mergedProject(t, "idea-x");
  git(dir, "branch", "spec/idea-x");
  append(dir, ".ai/specs/idea-x/roadmap.md", T9);
  git(dir, "commit", "-qam", "spec done T-9");
  addOrigin(dir);
  return dir;
}

/** `sresume_own`: spec/idea-x with a commit of its own (spec.md), and main moved on changing the roadmap. */
async function own(t: { after(fn: () => void): void }): Promise<string> {
  const dir = await mergedProject(t, "idea-x");
  git(dir, "switch", "--quiet", "-c", "spec/idea-x");
  append(dir, ".ai/specs/idea-x/spec.md", "own\n");
  git(dir, "commit", "-qam", "own work");
  git(dir, "switch", "--quiet", "main");
  append(dir, ".ai/specs/idea-x/roadmap.md", T9);
  git(dir, "commit", "-qam", "spec done T-9");
  return dir;
}

const resume = (dir: string) => spec(dir, ["resume", "idea-x"]);

describe("spec resume: which branch it lands on", () => {
  test("it cuts a fresh branch when the old one is gone", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out + r.err, "switched to spec/idea-x\n");
    assert.equal(head(dir), "spec/idea-x");
  });

  test("it reuses a branch still here", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "branch", "spec/idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out + r.err, "switched to spec/idea-x\n");
    assert.equal(head(dir), "spec/idea-x");
  });

  test("it fetches a branch that is only on origin", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "branch", "spec/idea-x");
    addOrigin(dir);
    git(dir, "branch", "-D", "spec/idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out + r.err, "switched to spec/idea-x\n");
    assert.equal(head(dir), "spec/idea-x");
  });

  test("already on the branch it is a no-op that says so", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "switch", "--quiet", "-c", "spec/idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out + r.err, "already on spec/idea-x\n");
  });
});

describe("spec resume: refusals", () => {
  test("a tracked change in the working tree refuses", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    append(dir, "README.md", "dirty\n");
    const r = await resume(dir);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("uncommitted changes in the working tree; commit or stash them yourself, then run `spec resume` again"), r.err);
    assert.equal(head(dir), "main");
  });

  test("it starts only from the default branch", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "switch", "--quiet", "-c", "other");
    const r = await resume(dir);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec resume: switch to main first"), r.err);
  });

  test("an unknown spec, an invalid id and a missing id are refused", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    const unknown = await spec(dir, ["resume", "nope"]);
    assert.equal(unknown.code, 1);
    assert.ok(unknown.err.includes("spec resume: no such spec: .ai/specs/nope"), unknown.err);
    const invalid = await spec(dir, ["resume", "-x"]);
    assert.equal(invalid.code, 1);
    assert.ok(invalid.err.includes("spec resume: invalid spec id: -x"), invalid.err);
    const missing = await spec(dir, ["resume"]);
    assert.equal(missing.code, 1);
    assert.ok(missing.err.includes("spec resume: missing spec id"), missing.err);
  });

  test("a roadmap that declares an open epic refuses and names the epic branch", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    const roadmap = ".ai/specs/idea-x/roadmap.md";
    fs.writeFileSync(path.join(dir, roadmap), `Destination: done.\n\nEpic: epic/idea-x\n\n${readFile(dir, roadmap)}`);
    commitAll(dir, "declare epic");
    const r = await resume(dir);
    assert.equal(r.code, 1);
    assert.ok(
      r.err.includes("spec resume: .ai/specs/idea-x/roadmap.md declares an open epic (epic/idea-x); edit it there instead — switch to epic/idea-x first"),
      r.err,
    );
    assert.equal(head(dir), "main");
  });

  test("a branch checked out in another worktree refuses and names it", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "branch", "spec/idea-x");
    git(dir, "worktree", "add", "-q", tmpDir(t), "spec/idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 1);
    assert.ok(r.err.includes("spec resume: spec/idea-x is checked out in "), r.err);
    assert.ok(r.err.includes("work on the spec there, or switch that checkout to another branch and run again"), r.err);
    assert.equal(head(dir), "main");
  });
});

describe("spec resume: a branch left behind is brought up to date", () => {
  test("a merged local branch is moved to origin/main", async (t) => {
    const dir = await left(t);
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.err.includes("spec resume: spec/idea-x is all in origin/main already; moved it there"), r.err);
    assert.ok(r.out.includes("switched to spec/idea-x"), r.out);
    assert.equal(head(dir), "spec/idea-x");
    assert.equal(rev(dir, "HEAD"), rev(dir, "main"));
  });

  test("a merged branch only on origin is moved to main and tracks origin", async (t) => {
    const dir = await left(t);
    git(dir, "branch", "-D", "spec/idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.err.includes("spec/idea-x is all in origin/main already; moved it there"), r.err);
    assert.equal(rev(dir, "HEAD"), rev(dir, "main"));
    assert.equal(git(dir, "rev-parse", "--abbrev-ref", "spec/idea-x@{upstream}").trim(), "origin/spec/idea-x");
  });

  test("without an origin a merged branch is moved to the local main", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "branch", "spec/idea-x");
    append(dir, ".ai/specs/idea-x/roadmap.md", T9);
    git(dir, "commit", "-qam", "spec done T-9");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.err.includes("spec/idea-x is all in main already; moved it there"), r.err);
    assert.equal(rev(dir, "HEAD"), rev(dir, "main"));
  });

  test("a local branch behind origin is fast-forwarded", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "switch", "--quiet", "-c", "spec/idea-x");
    append(dir, ".ai/specs/idea-x/spec.md", "more\n");
    git(dir, "commit", "-qam", "more on the spec");
    addOrigin(dir);
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    git(dir, "switch", "--quiet", "main");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out + r.err, "switched to spec/idea-x\n");
    assert.equal(rev(dir, "HEAD"), rev(dir, "origin/spec/idea-x"));
  });

  test("unpushed commits ahead of origin are kept", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "branch", "spec/idea-x");
    addOrigin(dir);
    git(dir, "switch", "--quiet", "spec/idea-x");
    append(dir, ".ai/specs/idea-x/spec.md", "more\n");
    git(dir, "commit", "-qam", "unpushed");
    const tip = rev(dir, "HEAD");
    git(dir, "switch", "--quiet", "main");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out + r.err, "switched to spec/idea-x\n");
    assert.equal(rev(dir, "HEAD"), tip);
  });

  test("a branch that has diverged from origin is refused and left alone", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    git(dir, "switch", "--quiet", "-c", "spec/idea-x");
    append(dir, ".ai/specs/idea-x/spec.md", "theirs\n");
    git(dir, "commit", "-qam", "theirs");
    addOrigin(dir);
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    append(dir, ".ai/specs/idea-x/roadmap.md", "ours\n");
    git(dir, "commit", "-qam", "ours");
    const tip = rev(dir, "HEAD");
    git(dir, "switch", "--quiet", "main");
    const r = await resume(dir);
    assert.equal(r.code, 1);
    assert.ok(
      r.err.includes("spec resume: spec/idea-x and origin/spec/idea-x have diverged; merge origin/spec/idea-x into spec/idea-x, then run again"),
      r.err,
    );
    assert.equal(head(dir), "main");
    assert.equal(rev(dir, "spec/idea-x"), tip);
  });

  test("main is taken into a branch with work of its own when agent.git lets jig commit", async (t) => {
    const dir = await own(t);
    localConfig(dir, "agent.git: commit");
    const ownTip = rev(dir, "spec/idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.err.includes("spec resume: took main into spec/idea-x: it changed .ai/specs/idea-x/ after the branch was cut"), r.err);
    assert.equal(head(dir), "spec/idea-x");
    assert.equal(git(dir, "log", "-1", "--format=%P").trim(), `${ownTip} ${rev(dir, "main")}`);
    assert.equal(git(dir, "log", "-1", "--format=%s").trim(), "Take main into spec/idea-x");
    assert.ok(readFile(dir, ".ai/specs/idea-x/roadmap.md").includes("T-9"), "main's roadmap was not taken in");
    assert.ok(/^own$/m.test(readFile(dir, ".ai/specs/idea-x/spec.md")), "the branch's own work was lost");
  });

  test("a branch is left alone when main did not touch the spec", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    localConfig(dir, "agent.git: commit");
    git(dir, "switch", "--quiet", "-c", "spec/idea-x");
    append(dir, ".ai/specs/idea-x/spec.md", "own\n");
    git(dir, "commit", "-qam", "own work");
    const ownTip = rev(dir, "HEAD");
    git(dir, "switch", "--quiet", "main");
    append(dir, "README.md", "elsewhere\n");
    git(dir, "commit", "-qam", "unrelated");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out + r.err, "switched to spec/idea-x\n");
    assert.equal(rev(dir, "HEAD"), ownTip);
  });

  test("at agent.git none it names the merge instead of making it", async (t) => {
    const dir = await own(t);
    localConfig(dir, "agent.git: none");
    const ownTip = rev(dir, "spec/idea-x");
    const r = await resume(dir);
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.err.includes(
        "spec resume: main changed .ai/specs/idea-x/ after spec/idea-x was cut; agent.git is none in this clone, so merge it yourself: git merge main",
      ),
      r.err,
    );
    assert.equal(head(dir), "spec/idea-x");
    assert.equal(rev(dir, "HEAD"), ownTip);
  });

  test("a conflict with main is refused, main is checked out again and the file is named", async (t) => {
    const dir = await mergedProject(t, "idea-x");
    localConfig(dir, "agent.git: commit");
    git(dir, "switch", "--quiet", "-c", "spec/idea-x");
    append(dir, ".ai/specs/idea-x/roadmap.md", "- [ ] ours\n");
    git(dir, "commit", "-qam", "own work");
    const ownTip = rev(dir, "HEAD");
    git(dir, "switch", "--quiet", "main");
    append(dir, ".ai/specs/idea-x/roadmap.md", "- [x] theirs\n");
    git(dir, "commit", "-qam", "spec done");
    const r = await resume(dir);
    assert.equal(r.code, 1);
    assert.ok(
      r.err.includes(
        "spec resume: spec/idea-x conflicts with main; switched back to main. Resolve it on the branch (git switch spec/idea-x && git merge main), commit, then run again. Conflicting:",
      ),
      r.err,
    );
    assert.ok(r.err.includes("  .ai/specs/idea-x/roadmap.md"), r.err);
    assert.equal(head(dir), "main");
    assert.equal(rev(dir, "spec/idea-x"), ownTip);
    assert.equal(tracked(dir), "");
  });
});
