// What the port does where bash had its process-wide exit cleanup (jig_cleanup_add, jig_on_exit): a temporary file dies
// with the command that made it, whether the command ends, fails or is interrupted. The port keeps no registry. A write
// publishes through a temporary and removes it where the publish fails (os/files.ts replaceFile), and a Jig told to
// stop (INT, TERM, HUP) runs its cleanup, ends the process trees it started and exits 128 + N (os/process.ts onStop).
// The interrupted case is about a real process, so it runs one: a driver of a few lines that imports the port's own code.
//
// Moved from tests/cleanup.t.sh (task bash-tests-to-ts-7). The behaviour rests on adr-20260926-an-interrupted-upgrade-is-
// repeated-not-rolled-back (an interruption leaves nothing half-written behind), adr-20261210-parity-is-retired-after-its-last-run
// (a failing or refused command leaves no temporary file behind in the port) and adr-20261130-the-typescript-port-
// reaches-the-os-only-through-core-os (the stop handlers and the process trees are core/os's).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { replaceFile } from "../src/core/os/files.ts";
import { pidAlive } from "../src/core/os/process.ts";
import { packageRoot, tmpDir } from "./helpers.ts";

const posix = { skip: process.platform === "win32" ? "a signal ends no native Windows program the way a POSIX one" : false };
const processModule = pathToFileURL(path.join(packageRoot, "src", "core", "os", "process.ts")).href;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(file: string, seconds = 30): Promise<void> {
  const end = Date.now() + seconds * 1000;
  while (!fs.existsSync(file) || fs.statSync(file).size === 0) {
    if (Date.now() > end) throw new Error(`never appeared: ${file}`);
    await sleep(25);
  }
}

/** A driver script of its own, run by this Node; resolves with its exit status once it ended, and the signal sent to it. */
function drive(dir: string, body: string): { child: ReturnType<typeof spawn>; done: Promise<number | null> } {
  const script = path.join(dir, "driver.ts");
  fs.writeFileSync(script, `import fs from "node:fs";\nimport { onStop, runBounded } from ${JSON.stringify(processModule)};\n${body}\n`);
  const child = spawn(process.execPath, [script], { cwd: dir, stdio: "ignore" });
  const done = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, done };
}

const CLEANUP = `
fs.writeFileSync("a.tmp", "x");
fs.writeFileSync("b.tmp", "y");
onStop(async () => {
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync("a.tmp");
  fs.writeFileSync("ran", "cleanup");
});
fs.writeFileSync("armed", "up");
setInterval(() => {}, 1000);
`;

const STOPS = [
  ["SIGTERM", 143, "a SIGTERM runs the stop's cleanup, which may take a moment, and ends the command with 128 + the signal; what was not registered stays"],
  ["SIGINT", 130, "a SIGINT runs the stop's cleanup, which may take a moment, and ends the command with 128 + the signal; what was not registered stays"],
] as const;

for (const [signal, status, title] of STOPS) {
  test(title, posix, async (t) => {
    const dir = tmpDir(t, "jig-cleanup-");
    const { child, done } = drive(dir, CLEANUP);
    await waitFor(path.join(dir, "armed"));
    child.kill(signal);
    assert.equal(await done, status);
    assert.equal(fs.existsSync(path.join(dir, "a.tmp")), false, "the registered file survived");
    assert.equal(fs.readFileSync(path.join(dir, "ran"), "utf8"), "cleanup", "the cleanup was cut short");
    assert.equal(fs.existsSync(path.join(dir, "b.tmp")), true, "an unregistered file was removed");
  });
}

test("a TERM ends the whole tree of a command Jig is waiting on, and no child outlives it", posix, async (t) => {
  const dir = tmpDir(t, "jig-cleanup-");
  const { child, done } = drive(
    dir,
    `onStop(async () => { fs.writeFileSync("cleaned", "yes"); });
fs.writeFileSync("armed", "up");
// The project's command starts a grandchild that would outlive its parent, records its pid and waits for ever.
await runBounded('sleep 300 & echo $! > grandchild.pid; wait', { cwd: process.cwd(), env: {}, seconds: 0 });`,
  );
  await waitFor(path.join(dir, "armed"));
  await waitFor(path.join(dir, "grandchild.pid"));
  const grandchild = Number(fs.readFileSync(path.join(dir, "grandchild.pid"), "utf8").trim());
  assert.ok(pidAlive(grandchild));
  child.kill("SIGTERM");
  assert.equal(await done, 143);
  for (let i = 0; i < 100 && pidAlive(grandchild); i++) await sleep(50);
  assert.equal(pidAlive(grandchild), false, "the child of an interrupted jig outlived it");
  assert.equal(fs.existsSync(path.join(dir, "cleaned")), true);
});

test("a publish that fails leaves no temporary file behind, and the file it was to replace is as it was", { skip: process.platform === "win32" ? "a rename onto a directory is retried there" : false }, (t) => {
  const dir = tmpDir(t, "jig-cleanup-");
  const target = path.join(dir, "state");
  fs.mkdirSync(path.join(target, "inner"), { recursive: true });
  assert.throws(() => replaceFile(target, "new\n", `${target}.tmp.${process.pid}`));
  assert.deepEqual(fs.readdirSync(dir), ["state"]);
  assert.ok(fs.statSync(target).isDirectory());
  // A neighbour with another pid is nobody's to remove.
  fs.writeFileSync(path.join(dir, "a.tmp.1"), "");
  const file = path.join(dir, "ok");
  replaceFile(file, "fine\n", `${file}.tmp.${process.pid}`);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["a.tmp.1", "ok", "state"]);
  assert.equal(fs.readFileSync(file, "utf8"), "fine\n");
});
