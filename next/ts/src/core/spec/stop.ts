// `jig spec stop <id> --phase <n> --reason <text>` (spec_stop in scripts/lib/spec.sh): the coordinator of a phase run
// stops for the person, and the reason goes to the person's Telegram when they set it up (jig_notify_phase, detached).

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { isDir, isFile, readByteString } from "../storage/spec.ts";
import type { SpecOut } from "./out.ts";
import { AI_DIR, specsDir, validId } from "./project.ts";
import { phaseCounts, specTitle } from "./roadmap.ts";
import { notifyPhase } from "../notify/send.ts";
import { withEpicHint } from "./onepic.ts";

/** `$((10#<digits>))`: a decimal number in bash's 64 bits. */
function decimal(digits: string): bigint {
  return BigInt.asIntN(64, BigInt(digits));
}

export async function specStop(init: () => Promise<JigCtx>, args: readonly string[], out: SpecOut): Promise<void> {
  let id = "";
  let phase = "";
  let reason = "";
  let hasReason = false;
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--phase" || a === "--reason") {
      if (args.length - i < 2) throw die(`spec stop: ${a} requires a value`);
      if (a === "--phase") {
        phase = args[i + 1] as string;
      } else {
        reason = args[i + 1] as string;
        hasReason = true;
      }
      i += 2;
    } else if (a.startsWith("-")) {
      throw die(`spec stop: unknown argument: ${a}`);
    } else {
      if (id !== "") throw die(`spec stop: unexpected argument: ${a}`);
      id = a;
      i++;
    }
  }
  if (id === "") throw die("spec stop: missing spec id (usage: jig spec stop <id> --phase <n> --reason <text>)");
  if (!validId(id)) throw die(`spec stop: invalid spec id: ${id}`);
  if (phase === "") throw die("spec stop: missing --phase <n>");
  if (/[^0-9]/.test(phase)) throw die(`spec stop: --phase takes a phase number: ${phase}`);
  const number = decimal(phase);
  if (!hasReason) throw die("spec stop: --reason is required");
  if (reason === "") throw die("spec stop: --reason must not be empty");
  if (/[\t\n\r]/.test(reason)) throw die("spec stop: --reason must be a single line with no tab");
  const ctx = await init();
  const dir = paths.join(specsDir(ctx.root), id);
  const roadmap = paths.join(dir, "roadmap.md");
  if (!isDir(dir)) throw die(await withEpicHint(ctx, id, `spec stop: no such spec in this checkout: ${AI_DIR}/specs/${id}`));
  if (!isFile(roadmap)) throw die(`spec stop: ${AI_DIR}/specs/${id} has no roadmap.md`);
  const text = readByteString(roadmap) ?? "";
  const found = phaseCounts(text, new Set(), false).some(
    (r) => r.kind === "phase" && r.phase !== "" && !/[^0-9]/.test(r.phase) && decimal(r.phase) === number,
  );
  if (!found) throw die(`spec stop: ${AI_DIR}/specs/${id}/roadmap.md has no Phase ${number}`);
  const spec = paths.join(dir, "spec.md");
  const title = isFile(spec) ? Buffer.from(specTitle(readByteString(spec) ?? ""), "latin1").toString("utf8") : "";
  notifyPhase(ctx, id, String(number), title, reason);
  out.out(`spec stop: ${id} phase ${number}\n`);
}
