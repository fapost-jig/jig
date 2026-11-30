// Shared by the config-*.test.ts files: `jig config` run in-process on a real repository, and the same line run by the bash jig.

import fs from "node:fs";
import path from "node:path";
import { run } from "../src/cli/run.ts";
import { bashJig, makeProject, packageRoot, tmpDir } from "./helpers.ts";

export interface Result {
  code: number;
  out: string;
  err: string;
}

/** The pinned time every config test runs at (2026-11-27T14:03:00Z). */
export const NOW = "1795788180";

/** `jig config <args>` in-process in `cwd`, with the real git. */
export async function jigConfig(cwd: string, args: readonly string[], env: Record<string, string> = {}): Promise<Result> {
  let out = "";
  let err = "";
  const code = await run({
    argv: ["config", ...args],
    env: { HOME: cwd, JIG_NOW: NOW, ...env },
    cwd,
    entryDir: path.join(packageRoot, "src", "cli"),
    io: { out: (t) => (out += t), err: (t) => (err += t) },
  });
  return { code, out, err };
}

/** The bash jig's `config <args>`, as a Result. */
export function bashConfig(cwd: string, args: readonly string[], env: Record<string, string> = {}): Result {
  const r = bashJig(cwd, ["config", ...args], { JIG_NOW: NOW, ...env });
  return { code: r.code, out: r.stdout, err: r.stderr };
}

/** A project with a `.gitignore` that ignores the local file, as `jig init` leaves one. */
export function configProject(t: { after(fn: () => void): void }, ignored = true): string {
  const dir = makeProject(tmpDir(t), "git.base_branch: main\n");
  if (ignored) fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/config.local.yaml\n.ai/runtime/\n");
  return dir;
}

export function local(dir: string): string | undefined {
  try {
    return fs.readFileSync(path.join(dir, ".ai", "config.local.yaml"), "utf8");
  } catch {
    return undefined;
  }
}

/** The names left in `.ai/` that a write's temporary would have. */
export function tmpLeftovers(dir: string): string[] {
  return fs.readdirSync(path.join(dir, ".ai")).filter((n) => n.includes(".tmp."));
}
