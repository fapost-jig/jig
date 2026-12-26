// A run of node's test runner over one file that hangs or waits, for the tests of tools/stuck.ts. The files are written outside the
// repository, so no run of the suite meets them.

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpDir } from "./helpers.ts";

export const STUCK = pathToFileURL(fileURLToPath(new URL("../tools/stuck.ts", import.meta.url))).href;

/** The command of a runner over one file that imports the watcher itself, as a file of the suite does through test/helpers.ts. */
export function runner(t: { after(fn: () => void): void }, body: string, limit: string): { args: string[]; env: NodeJS.ProcessEnv; dir: string } {
  const dir = tmpDir(t);
  const file = path.join(dir, "hangs.test.mjs");
  fs.writeFileSync(file, `import fs from "node:fs";\nimport { test } from "node:test";\nimport ${JSON.stringify(STUCK)};\n${body}\n`);
  // Without this node takes the runner for a file of the run it is started in.
  const { NODE_TEST_CONTEXT: _, ...rest } = process.env;
  return { args: ["--test", file], env: { ...rest, JIG_TEST_STUCK_SECONDS: limit }, dir };
}

export const there = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The exit status of a runner and everything it said. */
export async function ended(child: ChildProcessWithoutNullStreams): Promise<{ code: number | null; out: string }> {
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => void (out += String(d)));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { code, out };
}

/** The pid a fixture wrote beside itself, once it is there. */
export async function pidOf(dir: string): Promise<number> {
  const file = path.join(dir, "pid");
  for (let i = 0; i < 600 && !(fs.existsSync(file) && fs.readFileSync(file, "utf8") !== ""); i++) await sleep(50);
  return Number(fs.readFileSync(file, "utf8"));
}

export const TELLS_PID = 'fs.writeFileSync(new URL("pid", import.meta.url), String(process.pid));';
