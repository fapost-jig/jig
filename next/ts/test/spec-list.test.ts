// `jig spec list` in its text form and the check that a spec is not knowledge: the first test file rewritten to the new kind
// (convention-test-layers), from spec-list-text.test.ts. The roadmap's counters are tried on texts (layer 1: data in,
// answer out); `listRows` and `listText` on a repository built once for the file and copied for each test, through a core
// context (layer 2: test/kit.ts); what the CLI itself says — the usage, the unknown subcommand, `help`, the refusal of an
// argument, one real run — is in test/scenario/spec.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { knowledgeCheck } from "../src/core/knowledge/check.ts";
import { resolveContext } from "../src/core/context/resolve.ts";
import { listRows, listText } from "../src/core/spec/list.ts";
import { bytesOf } from "../src/core/spec/out.ts";
import { phaseCounts, progressLine, specTitle } from "../src/core/spec/roadmap.ts";
import { coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { CoreCtx } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";

const NONE = new Set<string>();

/**
 * The counts of a roadmap as `spec list` words them. The core reads a roadmap as a byte string, one character per byte
 * (core/spec/out.ts), so the em dash of a filed item is the three bytes it is on disk.
 */
const progress = (roadmap: string): string => progressLine(phaseCounts(bytesOf(roadmap), NONE, true), NONE);

describe("spec list: what a roadmap's counters say", () => {
  test("the title is the first heading's text; a later heading and the body are not it", () => {
    assert.equal(specTitle("# Flow Idea\n\nSome body text.\n\n# Ignored Second Heading\n"), "Flow Idea");
    assert.equal(specTitle("Some text\n\n#  Spaced   \n"), "Spaced   ");
    assert.equal(specTitle("no heading here\n#nospace\n"), "");
  });

  test("done counts the lower-case x and the capital X; numbered lines are no checkbox; a plain item counts toward the total only", () => {
    const roadmap = ["1. Wave one", "2. Wave two", "- [x] `T-1` shipped task", "- [X] `T-2` shipped task, capital X", "- [ ] `T-3` - filed task", "- [ ] fog: uncertain direction", "- [ ] plain unchecked item", ""].join("\n");
    assert.equal(progress(roadmap), "roadmap 2/5 done, 1 filed, fog 1");
  });

  test("an unchecked item is filed only when a backticked valid task id is followed by a dash separator", () => {
    const roadmap = ["- [ ] `t2` — goal one", "- [ ] `t3` - goal two", "- [ ] `jig-consolidate` checks the item", "- [ ] `jig spec remove` with flags", ""].join("\n");
    // t2 (em dash) and t3 (hyphen) are filed; jig-consolidate has no dash separator and `jig spec remove` is no valid id.
    assert.equal(progress(roadmap), "roadmap 0/4 done, 2 filed, fog 0");
  });

  test("a roadmap without an item counts nothing, and a checked item of a merged task is not 'merged but unchecked'", () => {
    assert.equal(progress("# Roadmap\n\nProse only.\n"), "roadmap 0/0 done, 0 filed, fog 0");
    assert.equal(progress("- [x] `T-1` — done\n"), "roadmap 1/1 done, 0 filed, fog 0");
  });
});

describe("spec list: the rows and the text, on a repository", () => {
  // One repository on `main` with one commit and no Jig in it, built once for the file; each test gets a copy.
  const repo = repoOnce("plain-repo", (t) => {
    const dir = tmpDir(t);
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, "README.md", "# fixture\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    return dir;
  });
  const spec = (dir: string, id: string, specMd: string | undefined, roadmapMd: string | undefined): void => {
    fs.mkdirSync(path.join(dir, ".ai", "specs", id), { recursive: true });
    if (specMd !== undefined) writeFile(dir, `.ai/specs/${id}/spec.md`, specMd);
    if (roadmapMd !== undefined) writeFile(dir, `.ai/specs/${id}/roadmap.md`, roadmapMd);
  };
  /** What `listText` writes to standard output, and what it asked git. */
  const text = async (ctx: CoreCtx): Promise<string> => {
    let out = "";
    await listText(ctx, { out: (b) => (out += b), err: () => assert.fail("spec list wrote to stderr") });
    return out;
  };

  test("a project with no .ai/specs lists nothing", async (t) => {
    const ctx = coreCtx(repo(t));
    assert.deepEqual(await listRows(ctx), []);
    assert.equal(await text(ctx), "");
  });

  test("a complete spec reports the title of its first heading and the counts of its roadmap", async (t) => {
    const dir = repo(t);
    spec(dir, "idea-flow", "# Flow Idea\n\nSome body text.\n\n# Ignored Second Heading\n", ["- [x] `T-1` shipped task", "- [X] `T-2` shipped task, capital X", "- [ ] `T-3` - filed task", "- [ ] fog: uncertain direction", "- [ ] plain unchecked item", ""].join("\n"));
    const ctx = coreCtx(dir);
    assert.deepEqual(await listRows(ctx), [["idea-flow", "Flow Idea", "roadmap 2/5 done, 1 filed, fog 1"]]);
    assert.equal(await text(coreCtx(dir)), "idea-flow   Flow Idea   roadmap 2/5 done, 1 filed, fog 1\n");
  });

  test("the id and title columns are padded to the widest, three spaces apart", async (t) => {
    const dir = repo(t);
    spec(dir, "id1", "# AAAA\n", "- [x] `T-1` done\n");
    spec(dir, "i", "# BB\n", "- [x] one\n- [X] two\n");
    const out = await text(coreCtx(dir));
    assert.ok(out.includes("id1   AAAA   roadmap 1/1 done, 0 filed, fog 0\n"), out);
    assert.ok(out.includes("i     BB     roadmap 2/2 done, 0 filed, fog 0\n"), out);
  });

  test("a spec without a roadmap, without a spec.md, or without either is incomplete and names what is missing", async (t) => {
    const dir = repo(t);
    spec(dir, "no-roadmap", "# Idea A\n", undefined);
    spec(dir, "no-spec", undefined, "- [ ] item\n");
    spec(dir, "neither", undefined, undefined);
    assert.deepEqual(await listRows(coreCtx(dir)), [
      ["neither", "-", "incomplete (no spec.md, roadmap.md)"],
      ["no-roadmap", "Idea A", "incomplete (no roadmap.md)"],
      ["no-spec", "-", "incomplete (no spec.md)"],
    ]);
    assert.equal(await text(coreCtx(dir)), "neither      -        incomplete (no spec.md, roadmap.md)\nno-roadmap   Idea A   incomplete (no roadmap.md)\nno-spec      -        incomplete (no spec.md)\n");
  });

  test("a spec.md with no heading has the title '-'", async (t) => {
    const dir = repo(t);
    spec(dir, "untitled", "Just prose, no heading.\n", "- [ ] item\n");
    assert.deepEqual(await listRows(coreCtx(dir)), [["untitled", "-", "roadmap 0/1 done, 0 filed, fog 0"]]);
  });

  test("a directory with an invalid id and a plain file are skipped", async (t) => {
    const dir = repo(t);
    spec(dir, "idea-a", "# Idea A\n", "- [x] done\n");
    fs.mkdirSync(path.join(dir, ".ai", "specs", ".hidden"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".ai", "specs", "-x"), { recursive: true });
    writeFile(dir, ".ai/specs/readme.txt", "not a spec dir\n");
    assert.equal(await text(coreCtx(dir)), "idea-a   Idea A   roadmap 1/1 done, 0 filed, fog 0\n");
  });

  test("a tab in a title is a space, so the rows stay tab-separated for the callers that split them", async (t) => {
    const dir = repo(t);
    spec(dir, "tabbed", "# One\tTwo\n", "- [ ] item\n");
    assert.deepEqual(await listRows(coreCtx(dir)), [["tabbed", "One Two", "roadmap 0/1 done, 0 filed, fog 0"]]);
  });

  test("however many specs there are, git is asked the same number of times", async (t) => {
    const one = repo(t);
    spec(one, "a", "# A\n", "- [ ] item\n");
    const few = coreCtx(one);
    await listRows(few);
    const many = repo(t);
    for (const id of ["a", "b", "c", "d", "e", "f"]) spec(many, id, `# ${id}\n`, "- [x] done\n- [ ] more\n");
    const lots = coreCtx(many);
    assert.equal((await listRows(lots)).length, 6);
    assert.deepEqual(lots.gitCalls, few.gitCalls, "listing more specs started more git processes");
  });
});

describe("a spec is not knowledge", () => {
  // The three global documents, a config, a git repository: what `jig knowledge check` needs of a project.
  const project = repoOnce("knowledge-project", (t) => {
    const dir = makeProject(tmpDir(t), "git.base_branch: main\n");
    for (const g of ["GLOSSARY.md", "ARCHITECTURE.md", "RULES.md"]) writeFile(dir, `.ai/knowledge/${g}`, `# ${g}\n`);
    return dir;
  });

  test("knowledge check passes and the context catalog never names .ai/specs", async (t) => {
    const dir = project(t);
    writeFile(dir, ".ai/specs/idea-a/spec.md", "# Idea A\n");
    writeFile(dir, ".ai/specs/idea-a/roadmap.md", "- [ ] item\n");
    const ctx = coreCtx(dir);
    let said = "";
    const out = { out: (s: string) => void (said += s), err: (s: string) => void (said += s) };
    assert.equal(await knowledgeCheck(ctx, [], out), 0, said);
    said = "";
    const none = { task: "", taskNamed: false, noTask: true, stage: "", files: "", domains: "", topics: "", ids: "", catalog: true, all: false };
    assert.equal(await resolveContext(ctx, none, out), 0, said);
    assert.ok(said.includes("global:"), `the catalog says nothing at all: ${said}`);
    assert.ok(!said.includes(".ai/specs"), said);
  });
});
