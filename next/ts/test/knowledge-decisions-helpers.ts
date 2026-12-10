// Shared by the knowledge-decisions-supersede and knowledge-stubs-lifecycle tests (task bash-tests-to-ts-4): the moves
// the v0.51.2 tests/knowledge.t.sh scenarios repeat on a project of knowledge-helpers.ts.

import fs from "node:fs";
import path from "node:path";
import { cleanEnv, proc } from "./helpers.ts";
import { read } from "./knowledge-helpers.ts";

/** Rewrites one file of the project by replacing the first match of `from`. */
export function edit(dir: string, rel: string, from: string | RegExp, to: string): void {
  const text = read(dir, rel);
  if (typeof from === "string" ? !text.includes(from) : !from.test(text)) throw new Error(`${rel}: nothing matches ${String(from)}`);
  fs.writeFileSync(path.join(dir, rel), text.replace(from, to));
}

/** `git hash-object <rel>`: the blob hash a stub records for its source. */
export function hashOf(dir: string, rel: string): string {
  const r = proc("git", ["hash-object", rel], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  if (r.code !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}
