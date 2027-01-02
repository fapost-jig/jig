// The gates a stage's sign-off passes in `jig task set` (design §4): `status ready` is verify's, `knowledge_consolidated
// true` consolidation's, and a bare triage task's close records its knowledge decision, so it passes the same. In bash's
// order, and before anything is written: the blocking findings, the review receipt, the route's records, then the
// project's own hooks. Ported from scripts/lib/task.sh: `_task_gate_blocking_message`, `_task_is_bare_triage`,
// `_task_receipt_covers`, `_task_route_evidence_missing`, `_task_route_evidence_list`, `_task_route_evidence_refusal`,
// `_task_route_evidence_gate` and the gate block of `_task_set_body`.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { LEDGER_WAY_OUT } from "../metrics/ledger.ts";
import { UNREAD_LEDGER, blockingFindings } from "../status/world.ts";
import { isFile, readText } from "../storage/taskwrite.ts";
import { contextGate } from "./contextgate.ts";
import { gateHooks } from "./hooks.ts";
import { redFirstGate } from "./redfirst.ts";
import { receiptGateMessage, receiptGet } from "./receipt.ts";
import { routeDepth, stateGet, validClass, workspaceDir } from "./read.ts";
import { routeStages } from "./route.ts";
import { gateState } from "./show.ts";
import { warn } from "./write.ts";
import { stateText, valueIn } from "./write.ts";
import type { Say } from "./write.ts";

/** Whether `blockingFindings` answered that it could not read the ledger: no count of findings is true then. */
export const ledgerUnread = (blocking: readonly string[]): boolean => blocking.some((l) => l.startsWith(`${UNREAD_LEDGER} `));

/** `_task_gate_blocking_message <id> <blocking-lines>`: the refusal for a gate that found blocking findings. */
export function blockingMessage(id: string, blocking: readonly string[]): string {
  const names = blocking.filter((l) => l !== "");
  const n = names.length;
  const unread = names.find((l) => l.startsWith(`${UNREAD_LEDGER} `));
  if (unread !== undefined) return `the findings ledger cannot be read, so nothing says that no finding blocks: ${unread.slice(UNREAD_LEDGER.length + 1)}; ${LEDGER_WAY_OUT}`;
  if (n === 1) {
    const fid = (names[0] as string).split(" ")[0] as string;
    return `${n} blocking finding (${names.join("; ")}); fix it and have a re-review close it (jig task finding set ${id} ${fid} closed), or dismiss it with the human's yes (jig task finding set ${id} ${fid} dismissed --reason <text>)`;
  }
  return `${n} blocking findings (${names.join("; ")}); fix each and have a re-review close it (jig task finding set ${id} <F-id> closed), or dismiss it with the human's yes (jig task finding set ${id} <F-id> dismissed --reason <text>)`;
}

/**
 * `_task_is_bare_triage`: a triage task as `task ship` filed it — `triage_of` set, no class and never started. It holds
 * decisions, not a change, so it has no route to prove and closes in one command.
 */
export function isBareTriage(ctx: JigCtx, id: string): boolean {
  return bareTriage(stateText(ctx, id));
}

/** `isBareTriage` of a state's text. */
export function bareTriage(state: string): boolean {
  if (valueIn(state, "triage_of") === "") return false;
  if (validClass(valueIn(state, "class"))) return false;
  return valueIn(state, "branch") === "";
}

/** `_task_receipt_covers <id> <stage>`: the receipt was written for that stage. */
function receiptCovers(ctx: JigCtx, id: string, stage: string): boolean {
  if (!isFile(`${workspaceDir(ctx, id)}/receipt`)) return false;
  let stages = receiptGet(ctx, id, "stages");
  if (stages === "") stages = receiptGet(ctx, id, "stage");
  return `,${stages},`.includes(`,${stage},`);
}

/** `[ -s file ]`. */
function nonEmpty(file: string): boolean {
  const t = readText(file);
  return t !== undefined && t !== "";
}

/**
 * `_task_route_evidence_missing <id> <point>`: one line per stage of the class's full route that leaves a record and has
 * not, each naming the command that writes it. <point> `ready` asks for every stage before verify, `consolidate` for verify too.
 */
export async function routeEvidenceMissing(ctx: JigCtx, id: string, point: "ready" | "consolidate"): Promise<string[]> {
  if (isBareTriage(ctx, id)) return [];
  const dir = workspaceDir(ctx, id);
  const cls = stateGet(ctx, id, "class");
  if (!validClass(cls)) return [`class (not classified, so there is no route: jig task set ${id} class Tn)`];
  const out: string[] = [];
  // Only a hotfix task reads a shorter route than the class's full one; `lean` changes no gate.
  const depth = routeDepth(ctx, id).depth === "hotfix" ? "hotfix" : "full";
  for (const raw of routeStages(cls, depth).split(",")) {
    const stage = raw.replace(/^ +/, "");
    switch (stage) {
      case "specify":
        if (!nonEmpty(`${dir}/spec.md`)) out.push(`specify (no spec.md: jig task artifact write ${id} spec)`);
        break;
      case "alternatives":
        if (!nonEmpty(`${dir}/alternatives.md`)) out.push(`alternatives (no alternatives.md: jig task artifact write ${id} alternatives)`);
        break;
      case "design":
        if (!nonEmpty(`${dir}/design.md`)) out.push(`design (no design.md: jig task artifact write ${id} design)`);
        break;
      case "human gate": {
        const g = await gateState(ctx, id);
        if (g === "approved") break;
        if (g === "changed") out.push(`human gate (the design changed after its approval: take it back to the gate, then jig task gate ${id} approved)`);
        else out.push(`human gate (no approval recorded: jig task gate ${id} approved)`);
        break;
      }
      case "review":
      case "independent review":
        if (!receiptCovers(ctx, id, "review")) out.push(`${stage} (no review receipt: jig task receipt ${id} --stage review)`);
        break;
      case "architecture review":
        if (!receiptCovers(ctx, id, "architecture-review")) out.push(`architecture review (no architecture-review receipt: jig task receipt ${id} --stage architecture-review)`);
        break;
      case "verify": {
        if (point !== "consolidate") break;
        const st = stateGet(ctx, id, "status");
        if (st !== "ready" && st !== "consolidated") out.push(`verify (not signed off: jig verify, then jig task set ${id} status ready)`);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/**
 * `_task_route_evidence_gate <id> <point> <command>`: refuse, as <command>, a task filed under the check whose route is
 * missing a record; warn, and pass, for a task filed before it.
 */
export async function routeEvidenceGate(ctx: JigCtx, id: string, point: "ready" | "consolidate", cmd: string, err: Say): Promise<void> {
  const missing = (await routeEvidenceMissing(ctx, id, point)).join("; ");
  if (missing === "") return;
  if (stateGet(ctx, id, "route_evidence") === "required") {
    throw die(`${cmd}: the route of ${id} (${stateGet(ctx, id, "class")}) is missing: ${missing}`);
  }
  warn(err, `${cmd}: ${id} was filed before route evidence was checked, so this passes without: ${missing}`);
}

/**
 * The gates of a sign-off, in bash's order: findings, receipt, route evidence, red first and the knowledge the change binds
 * (`ready` only), then the hooks. `ready` is verify's
 * sign-off (`status ready`); `consolidate` is the knowledge decision, which a bare triage task's close records too.
 */
export async function signoffGates(ctx: JigCtx, id: string, gate: "ready" | "consolidate", err: Say): Promise<void> {
  const blocking = blockingFindings(ctx, id);
  if (blocking.length > 0) throw die(`task set: ${blockingMessage(id, blocking)}`);
  const receipt = await receiptGateMessage(ctx, id);
  if (receipt !== "") throw die(`task set: ${receipt}`);
  await routeEvidenceGate(ctx, id, gate, "task set", err);
  if (gate === "ready") {
    await redFirstGate(ctx, id, err);
    await contextGate(ctx, id, err);
  }
  await gateHooks(ctx, id, gate, "task set", err);
}
