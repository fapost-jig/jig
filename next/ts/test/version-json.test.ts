// `jig version --json` in-process (core/release.ts, cli/run.ts): the machine's record of the newest release, kept under
// $XDG_CACHE_HOME or $HOME/.cache, and the envelope around it. The bash tests are tests/dispatcher.t.sh
// (`test_version_json_*`); there is no parity replay of this command, so these pin it. Every origin is a local bare
// repository.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run } from "../src/cli/run.ts";
import { JsonEnvelope } from "../src/schemas/index.ts";
import { cleanEnv, makeProject, packageRoot, proc, repoRoot, setDeclaredVersion, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

/** This run's PATH without a directory that holds a `jig`: a maintainer's global copy would be asked of its real origin. */
const PATH_NO_JIG = (process.env["PATH"] ?? "")
  .split(path.delimiter)
  .filter((d) => d !== "" && !fs.existsSync(path.join(d, "jig")))
  .join(path.delimiter);

async function cli(argv: string[], env: Record<string, string>, cwd: string): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await run({ argv, env, cwd, entryDir: path.join(packageRoot, "src", "cli"), io: { out: (s) => (out += s), err: (s) => (err += s) } });
  return { code, out, err };
}

function git(dir: string, ...args: string[]): void {
  const r = proc("git", args, { cwd: dir, env: cleanEnv({ HOME: dir }) });
  assert.equal(r.code, 0, r.stderr);
}

/** `_vj_source`: a minimal framework source root tagged v<version>, whose origin is the bare repository `<dir>.upstream`. */
function source(t: T, version: string): { dir: string; upstream: string } {
  const dir = tmpDir(t);
  for (const d of ["scripts", "skills", "templates"]) fs.cpSync(path.join(repoRoot, d), path.join(dir, d), { recursive: true });
  setDeclaredVersion(dir, version);
  git(dir, "init", "-q", ".");
  git(dir, "symbolic-ref", "HEAD", "refs/heads/main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `v${version}`);
  git(dir, "tag", "-a", `v${version}`, "-m", `v${version}`);
  const upstream = `${dir}.upstream`;
  t.after(() => fs.rmSync(upstream, { recursive: true, force: true }));
  git(dir, "init", "-q", "--bare", upstream);
  git(dir, "remote", "add", "origin", upstream);
  git(dir, "push", "-q", "origin", "main", "--tags");
  return { dir, upstream };
}

function envWith(home: string, cache: string, jigDir: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  const base = jigDir === undefined ? PATH_NO_JIG : `${path.join(jigDir, "scripts")}${path.delimiter}${PATH_NO_JIG}`;
  return { PATH: base, HOME: home, XDG_CACHE_HOME: cache, TZ: "UTC", ...extra };
}

function data(out: string): { installed: string; latest: string | null; checked_at: string | null } {
  const env = JsonEnvelope.parse(JSON.parse(out));
  assert.ok("data" in env, out);
  assert.equal(env.revision, 0);
  return env.data as { installed: string; latest: string | null; checked_at: string | null };
}

function record(cache: string): string {
  return path.join(cache, "jig", "latest-release");
}

/** Back-date the record's modification time by `minutes`. */
function age(file: string, minutes: number): void {
  const when = new Date(Date.now() - minutes * 60_000);
  fs.utimesSync(file, when, when);
}

test("without a global jig there is no latest and nothing is asked", async (t) => {
  const home = tmpDir(t);
  const cache = path.join(home, "cache");
  const r = await cli(["version", "--json"], envWith(home, cache, undefined), home);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, "");
  const d = data(r.out);
  assert.equal(d.latest, null);
  assert.equal(d.checked_at, null);
  const installed = await cli(["--version"], envWith(home, cache, undefined), home);
  assert.equal(`jig ${d.installed}\n`, installed.out);
});

test("the envelope is one line, its time is the pinned clock's and its revision is 0 even in a project that has written", async (t) => {
  const root = makeProject(tmpDir(t));
  const dir = path.join(root, ".ai", "runtime", "revision");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "41"), "");
  const home = tmpDir(t);
  const r = await cli(["--version", "--json"], envWith(home, path.join(home, "cache"), undefined, { JIG_NOW: "1790000000" }), root);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split("\n").length, 2);
  const env = JsonEnvelope.parse(JSON.parse(r.out));
  assert.equal(env.revision, 0);
  assert.equal(env.generated_at, "2026-09-21T14:13:20Z");
});

test("the newest release is asked once, kept in the cache and answered from it while it is fresh", async (t) => {
  const src = source(t, "0.1.0");
  const home = tmpDir(t);
  const cache = path.join(home, "cache");
  const env = envWith(home, cache, src.dir);
  const first = data((await cli(["version", "--json"], env, home)).out);
  assert.equal(first.latest, "0.1.0");
  assert.match(first.checked_at ?? "", /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const body = fs.readFileSync(record(cache), "utf8");
  assert.match(body, /^latest=0\.1\.0\nchecked_at=20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/);
  // A fresh record answers without the network: break the origin and ask again.
  fs.rmSync(src.upstream, { recursive: true, force: true });
  const second = data((await cli(["version", "--json"], env, home)).out);
  assert.equal(second.latest, "0.1.0");
  assert.equal(second.checked_at, first.checked_at);
  // An answer stays fresh for six hours, not for seven.
  age(record(cache), 300);
  assert.equal(data((await cli(["version", "--json"], env, home)).out).latest, "0.1.0");
  age(record(cache), 400);
  const stale = data((await cli(["version", "--json"], env, home)).out);
  assert.equal(stale.latest, null, "stale: asked again, and the origin is gone");
  assert.match(fs.readFileSync(record(cache), "utf8"), /^failed\nchecked_at=/);
});

test("an old record is asked again, and the answer replaces it", async (t) => {
  const src = source(t, "0.1.0");
  const home = tmpDir(t);
  const cache = path.join(home, "cache");
  fs.mkdirSync(path.join(cache, "jig"), { recursive: true });
  fs.writeFileSync(record(cache), "latest=0.0.9\nchecked_at=2026-01-01T00:00:00Z\n");
  const old = new Date("2026-01-01T00:00:00Z");
  fs.utimesSync(record(cache), old, old);
  const d = data((await cli(["version", "--json"], envWith(home, cache, src.dir), home)).out);
  assert.equal(d.latest, "0.1.0");
  assert.notEqual(d.checked_at, "2026-01-01T00:00:00Z");
  assert.match(fs.readFileSync(record(cache), "utf8"), /^latest=0\.1\.0\n/);
});

test("an offline machine answers null without an error and records the failure, retried after an hour", async (t) => {
  const src = source(t, "0.1.0");
  git(src.dir, "remote", "set-url", "origin", path.join(src.dir, "does-not-exist.git"));
  const home = tmpDir(t);
  const cache = path.join(home, "cache");
  const env = envWith(home, cache, src.dir);
  const r = await cli(["version", "--json"], env, home);
  assert.equal(r.code, 0);
  assert.ok(!r.out.includes('"error"'));
  assert.equal(data(r.out).latest, null);
  assert.match(fs.readFileSync(record(cache), "utf8"), /^failed\nchecked_at=20/);
  // Back online: a failed answer is not asked again for an hour, then it is.
  git(src.dir, "remote", "set-url", "origin", src.upstream);
  age(record(cache), 30);
  assert.equal(data((await cli(["version", "--json"], env, home)).out).latest, null);
  age(record(cache), 90);
  assert.equal(data((await cli(["version", "--json"], env, home)).out).latest, "0.1.0");
});

test("the record is read from $HOME/.cache without $XDG_CACHE_HOME, and a latest that is not a release is dropped", async (t) => {
  const home = tmpDir(t);
  const file = path.join(home, ".cache", "jig", "latest-release");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "latest=1.2.3\nchecked_at=2026-05-05T05:05:05Z\n");
  const env = envWith(home, "", undefined);
  const d = data((await cli(["version", "--json"], env, home)).out);
  assert.equal(d.latest, "1.2.3");
  assert.equal(d.checked_at, "2026-05-05T05:05:05Z");
  fs.writeFileSync(file, "latest=banana\nchecked_at=2026-05-05T05:05:05Z\n");
  const bad = data((await cli(["version", "--json"], env, home)).out);
  assert.equal(bad.latest, null);
  assert.equal(bad.checked_at, "2026-05-05T05:05:05Z");
  // No home at all: nothing is known and nothing is written.
  const none = data((await cli(["version", "--json"], { PATH: PATH_NO_JIG }, home)).out);
  assert.deepEqual([none.latest, none.checked_at], [null, null]);
});

test("a record that cannot be written answers null, and a temporary path that is not a file of its own is left alone", async (t) => {
  const src = source(t, "0.1.0");
  const home = tmpDir(t);
  const cache = path.join(home, "cache");
  // The temporary file is named with this process's id (the run is in-process): a directory there makes the write fail,
  // and the removal after a failed write is `rm -f`, which never takes a directory or what is in it.
  const tmp = `${record(cache)}.tmp.${process.pid}`;
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, "keep"), "x");
  const r = data((await cli(["version", "--json"], envWith(home, cache, src.dir), home)).out);
  assert.deepEqual([r.latest, r.checked_at], [null, null]);
  assert.equal(fs.existsSync(record(cache)), false);
  assert.equal(fs.readFileSync(path.join(tmp, "keep"), "utf8"), "x");
});

test("a file already at the temporary name is neither overwritten nor deleted, and nothing is recorded", async (t) => {
  const src = source(t, "0.1.0");
  const home = tmpDir(t);
  const cache = path.join(home, "cache");
  const tmp = `${record(cache)}.tmp.${process.pid}`;
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, "somebody else's file\n");
  const r = data((await cli(["version", "--json"], envWith(home, cache, src.dir), home)).out);
  assert.deepEqual([r.latest, r.checked_at], [null, null]);
  assert.equal(fs.readFileSync(tmp, "utf8"), "somebody else's file\n");
  assert.equal(fs.existsSync(record(cache)), false);
});

test("when the rename fails, the temporary file this call made is removed and nothing else is", async (t) => {
  const src = source(t, "0.1.0");
  const home = tmpDir(t);
  const cache = path.join(home, "cache");
  // A directory where the record belongs: the write into the temporary file succeeds and the rename onto it does not.
  fs.mkdirSync(record(cache), { recursive: true });
  fs.writeFileSync(path.join(record(cache), "keep"), "x");
  const foreign = `${record(cache)}.tmp.${process.pid + 1}`;
  fs.writeFileSync(foreign, "other process\n");
  const r = data((await cli(["version", "--json"], envWith(home, cache, src.dir), home)).out);
  assert.equal(r.latest, null);
  assert.equal(fs.existsSync(`${record(cache)}.tmp.${process.pid}`), false, "the call's own temporary file is gone");
  assert.equal(fs.readFileSync(foreign, "utf8"), "other process\n");
  assert.equal(fs.readFileSync(path.join(record(cache), "keep"), "utf8"), "x");
});

test("only the exact `version --json` is an envelope: the other forms are refused in plain text, as bash refuses them", async (t) => {
  const home = tmpDir(t);
  const env = envWith(home, path.join(home, "cache"), undefined);
  const extra = await cli(["version", "--json", "x"], env, home);
  assert.deepEqual([extra.code, extra.out, extra.err], [1, "", "jig: error: version: unexpected argument: x\n"]);
  const before = await cli(["version", "x", "--json"], env, home);
  assert.deepEqual([before.code, before.out, before.err], [1, "", "jig: error: version: unknown option: x\n"]);
  // A malformed JIG_NOW is no business of the plain refusals: the dispatcher does not look at it when `--json` is there.
  const soon = await cli(["version", "x", "--json"], { ...env, JIG_NOW: "soon" }, home);
  assert.equal(soon.err, "jig: error: version: unknown option: x\n");
});
