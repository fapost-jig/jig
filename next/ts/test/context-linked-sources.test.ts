// A linked-source stub whose source is gone, swapped for a link, or under a link; the acknowledgement of a source in its
// stub's place; and the catalog that lists a project-wide document (no `domains`, no `paths`).
//
// Moved from tests/context.t.sh (task bash-tests-to-ts-7): resolve_catalog_shows_missing_source through
// stateless_dies_when_a_matched_stub_source_is_missing, the symlinked-source tests, acknowledge_*_stub_source,
// pending_tracks_the_source, stateless_all_resolves_a_proposed_stub, resolve_catalog_* (project-wide). Rests on ADR-0014
// (amended: linked sources reach agents), ADR-0015 (the ledger) and ADR-0016 (proposed knowledge). The stubs are made and
// accepted by the port's own `jig knowledge`, in a real repository; a source that is a link needs the privilege to make one.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { context, git, jigRepo, labelled, put, rawDoc } from "./context-project-helpers.ts";
import { SOURCE, STUB, acceptedStub, blobHash, proposedStub } from "./context-stub-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";
import { ok } from "./task-helpers.ts";
import { tmpDir } from "./helpers.ts";
import { sourceReadable } from "../src/core/storage/knowledge.ts";

const resolve = (dir: string, ...args: string[]): ReturnType<typeof context> => context(dir, ["resolve", "--no-task", ...args], { stdin: "" });
const MISSING = "jig: error: context: .ai/knowledge/sources/style.md is selected but its source docs/style.md is missing; fix the link or reject the stub\n";
const LEDGER = (dir: string): string => path.join(dir, ".ai/workspace/tasks/T-1/context");

test("a selected stub whose source is gone is fatal, in every form that selects it; an unselected one is only noted in the catalog", async (t) => {
  const dir = await acceptedStub(t);
  fs.rmSync(path.join(dir, SOURCE));
  const catalog = await resolve(dir, "--catalog", "--domains", "stubdomain", "--files", "-");
  assert.equal(catalog.code, 0, catalog.err);
  assert.deepEqual(labelled(catalog.out, "catalog"), [`catalog:   ${STUB}  [convention-style] missing source: ${SOURCE}`]);
  const unselected = await resolve(dir, "--files", "-");
  assert.equal(unselected.code, 0, unselected.err);
  assert.doesNotMatch(unselected.out, /docs\/style\.md/);
  const byId = await resolve(dir, "--ids", "convention-style", "--files", "-");
  assert.deepEqual([byId.code, byId.out, byId.err], [1, "", MISSING]);
  const stateless = await context(dir, ["--no-task", "--domains", "stubdomain", "--files", "-"]);
  assert.deepEqual([stateless.code, stateless.out, stateless.err], [1, "", MISSING]);
  await ok(dir, ["knowledge", "paths", "add", "convention-style", "docs/**"]);
  const byPaths = await resolve(dir, "--files", "docs/other.md");
  assert.deepEqual([byPaths.code, byPaths.out, byPaths.err], [1, "", MISSING]);
});

test("a source swapped for a link, or under a directory that leaves the repository, is missing; one under a link inside it is followed", noSymlinks, async (t) => {
  const dir = await acceptedStub(t);
  const outside = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "jig-outside-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, "style.md"), "# style\n");
  await ok(dir, ["task", "new", "T-1"]);
  // the file itself swapped for a link to a file outside
  fs.rmSync(path.join(dir, SOURCE));
  fs.symlinkSync(path.join(outside, "style.md"), path.join(dir, SOURCE));
  const catalog = await resolve(dir, "--catalog", "--domains", "stubdomain", "--files", "-");
  assert.equal(catalog.code, 0, catalog.err);
  assert.ok(catalog.out.includes("[convention-style] missing source: docs/style.md"), catalog.out);
  const byId = await resolve(dir, "--ids", "convention-style", "--files", "-");
  assert.deepEqual([byId.code, byId.err], [1, MISSING]);
  const ack = await context(dir, ["acknowledge", "--task", "T-1", "--files", SOURCE]);
  assert.deepEqual([ack.code, ack.out, ack.err.split("\n")[0]], [1, "", "context acknowledge: no such document: docs/style.md"]);
  assert.equal(fs.existsSync(LEDGER(dir)), false);
  // its directory a link to a directory outside
  fs.rmSync(path.join(dir, SOURCE));
  fs.rmSync(path.join(dir, "docs"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, "docs"));
  const under = await resolve(dir, "--ids", "convention-style", "--files", "-");
  assert.deepEqual([under.code, under.err], [1, MISSING]);
  // its directory a link to a directory inside the repository
  fs.rmSync(path.join(dir, "docs"));
  put(dir, "real/style.md", "# style\n");
  fs.symlinkSync("real", path.join(dir, "docs"));
  const inside = await resolve(dir, "--ids", "convention-style", "--files", "-");
  assert.equal(inside.code, 0, inside.err);
  assert.deepEqual(labelled(inside.out, "required"), ["required:  docs/style.md  (id: convention-style; linked by convention-style)"]);
  assert.doesNotMatch(inside.out, /missing/);
  const insideCatalog = await resolve(dir, "--catalog", "--domains", "stubdomain", "--files", "-");
  assert.deepEqual(labelled(insideCatalog.out, "catalog"), ["catalog:   docs/style.md  [convention-style] (no summary)"]);
});

test("the stateless form with --all resolves a proposed stub to its source", async (t) => {
  const dir = await proposedStub(t);
  const r = await context(dir, ["--no-task", "--all", "--domains", "stubdomain", "--files", "-"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(labelled(r.out, "matched"), ["matched:   docs/style.md  (domains: stubdomain; linked by convention-style)"]);
});

test("the source of an accepted stub is acknowledged in its place, with the hash of the source; a still proposed stub's is refused", async (t) => {
  const proposed = await proposedStub(t);
  await ok(proposed, ["task", "new", "T-1"]);
  const refused = await context(proposed, ["acknowledge", "--task", "T-1", "--files", SOURCE]);
  assert.deepEqual([refused.code, refused.out], [1, ""]);
  assert.match(refused.err, /^context acknowledge: not a knowledge document or a linked source: docs\/style\.md$/m);
  await ok(proposed, ["knowledge", "accept", "convention-style"]);
  const accepted = await context(proposed, ["acknowledge", "--task", "T-1", "--files", SOURCE]);
  assert.equal(accepted.code, 0, accepted.err);
  assert.equal(fs.readFileSync(LEDGER(proposed), "utf8"), `${blobHash(proposed, SOURCE)}\t${SOURCE}\t-\n`);
});

test("pending tracks the source: editing it reopens the acknowledgement, editing the stub's metadata does not", async (t) => {
  const dir = await acceptedStub(t);
  // `load: always` keeps the stub required whatever the selectors, so only the ledger hash is under test
  const stub = path.join(dir, STUB);
  fs.writeFileSync(stub, fs.readFileSync(stub, "utf8").replace(/^source_hash:.*$/m, (m) => `${m}\nload: always`));
  await ok(dir, ["task", "new", "T-1"]);
  const ack = (): ReturnType<typeof context> => context(dir, ["acknowledge", "--task", "T-1", "--files", SOURCE]);
  const pending = async (): Promise<string> => (await context(dir, ["pending", "--task", "T-1"])).out;
  assert.equal((await ack()).code, 0);
  assert.doesNotMatch(await pending(), /docs\/style\.md/);
  fs.appendFileSync(path.join(dir, SOURCE), "extra rule\n");
  assert.match(await pending(), /docs\/style\.md/);
  assert.equal((await ack()).code, 0);
  fs.writeFileSync(stub, fs.readFileSync(stub, "utf8").replace(/^source_hash:.*$/m, (m) => `${m}\nsummary: "updated summary"`));
  assert.doesNotMatch(await pending(), /docs\/style\.md/);
});

test("the catalog lists a project-wide document, whatever domains were entered, and not one with paths only or one still proposed", async (t) => {
  const dir = jigRepo(t);
  rawDoc(dir, "conventions/team.md", "id: convention-team", "type: convention", "status: active", 'summary: "How the team writes code."');
  rawDoc(dir, "conventions/api.md", "id: convention-api", "type: convention", "status: active", "paths:", '  - "src/api/**"');
  rawDoc(dir, "conventions/draft.md", "id: convention-draft", "type: convention", "status: proposed");
  const taskless = await resolve(dir, "--catalog", "--files", "-");
  assert.equal(taskless.code, 0, taskless.err);
  assert.deepEqual(labelled(taskless.out, "catalog"), ["catalog:   .ai/knowledge/conventions/team.md  [convention-team] How the team writes code."]);
  assert.deepEqual(labelled(taskless.out, "required").filter((l) => l.includes("team.md")), []);
  assert.doesNotMatch(taskless.out, /convention-api|convention-draft/);
  const entered = await context(dir, ["resolve", "--domains", "payments", "--catalog"]);
  assert.ok(labelled(entered.out, "catalog").includes("catalog:   .ai/knowledge/conventions/team.md  [convention-team] How the team writes code."), entered.out);
});

test("an accepted team ADR linked as a source, with no domains, is in the catalog", async (t) => {
  const dir = jigRepo(t);
  put(dir, "docs/adr/0001-team.md", "# adr\n");
  git(dir, "add", "docs/adr/0001-team.md");
  git(dir, "commit", "-q", "-m", "add team adr");
  await ok(dir, ["knowledge", "new", "adr", "0001-team", "--source", "docs/adr/0001-team.md", "--proposed"]);
  await ok(dir, ["knowledge", "accept", "adr-0001-team"]);
  const r = await resolve(dir, "--catalog", "--files", "-");
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(labelled(r.out, "catalog"), ["catalog:   docs/adr/0001-team.md  [adr-0001-team] (no summary)"]);
});

/** Whether the file system under `dir` treats `Probe` and `probe` as one name. */
function ignoresCase(dir: string): boolean {
  const probe = path.join(dir, "CaseProbe");
  fs.mkdirSync(probe);
  try {
    return fs.existsSync(path.join(dir, "caseprobe"));
  } finally {
    fs.rmdirSync(probe);
  }
}

test("a source under a linked directory whose target is written in another case is read; one that leads out of the repository is not", noSymlinks, (t) => {
  const dir = tmpDir(t);
  if (!ignoresCase(dir)) {
    t.skip("the file system tells names apart by case, so there is no target written in another case");
    return;
  }
  // `docs` is a link to an absolute path whose every segment, the repository's own directory included, is written in the other
  // case: the file system finds the directory, and its physical path comes back in the case it has on disk.
  fs.mkdirSync(path.join(dir, "Real"));
  fs.writeFileSync(path.join(dir, "Real", "style.md"), "# style\n");
  const shouted = path.join(path.dirname(dir), path.basename(dir).toUpperCase(), "REAL");
  assert.ok(fs.existsSync(path.join(shouted, "style.md")), "the probe: the other spelling reaches the file");
  fs.symlinkSync(shouted, path.join(dir, "docs"), "dir");
  assert.equal(sourceReadable({ root: dir }, "docs/style.md"), true);
  // The negative control: a link out of the repository is still refused.
  const outside = tmpDir(t);
  fs.writeFileSync(path.join(outside, "secret.md"), "# secret\n");
  fs.symlinkSync(outside, path.join(dir, "leak"), "dir");
  assert.equal(sourceReadable({ root: dir }, "leak/secret.md"), false);
});
