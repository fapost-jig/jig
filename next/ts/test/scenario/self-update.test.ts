// `jig self-update` through the whole CLI (convention-test-layers, layer 3): the launcher of this checkout run as a program, and this
// checkout's own install.sh as the installer of the fake releases. It shows that the layout and the words the fakes of
// self-update-helpers.ts stand for are the real installer's: a version beside the others and the link switched, and what a failed
// installer leaves. Which installer runs, and with what, is test/self-update-installs.test.ts.
//
// Nothing here may touch the machine's own install: a run has a temporary HOME, a PATH of the temporary `~/.local/bin` and the
// directories of node, git, bash and the system's coreutils, and no inherited JIG_* variable.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanEnv, proc, repoRoot } from "../helpers.ts";
import type { Proc } from "../helpers.ts";
import { answers, bin, machine, real, release, root, versionAt } from "../self-update-helpers.ts";
import type { World } from "../self-update-helpers.ts";

const skip = real ? false : "the installer links `jig` into a bin directory, which Windows does not give an unprivileged test";
const installSh = fs.readFileSync(path.join(repoRoot, "install.sh"), "utf8");

/** The directory of the first executable called `name` on the PATH of this process. */
const dirOf = (name: string): string | undefined =>
  (process.env["PATH"] ?? "").split(path.delimiter).find((d) => d !== "" && fs.existsSync(path.join(d, name)));

function runEnv(w: World): NodeJS.ProcessEnv {
  const dirs = [bin(w), path.dirname(process.execPath), dirOf("git"), dirOf("bash"), "/bin", "/usr/bin"].filter((d): d is string => d !== undefined);
  for (const d of dirs.slice(1)) assert.equal(fs.existsSync(path.join(d, "jig")), false, `the machine's own jig is on the PATH of a run: ${d}`);
  return cleanEnv({ HOME: w.home, PATH: [...new Set(dirs)].join(path.delimiter), TMPDIR: w.scratch, PWD: w.tmp });
}

const selfUpdate = (w: World, ...args: string[]): Proc => proc(process.execPath, [path.join(repoRoot, "scripts", "jig"), "self-update", ...args], { cwd: w.tmp, env: runEnv(w) });
const versions = (w: World): string[] => fs.readdirSync(path.join(root(w), "versions")).sort();
const link = (w: World): string => fs.readlinkSync(path.join(bin(w), "jig"));

/** A machine on 0.1.0; 0.2.0 is published too, and 0.3.0, which answers no version. */
const machineAt = (t: Parameters<typeof machine>[0]): World => {
  const w = machine(t, "real", (n) => {
    for (const v of ["0.1.0", "0.2.0"]) release(n, v, { installSh, jig: answers(v) });
    release(n, "0.3.0", { installSh, jig: "#!/usr/bin/env bash\nexit 1\n" });
  });
  versionAt(w, "v0.1.0");
  return w;
};

test("an update installs the release beside the version there is and switches the link; the installer's words pass through", { skip }, (t) => {
  const w = machineAt(t);
  const before = link(w);
  const r = selfUpdate(w, "--version", "v0.2.0");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^self-update: updated 0\.1\.0 -> 0\.2\.0$/m);
  assert.match(r.stdout, /^jig installed: .*\/\.local\/bin\/jig -> .*\/versions\/0\.2\.0 \(v0\.2\.0\)$/m);
  assert.deepEqual(versions(w), ["0.1.0", "0.2.0"], "the previous version is kept");
  assert.equal(link(w), before.replace("0.1.0", "0.2.0"), "the link has the form the fakes give it");
  assert.equal(proc(path.join(bin(w), "jig"), ["version"], { env: runEnv(w) }).stdout, "jig 0.2.0\n");
});

test("an installer that fails leaves the link on the old version, no folder of the new one, and a non-zero status", { skip }, (t) => {
  const w = machineAt(t);
  const before = link(w);
  const r = selfUpdate(w);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /^jig: error: self-update: the installer of v0\.3\.0 failed; it put back what it had changed$/m);
  assert.doesNotMatch(r.stdout, /self-update: (updated|already|moved)/);
  assert.equal(link(w), before);
  assert.deepEqual(versions(w), ["0.1.0"], "the version that failed to verify never sits under its name");
  assert.deepEqual(fs.readdirSync(w.scratch), []);
});
