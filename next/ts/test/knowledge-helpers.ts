// Shared by the knowledge-*.test.ts files: `jig knowledge` run in-process against a project on disk with a real
// repository (the commands ask git which files there are, so a fake would restate the whole of it).

import fs from "node:fs";
import path from "node:path";
import { run } from "../src/cli/run.ts";
import { cleanEnv, proc } from "./helpers.ts";
import { knowledgeProject } from "./context-helpers.ts";

export { doc, task, write } from "./context-helpers.ts";

export interface Result {
  code: number;
  out: string;
  err: string;
}

/** A project with the three global documents and a repository on disk with one commit. */
export function project(t: { after(fn: () => void): void }, config = "git.base_branch: main\n"): string {
  return knowledgeProject(t, config, true);
}

export function jigKnowledge(cwd: string, args: readonly string[], stdin = "", env: Record<string, string> = {}): Promise<Result> {
  let out = "";
  let err = "";
  return run({
    argv: ["knowledge", ...args],
    env: { HOME: cwd, JIG_NOW: "1795788180", ...env },
    cwd,
    entryDir: path.join(import.meta.dirname, "..", "src", "cli"),
    io: { out: (x) => (out += x), err: (x) => (err += x) },
    stdin: () => Promise.resolve(stdin),
  }).then((code) => ({ code, out, err }));
}

/** `git <args>` in the project, committing as the tests do, at a given date when one is named. */
export function gitIn(dir: string, args: readonly string[], date?: string): void {
  const env = cleanEnv({ HOME: dir, ...(date === undefined ? {} : { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }) });
  const r = proc("git", args, { cwd: dir, env });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

export function commitAll(dir: string, message = "x", date?: string): void {
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["commit", "-q", "-m", message], date);
}

export function read(dir: string, rel: string): string {
  return fs.readFileSync(path.join(dir, rel), "utf8");
}
