// `jig checkout base [--from <branch>] [--json]`: take this checkout off a finished task's branch and back onto the base
// branch (adr-20261216-a-finished-branch-leaves-the-checkout). The guards are leave.ts's, the same ones the status item,
// the task actions table and housekeeping ask. Nothing is deleted: the branch is left for housekeeping's sweep.

import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import type { Lines } from "../forge/forge.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { leaveForBase, leaveRefusal } from "./leave.ts";

export const CHECKOUT_USAGE = "usage: jig checkout base [--from <branch>] [--json]";

export async function checkoutBase(project: () => Promise<JigCtx>, args: readonly string[], json: boolean, _err: Lines): Promise<string> {
  const words = args.filter((a) => a !== "--json");
  if (words[0] !== "base") throw new JigError("usage", words[0] === undefined ? CHECKOUT_USAGE : `checkout: unknown subcommand: ${words[0]}; ${CHECKOUT_USAGE}`);
  let from: string | undefined;
  for (let i = 1; i < words.length; i++) {
    if (words[i] === "--from" && i + 1 < words.length && !(words[i + 1] as string).startsWith("-") && from === undefined) from = words[++i];
    else throw new JigError("usage", `checkout base: unexpected argument: ${words[i]}; ${CHECKOUT_USAGE}`);
  }
  const ctx = await project();
  const { refusal, leave } = await leaveRefusal(ctx, from);
  if (refusal !== undefined) throw new JigError(refusal.code, refusal.message);
  const r = await leaveForBase(ctx, leave);
  if (!r.ok && r.headMoved === true) throw new JigError("checkout-moved", `checkout base: ${r.error}`);
  if (!r.ok) throw new JigError("failed", `checkout base: git cannot switch to ${leave.base}${r.error !== "" ? `: ${r.error}` : ""}`);
  const finished = leave.finished as string;
  if (!json) return `checkout: switched from ${leave.branch} to ${leave.base} (${finished})\n`;
  return (
    `{"from":${jsonQuote(leave.branch)},"to":${jsonQuote(leave.base)},"task":${jsonStrOrNull(leave.task ?? "")},` +
    `"finished":${jsonQuote(finished)},"head":${jsonQuote(r.head ?? "")},"fast_forwarded":${r.moved}}\n`
  );
}
