// A linked-source stub (`.ai/knowledge/sources/<name>.md`, made by `jig knowledge new --source`) is handed to the agent as
// its source path, with `linked by <id>` naming the stub: in `resolve` (required, catalog), in the stateless `matched:`
// form and in `--format paths`. A stub still `proposed` is invisible like any proposed document unless `--all`.
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): resolve_never_lists_a_proposed_source_stub through
// stateless_format_paths_shows_the_source_path (the stub's source in every form). Rests on ADR-0014 (amended: linked
// sources reach agents), ADR-0016 (proposed knowledge) and ADR-0036. The stubs are made and accepted by the port's own
// `jig knowledge`, in a real repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { context, git, jigRepo, labelled, put, rawDoc } from "./context-project-helpers.ts";
import { ok } from "./task-helpers.ts";
import type { TestCtx } from "./task-helpers.ts";

const STUB = ".ai/knowledge/sources/style.md";
const resolve = (dir: string, ...args: string[]): ReturnType<typeof context> => context(dir, ["resolve", "--no-task", ...args], { stdin: "" });

/** A repository with docs/style.md committed and a proposed stub `convention-style` of it in the domain `stubdomain`. */
async function proposedStub(t: TestCtx): Promise<string> {
  const dir = jigRepo(t);
  put(dir, "docs/style.md", "# style\n");
  git(dir, "add", "docs/style.md");
  git(dir, "commit", "-q", "-m", "add docs/style.md");
  await ok(dir, ["knowledge", "new", "convention", "style", "--source", "docs/style.md", "--proposed", "--domains", "stubdomain"]);
  return dir;
}

test("a proposed stub is never listed and not selectable by id; --all lists and selects its source, never the stub", async (t) => {
  const dir = await proposedStub(t);
  const catalog = await resolve(dir, "--catalog", "--domains", "stubdomain", "--files", "-");
  assert.equal(catalog.code, 0, catalog.err);
  assert.doesNotMatch(catalog.out, /docs\/style\.md|sources\/style\.md/);
  const byId = await resolve(dir, "--ids", "convention-style", "--files", "-");
  assert.deepEqual([byId.code, byId.err], [1, "jig: error: context: no active document with id: convention-style\n"]);
  const all = await resolve(dir, "--catalog", "--all", "--domains", "stubdomain", "--files", "-");
  assert.deepEqual(labelled(all.out, "catalog"), ["catalog:   docs/style.md  [convention-style] (no summary)"]);
  const allIds = await resolve(dir, "--ids", "convention-style", "--all", "--files", "-");
  assert.deepEqual(labelled(allIds.out, "required"), ["required:  docs/style.md  (id: convention-style; linked by convention-style)"]);
  assert.doesNotMatch(all.out + allIds.out, /sources\/style\.md/);
});

test("the stateless form shows nothing of a proposed stub, and its source once the stub is hand-edited to active", async (t) => {
  const dir = await proposedStub(t);
  const before = await context(dir, ["--no-task", "--domains", "stubdomain", "--files", "-"]);
  assert.doesNotMatch(before.out, /docs\/style\.md/);
  const file = path.join(dir, STUB);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^status: proposed/m, "status: active"));
  const after = await context(dir, ["--no-task", "--domains", "stubdomain", "--files", "-"]);
  assert.deepEqual(labelled(after.out, "matched"), ["matched:   docs/style.md  (domains: stubdomain; linked by convention-style)"]);
  const catalog = await resolve(dir, "--catalog", "--domains", "stubdomain", "--files", "-");
  assert.deepEqual(labelled(catalog.out, "catalog"), ["catalog:   docs/style.md  [convention-style] (no summary)"]);
  assert.doesNotMatch(after.out + catalog.out, /sources\/style\.md/);
});

test("an accepted stub is selected to its source by id, by its paths, by a document that requires it, and in the paths form", async (t) => {
  const dir = await proposedStub(t);
  await ok(dir, ["knowledge", "accept", "convention-style"]);
  const byId = await resolve(dir, "--ids", "convention-style", "--files", "-");
  assert.deepEqual(labelled(byId.out, "required"), ["required:  docs/style.md  (id: convention-style; linked by convention-style)"]);
  const paths = await context(dir, ["--no-task", "--domains", "stubdomain", "--files", "-", "--format", "paths"]);
  assert.ok(paths.out.split("\n").includes("docs/style.md"), paths.out);
  assert.doesNotMatch(paths.out, /sources\/style\.md/);
  rawDoc(dir, "features/needer.md", "id: feature-needer", "type: feature", "status: active", "load: always", "requires: [convention-style]");
  const needed = await resolve(dir, "--files", "-");
  assert.ok(labelled(needed.out, "required").includes("required:  docs/style.md  (requires: feature-needer; linked by convention-style)"), needed.out);
  fs.rmSync(path.join(dir, ".ai/knowledge/features/needer.md"));
  await ok(dir, ["knowledge", "paths", "add", "convention-style", "docs/**"]);
  const viaPaths = await resolve(dir, "--files", "docs/other.md");
  assert.deepEqual(labelled(viaPaths.out, "required"), ["required:  docs/style.md  (paths: docs/**; linked by convention-style)"]);
});

test("an ADR stub made without paths surfaces in the catalog only, never as required", async (t) => {
  const dir = jigRepo(t);
  put(dir, "docs/adr/0099-thing.md", "# adr\n");
  git(dir, "add", "docs/adr/0099-thing.md");
  git(dir, "commit", "-q", "-m", "add adr source");
  await ok(dir, ["knowledge", "new", "adr", "thing", "--source", "docs/adr/0099-thing.md", "--proposed", "--domains", "stubdomain"]);
  await ok(dir, ["knowledge", "accept", "adr-thing"]);
  const r = await resolve(dir, "--catalog", "--domains", "stubdomain", "--files", "-");
  assert.equal(r.code, 0, r.err);
  assert.match(labelled(r.out, "catalog")[0] as string, /^catalog: {3}docs\/adr\/0099-thing\.md {2}\[adr-thing\]/);
  assert.deepEqual(labelled(r.out, "required"), []);
});
