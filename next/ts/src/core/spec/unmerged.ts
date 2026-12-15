// The tasks of an epic whose work is not in it (`spec_epic_unmerged_tasks` in scripts/lib/spec.sh): asked before the
// epic's final pull request merges, and said when the task that finishes an epic ships to staging.

import type { JigCtx } from "../context.ts";
import { paths } from "../os/paths.ts";
import { isDir, isFile, readByteString, subdirNames } from "../storage/spec.ts";
import { validTaskId } from "../storage/state-read.ts";
import { SP } from "./awk.ts";
import { baseRef, isAncestor } from "./git.ts";
import { textOf } from "./out.ts";
import { AI_DIR } from "./project.ts";

/** The first `<key>: <value>` of a state file, as `sed -n 's/^<key>:[[:space:]]*//p' | head -n 1`. */
function stateValue(content: string, key: string): string {
  const re = new RegExp(`^${key}:${SP}*`);
  for (const l of content.split("\n")) if (re.test(l)) return l.replace(re, "");
  return "";
}

/** `spec_epic_unmerged_tasks <branch>`: the tasks cut from <branch> whose own branch is not in HEAD. */
export async function unmergedTasks(ctx: JigCtx, want: string): Promise<string[]> {
  const root = paths.join(ctx.root, AI_DIR, "workspace", "tasks");
  if (!isDir(root)) return [];
  const names: string[] = [];
  for (const name of subdirNames(root)) {
    if (!validTaskId(name)) continue;
    const state = paths.join(root, name, "state");
    if (!isFile(state)) continue;
    const content = textOf(readByteString(state) ?? "");
    if (stateValue(content, "base_branch") !== want) continue;
    const status = stateValue(content, "status");
    if (status === "abandoned" || status === "archived") continue;
    const tbranch = stateValue(content, "branch");
    if (tbranch === "") continue;
    const ref = await baseRef(ctx, tbranch);
    if (ref === "") continue;
    if (!(await isAncestor(ctx, ref, "HEAD"))) names.push(name);
  }
  return names;
}
