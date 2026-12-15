// Shared by the checkout-*.test.ts files (moved from tests/checkout.t.sh, task bash-tests-to-ts-6): a committed project, the
// runtime's records read and written the way the bash tests did, and a command run as a given session.

import fs from "node:fs";
import path from "node:path";
import { jig, taskProject } from "./task-helpers.ts";
import type { JigOpts, Result, TestCtx } from "./task-helpers.ts";

/** A committed project of Jig's (`fixture_jig_repo`): the framework's adapters are reached through the running port. */
export const checkoutProject = (t: TestCtx): string => taskProject(t);

/** `jig <argv>` as the session `id` (CLAUDE_CODE_SESSION_ID); no id means no session. */
export function asSession(dir: string, id: string | undefined, argv: readonly string[], o: JigOpts = {}): Promise<Result> {
  return jig(dir, argv, id === undefined ? o : { ...o, env: { ...o.env, CLAUDE_CODE_SESSION_ID: id } });
}

/** A runtime record's path (`.ai/runtime/<rel>`). */
export const rec = (dir: string, rel: string): string => path.join(dir, ".ai", "runtime", rel);

/** The text of a runtime record, or undefined when there is none. */
export function recText(dir: string, rel: string): string | undefined {
  try {
    return fs.readFileSync(rec(dir, rel), "utf8");
  } catch {
    return undefined;
  }
}

/** Write a runtime record, directories included. */
export function putRec(dir: string, rel: string, body: string): void {
  fs.mkdirSync(path.dirname(rec(dir, rel)), { recursive: true });
  fs.writeFileSync(rec(dir, rel), body);
}

/** `touch -t 202001010000`: the record is older than any busy window. */
export function ageRec(dir: string, rel: string): void {
  const long = new Date("2020-01-01T00:00:00Z");
  fs.utimesSync(rec(dir, rel), long, long);
}
