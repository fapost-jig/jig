// `jig spec remove <id> [--dry-run] [--abandon-unstarted]` (core/spec/remove.ts) end to end, in-process: the arguments,
// the tasks it keeps, unlinks or abandons, the roadmap ids with no workspace here, the trash, `--dry-run`, and the
// refusals about links. Moved from v0.51.2 tests/spec.t.sh (the "spec remove" sections; task bash-tests-to-ts-4).
// The scenarios that only read, or that touch a spec and a task of their own, share one project.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { PINNED_DAY, both, noSymlinks, plainRepo, readOnlyDirs, suiteCtx, taskMd } from "./fixture-helpers.ts";
import { snapshotAi, writeSpec } from "./spec-epic-helpers.ts";
import { git, jig, ok, readFile, taskProject, writeFile } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const status = (dir: string, id: string): string => /^status:\s*(.*)$/m.exec(readFile(dir, `.ai/workspace/tasks/${id}/state`))?.[1] ?? "";
const item = (id: string): string => `- [ ] \`${id}\` — item\n`;
const trash = (id: string): string => `.ai/runtime/trash/${PINNED_DAY}/spec-${id}`;

/** A spec `id` whose roadmap names `tasks`, and a filed task for each, its task.md ending in a `Spec:` line for the spec. */
async function linked(dir: string, id: string, tasks: readonly string[], line = `Spec: .ai/specs/${id}/\n`): Promise<void> {
  writeSpec(dir, id, tasks.map(item).join(""), `# ${id}\n`);
  for (const t of tasks) {
    await ok(dir, ["task", "new", t]);
    fs.appendFileSync(path.join(dir, `.ai/workspace/tasks/${t}/task.md`), line);
  }
}

/** The route a task takes to be closed: classified, signed off, its knowledge decision recorded, consolidated. */
async function consolidate(dir: string, id: string): Promise<void> {
  await ok(dir, ["task", "set", id, "class", "T0"]);
  await ok(dir, ["task", "set", id, "status", "ready"]);
  await ok(dir, ["task", "set", id, "knowledge_consolidated", "true"]);
  await ok(dir, ["task", "set", id, "status", "consolidated"]);
}

/** A task started on its branch and left again: it has a branch and a fork point, and the checkout is back on main. */
async function startedAndLeft(dir: string, id: string): Promise<void> {
  await ok(dir, ["task", "start", id]);
  git(dir, "checkout", "-q", "main");
}

describe("jig spec remove: arguments, closed tasks, unlinking, trash", () => {
  let dir = "";
  const sc = suiteCtx();
  before(async () => {
    dir = taskProject(sc);
  });

  test("a missing id, an invalid id, an unknown flag and an extra argument are refused before anything moves", async () => {
    writeSpec(dir, "ro", item("T-ro"));
    const missing = await jig(dir, ["spec", "remove"]);
    assert.equal(missing.code, 1);
    assert.ok(both(missing).includes("spec remove: missing spec id"));
    const bad = await jig(dir, ["spec", "remove", ".bad"]);
    assert.equal(bad.code, 1);
    assert.ok(both(bad).includes("spec remove: invalid spec id: .bad"));
    const flag = await jig(dir, ["spec", "remove", "ro", "--bogus"]);
    assert.equal(flag.code, 1);
    assert.ok(both(flag).includes("spec remove: unknown argument: --bogus"));
    const extra = await jig(dir, ["spec", "remove", "ro", "beta"]);
    assert.equal(extra.code, 1);
    assert.ok(both(extra).includes("spec remove: unexpected argument: beta"));
    assert.ok(fs.statSync(path.join(dir, ".ai/specs/ro")).isDirectory());
    const ghost = await jig(dir, ["spec", "remove", "ghost"]);
    assert.equal(ghost.code, 1);
    assert.ok(both(ghost).includes("spec remove: no such spec: .ai/specs/ghost"));
  });

  // A symlink at .ai/specs/<id> that resolves outside .ai/specs must never be moved: refuse it instead of trashing a path elsewhere.
  test("a symlink resolving outside .ai/specs is refused", noSymlinks, async (t) => {
    const here = taskProject(t);
    fs.mkdirSync(path.join(here, "outside/evil-target"), { recursive: true });
    fs.mkdirSync(path.join(here, ".ai/specs"), { recursive: true });
    fs.symlinkSync(fs.realpathSync(path.join(here, "outside/evil-target")), path.join(here, ".ai/specs/evil"), "dir");
    const r = await jig(here, ["spec", "remove", "evil"]);
    assert.equal(r.code, 1);
    assert.ok(both(r).includes("spec remove: refusing to move a path outside .ai/specs:"));
    assert.ok(fs.lstatSync(path.join(here, ".ai/specs/evil")).isSymbolicLink());
    assert.ok(fs.statSync(path.join(here, "outside/evil-target")).isDirectory());
  });

  test("a task that is closed, or links to two specs, is kept and its task.md untouched", async () => {
    for (const [id, close, why] of [
      ["cons", consolidate, "consolidated"],
      ["arch", (d: string, t: string) => ok(d, ["task", "archive", t]), "archived"],
      ["aband", (d: string, t: string) => ok(d, ["task", "abandon", t, "--reason", "not needed"]), "abandoned"],
    ] as const) {
      await linked(dir, `s-${id}`, [`T-${id}`], `Spec: .ai/specs/s-${id}/ — Phase 1\n`);
      await close(dir, `T-${id}`);
      const before = taskMd(dir, `T-${id}`);
      const r = await jig(dir, ["spec", "remove", `s-${id}`]);
      assert.equal(r.code, 0, both(r));
      assert.ok(both(r).includes(`kept           T-${id} (${why})`));
      assert.equal(taskMd(dir, `T-${id}`), before, `${why} task's task.md was modified`);
      if (why === "consolidated") assert.equal(status(dir, `T-${id}`), "consolidated");
    }
    writeSpec(dir, "s-c1", item("T-conf"), "# c1\n");
    writeSpec(dir, "s-c2", item("T-conf"), "# c2\n");
    await ok(dir, ["task", "new", "T-conf"]);
    fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-conf/task.md"), "Spec: .ai/specs/s-c1/\nSpec: .ai/specs/s-c2/\n");
    const before = taskMd(dir, "T-conf");
    const conflict = await jig(dir, ["spec", "remove", "s-c1"]);
    assert.equal(conflict.code, 0);
    assert.ok(both(conflict).includes("kept           T-conf (links to more than one spec)"));
    assert.equal(taskMd(dir, "T-conf"), before);
  });

  test("an open task is unlinked and its other lines stay; without the flag nothing is abandoned", async () => {
    writeSpec(dir, "s-unl", item("T-unl"), "# s-unl\n");
    await ok(dir, ["task", "new", "T-unl"]);
    writeFile(dir, ".ai/workspace/tasks/T-unl/task.md", "# T-unl\n\n## Goal\n\nSpec: .ai/specs/s-unl/ — Phase 1\n\n## Scope\n");
    const r = await jig(dir, ["spec", "remove", "s-unl"]);
    assert.equal(r.code, 0);
    assert.ok(both(r).includes("unlinked       T-unl"));
    assert.ok(!both(r).includes("abandoned"));
    assert.equal(taskMd(dir, "T-unl"), "# T-unl\n\n## Goal\n\n\n## Scope\n");
    assert.equal(status(dir, "T-unl"), "active");
  });

  test("--abandon-unstarted abandons a filed-only task before it unlinks, and never one that started", async () => {
    await linked(dir, "s-ab", ["T-ab"]);
    const r = await jig(dir, ["spec", "remove", "s-ab", "--abandon-unstarted"]);
    assert.equal(r.code, 0, both(r));
    // Abandon is reported before unlink: the `Spec:` line is what finds the task, so abandoning first (and unlinking only
    // after it succeeds) is what keeps a failed abandon retryable.
    assert.ok(both(r).includes("abandoned      T-ab (not started)\nunlinked       T-ab"));
    assert.equal(status(dir, "T-ab"), "abandoned");

    await linked(dir, "s-st", ["T-st"], "");
    await startedAndLeft(dir, "T-st");
    fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-st/task.md"), "Spec: .ai/specs/s-st/\n");
    const started = await jig(dir, ["spec", "remove", "s-st", "--abandon-unstarted"]);
    assert.equal(started.code, 0, both(started));
    assert.ok(both(started).includes("unlinked       T-st"));
    assert.ok(!both(started).includes("abandoned"));
    assert.equal(status(dir, "T-st"), "active");
  });

  test("a roadmap id with no workspace here is reported; one that breaks the id grammar is not", async () => {
    writeSpec(dir, "s-nh", item("ghost-task"), "# nh\n");
    const r = await jig(dir, ["spec", "remove", "s-nh"]);
    assert.equal(r.code, 0);
    assert.ok(both(r).includes("not-here       ghost-task (named in the roadmap, no workspace in this checkout)"));
    writeSpec(dir, "s-lead", "- [ ] `-bad` — x\n- [ ] `.bad` — x\n- [ ] `T-9` — x\n", "# lead\n");
    const lead = await jig(dir, ["spec", "remove", "s-lead"]);
    assert.equal(lead.code, 0);
    assert.ok(!both(lead).includes("-bad"));
    assert.ok(!both(lead).includes(".bad"));
    assert.ok(both(lead).includes("not-here       T-9 (named in the roadmap, no workspace in this checkout)"));
  });

  // A symlinked workspace belongs to a different checkout (ADR-0029) and must be skipped entirely: not reported as
  // kept/unlinked, its task.md never touched. Because it is skipped, its roadmap item is reported as a task with no
  // local workspace at all.
  test("a workspace that is a link is skipped and reported as not here", noSymlinks, async (t) => {
    const here = taskProject(t);
    const elsewhere = `${here}.elsewhere`;
    t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
    writeSpec(here, "alpha", item("T-1"));
    fs.mkdirSync(path.join(elsewhere, "T-1"), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, "T-1/task.md"), "# T-1\n\nSpec: .ai/specs/alpha/\n");
    fs.mkdirSync(path.join(here, ".ai/workspace/tasks"), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, "T-1"), path.join(here, ".ai/workspace/tasks/T-1"), "dir");
    const r = await jig(here, ["spec", "remove", "alpha"]);
    assert.equal(r.code, 0, both(r));
    assert.ok(both(r).includes("not-here       T-1 (named in the roadmap, no workspace in this checkout)"));
    assert.ok(!both(r).includes("unlinked       T-1"));
    assert.ok(!both(r).includes("kept           T-1"));
    assert.equal(fs.readFileSync(path.join(elsewhere, "T-1/task.md"), "utf8"), "# T-1\n\nSpec: .ai/specs/alpha/\n");
  });

  // What a task worktree gets now: the owner's whole task directory, one link (ADR-0029 as amended). Every task under it
  // is then a real directory, so the per-task skip would no longer fire.
  test("every task is skipped when the whole task directory is borrowed", noSymlinks, async (t) => {
    const here = taskProject(t);
    const elsewhere = `${here}.elsewhere-tasks`;
    t.after(() => fs.rmSync(elsewhere, { recursive: true, force: true }));
    writeSpec(here, "alpha", item("T-1"));
    fs.mkdirSync(path.join(elsewhere, "T-1"), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, "T-1/task.md"), "# T-1\n\nSpec: .ai/specs/alpha/\n");
    fs.mkdirSync(path.join(here, ".ai/workspace"), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(here, ".ai/workspace/tasks"), "dir");
    const r = await jig(here, ["spec", "remove", "alpha"]);
    assert.equal(r.code, 0, both(r));
    assert.ok(both(r).includes("this checkout borrows its task workspaces"));
    assert.ok(!both(r).includes("unlinked       T-1"));
    assert.equal(fs.readFileSync(path.join(elsewhere, "T-1/task.md"), "utf8"), "# T-1\n\nSpec: .ai/specs/alpha/\n");
  });

  test("the spec goes to trash, and a second removal of the same id the same day gets a suffix", async () => {
    writeSpec(dir, "s-tr", "- [ ] item\n", "# Alpha\nmarker-one\n");
    const first = await jig(dir, ["spec", "remove", "s-tr"]);
    assert.equal(first.code, 0);
    assert.ok(both(first).includes(`moved          .ai/specs/s-tr -> ${trash("s-tr")}`));
    assert.equal(fs.existsSync(path.join(dir, ".ai/specs/s-tr")), false);
    assert.ok(readFile(dir, `${trash("s-tr")}/spec.md`).includes("marker-one"));
    // The same id again, the same day: the second removal must not collide with the first entry already in trash.
    writeSpec(dir, "s-tr", "- [ ] item\n", "# Alpha again\n");
    const second = await jig(dir, ["spec", "remove", "s-tr"]);
    assert.equal(second.code, 0);
    assert.ok(both(second).includes(`moved          .ai/specs/s-tr -> ${trash("s-tr")}-2`));
    assert.ok(fs.statSync(path.join(dir, `${trash("s-tr")}-2`)).isDirectory());
  });

  // spec_links_to compares a spec id as an exact string: "." in an id like "a.b" is no wildcard.
  test("a spec id is compared literally: a.b is not axb", async () => {
    for (const id of ["a.b", "axb", "ayb", "c.d", "other"]) writeSpec(dir, id, "- [ ] item\n", `# ${id}\n`);
    await ok(dir, ["task", "new", "T-decoy"]);
    fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-decoy/task.md"), "Spec: .ai/specs/axb/\nSpec: .ai/specs/ayb/\n");
    const r = await jig(dir, ["spec", "remove", "a.b"]);
    assert.equal(r.code, 0);
    // Neither of T-decoy's links names a.b, so it is no part of this removal: not kept, not unlinked, not mentioned.
    assert.ok(!both(r).includes("T-decoy"));

    await ok(dir, ["task", "new", "T-conflict"]);
    fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-conflict/task.md"), "Spec: .ai/specs/c.d/\nSpec: .ai/specs/other/\n");
    const before = taskMd(dir, "T-conflict");
    const real = await jig(dir, ["spec", "remove", "c.d"]);
    assert.equal(real.code, 0);
    assert.ok(both(real).includes("kept           T-conflict (links to more than one spec)"));
    assert.equal(taskMd(dir, "T-conflict"), before);
  });
});

test("a project that jig init has not been run in is refused", (t) => {
  return jig(plainRepo(t), ["spec", "remove", "alpha"]).then((r) => {
    assert.equal(r.code, 1);
    assert.ok(both(r).includes("not initialised"));
  });
});

/** The four tasks of the plan scenarios: kept (consolidated), unlinked (started, left), abandoned (filed only), and a roadmap id with none. */
async function planProject(t: TestCtx): Promise<string> {
  const dir = taskProject(t);
  writeSpec(dir, "alpha", "- [ ] `T-kept` — item\n- [ ] `T-unlink` — item\n- [ ] `T-abandon` — item\n- [ ] `ghost` — item\n");
  const spec = "Spec: .ai/specs/alpha/\n";
  await ok(dir, ["task", "new", "T-kept"]);
  fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-kept/task.md"), spec);
  await consolidate(dir, "T-kept");
  await ok(dir, ["task", "new", "T-unlink"]);
  await startedAndLeft(dir, "T-unlink");
  fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-unlink/task.md"), spec);
  await ok(dir, ["task", "new", "T-abandon"]);
  fs.appendFileSync(path.join(dir, ".ai/workspace/tasks/T-abandon/task.md"), spec);
  return dir;
}

test("--dry-run reports the plan in the real order and changes nothing", async (t) => {
  const dir = await planProject(t);
  const before = snapshotAi(dir);
  const r = await jig(dir, ["spec", "remove", "alpha", "--dry-run", "--abandon-unstarted"]);
  assert.equal(r.code, 0, both(r));
  const text = both(r);
  assert.ok(text.includes("kept           T-kept (consolidated)"));
  assert.ok(text.includes("would-unlink   T-unlink"));
  assert.ok(text.includes("would-unlink   T-abandon"));
  assert.ok(text.includes("would-abandon  T-abandon (not started)"));
  assert.ok(!text.includes("would-abandon  T-unlink"));
  // would-abandon is reported before would-unlink for the same task, as in the real order.
  assert.ok(text.includes("would-abandon  T-abandon (not started)\nwould-unlink   T-abandon"));
  assert.ok(text.includes("not-here       ghost (named in the roadmap, no workspace in this checkout)"));
  assert.ok(text.includes(`would-move     .ai/specs/alpha -> .ai/runtime/trash/${PINNED_DAY}/spec-alpha`));
  // Everything the dry run promises: the spec, the workspaces and the trash it must not move anything into.
  assert.deepEqual(snapshotAi(dir), before);
  assert.ok(fs.statSync(path.join(dir, ".ai/specs/alpha")).isDirectory());
});

test("a removal reports and applies every task state in one call", async (t) => {
  const dir = await planProject(t);
  const kept = taskMd(dir, "T-kept");
  const r = await jig(dir, ["spec", "remove", "alpha", "--abandon-unstarted"]);
  assert.equal(r.code, 0, both(r));
  const text = both(r);
  assert.ok(text.includes("kept           T-kept (consolidated)"));
  assert.ok(text.includes("unlinked       T-unlink"));
  assert.ok(text.includes("unlinked       T-abandon"));
  assert.ok(text.includes("abandoned      T-abandon (not started)"));
  assert.ok(!text.includes("abandoned      T-unlink"));
  assert.ok(text.includes("abandoned      T-abandon (not started)\nunlinked       T-abandon"));
  assert.ok(text.includes("not-here       ghost (named in the roadmap, no workspace in this checkout)"));
  assert.ok(text.includes(`moved          .ai/specs/alpha -> .ai/runtime/trash/${PINNED_DAY}/spec-alpha`));
  assert.equal(taskMd(dir, "T-kept"), kept);
  assert.ok(!taskMd(dir, "T-unlink").includes("Spec:"));
  assert.ok(!taskMd(dir, "T-abandon").includes("Spec:"));
  assert.equal(status(dir, "T-kept"), "consolidated");
  assert.equal(status(dir, "T-unlink"), "active");
  assert.equal(status(dir, "T-abandon"), "abandoned");
  assert.equal(fs.existsSync(path.join(dir, ".ai/specs/alpha")), false);
  assert.ok(fs.statSync(path.join(dir, `.ai/runtime/trash/${PINNED_DAY}/spec-alpha`)).isDirectory());
});

// When `task abandon` itself fails, spec remove dies before the Spec: line is dropped: abandon runs before unlink, so a
// failed abandon can never turn into an unlink nothing can find again. Forced with a read-only workspace directory.
test("a failed abandon leaves the Spec: line and the spec, and the removal can be retried", readOnlyDirs, async (t) => {
  const dir = taskProject(t);
  await linked(dir, "alpha", ["T-1"]);
  const ws = path.join(dir, ".ai/workspace/tasks/T-1");
  fs.chmodSync(ws, 0o555);
  const failed = await jig(dir, ["spec", "remove", "alpha", "--abandon-unstarted"]).finally(() => fs.chmodSync(ws, 0o755));
  assert.equal(failed.code, 1);
  assert.ok(both(failed).includes("spec remove: could not abandon T-1; the spec was not moved"));
  assert.ok(taskMd(dir, "T-1").includes("Spec: .ai/specs/alpha/"));
  assert.equal(status(dir, "T-1"), "active");
  assert.ok(fs.statSync(path.join(dir, ".ai/specs/alpha")).isDirectory());

  // Retried once the directory is writable again: the Spec: line still finds the task, and this time it goes through.
  const retry = await jig(dir, ["spec", "remove", "alpha", "--abandon-unstarted"]);
  assert.equal(retry.code, 0, both(retry));
  assert.ok(both(retry).includes("abandoned      T-1 (not started)"));
  assert.equal(status(dir, "T-1"), "abandoned");
  assert.equal(fs.existsSync(path.join(dir, ".ai/specs/alpha")), false);
});
