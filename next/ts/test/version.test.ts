import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { exec } from "../src/core/exec.ts";
import { systemClock } from "../src/core/clock.ts";
import { declaredVersion, findScriptsLib, firstDeclaredVersion, loadedVersion } from "../src/core/storage/framework.ts";
import { jigVersion, releaseVersion } from "../src/core/version.ts";
import { cleanEnv, portPath, proc, repoRoot, tmpDir } from "./helpers.ts";

const ctx = { root: "/", exec, clock: systemClock({}), env: {} };

/** A framework checkout in a temporary directory: scripts/ copied, skills/ and templates/ made, no git yet. */
function framework(t: { after(fn: () => void): void }): string {
  const dir = tmpDir(t);
  fs.cpSync(path.join(repoRoot, "scripts"), path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "skills"));
  fs.mkdirSync(path.join(dir, "templates"));
  return dir;
}

function git(dir: string, ...args: string[]): void {
  const r = proc("git", args, { cwd: dir, env: cleanEnv({ HOME: dir }) });
  assert.equal(r.code, 0, r.stderr);
}

function declared(dir: string): string {
  const m = /^JIG_VERSION="([^"]+)"/m.exec(fs.readFileSync(path.join(dir, "scripts", "lib", "version.sh"), "utf8"));
  return m?.[1] ?? "";
}

/** What `jig version` prints for the framework tree `dir`, from the port alone. */
async function tsVersion(dir: string): Promise<string> {
  return `jig ${await jigVersion(ctx, path.join(dir, "scripts", "lib"))}\n`;
}


test("a release tag number is three digit fields", () => {
  assert.equal(releaseVersion("v1.2.3"), "1.2.3");
  for (const bad of ["1.2.3", "v1.2", "v1.2.3.4", "v1.2.3-rc1", "v1..3", "v.1.2", "v1.2.3+x", ""]) assert.equal(releaseVersion(bad), undefined, bad);
});

test("--version of this checkout, run through its launcher, is what the port reads", async () => {
  const run = proc(process.execPath, [path.join(repoRoot, "scripts", "jig"), "--version"], { cwd: repoRoot, env: cleanEnv({ HOME: repoRoot }) });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout, `jig ${await jigVersion(ctx, path.join(repoRoot, "scripts", "lib"))}\n`);
});

test("through .ai/scripts, the link of a link-mode project, the version is the checkout's", async () => {
  const via = path.join(repoRoot, ".ai", "scripts", "lib");
  assert.equal(await jigVersion(ctx, via), await jigVersion(ctx, path.join(repoRoot, "scripts", "lib")));
});

test("a checkout with commits past its tag is X.Y.Z+<sha>, at the tag X.Y.Z, without git X.Y.Z+unknown", async (t) => {
  const dir = framework(t);
  const x = declared(dir);

  const unknown = { ts: await tsVersion(dir) };
  assert.equal(unknown.ts, `jig ${x}+unknown\n`);

  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "release");
  const sha = proc("git", ["rev-parse", "--short=7", "HEAD"], { cwd: dir, env: cleanEnv() }).stdout.trim();
  const past = { ts: await tsVersion(dir) };
  assert.equal(past.ts, `jig ${x}+${sha}\n`);

  git(dir, "tag", "-a", `v${x}`, "-m", `v${x}`);
  const at = { ts: await tsVersion(dir) };
  assert.equal(at.ts, `jig ${x}\n`);

  // A tag of another version does not make HEAD a release.
  git(dir, "tag", "-d", `v${x}`);
  git(dir, "tag", "v99.0.0");
  const other = { ts: await tsVersion(dir) };
  assert.equal(other.ts, `jig ${x}+${sha}\n`);
});

test("a copy inside somebody else's repository is not a checkout of its own", async (t) => {
  const outer = tmpDir(t);
  git(outer, "init", "-q", "-b", "main", ".");
  const dir = path.join(outer, "vendor", "jig");
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(path.join(repoRoot, "scripts"), path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "skills"));
  fs.mkdirSync(path.join(dir, "templates"));
  const ts = await tsVersion(dir);
  assert.equal(ts, `jig ${declared(dir)}+unknown\n`);
});

test("an installed copy (no skills/ or templates/) prints the plain number, as does a checkout whose declaration is unreadable", async (t) => {
  const dir = framework(t);
  fs.rmdirSync(path.join(dir, "skills"));
  assert.equal(await tsVersion(dir), `jig ${declared(dir)}\n`);

  // A source from before scripts/VERSION (0.51.2 and older) declares its version in version.sh alone.
  const odd = framework(t);
  fs.rmSync(path.join(odd, "scripts", "VERSION"));
  const file = path.join(odd, "scripts", "lib", "version.sh");
  fs.appendFileSync(file, 'JIG_VERSION="7.7.7"\n');
  assert.equal(await tsVersion(odd), "jig 7.7.7\n", "two declarations: nothing is read without running it, the sourced one wins");
});

test("this checkout declares one version: scripts/VERSION's line is the JIG_VERSION version.sh repeats", () => {
  const file = fs.readFileSync(path.join(repoRoot, "scripts", "VERSION"), "utf8");
  assert.match(file, /^\d+\.\d+\.\d+\n$/, "scripts/VERSION is one line, X.Y.Z");
  assert.equal(file.trim(), declared(repoRoot), "a release raises both files");
  assert.equal(declaredVersion(path.join(repoRoot, "scripts")), file.trim());
});

test("scripts/VERSION decides where it is; lib/version.sh is read only for a scripts directory without one", async (t) => {
  // Both files, disagreeing: VERSION wins, whichever way the three readers are asked.
  const disagree = framework(t);
  fs.writeFileSync(path.join(disagree, "scripts", "VERSION"), "8.8.8\n");
  fs.writeFileSync(path.join(disagree, "scripts", "lib", "version.sh"), 'JIG_VERSION="5.5.5"\n');
  const scriptsOf = path.join(disagree, "scripts");
  assert.equal(declaredVersion(scriptsOf), "8.8.8");
  assert.equal(loadedVersion(scriptsOf), "8.8.8");
  assert.equal(firstDeclaredVersion(disagree), "8.8.8");
  assert.equal(await tsVersion(disagree), "jig 8.8.8+unknown\n");
  // A VERSION that is no version is no version: version.sh is not asked instead.
  fs.writeFileSync(path.join(scriptsOf, "VERSION"), "not a version\n");
  assert.equal(declaredVersion(scriptsOf), undefined);
  assert.equal(firstDeclaredVersion(disagree), "");

  // Only version.sh (a 0.51.2 source): it is read, with today's rules for it: one strict line, the last assignment sourced, the first one asked first.
  const old = framework(t);
  const oldScripts = path.join(old, "scripts");
  fs.rmSync(path.join(oldScripts, "VERSION"));
  fs.writeFileSync(path.join(oldScripts, "lib", "version.sh"), 'JIG_VERSION="4.4.4"\n');
  assert.equal(declaredVersion(oldScripts), "4.4.4");
  assert.equal(loadedVersion(oldScripts), "4.4.4");
  assert.equal(firstDeclaredVersion(old), "4.4.4");
  fs.appendFileSync(path.join(oldScripts, "lib", "version.sh"), 'JIG_VERSION="4.4.5"\n');
  assert.equal(declaredVersion(oldScripts), undefined, "two declarations: not read without running");
  assert.equal(loadedVersion(oldScripts), "4.4.5");
  assert.equal(firstDeclaredVersion(old), "4.4.4");
  fs.writeFileSync(path.join(oldScripts, "lib", "version.sh"), "JIG_VERSION=8.8.8\n");
  assert.equal(declaredVersion(oldScripts), undefined, "an unquoted declaration is no version");

  // Without lib/version.sh, scripts/VERSION.
  const dir = framework(t);
  const scripts = path.join(dir, "scripts");
  fs.rmSync(path.join(scripts, "lib", "version.sh"));
  fs.writeFileSync(path.join(scripts, "VERSION"), "8.8.8\n");
  assert.equal(await jigVersion(ctx, path.join(scripts, "lib")), "8.8.8+unknown");
  assert.equal(declaredVersion(scripts), "8.8.8");
  assert.equal(loadedVersion(scripts), "8.8.8");
  assert.equal(firstDeclaredVersion(dir), "8.8.8");

  // Blanks around the one line are dropped; CRLF too.
  fs.writeFileSync(path.join(scripts, "VERSION"), "\n  8.8.9 \r\n\n");
  assert.equal(declaredVersion(scripts), "8.8.9");

  // Anything else is no version.
  for (const bad of ["", "1.0.0\n2.0.0\n", "1.0 .0\n", '"1.0.0"\n']) {
    fs.writeFileSync(path.join(scripts, "VERSION"), bad);
    assert.equal(declaredVersion(scripts), undefined, JSON.stringify(bad));
    assert.equal(loadedVersion(scripts), undefined, JSON.stringify(bad));
    assert.equal(firstDeclaredVersion(dir), "", JSON.stringify(bad));
  }

  // Either file marks the framework's scripts directory, VERSION only beside the jig launcher.
  fs.writeFileSync(path.join(scripts, "VERSION"), "3.0.0\n");
  fs.rmSync(path.join(scripts, "lib"), { recursive: true });
  assert.equal(findScriptsLib(scripts), portPath(path.join(scripts, "lib")));
  assert.equal(findScriptsLib(dir), portPath(path.join(scripts, "lib")));
  assert.equal(await jigVersion(ctx, path.join(scripts, "lib")), "3.0.0+unknown", "a checkout without lib/ still names its build");
  fs.rmSync(path.join(scripts, "jig"));
  assert.equal(findScriptsLib(scripts), undefined, "a VERSION alone is any project's");
});

test("a project's own copy names the build its manifest records, when it is a build of the number the copy declares", async (t) => {
  const dir = tmpDir(t);
  const scripts = path.join(dir, ".ai", "scripts");
  fs.mkdirSync(path.join(scripts, "lib"), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, "scripts", "VERSION"), path.join(scripts, "VERSION"));
  const x = loadedVersion(scripts) as string;
  const lib = path.join(scripts, "lib");
  const manifest = (version?: string): void => {
    const file = path.join(dir, ".ai", "manifest");
    if (version === undefined) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, `# jig manifest.\njig.version: ${version}\njig.source: .\njig.mode: copy\n---\n`);
  };

  manifest(`${x}+abc1234`);
  assert.equal(await jigVersion(ctx, lib), `${x}+abc1234`);
  manifest(`${x}+abc1234.dirty`);
  assert.equal(await jigVersion(ctx, lib), `${x}+abc1234.dirty`);
  manifest(`0.0.1+abc1234`);
  assert.equal(await jigVersion(ctx, lib), x);
  manifest(x);
  assert.equal(await jigVersion(ctx, lib), x);
  manifest();
  assert.equal(await jigVersion(ctx, lib), x);
});
