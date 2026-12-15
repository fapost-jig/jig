// Shared by the config-*.test.ts files: `jig config` run in-process on a real repository, and the same line run by the bash jig.

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { run } from "../src/cli/run.ts";
import { fixedClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import type { JigCtx } from "../src/core/context.ts";
import { exec } from "../src/core/exec.ts";
import { baselineJig, makeProject, packageRoot, repoRoot, tmpDir } from "./helpers.ts";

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
  const r = baselineJig(cwd, ["config", ...args], { JIG_NOW: NOW, ...env });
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

/** A core context over the project with the registry's key lists and the real process runner, as the readers of `config` take it. */
export function jigCtx(root: string): JigCtx {
  return { root, exec, clock: fixedClock(1790000000), env: { HOME: root }, keys: KEY_LISTS, lib: path.join(repoRoot, "scripts", "lib") };
}

/** `_config_accepts`: the pair is taken by `jig config set --local`. */
export async function accepts(dir: string, key: string, value: string): Promise<void> {
  const r = await jigConfig(dir, ["set", key, value, "--local"]);
  assert.equal(r.code, 0, `expected ${key}=${JSON.stringify(value)} to be accepted: ${r.err}`);
}

/** `_config_rejects`: the pair is refused as an invalid value. */
export async function rejects(dir: string, key: string, value: string): Promise<void> {
  const r = await jigConfig(dir, ["set", key, value, "--local"]);
  assert.equal(r.code, 1, `expected ${key}=${JSON.stringify(value)} to be rejected`);
  assert.ok(r.err.includes("invalid value"), `rejection for ${key}=${JSON.stringify(value)} did not name the value: ${r.err}`);
}

/** `hk_cfg <key> <value>`: rewrite one line of the project's config.yaml, or add it. */
export function setConfig(dir: string, key: string, value: string): void {
  const file = path.join(dir, ".ai", "config.yaml");
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (at >= 0) lines[at] = `${key}: ${value}`;
  else lines.splice(lines.length - 1, 0, `${key}: ${value}`);
  fs.writeFileSync(file, lines.join("\n"));
}
