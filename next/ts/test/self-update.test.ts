// The decisions of `jig self-update` as data (core/install/self-update.ts; convention-test-layers, layer 1): the command's words,
// release tags, the target, whose installer runs and its command line on each platform, the old organisation's origin. The runs are
// self-update-installs.test.ts, self-update-global.test.ts and self-update-checkout.test.ts, the real installer
// scenario/self-update*.test.ts.

import assert from "node:assert/strict";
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

test("the Node step of 0.51.2's layout is only install.sh --runtime-only, or install.ps1 -RuntimeOnly on Windows", () => {
  const base = { installSh: "/t/install.sh", installPs1: "C:\\t\\install.ps1", repository: "", ref: "v0.2.0", runtimeOnly: true };
  assert.deepEqual(installerCommand({ ...base, platform: "posix" }), { shell: "sh", args: ["/t/install.sh", "--runtime-only"] });
  assert.deepEqual(installerCommand({ ...base, platform: "win32" }), { shell: "powershell", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\t\\install.ps1", "-RuntimeOnly"] });
});

test("Windows refuses an install outside the default directories, which install.ps1 cannot name", () => {
  assert.equal(windowsElsewhere("win32", "D:/jig/versions/0.1.0", undefined, undefined), undefined);
  assert.equal(windowsElsewhere("posix", "/x/versions/0.1.0", "/x", "/b"), undefined);
  assert.equal(windowsElsewhere("win32", "D:/jig/versions/0.1.0", "D:/jig", undefined), "self-update: the global jig at D:/jig/versions/0.1.0 is not installed in the default directories; on Windows run install.ps1 again instead");
  assert.ok(windowsElsewhere("win32", "C:/u/.local/share/jig/versions/0.1.0", undefined, "D:/bin") !== undefined);
});
