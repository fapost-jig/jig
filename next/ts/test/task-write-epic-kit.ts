// What the two `spec ship` files of the task write lock share: an epic whose finishing task is FIN, and a run of the command
// with a second writer in the middle of it.

import fs from "node:fs";
import { JigError } from "../src/core/errors.ts";
import { specShip } from "../src/core/spec/ship.ts";
import { epicFinishRefusal, finishingDeferral } from "../src/core/task/epic-audit.ts";
import { issueFromId } from "../src/core/task/new.ts";
import { cutEpics, DIRECT, removalStaged, workspace } from "./epic-kit.ts";
import { Stub } from "./forge-stub.ts";
import { coreCtx, git } from "./kit.ts";
import { programsEnv, stubRules, taskFile } from "./land-kit.ts";
import { promoteScene } from "./promote-kit.ts";
import { finding } from "./receipt-kit.ts";
import { quiet } from "./task-write-kit.ts";

export const P0 = finding("F1", "P0", "open", "-", "data is lost");

export const epic = promoteScene("write-spec-ship", () => cutEpics(["x"], DIRECT));

/** The epic's removal staged on <branch>, and FIN that finishes it with a nit open. */
export function finishing(dir: string, branch: string, keys: Record<string, string> = { finishes_epic: "epic/x" }): void {
  git(dir, "checkout", "-q", "-b", branch, "epic/x");
  removalStaged(dir);
  workspace(dir, "FIN", { class: "T0", status: "ready", branch: "task/FIN", base_branch: "main", knowledge_consolidated: "true", ...keys });
  fs.writeFileSync(taskFile(dir, "findings", "FIN"), NIT);
}

export const NIT = finding("F2", "P2", "open", "-", "a nit");
export const RECORDED = /spec ship: a finding was recorded while this ship was being checked, and nothing was committed: 1 blocking finding \(F1 P0 open -\)/;

/** `jig spec ship x` with <second> written before its first look at the index, which is after the epic's audit. */
export async function specShipWhile(dir: string, second: () => void): Promise<string> {
  const stub = new Stub(dir);
  let done = false;
  const ctx = coreCtx(dir, {
    forge: { rules: stubRules(stub), calls: [] },
    env: programsEnv(),
    wrapExec: (inner) => (cmd, args, opts) => {
      if (!done && cmd === "git" && args.join(" ").includes("ls-files --cached")) {
        done = true;
        second();
      }
      return inner(cmd, args, opts);
    },
  });
  try {
    await specShip(async () => ctx, ["x", "--message-file", "msg.txt"], dir, { out: quiet, err: quiet }, issueFromId, epicFinishRefusal, finishingDeferral);
  } catch (e) {
    if (e instanceof JigError) return e.message;
    throw e;
  }
  return "";
}
