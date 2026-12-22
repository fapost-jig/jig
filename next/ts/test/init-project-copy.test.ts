// `jig init` run by a project's own copy of Jig (`.ai/scripts/jig init`): the copy is no framework checkout, so the source is
// the one the manifest records, else the global framework (core/install/source.ts, shared with `jig upgrade`), and it is taken
// only at the project's own version, so that the manifest never names a version the files are not. The core's `cmdInit` over a
// project installed once; `ctx.lib` is the project's copy, which is what makes it an installed copy and not this checkout.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { cmdInit } from "../src/core/install/init.ts";
import { JigError } from "../src/core/errors.ts";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { commitAll, copyFramework, copyProject, coreCtx, git, prototype, releaseSource, writeBundlePlaceholder, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const RUNNING = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8").trim();
const LINE = ".claude/worktrees/";

/** Built once: a released framework and a project installed from it. A test that wants a global framework puts `src` on PATH. */
async function world(t: TestCtx): Promise<{ dir: string; src: string }> {
  const built = await prototype<Promise<string>>("init-project-copy", async (bt) => {
    const src = tmpDir(bt, "jig-init-src-");
    copyFramework(src);
    writeBundlePlaceholder(src);
    releaseSource(src);
    const dir = tmpDir(bt, "jig-init-project-");
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, "README.md", "# a project\n");
    commitAll(dir, "init");
    await cmdInit({ ctx: coreCtx(dir), args: ["--from", src], cwd: dir, out: { out: () => undefined, err: () => undefined } });
    commitAll(dir, "jig init");
    return JSON.stringify({ dir, src });
  });
  const w = JSON.parse(built) as { dir: string; src: string };
  return { ...w, dir: copyProject(t, w.dir) };
}

const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
const header = (dir: string, key: string): string => new RegExp(`^${key.replace(".", "\\.")}: (.*)$`, "m").exec(read(dir, ".ai/manifest"))?.[1] ?? "";

function setHeader(dir: string, key: string, value: string): void {
  writeFile(dir, ".ai/manifest", read(dir, ".ai/manifest").replace(new RegExp(`^${key.replace(".", "\\.")}: .*$`, "m"), `${key}: ${value}`));
}

/** Take the template's line out of .gitignore and commit the project as it stands. */
function dropLine(dir: string): void {
  writeFile(dir, ".gitignore", read(dir, ".gitignore").replace(`${LINE}\n`, ""));
  commitAll(dir, "fixture");
}

/** `.ai/scripts/jig init <args>` in `dir`, with `global`'s jig the only one on PATH (none when left out). */
async function initByCopy(dir: string, global?: string, args: readonly string[] = []): Promise<{ out: string; refused: string }> {
  const env = { PATH: global === undefined ? "" : path.join(global, "scripts") };
  const ctx = { ...coreCtx(dir, { env }), lib: path.join(dir, ".ai", "scripts", "lib") };
  let out = "";
  try {
    const code = await cmdInit({ ctx, args, cwd: dir, out: { out: (s) => (out += s), err: (s) => (out += s) } });
    assert.equal(code, 0, out);
  } catch (e) {
    if (!(e instanceof JigError)) throw e;
    return { out, refused: e.message };
  }
  return { out, refused: "" };
}

/** Everything a refusal must leave as it was. */
const snapshot = (dir: string): string[] => [read(dir, ".gitignore"), read(dir, ".ai/manifest"), git(dir, "status", "--porcelain", "--untracked-files=all")];

describe("init-project-copy", SIDE_BY_SIDE, () => {
  test("a repeated init from the project's copy puts a missing .gitignore line back, taking the recorded source", async (t) => {
    const { dir, src } = await world(t);
    dropLine(dir);
    const recorded = header(dir, "jig.source");
    const r = await initByCopy(dir);
    assert.equal(r.refused, "");
    assert.match(r.out, /, 0 conflict\(s\)/);
    assert.equal(read(dir, ".gitignore").split("\n").filter((l) => l === LINE).length, 1);
    assert.equal(header(dir, "jig.version"), RUNNING);
    assert.equal(header(dir, "jig.source"), recorded);
    assert.equal(recorded, src.replaceAll("\\", "/"));
  });

  test("a recorded source that is not on this machine leaves the global framework to answer, recorded as `global`", async (t) => {
    const { dir, src } = await world(t);
    setHeader(dir, "jig.source", "/nonexistent/someone-else/jig");
    dropLine(dir);
    const byGlobal = await initByCopy(dir, src);
    assert.equal(byGlobal.refused, "");
    assert.match(read(dir, ".gitignore"), /^\.claude\/worktrees\/$/m);
    assert.equal(header(dir, "jig.source"), "global");
  });

  test("a source at another version is refused before anything is written, naming the command that brings the two together", async (t) => {
    const { dir, src } = await world(t);

    // The global framework is newer than the project.
    setHeader(dir, "jig.source", "global");
    setHeader(dir, "jig.version", "0.50.0");
    dropLine(dir);
    let before = snapshot(dir);
    const newer = await initByCopy(dir, src);
    assert.match(newer.refused, /run `jig upgrade`, then `jig init` again/);
    assert.ok(newer.refused.includes(RUNNING) && newer.refused.includes("0.50.0") && newer.refused.includes("nothing was changed"), newer.refused);
    assert.deepEqual(snapshot(dir), before);
    const unreleased = await initByCopy(dir, src, ["--unreleased"]);
    assert.match(unreleased.refused, /run `jig upgrade --unreleased`, then `jig init` again/);
    assert.deepEqual(snapshot(dir), before);

    // The global framework is older than the project: it is no source, and the way out is self-update.
    setHeader(dir, "jig.version", "99.0.0");
    before = snapshot(dir);
    const older = await initByCopy(dir, src);
    assert.match(older.refused, /the global jig \(.+\) is older than this project \(99\.0\.0\); run `jig self-update`, or pass --from <dir>/);
    assert.ok(older.refused.includes(RUNNING), older.refused);
    assert.deepEqual(snapshot(dir), before);

    // A recorded checkout that is older, and is not the global framework.
    setHeader(dir, "jig.source", src);
    before = snapshot(dir);
    const olderRecorded = await initByCopy(dir);
    assert.match(olderRecorded.refused, /older than this project \(99\.0\.0\).+pass --from <dir>/);
    assert.ok(!olderRecorded.refused.includes("jig upgrade") && !olderRecorded.refused.includes("self-update"), olderRecorded.refused);
    assert.deepEqual(snapshot(dir), before);
  });

  test("a link install is held to the same version, and a manifest without one gives no fallback", async (t) => {
    const { dir } = await world(t);
    setHeader(dir, "jig.mode", "link");
    setHeader(dir, "jig.version", "0.50.0");
    const before = snapshot(dir);
    const link = await initByCopy(dir);
    assert.match(link.refused, /run `jig upgrade`/);
    assert.deepEqual(snapshot(dir), before);

    writeFile(dir, ".ai/manifest", read(dir, ".ai/manifest").replace(/^jig\.version: .*\n/m, ""));
    const none = await initByCopy(dir);
    assert.equal(none.refused, "init: cannot determine the framework source root; pass --from <dir>");
  });
});
