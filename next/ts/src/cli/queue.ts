// `jig queue`: the command line of the queue (`cmd_queue`, `_queue_main`, `_queue_write`, `_queue_prune` of
// scripts/lib/queue.sh): the arguments are checked here, before the project is asked for, as bash checks them.

import type { Clock } from "../core/clock.ts";
import type { JigCtx } from "../core/context.ts";
import { JigError } from "../core/errors.ts";
import { queueWrite } from "../core/queue/change.ts";
import type { WriteRequest } from "../core/queue/change.ts";
import { queueList } from "../core/queue/list.ts";
import { adviceJson, adviceText, queueAdvice } from "../core/queue/next.ts";
import { queuePrune } from "../core/queue/prune.ts";

export const QUEUE_USAGE =
  "usage: jig queue [list] [--json] | jig queue next [--json] | jig queue set <ref> --priority <0-5|none> | jig queue move <ref> (--before <ref> | --after <ref> | --top | --bottom) | jig queue depend <ref> --on <ref> --reason <text> | jig queue undepend <ref> --on <ref> | jig queue remove <ref> | jig queue request <ref> pause [--reason <text>] | jig queue cancel <ref> pause | jig queue prune [--dry-run]; every write takes [--revision <n>] [--json]; <ref> is task:<id>, epic:<spec-id> or <id>";

/** What the command needs of the project, asked for only when a subcommand does (`jig_require_init`). */
export interface QueueEnv {
  /** The project the command runs in; throws `not-a-repository` or `not-initialised` as `jig_require_init` does. */
  readonly project: () => Promise<JigCtx>;
  readonly clock: Clock;
  /** Where a warning goes (`jig_warn`). */
  readonly warn: (text: string) => void;
}

const WRITES = new Set(["set", "move", "depend", "undepend", "remove", "request", "cancel"]);

/** `jig_revision_valid`: `0`, or digits without a leading zero. */
function revisionValid(v: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(v);
}

/** `_queue_need_value`: the option at `args[at]` takes a value. */
function needValue(args: readonly string[], at: number): string {
  if (args.length - at < 2) throw new JigError("usage", `queue: ${args[at] as string} requires a value`);
  return args[at + 1] as string;
}

/** `--revision <n>` after its words are taken: undefined when not given. */
function revisionOf(given: boolean, value: string): number | undefined {
  if (!given) return undefined;
  if (value === "") throw new JigError("usage", "queue: --revision is empty");
  if (!revisionValid(value)) throw new JigError("usage", `queue: --revision is not a revision: ${value}`);
  return Number(value);
}

const SPACE_ONLY = /^[ \t\n\v\f\r]*$/;

/** One line in the file: tabs and line breaks become spaces. */
function oneLine(reason: string): string {
  return reason.replace(/[\t\r\n]/g, " ");
}

/** `_queue_write`'s reading of its words, up to `jig_require_init`: every refusal here is a `usage`. */
function parseWrite(sub: WriteRequest["sub"], words: readonly string[]): WriteRequest {
  const usage = (m: string): JigError => new JigError("usage", m);
  if (words.length < 1) throw usage(`queue ${sub}: missing <ref>; ${QUEUE_USAGE}`);
  if ((words[0] as string).startsWith("-")) throw usage(`queue ${sub}: missing <ref> before ${words[0] as string}; ${QUEUE_USAGE}`);
  const target = words[0] as string;
  let rest = words.slice(1);
  let kind = "";
  if (sub === "request" || sub === "cancel") {
    // What is asked, after the reference: `pause` is the one kind there is.
    if (rest.length < 1) throw usage(`queue ${sub}: missing the kind after ${target} (pause); ${QUEUE_USAGE}`);
    kind = rest[0] as string;
    rest = rest.slice(1);
    if (kind !== "pause") throw usage(`queue ${sub}: unknown kind: ${kind} (expected pause)`);
  }
  let rev = "";
  let revGiven = false;
  let prio = "";
  let place: WriteRequest["place"] = "";
  let anchor = "";
  let on = "";
  let reason = "";
  let seenReason = false;
  const unexpected = (a: string): JigError => usage(`queue ${sub}: unexpected argument: ${a}`);
  const onePlace = (): JigError => usage("queue move: give one of --before, --after, --top, --bottom");
  for (let i = 0; i < rest.length; ) {
    const a = rest[i] as string;
    switch (a) {
      case "--revision":
        rev = needValue(rest, i);
        revGiven = true;
        i += 2;
        break;
      case "--priority":
        if (sub !== "set") throw unexpected(a);
        prio = needValue(rest, i);
        i += 2;
        break;
      case "--before":
      case "--after":
        if (sub !== "move") throw unexpected(a);
        anchor = needValue(rest, i);
        if (place !== "") throw onePlace();
        place = a === "--before" ? "before" : "after";
        i += 2;
        break;
      case "--top":
      case "--bottom":
        if (sub !== "move") throw unexpected(a);
        if (place !== "") throw onePlace();
        place = a === "--top" ? "top" : "bottom";
        i += 1;
        break;
      case "--on":
        if (sub !== "depend" && sub !== "undepend") throw unexpected(a);
        on = needValue(rest, i);
        i += 2;
        break;
      case "--reason":
        if (sub !== "depend" && sub !== "request") throw unexpected(a);
        reason = needValue(rest, i);
        seenReason = true;
        i += 2;
        break;
      default:
        throw unexpected(a);
    }
  }
  const revision = revisionOf(revGiven, rev);
  switch (sub) {
    case "set":
      if (prio === "") throw usage("queue set: --priority is required");
      if (prio === "none") prio = "-";
      else if (!/^[0-5]$/.test(prio)) throw usage(`queue set: --priority is 0 (most urgent) to 5, or none: ${prio}`);
      break;
    case "move":
      if (place === "") throw onePlace();
      break;
    case "depend":
      if (on === "") throw usage("queue depend: --on is required");
      if (!seenReason) throw usage("queue depend: --reason is required: a dependency without a reason is not one");
      reason = oneLine(reason);
      if (SPACE_ONLY.test(reason)) throw usage("queue depend: --reason is empty");
      break;
    case "undepend":
      if (on === "") throw usage("queue undepend: --on is required");
      break;
    case "request":
      // One line in the file, as a dependency's reason; an empty one is none.
      reason = oneLine(reason);
      if (SPACE_ONLY.test(reason)) reason = "";
      break;
    default:
  }
  return { sub, target, kind, revision, priority: prio, place, anchor, on, reason };
}

/** `_queue_prune`'s reading of its words, up to `jig_require_init`. */
function parsePrune(words: readonly string[]): { dryRun: boolean; revision: number | undefined } {
  let dryRun = false;
  let rev = "";
  let revGiven = false;
  for (let i = 0; i < words.length; ) {
    const a = words[i] as string;
    if (a === "--dry-run") {
      dryRun = true;
      i += 1;
    } else if (a === "--revision") {
      rev = needValue(words, i);
      revGiven = true;
      i += 2;
    } else throw new JigError("usage", `queue prune: unexpected argument: ${a}`);
  }
  return { dryRun, revision: revisionOf(revGiven, rev) };
}

/**
 * `_queue_main`: what the command prints on standard output, for the arguments with `--json` already taken out. With
 * `asJson` the output is the producer's data of the envelope.
 */
export async function runQueue(args: readonly string[], asJson: boolean, env: QueueEnv): Promise<string> {
  const sub = args[0] ?? "list";
  const rest = args.slice(1);
  switch (sub) {
    case "list": {
      if (rest.length > 0) throw new JigError("usage", `queue list: unexpected argument: ${rest[0] as string}`);
      return queueList(await env.project(), asJson);
    }
    case "next": {
      if (rest.length > 0) throw new JigError("usage", `queue next: unexpected argument: ${rest[0] as string}`);
      const ctx = await env.project();
      const { advice, notQueued } = await queueAdvice(ctx);
      return asJson ? adviceJson(advice, notQueued) : adviceText(env, advice, notQueued);
    }
    case "prune": {
      const request = parsePrune(rest);
      return queuePrune(await env.project(), request, asJson, env.warn);
    }
    case "help":
    case "-h":
    case "--help":
      return `${QUEUE_USAGE}\n`;
    default:
      if (WRITES.has(sub)) {
        const request = parseWrite(sub as WriteRequest["sub"], rest);
        return queueWrite(await env.project(), request, asJson, env.warn);
      }
      throw new JigError("usage", `queue: unknown subcommand: ${sub}; ${QUEUE_USAGE}`);
  }
}
