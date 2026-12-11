// `jig self-update` (core/install/self-update.ts): the port finds the install, works out the release and whose installer
// runs, and runs that installer. The processes are real: the port runs as a program (scripts/jig of this
// checkout), the installer is this checkout's own install.sh, and the "network" is a local bare repository holding fake
// releases (a commit with skills/, templates/ and a scripts/jig that prints its version).
//
// Nothing here may touch the machine's own install: every run has a temporary HOME, a PATH rebuilt from the temporary
// `~/.local/bin` and the directories of node, git and bash (and the system's /bin and /usr/bin for the installer's
// coreutils), and no inherited JIG_* variable.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { JigError } from "../src/core/errors.ts";
import {
  chooseTarget,
  installDirName,
  installerCommand,
  installerRef,
  newestRelease,
  parseSelfUpdateArgs,
  releaseVersion,
  repointedOrigin,
  windowsElsewhere,
} from "../src/core/install/self-update.ts";
import type { Current } from "../src/core/install/self-update.ts";
import { cleanEnv, proc, repoRoot, tmpDir } from "./helpers.ts";

const PORT = path.join(repoRoot, "scripts", "jig");
const INSTALL_SH = fs.readFileSync(path.join(repoRoot, "install.sh"), "utf8");
const real = process.platform !== "win32";

// --- pure functions ------------------------------------------------------------------------------------------------

test("the words of self-update: --version X.Y.Z (a leading v is accepted) and nothing else", () => {
  assert.deepEqual(parseSelfUpdateArgs([]), { version: undefined });
  assert.deepEqual(parseSelfUpdateArgs(["--version", "0.51.2"]), { version: "0.51.2" });
  assert.deepEqual(parseSelfUpdateArgs(["--version", "v0.51.2"]), { version: "0.51.2" });
  assert.deepEqual(parseSelfUpdateArgs(["--version=1.0.0"]), { version: "1.0.0" });
  const refused = (args: string[], message: string): void =>
    assert.throws(() => parseSelfUpdateArgs(args), (e: unknown) => e instanceof JigError && e.message === message);
  refused(["--bogus"], "self-update: unknown argument: --bogus");
  refused(["--json"], "self-update: unknown argument: --json");
  refused(["now"], "self-update: unknown argument: now");
  for (const bad of [[], ["1.2"], ["1.2.3.4"], ["abc"], [""], ["1.2.3-rc1"], ["v"]]) {
    refused(["--version", ...bad], "self-update: --version needs a release version X.Y.Z");
  }
});

test("release tags: the number of vX.Y.Z, and the newest of a list (numerically, ls-remote lines too)", () => {
  assert.equal(releaseVersion("v0.51.2"), "0.51.2");
  assert.equal(releaseVersion("0.51.2"), undefined);
  assert.equal(releaseVersion("v1.0"), undefined);
  assert.equal(releaseVersion("v1.0.0-rc1"), undefined);
  assert.equal(newestRelease(["v0.9.0", "v0.10.0", "v0.2.0", "nightly"]), "v0.10.0");
  assert.equal(newestRelease(["abc\trefs/tags/v0.1.0", "abc\trefs/tags/v0.3.0^{}", "def\trefs/tags/v0.2.0"]), "v0.3.0");
  assert.equal(newestRelease(["main", "stable"]), undefined);
  assert.equal(installDirName("v0.51.2"), "0.51.2");
  assert.equal(installDirName("feature/x"), "feature-x");
});

test("a target is the release named, the newest, never older than the current one, or the branch the current one is on", () => {
  const rel = (v: string): Current => ({ kind: "release", tag: `v${v}`, version: v });
  const tags = ["v0.1.0", "v0.2.0", "v0.10.0", "wip"];
  assert.deepEqual(chooseTarget(rel("0.2.0"), tags, undefined, "o"), { kind: "release", tag: "v0.10.0", version: "0.10.0" });
  assert.deepEqual(chooseTarget(rel("0.10.0"), tags, undefined, "o"), { kind: "release", tag: "v0.10.0", version: "0.10.0" });
  // Newer than anything published: stays, never goes back without --version.
  assert.deepEqual(chooseTarget(rel("1.0.0"), tags, undefined, "o"), { kind: "release", tag: "v1.0.0", version: "1.0.0" });
  assert.deepEqual(chooseTarget(rel("1.0.0"), tags, "0.1.0", "o"), { kind: "release", tag: "v0.1.0", version: "0.1.0" });
  assert.deepEqual(chooseTarget({ kind: "branch", name: "main" }, tags, undefined, "o"), { kind: "branch", name: "main" });
  assert.throws(() => chooseTarget(rel("0.2.0"), tags, "9.9.9", "/the/origin"), (e: unknown) => e instanceof JigError && e.message === "self-update: no release v9.9.9 at /the/origin");
});

test("the installer that runs is the newer one of the current and the target version", () => {
  const rel = (v: string): Current => ({ kind: "release", tag: `v${v}`, version: v });
  const to = (v: string): { kind: "release"; tag: string; version: string } => ({ kind: "release", tag: `v${v}`, version: v });
  assert.equal(installerRef(rel("0.1.0"), to("0.2.0"), undefined), "v0.2.0");
  assert.equal(installerRef(rel("0.2.0"), to("0.1.0"), undefined), "v0.2.0");
  assert.equal(installerRef(rel("0.2.0"), to("0.2.0"), undefined), "v0.2.0");
  assert.equal(installerRef({ kind: "branch", name: "main" }, { kind: "branch", name: "main" }, "origin/main"), "origin/main");
  assert.equal(installerRef({ kind: "branch", name: "main" }, to("0.1.0"), undefined), "HEAD");
});

test("the installer's command line: the explicit arguments, the directories only when they are not the defaults", () => {
  const base = { platform: "posix" as const, installSh: "/t/install.sh", installPs1: "/t/install.ps1", repository: "https://x/jig.git", ref: "v0.2.0" };
  assert.deepEqual(installerCommand(base), { shell: "sh", args: ["/t/install.sh", "--repository", "https://x/jig.git", "--ref", "v0.2.0", "--no-path"] });
  assert.deepEqual(installerCommand({ ...base, installDir: "/opt/jig" }).args.slice(6), ["--install-dir", "/opt/jig"]);
  assert.deepEqual(installerCommand({ ...base, installDir: "/opt/jig", binDir: "/opt/bin" }).args.slice(6), ["--install-dir", "/opt/jig", "--bin-dir", "/opt/bin"]);
  assert.deepEqual(installerCommand({ ...base, binDir: "/opt/bin" }).args.slice(6), ["--bin-dir", "/opt/bin"]);
});

test("on Windows the installer is install.ps1 of the same release, which switches the PATH entry", () => {
  const line = installerCommand({
    platform: "win32",
    installSh: "C:\\t\\install.sh",
    installPs1: "C:\\t\\install.ps1",
    repository: "https://x/jig.git",
    ref: "v0.51.2",
    installDir: "C:\\jig",
    binDir: "C:\\bin",
  });
  assert.equal(line.shell, "powershell");
  assert.equal(
    ["powershell", ...line.args].join(" "),
    "powershell -NoProfile -ExecutionPolicy Bypass -File C:\\t\\install.ps1 -Ref v0.51.2 -Repository https://x/jig.git -InstallSh C:\\t\\install.sh -NoInit -NoGitInstall -Yes",
  );
});

test("an origin of the old organisation is repointed with its transport kept; any other is left alone", () => {
  for (const old of ["https://github.com/fapost-lab/jig", "https://github.com/fapost-lab/jig.git", "https://github.com/fapost-lab/jig/", "https://github.com/fapost-lab/jig.git/"]) {
    assert.equal(repointedOrigin(old), "https://github.com/fapost-jig/jig.git", old);
  }
  for (const old of ["git@github.com:fapost-lab/jig", "git@github.com:fapost-lab/jig.git", "ssh://git@github.com/fapost-lab/jig", "ssh://git@github.com/fapost-lab/jig.git"]) {
    assert.equal(repointedOrigin(old), "git@github.com:fapost-jig/jig.git", old);
  }
  for (const other of ["https://github.com/fapost-jig/jig.git", "https://github.com/someone/jig.git", "/tmp/mirror", "git@github.com:fapost-lab/other.git"]) {
    assert.equal(repointedOrigin(other), undefined, other);
  }
});

// --- the world of a run ---------------------------------------------------------------------------------------------

interface World {
  readonly tmp: string;
  readonly home: string;
  readonly bare: string;
  readonly work: string;
  readonly log: string;
  readonly scratch: string;
}

/** The directory of the first executable called `name` on the PATH of this process. */
function dirOf(name: string): string | undefined {
  for (const dir of (process.env["PATH"] ?? "").split(path.delimiter)) {
    if (dir === "") continue;
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return dir;
    } catch {
      // not here
    }
  }
  return undefined;
}

/** The PATH of every run: the temporary `~/.local/bin`, the directories of node, git and bash, and the system's coreutils. */
function pathOf(home: string): string {
  const dirs = [path.join(home, ".local", "bin"), path.dirname(process.execPath), dirOf("git"), dirOf("bash"), "/bin", "/usr/bin"];
  return [...new Set(dirs.filter((d): d is string => d !== undefined))].join(path.delimiter);
}

function envOf(w: World, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return cleanEnv({ HOME: w.home, PATH: pathOf(w.home), TMPDIR: w.scratch, PWD: w.tmp, JIG_TEST_INSTALLER_LOG: w.log, ...extra });
}

function git(dir: string, args: readonly string[], env: NodeJS.ProcessEnv): string {
  const r = proc("git", ["-C", dir, ...args], { env });
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A bare repository ("the network") and a work repository that publishes to it, in a temporary HOME. */
function world(t: { after(fn: () => void): void }): World {
  const tmp = tmpDir(t);
  const w: World = { tmp, home: path.join(tmp, "home"), bare: path.join(tmp, "origin.git"), work: path.join(tmp, "work"), log: path.join(tmp, "installer.log"), scratch: path.join(tmp, "scratch") };
  for (const d of [w.home, w.work, w.scratch]) fs.mkdirSync(d, { recursive: true });
  const env = envOf(w);
  git(tmp, ["init", "-q", "--bare", "-b", "main", w.bare], env);
  git(w.work, ["init", "-q", "-b", "main", "."], env);
  git(w.work, ["remote", "add", "origin", w.bare], env);
  return w;
}

interface ReleaseOpts {
  /** scripts/jig fails: the installer cannot verify this release. */
  readonly broken?: boolean;
  /** A port (scripts/jig.mjs and a scripts/jig that is a stub), and a declared version 9.9.9: a newer jig that has a port. */
  readonly port?: boolean;
  /** A declared version 9.9.9 and no port: a newer jig that is still bash. */
  readonly declared?: boolean;
  /** Not tagged: a commit of the development channel. */
  readonly untagged?: boolean;
  /** An install.sh of a release before the Node step alone (as 0.51.2's): it knows no --runtime-only. */
  readonly oldInstaller?: boolean;
}

/** A stub port launcher: answers `version` as a release's scripts/jig does, and says what it was given otherwise. */
const stubPort = (label: string): string => `#!/usr/bin/env node
if (process.argv[2] === "version") {
  process.stdout.write("jig ${label}\\n");
  process.exit(0);
}
process.stdout.write("STUB " + JSON.stringify({ argv: process.argv.slice(2), handed: process.env.JIG_SELF_UPDATE_HANDED_OFF || "" }) + "\\n");
process.exit(Number(process.env.STUB_EXIT || 0));
`;

/** Publish a fake release: skills/, templates/, a scripts/jig that prints `jig <label>`, and this checkout's real install.sh marked with who ran it. */
function release(w: World, label: string, o: ReleaseOpts = {}): void {
  const env = envOf(w);
  const put = (rel: string, text: string, mode = 0o644): void => {
    const file = path.join(w.work, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, { mode });
    fs.chmodSync(file, mode);
  };
  put("skills/.keep", "");
  put("templates/.keep", "");
  const bashJig = o.broken === true ? "#!/usr/bin/env bash\nexit 1\n" : `#!/usr/bin/env bash\ncase "\${1:-}" in version) echo "jig ${label}" ;; esac\n`;
  put("scripts/jig", o.port === true ? stubPort(label) : bashJig, 0o755);
  if (o.port === true || o.declared === true) put("scripts/lib/version.sh", 'JIG_VERSION="9.9.9"\n');
  if (o.port === true) put("scripts/jig.mjs", "");
  const [first, ...rest] = INSTALL_SH.split("\n");
  const mark = `[ -z "\${JIG_TEST_INSTALLER_LOG:-}" ] || printf 'installer ${label} %s\\n' "$*" >> "$JIG_TEST_INSTALLER_LOG"`;
  put("install.sh", o.oldInstaller === true ? `#!/usr/bin/env bash\n${mark}\nexit 2\n` : [first, mark, ...rest].join("\n"), 0o755);
  git(w.work, ["add", "-A"], env);
  git(w.work, ["commit", "-q", "-m", `release ${label}`], env);
  if (o.untagged !== true) git(w.work, ["tag", `v${label}`], env);
  git(w.work, ["push", "-q", "origin", "main", "--tags"], env);
}

/** Install a starting version the way a person did: this checkout's own installer, at that ref. */
function installAt(w: World, ref: string, extra: readonly string[] = [], env: NodeJS.ProcessEnv = envOf(w)): void {
  const r = proc("bash", [path.join(repoRoot, "install.sh"), "--repository", w.bare, "--ref", ref, "--no-path", ...extra], { cwd: w.tmp, env });
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
}

/** The port, run as a program in the temporary directory. */
function selfUpdate(w: World, args: readonly string[] = [], extra: Record<string, string> = {}): { code: number; out: string; err: string } {
  const r = proc(process.execPath, [PORT, "self-update", ...args], { cwd: w.tmp, env: envOf(w, extra) });
  return { code: r.code, out: r.stdout, err: r.stderr };
}

const versionsOf = (home: string, root = path.join(home, ".local", "share", "jig")): string[] => {
  try {
    return fs.readdirSync(path.join(root, "versions")).sort();
  } catch {
    return [];
  }
};
const linkOf = (home: string, bin = path.join(home, ".local", "bin")): string => {
  try {
    return fs.readlinkSync(path.join(bin, "jig"));
  } catch {
    return "";
  }
};
const installerLog = (w: World): string[] => (fs.existsSync(w.log) ? fs.readFileSync(w.log, "utf8").split("\n").filter((l) => l !== "") : []);
const leftovers = (w: World): string[] => fs.readdirSync(w.scratch).filter((f) => f.startsWith("jig-self-update."));

test("the PATH of a run never reaches the machine's own jig", { skip: !real }, (t) => {
  const w = world(t);
  const found = pathOf(w.home).split(path.delimiter).filter((d) => {
    try {
      fs.accessSync(path.join(d, "jig"), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  assert.deepEqual(found, [], "no jig on the PATH of a run");
  assert.equal(envOf(w)["JIG_SOURCE"], undefined);
  assert.equal(Object.keys(envOf(w)).filter((k) => k.startsWith("JIG_") && k !== "JIG_TEST_INSTALLER_LOG").length, 0);
});

// --- real runs --------------------------------------------------------------------------------------------------------

test("an update installs the newest release beside the others with that release's installer, and switches the link", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  installAt(w, "v0.1.0");
  assert.equal(linkOf(w.home), "../share/jig/versions/0.1.0/scripts/jig");
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.match(r.out, /^jig installed: .*\/\.local\/bin\/jig -> .*\/versions\/0\.2\.0 \(v0\.2\.0\)$/m, "the installer's own output passes through");
  assert.deepEqual(versionsOf(w.home), ["0.1.0", "0.2.0"], "the previous version is kept");
  assert.equal(linkOf(w.home), "../share/jig/versions/0.2.0/scripts/jig");
  assert.deepEqual(installerLog(w), [`installer 0.2.0 --repository ${w.bare} --ref v0.2.0 --no-path`], "the release's installer, with the explicit arguments and no directories");
  assert.deepEqual(leftovers(w), [], "the installer was taken into a directory that is gone");
  const run = proc(path.join(w.home, ".local", "bin", "jig"), ["version"], { env: envOf(w) });
  assert.equal(run.stdout.trim(), "jig 0.2.0");
});

test("a jig that is the newest already says so, and the run changes nothing", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  installAt(w, "v0.2.0");
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: already current at 0\.2\.0$/m);
  assert.deepEqual(versionsOf(w.home), ["0.2.0"], "nothing is cloned");
  assert.equal(linkOf(w.home), "../share/jig/versions/0.2.0/scripts/jig");
  assert.deepEqual(installerLog(w), [`installer 0.2.0 --repository ${w.bare} --ref v0.2.0 --no-path`]);
});

test("--version goes back with the installer of the CURRENT version, onto the folder that is kept", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  installAt(w, "v0.1.0");
  assert.equal(selfUpdate(w).code, 0);
  fs.rmSync(w.log, { force: true });
  const r = selfUpdate(w, ["--version", "v0.1.0"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: moved back 0\.2\.0 -> 0\.1\.0$/m);
  assert.equal(linkOf(w.home), "../share/jig/versions/0.1.0/scripts/jig");
  assert.deepEqual(versionsOf(w.home), ["0.1.0", "0.2.0"]);
  assert.deepEqual(installerLog(w), [`installer 0.2.0 --repository ${w.bare} --ref v0.1.0 --no-path`], "the current version's installer ran, not the old release's");
  // And forward again, with nothing newer to fetch.
  const again = selfUpdate(w);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
});

test("a release that does not exist, and a version in the wrong form, are refused with nothing changed", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  installAt(w, "v0.1.0");
  const before = { link: linkOf(w.home), versions: versionsOf(w.home) };
  const unknown = selfUpdate(w, ["--version", "9.9.9"]);
  assert.equal(unknown.code, 1);
  assert.equal(unknown.err, `jig: error: self-update: no release v9.9.9 at ${w.bare}\n`);
  for (const bad of [["--version", "1.2"], ["--version"], ["--version", "latest"], ["--bogus"], ["--json"]]) {
    const r = selfUpdate(w, bad);
    assert.equal(r.code, 1, bad.join(" "));
    assert.match(r.err, /^jig: error: self-update: (--version needs a release version X\.Y\.Z|unknown argument: .*)\n$/, bad.join(" "));
  }
  assert.deepEqual({ link: linkOf(w.home), versions: versionsOf(w.home) }, before);
  assert.deepEqual(installerLog(w), [], "no installer ran");
  assert.deepEqual(leftovers(w), []);
});

/** 0.51.2's layout: one checkout at the install root, detached at `tag`, and the bin-dir link relative to its scripts/jig. */
function legacyAt(w: World, tag: string): string {
  const share = path.join(w.home, ".local", "share");
  fs.mkdirSync(share, { recursive: true });
  fs.mkdirSync(path.join(w.home, ".local", "bin"), { recursive: true });
  const root = path.join(share, "jig");
  git(w.tmp, ["clone", "-q", "--branch", tag, w.bare, root], envOf(w));
  fs.symlinkSync("../share/jig/scripts/jig", path.join(w.home, ".local", "bin", "jig"));
  return root;
}

test("the single checkout of 0.51.2's layout is moved in place, never renamed, and Node is placed in it by the release's installer", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  const root = legacyAt(w, "v0.1.0");
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.equal(git(root, ["describe", "--tags", "--exact-match", "HEAD"], envOf(w)), "v0.2.0", "the root itself is at the release");
  assert.deepEqual(versionsOf(w.home), [], "no versions/ is made");
  assert.equal(linkOf(w.home), "../share/jig/scripts/jig", "the link is not touched");
  assert.deepEqual(installerLog(w), ["installer 0.2.0 --runtime-only"], "only the Node step, with the installer of the release now in the root");
  assert.deepEqual(leftovers(w), []);

  const again = selfUpdate(w);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /^self-update: already current at 0\.2\.0$/m);
  assert.deepEqual(installerLog(w), ["installer 0.2.0 --runtime-only", "installer 0.2.0 --runtime-only"], "an already current root still gets its Node");
});

test("a release that answers another version leaves 0.51.2's layout at the commit it was on", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0", { broken: true });
  const root = legacyAt(w, "v0.1.0");
  const r = selfUpdate(w);
  assert.equal(r.code, 1, r.out);
  assert.match(r.err, /^jig: error: self-update: v0\.2\.0 reports version unknown \(expected 0\.2\.0\); staying at 0\.1\.0$/m);
  assert.equal(git(root, ["describe", "--tags", "--exact-match", "HEAD"], envOf(w)), "v0.1.0");
  assert.deepEqual(installerLog(w), [], "no installer runs");
  assert.deepEqual(versionsOf(w.home), []);
});

test("--version goes back on 0.51.2's layout in place too, and asks the older release for no Node", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  const root = legacyAt(w, "v0.2.0");
  const r = selfUpdate(w, ["--version", "0.1.0"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: moved back 0\.2\.0 -> 0\.1\.0$/m);
  assert.equal(git(root, ["describe", "--tags", "--exact-match", "HEAD"], envOf(w)), "v0.1.0");
  assert.deepEqual(installerLog(w), []);
});

test("0.51.2's layout on a branch is fast-forwarded in place, as 0.51.2 does it", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.0.1", { untagged: true });
  const root = legacyAt(w, "main");
  const before = git(root, ["rev-parse", "--short", "HEAD"], envOf(w));
  release(w, "0.0.2", { untagged: true });
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  const after = git(root, ["rev-parse", "--short", "HEAD"], envOf(w));
  assert.equal(after, git(w.work, ["rev-parse", "--short", "HEAD"], envOf(w)));
  assert.equal(git(root, ["symbolic-ref", "--short", "HEAD"], envOf(w)), "main", "still on its branch");
  assert.ok(r.out.includes(`self-update: source updated, version unchanged at main (${before} -> ${after})`), r.out);
  assert.deepEqual(installerLog(w), ["installer 0.0.2 --runtime-only"]);
  assert.deepEqual(versionsOf(w.home), []);
});

test("0.51.2's layout with changes is refused before anything is checked out, as 0.51.2 refuses it", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  const root = legacyAt(w, "v0.1.0");
  fs.writeFileSync(path.join(root, "notes.txt"), "mine\n");
  const r = selfUpdate(w);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.err, /self-update: framework checkout has uncommitted changes; commit or stash before self-update: /);
  assert.equal(git(root, ["describe", "--tags", "--exact-match", "HEAD"], envOf(w)), "v0.1.0");
  assert.deepEqual(installerLog(w), []);
  // An ignored runtime/ is no change.
  fs.rmSync(path.join(root, "notes.txt"));
  fs.mkdirSync(path.join(root, "runtime"));
  fs.writeFileSync(path.join(root, "runtime", ".jig-runtime"), "x\n");
  fs.appendFileSync(path.join(root, ".git", "info", "exclude"), "/runtime\n");
  assert.equal(selfUpdate(w).code, 0);
});

test("a failed probe puts 0.51.2's layout on a branch back on its branch", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.0.1", { untagged: true });
  release(w, "0.2.0", { broken: true });
  const root = legacyAt(w, "main");
  git(root, ["reset", "-q", "--hard", "HEAD~1"], envOf(w));
  const r = selfUpdate(w, ["--version", "0.2.0"]);
  assert.equal(r.code, 1, r.out);
  assert.equal(git(root, ["symbolic-ref", "--short", "HEAD"], envOf(w)), "main", "on its branch again");
});

test("a release whose installer knows no --runtime-only (0.51.2) is not asked to place Node", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0", { oldInstaller: true });
  legacyAt(w, "v0.1.0");
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^self-update: already current at 0\.1\.0$/m);
  assert.deepEqual(installerLog(w), [], "its installer is not run");
  assert.doesNotMatch(r.err, /could not place Node/);
});

test("the Node step of 0.51.2's layout is only install.sh --runtime-only, or install.ps1 -RuntimeOnly on Windows", () => {
  const base = { installSh: "/t/install.sh", installPs1: "C:\\t\\install.ps1", repository: "", ref: "v0.2.0", runtimeOnly: true };
  assert.deepEqual(installerCommand({ ...base, platform: "posix" }), { shell: "sh", args: ["/t/install.sh", "--runtime-only"] });
  assert.deepEqual(installerCommand({ ...base, platform: "win32" }), { shell: "powershell", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\t\\install.ps1", "-RuntimeOnly"] });
});

test("a version on a branch is fast-forwarded with the installer of its upstream", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.0.1", { untagged: true });
  installAt(w, "main");
  assert.deepEqual(versionsOf(w.home), ["main"]);
  const before = git(path.join(w.home, ".local", "share", "jig", "versions", "main"), ["rev-parse", "--short", "HEAD"], envOf(w));
  release(w, "0.0.2", { untagged: true });
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  const dir = path.join(w.home, ".local", "share", "jig", "versions", "main");
  const after = git(dir, ["rev-parse", "--short", "HEAD"], envOf(w));
  assert.notEqual(after, before);
  assert.equal(after, git(w.work, ["rev-parse", "--short", "HEAD"], envOf(w)), "the folder is at what the branch has now");
  assert.ok(r.out.includes(`self-update: source updated, version unchanged at main (${before} -> ${after})`), r.out);
  assert.deepEqual(installerLog(w), [`installer 0.0.2 --repository ${w.bare} --ref main --no-path`], "the installer of the upstream, whose code the branch now has");
  const again = selfUpdate(w);
  assert.equal(again.code, 0, again.err);
  assert.ok(again.out.includes(`self-update: already current at main (${after})`), again.out);
});

test("a version on a branch whose head is a release stays on its branch", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  installAt(w, "main");
  assert.deepEqual(versionsOf(w.home), ["main"]);
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(versionsOf(w.home), ["main"], "no release folder was made: the development channel stays on its branch");
  assert.equal(linkOf(w.home), "../share/jig/versions/main/scripts/jig");
  assert.deepEqual(installerLog(w), [`installer 0.1.0 --repository ${w.bare} --ref main --no-path`]);
});

test("a global jig that is a checkout outside the install is refused, and nothing is touched", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  const dev = path.join(w.tmp, "dev");
  git(w.tmp, ["clone", "-q", "--branch", "main", w.bare, dev], envOf(w));
  const bin = path.join(w.home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(path.join(dev, "scripts", "jig"), path.join(bin, "jig"));
  const head = git(dev, ["rev-parse", "HEAD"], envOf(w));
  const r = selfUpdate(w);
  assert.equal(r.code, 1);
  assert.equal(r.err, `jig: error: self-update: the global jig at ${dev} is not a machine-wide install; update that checkout with git, or install a release with install.sh\n`);
  assert.equal(git(dev, ["rev-parse", "HEAD"], envOf(w)), head);
  assert.deepEqual(versionsOf(w.home), []);
  assert.deepEqual(installerLog(w), []);
  assert.equal(git(dev, ["status", "--porcelain"], envOf(w)), "");
});

test("a checkout of someone's own in a directory called versions/ is not taken for an install", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  const dev = path.join(w.tmp, "work", "versions", "dev");
  fs.mkdirSync(path.dirname(dev), { recursive: true });
  git(w.tmp, ["clone", "-q", "--branch", "v0.1.0", w.bare, dev], envOf(w));
  const bin = path.join(w.home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(path.join(dev, "scripts", "jig"), path.join(bin, "jig"));
  const head = git(dev, ["rev-parse", "HEAD"], envOf(w));
  const r = selfUpdate(w);
  assert.equal(r.code, 1);
  assert.match(r.err, /^jig: error: self-update: the global jig at .*\/versions\/dev is not a machine-wide install; update that checkout with git, or install a release with install\.sh\n$/);
  assert.equal(git(dev, ["rev-parse", "HEAD"], envOf(w)), head);
  assert.deepEqual(fs.readdirSync(path.dirname(dev)), ["dev"]);
  assert.deepEqual(installerLog(w), []);
});

test("Windows refuses an install outside the default directories, which install.ps1 cannot name", () => {
  assert.equal(windowsElsewhere("win32", "D:/jig/versions/0.1.0", undefined, undefined), undefined);
  assert.equal(windowsElsewhere("posix", "/x/versions/0.1.0", "/x", "/b"), undefined);
  assert.equal(windowsElsewhere("win32", "D:/jig/versions/0.1.0", "D:/jig", undefined), "self-update: the global jig at D:/jig/versions/0.1.0 is not installed in the default directories; on Windows run install.ps1 again instead");
  assert.ok(windowsElsewhere("win32", "C:/u/.local/share/jig/versions/0.1.0", undefined, "D:/bin") !== undefined);
});

test("no global jig on the PATH: refused with the way to install one", { skip: !real }, (t) => {
  const w = world(t);
  const r = selfUpdate(w);
  assert.equal(r.code, 1);
  assert.equal(r.err, "jig: error: self-update: no global jig on PATH; install it with: curl -fsSL https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh | bash\n");
  assert.deepEqual(installerLog(w), []);
});

test("an installer that fails leaves the link on the old version and the run with a non-zero status", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0", { broken: true });
  installAt(w, "v0.1.0");
  const r = selfUpdate(w);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /^jig: error: self-update: the installer of v0\.2\.0 failed; it put back what it had changed$/m);
  assert.equal(linkOf(w.home), "../share/jig/versions/0.1.0/scripts/jig");
  assert.deepEqual(versionsOf(w.home), ["0.1.0"], "the version that failed to verify never sits under its name");
  assert.doesNotMatch(r.out, /self-update: (updated|already|moved)/);
  assert.deepEqual(leftovers(w), []);
});

test("an install in directories of its own is given them, and only then", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  release(w, "0.2.0");
  const root = path.join(w.tmp, "opt", "jig");
  const bin = path.join(w.tmp, "opt", "bin");
  const env = envOf(w, { PATH: `${bin}${path.delimiter}${pathOf(w.home)}` });
  installAt(w, "v0.1.0", ["--install-dir", root, "--bin-dir", bin], env);
  const r = proc(process.execPath, [PORT, "self-update"], { cwd: w.tmp, env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.deepEqual(versionsOf(w.home, root), ["0.1.0", "0.2.0"]);
  assert.ok(linkOf(w.home, bin).endsWith("/versions/0.2.0/scripts/jig"));
  assert.deepEqual(installerLog(w), [`installer 0.2.0 --repository ${w.bare} --ref v0.2.0 --no-path --install-dir ${root} --bin-dir ${bin}`]);
  assert.deepEqual(versionsOf(w.home), [], "the default root was never made");
});

test("an origin of the old organisation is repointed before the fetch, and said", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0");
  installAt(w, "v0.1.0");
  const dir = path.join(w.home, ".local", "share", "jig", "versions", "0.1.0");
  // The old address fetches through an insteadOf of this test's own, so it still reaches the local bare repository.
  const env = envOf(w);
  git(dir, ["remote", "set-url", "origin", "https://github.com/fapost-lab/jig.git"], env);
  git(dir, ["config", "url." + w.bare + ".insteadOf", "https://github.com/fapost-jig/jig.git"], env);
  const r = selfUpdate(w);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("self-update: origin moved: https://github.com/fapost-lab/jig.git -> https://github.com/fapost-jig/jig.git\n"), r.out);
  assert.equal(git(dir, ["config", "--get", "remote.origin.url"], env), "https://github.com/fapost-jig/jig.git");
});

// --- the hand-off to a newer global jig ---------------------------------------------------------------------------

test("a newer global jig with a port is given the run, with its own loop guard", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0", { port: true });
  installAt(w, "v0.1.0");
  const r = selfUpdate(w, ["--version", "0.1.0"], { STUB_EXIT: "7" });
  assert.equal(r.code, 7, "the other jig's exit status is this command's");
  const line = r.out.split("\n").find((l) => l.startsWith("STUB "));
  assert.ok(line !== undefined, r.out);
  const stub = JSON.parse(line.slice(5)) as { argv: string[]; handed: string };
  assert.deepEqual(stub.argv, ["self-update", "--version", "0.1.0"]);
  assert.match(stub.handed, /^\d+\.\d+\.\d+/, "marked with the version of the jig that handed it over");
  assert.match(r.err, /^self-update: this jig is .*; handing the run to 9\.9\.9 from /m);
  assert.deepEqual(installerLog(w), [], "this run changed nothing");
});

test("a run that was handed over works where it is, and a global jig without a port is never given the run", { skip: !real }, (t) => {
  const w = world(t);
  release(w, "0.1.0", { port: true });
  release(w, "0.2.0");
  installAt(w, "v0.1.0");
  const handed = selfUpdate(w, [], { JIG_SELF_UPDATE_HANDED_OFF: "0.0.1" });
  assert.equal(handed.code, 0, handed.err);
  assert.doesNotMatch(handed.out, /STUB/);
  assert.match(handed.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);

  const v = world(t);
  release(v, "0.1.0", { declared: true });
  release(v, "0.2.0");
  installAt(v, "v0.1.0");
  const bash = selfUpdate(v);
  assert.equal(bash.code, 0, bash.err);
  assert.doesNotMatch(bash.err, /handing the run/);
  assert.match(bash.out, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m, "the port updated it itself");
  assert.equal(linkOf(v.home), "../share/jig/versions/0.2.0/scripts/jig");
});
