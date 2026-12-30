// A repeated `jig init` by a jig of another version than the project's, from a source (`--from`): files it keeps as conflicts
// are not the source's, so the manifest keeps the project's `jig.version` and `jig upgrade` is still offered. The core's
// `cmdInit` and `upgradePending` over a project installed once. (The project's own copy is held by init-project-copy.)

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it as test } from "node:test";
import { cmdInit } from "../src/core/install/init.ts";
import { manifestEntries } from "../src/core/install/manifest.ts";
import { upgradePending } from "../src/core/install/upgrade.ts";
import { hashList } from "../src/core/git/hash.ts";
import { symlinksWork } from "../src/core/storage/install.ts";
import { SIDE_BY_SIDE } from "./side-by-side.ts";
import { commitAll, copyFramework, copyProject, coreCtx, git, prototype, releaseSource, writeBundlePlaceholder, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

const RUNNING = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8").trim();
const OLD = "0.50.0";
const SCRIPT = ".ai/scripts/VERSION";

/** `lib` is the running jig's: without --from, init takes the source it belongs to. */
async function init(dir: string, args: readonly string[], lib?: string): Promise<string> {
  let out = "";
  const code = await cmdInit({ ctx: { ...coreCtx(dir), ...(lib === undefined ? {} : { lib }) }, args, cwd: dir, out: { out: (s) => (out += s), err: (s) => (out += s) } });
  assert.equal(code, 0, out);
  return out;
}

/** Built once: a released framework and a project installed from it. */
async function world(t: TestCtx): Promise<{ dir: string; src: string }> {
  const built = await prototype<Promise<string>>("init-kept-version", async (bt) => {
    const src = tmpDir(bt, "jig-kept-src-");
    copyFramework(src);
    writeBundlePlaceholder(src);
    releaseSource(src);
    const dir = tmpDir(bt, "jig-kept-project-");
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, "README.md", "# a project\n");
    commitAll(dir, "init");
    await init(dir, ["--from", src]);
    commitAll(dir, "jig init");
    return JSON.stringify({ dir, src });
  });
  const w = JSON.parse(built) as { dir: string; src: string };
  return { ...w, dir: copyProject(t, w.dir) };
}

const read = (dir: string, rel: string): string => fs.readFileSync(path.join(dir, rel), "utf8");
const header = (dir: string, key: string): string => new RegExp(`^${key.replace(".", "\\.")}: (.*)$`, "m").exec(read(dir, ".ai/manifest"))?.[1] ?? "";
const entry = (dir: string, rel: string): string | undefined => manifestEntries(dir).find((e) => e.endsWith(` ${rel}`));

function setVersion(dir: string, value: string): void {
  writeFile(dir, ".ai/manifest", read(dir, ".ai/manifest").replace(/^jig\.version: .*$/m, `jig.version: ${value}`));
}

describe("init-kept-version", SIDE_BY_SIDE, () => {
  test("files left from an older Jig keep its version in the manifest, and upgrade still replaces them", async (t) => {
    const { dir, src } = await world(t);
    // An install of an older release: another file, recorded with its own hash.
    setVersion(dir, OLD);
    writeFile(dir, SCRIPT, `${OLD}\n`);
    const [hash] = await hashList(coreCtx(dir), dir, [SCRIPT]);
    writeFile(dir, ".ai/manifest", read(dir, ".ai/manifest").replace(/^[0-9a-f]+ \.ai\/scripts\/VERSION$/m, `${hash} ${SCRIPT}`));
    writeFile(dir, ".ai/manifest", read(dir, ".ai/manifest").replace(/^jig\.source: .*$/m, "jig.source: /nonexistent/old/jig"));

    const out = await init(dir, ["--from", src]);
    assert.equal(header(dir, "jig.version"), OLD, out);
    assert.match(out, new RegExp(`\\n  \\.ai/scripts/VERSION\\nversion: the manifest still says ${OLD}: .*run \`jig upgrade --from .+\` to move the project to ${RUNNING}\\n`));
    assert.equal(read(dir, SCRIPT), `${OLD}\n`);
    assert.equal(entry(dir, SCRIPT), `${hash} ${SCRIPT}`);
    assert.equal(header(dir, "jig.source"), src.replaceAll("\\", "/"));

    // Run by the source itself, as `<source>/scripts/jig init`.
    assert.match(await init(dir, ["--unreleased"], path.join(src, "scripts", "lib")), /run `jig upgrade --unreleased` to move/);

    const ctx = { ...coreCtx(dir), lib: path.join(dir, ".ai", "scripts", "lib") };
    const pending = await upgradePending(ctx);
    assert.ok(pending.lines.includes(`replace ${SCRIPT}`), `${pending.code} ${pending.lines.join("\n")}`);
  });

  test("the new version is written when no file differs, and a source older than the project is not offered an upgrade", async (t) => {
    const { dir, src } = await world(t);
    setVersion(dir, OLD);
    const same = await init(dir, ["--from", src]);
    assert.equal(header(dir, "jig.version"), RUNNING);
    assert.doesNotMatch(same, /^version:/m);

    // At the same version a file the person changed is a conflict and nothing more.
    writeFile(dir, SCRIPT, "mine\n");
    const edited = await init(dir, ["--from", src]);
    assert.match(edited, /, 1 conflict\(s\)/);
    assert.doesNotMatch(edited, /^version:/m);

    setVersion(dir, "99.0.0");
    const older = await init(dir, ["--from", src]);
    assert.equal(header(dir, "jig.version"), "99.0.0");
    assert.ok(older.includes(`version: the manifest still says 99.0.0: the source (${RUNNING}) is older than this project\n`), older);
    assert.doesNotMatch(older, /jig upgrade/);
  });

  test("in link mode a link that leads elsewhere keeps the version, until it is moved away and init run again", async (t) => {
    if (!symlinksWork(tmpDir(t))) return t.skip("symbolic links cannot be made here");
    const { src } = await world(t);
    const dir = tmpDir(t);
    git(dir, "init", "-q", "-b", "main", ".");
    writeFile(dir, ".ai/manifest", `jig.version: ${OLD}\njig.source: /nonexistent/old/jig\njig.mode: link\n---\n`);
    fs.symlinkSync(tmpDir(t), path.join(dir, ".ai", "scripts"), "dir");

    const out = await init(dir, ["--from", src]);
    assert.equal(header(dir, "jig.version"), OLD, out);
    assert.match(out, /version: the manifest still says 0\.50\.0: .*move them away and run `jig init --from .+` again\n/);
    assert.doesNotMatch(out, /jig upgrade/);

    fs.unlinkSync(path.join(dir, ".ai", "scripts"));
    assert.doesNotMatch(await init(dir, ["--from", src]), /^version:/m);
    assert.equal(header(dir, "jig.version"), RUNNING);
  });
});
