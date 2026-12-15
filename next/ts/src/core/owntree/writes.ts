// `jig writes` (scripts/lib/writes.sh): the writes made in Jig's own tree — `list` says what waits and where, `ship`
// carries one further than the write itself did: a push that failed, the pull request after `agent.git` was raised,
// and at `merge` the merge, which a write never waits for.

import type { JigCtx } from "../context.ts";
import { JigError, die } from "../errors.ts";
import type { Lines } from "../forge/forge.ts";
import { git, text } from "../exec.ts";
import { validTaskId } from "../storage/state-read.ts";
import { writeText } from "../storage/owntree.ts";
import { OwnTree } from "./owntree.ts";

export const WRITES_USAGE = "usage: jig writes [list] [--json] | jig writes ship <target> [--json]; <target> is spec:<id> or knowledge";

/** `_writes_list`: one line, or one JSON object, per write that waits. */
export async function writesList(project: () => Promise<JigCtx>, args: readonly string[], json: boolean, err: Lines): Promise<string> {
  if (args.length > 0) throw new JigError("usage", `writes list: unexpected argument: ${args[0]}`);
  const ctx = await project();
  const ot = new OwnTree(ctx, err);
  let out = "";
  const objs: string[] = [];
  for (const target of ot.targets()) {
    if (json) {
      const o = await ot.waitingJson(target);
      if (o !== "") objs.push(`${o}}`);
    } else if (await ot.waiting(target)) {
      const where = ot.r.pr !== "" ? ot.r.pr : ot.r.pushed === "1" ? "pushed, no pull request" : "not pushed";
      out += `${target}  ${ot.r.branch} -> ${ot.r.base}  ${ot.wCommits} commit(s)  ${where}\n`;
    }
  }
  if (json) out += `{"writes":[${objs.join(",")}]}\n`;
  return out;
}

/** `_writes_over <target>`: the write is over with nothing left to send; say so in its record, then answer not-found. */
async function over(ot: OwnTree, target: string): Promise<never> {
  await ot.recordOver(target);
  switch (ot.jWhy) {
    case "closed":
      throw new JigError("not-found", `writes ship: the pull request of ${target} was closed unmerged, and its edits do not come back; the next edit goes on a new name`);
    case "merged":
      throw new JigError("not-found", `writes ship: the pull request of ${target} merged with these edits, so nothing waits; the next edit goes on a new name`);
    case "dropped":
      throw new JigError("not-found", `writes ship: origin no longer has ${ot.branch}, which it held, and what it dropped does not come back; the next edit goes on a new name`);
    default:
      throw new JigError("not-found", `writes ship: what ${ot.branch} holds is already on ${ot.base}, so nothing of ${target} waits`);
  }
}

/**
 * `_writes_mark_merged <target> <sha>`: after the merge of <sha>, mark the record merged, under the lock again and from
 * the record as it reads now — only a record still of this branch, this tip and this pull request.
 */
async function markMerged(ot: OwnTree, target: string, sha: string): Promise<void> {
  if (!ot.lock.take("writes ship", `${ot.recordsDir()}/lock`)) {
    ot.note = `merged; another write held the lock, so the record of ${target} was left as it was`;
    return;
  }
  if (ot.recordRead(target) && ot.r.branch === ot.branch && ot.r.commit === ot.commit && ot.r.pr === ot.pr && (await ot.sha(`refs/heads/${ot.branch}`)) === sha) {
    ot.base = ot.r.base;
    ot.pushed = ot.r.pushed;
    ot.sent = ot.r.sent;
    ot.ended = ot.r.ended;
    ot.merged = "1";
    await ot.recordWrite(target);
  }
  ot.lock.release();
}

/**
 * `_writes_ship <target>`: take a waiting write as far as the level now allows. The lock is given back before the
 * wait for CI, so edits can go on meanwhile; one that lands moves the branch, and the merge, which names the commit,
 * refuses.
 */
export async function writesShip(project: () => Promise<JigCtx>, args: readonly string[], json: boolean, err: Lines): Promise<string> {
  if (args.length !== 1) throw new JigError("usage", `writes ship: give one target; ${WRITES_USAGE}`);
  const target = args[0] as string;
  const who = "writes ship";
  if (target.startsWith("spec:")) {
    if (!validTaskId(target.slice(5))) throw new JigError("usage", `writes ship: not a valid spec id: ${target}`);
  } else if (target !== "knowledge") throw new JigError("usage", `writes ship: not a target: ${target}; ${WRITES_USAGE}`);
  const ctx = await project();
  const ot = new OwnTree(ctx, err);
  try {
    await ot.begin(who, target, "");
    if (!ot.recordRead(target)) throw new JigError("not-found", `writes ship: nothing of ${target} waits`);
    const recPushed = ot.r.pushed;
    await ot.fetch(ot.r.base);
    if (!(await ot.waiting(target))) throw new JigError("not-found", `writes ship: nothing of ${target} waits`);
    // waiting() read `pushed` from the refs; judge() wants what the record says.
    ot.r.pushed = recPushed;
    await ot.judge(ot.r.branch, ot.r.base);
    if (ot.j === "gone") await over(ot, target);
    if (ot.j === "none" || ot.j === "ff") throw new JigError("not-found", `writes ship: nothing of ${target} waits`);
    // Merged below the tip: what is above it waits for a new pull request.
    if (ot.j === "spent") ot.r.pr = "";
    let tip = ot.wTip;
    // The local branch was deleted and origin still holds it: cut it again at origin's tip, unless an edit the record
    // names never reached origin.
    if (ot.jLocal === "" && ot.jTip !== "") {
      if (ot.r.commit !== "" && !(await ot.ancestor(ot.r.commit, ot.jTip))) {
        throw new JigError(
          "write-still-waits",
          `${who}: ${ot.r.branch} was deleted here with ${ot.r.commit}, which never reached origin; bring it back (git branch ${ot.r.branch} ${ot.r.commit}), then try again`,
        );
      }
      const r = await git(ctx, ctx.root, ["update-ref", `refs/heads/${ot.r.branch}`, ot.jTip, ""]);
      if (r.code !== 0) throw die(`${who}: could not cut ${ot.r.branch} again at origin's ${ot.jTip}: ${(text(r.stderr) + text(r.stdout)).replace(/\n+$/, "")}`);
      tip = ot.jTip;
    }
    ot.resumeFrom(ot.r.branch, ot.r.base, tip, ot.wCommits, await ot.baseRefOf(ot.r.base));
    const title = `Edits made through Jig: ${target}`;
    const msg = ot.tempFile("jig-writes");
    const body = `${msg}.body`;
    ot.cleanupAdd(body);
    writeText(msg, `${title}\n`);
    writeText(body, "Committed by Jig on a branch of its own; each commit is one edit.\n");
    await ot.shipSteps(title, body);
    await ot.recordWrite(target);
    // Only once the steps reached the pull request: one that stopped on the way has said why in the note.
    if (ot.level === "merge" && ot.pr !== "" && ot.shipAtPr) {
      const sha = await ot.sha(`refs/heads/${ot.branch}`);
      ot.lock.release();
      const cap = await ot.capture(async (p) => {
        await ot.forge.shipMerge(who, ot.pr, sha, "any", p);
      });
      const at = cap.text.indexOf("not merged: ");
      if (cap.text.includes("not merged:") && at >= 0) ot.note = cap.text.slice(at + "not merged: ".length);
      else if (cap.text.includes("not merged:")) ot.note = cap.text;
      else if (cap.text.includes("merged")) {
        ot.merged = "1";
        ot.note = "";
      } else ot.note = cap.text;
      if (ot.merged === "1") await markMerged(ot, target, sha);
    }
    if (json) return `{"write":${ot.answerJson()}}\n`;
    return `writes ship: ${target}\n${ot.answerText()}`;
  } finally {
    await ot.close();
  }
}
