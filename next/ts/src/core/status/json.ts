// `jig status --json` (`_status_json` and `_status_origin_json` of scripts/lib/status.sh): what needs the reader, as
// data — the page's "Needs you" items (attention.ts), in its order, with the data each kind carries of its own
// (schemas/json.md). It reads what the page's redraw reads — the counts the last full run saved, never counted again when
// they exist — and writes nothing: no page, no counts. Run in a task worktree it reads the main checkout, as the page
// does.

import { nowUtc } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { JigError } from "../errors.ts";
import { inOrder } from "../exec.ts";
import { lastRun } from "../housekeeping/flagged.ts";
import { jsonQuote, jsonStrOrNull } from "../json.ts";
import { paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { cloneRoot } from "../storage/revision.ts";
import { isFile } from "../storage/status.ts";
import { validTaskId } from "../storage/state-read.ts";
import { actionsTable } from "../task/actions.ts";
import { gateAnswerJson, gateQuestions, reviewJson } from "../task/json.ts";
import { listingRead } from "../task/listing.ts";
import type { Listing } from "../task/listing.ts";
import { attention, hkStale, originCounts, originFetchedAt, projectBehind } from "./attention.ts";
import type { Item } from "./attention.ts";
import { changedSourcesCount, proposedCount, readCounts } from "./counts.ts";
import type { Counts } from "./counts.ts";
import { stagingView } from "./staging.ts";
import { collectLive } from "./world.ts";

/** `_status_is_pr_item <kind>`: an item of a task's open pull request, the one that carries the task's action rows. */
function isPrItem(kind: string): boolean {
  return kind === "pull-request-waiting" || kind === "pull-request-was-open";
}

/** `read -r a b c ... <<< <extra>` with IFS=<tab>: tab is whitespace to `read`, so empty fields collapse; the last takes the rest. */
function readTabs(extra: string, n: number): string[] {
  const out: string[] = [];
  let rest = extra.replace(/^\t+/, "");
  for (let i = 0; i < n; i++) {
    if (i === n - 1) {
      out.push(rest.replace(/\t+$/, ""));
      break;
    }
    const at = rest.indexOf("\t");
    if (at < 0) {
      out.push(rest);
      rest = "";
    } else {
      out.push(rest.slice(0, at));
      rest = rest.slice(at).replace(/^\t+/, "");
    }
  }
  while (out.length < n) out.push("");
  return out;
}

const undash = (v: string): string => (v === "-" ? "" : v);

/** One attention item as an object (`_status_json`'s loop). */
async function itemJson(ctx: JigCtx, it: Item, listing: () => Promise<Listing>): Promise<string> {
  let o = `{"kind":${jsonQuote(it.kind)},"subject":{"type":${jsonQuote(it.stype)},"id":${jsonStrOrNull(it.sid)}}`;
  const tasks = it.tasks.split(/[ \t\n]+/).filter((t) => t !== "");
  o += `,"tasks":[${tasks.map(jsonQuote).join(",")}]`;
  o += `,"title":${jsonQuote(it.title)},"detail":${jsonStrOrNull(it.detail)},"todo":${jsonQuote(it.todo)},"url":${jsonStrOrNull(it.url)}`;
  if (it.kept !== undefined) {
    const w = it.kept.worktrees.map(
      (x) => `{"task":${jsonQuote(x.task)},"path":${jsonStrOrNull(x.path ?? "")},"ignored":${jsonStrOrNull(x.ignored ?? "")},"holds":${jsonStrOrNull(x.holds ?? "")},"said":${jsonStrOrNull(x.said ?? "")}}`,
    );
    o += `,"kept":{"reason":${jsonStrOrNull(it.kept.reason ?? "")},"cause":${jsonStrOrNull(it.kept.cause ?? "")},"worktrees":[${w.join(",")}]}`;
  }
  if (it.checkout !== undefined) {
    const c = it.checkout;
    o += `,"checkout":{"branch":${jsonQuote(c.branch)},"base":${jsonQuote(c.base)},"task":${jsonStrOrNull(c.task ?? "")},"finished":${jsonQuote(c.finished)},"blocked":${jsonStrOrNull(c.blocked ?? "")}}`;
  }
  if (it.actions !== undefined && it.kind === "checkout-on-finished-branch") {
    o += `,"actions":[${it.actions.map((r) => `{"id":${jsonQuote(r.id)},"command":${jsonQuote(r.command)},"offered":${r.reason === ""},"reason":${jsonStrOrNull(r.reason)}}`).join(",")}]`;
  }
  if (it.kind === "upgrade-available" || it.kind === "upgrade-on-base") {
    const v = await projectBehind(ctx);
    if (v !== undefined) o += `,"versions":{"from":${jsonQuote(v.from)},"to":${jsonQuote(v.to)}}`;
  }
  if (it.kind === "gate-waiting" || it.kind === "gate-changed") {
    o += `,"stopped_at":${jsonStrOrNull(undash(it.extra))}`;
    o += `,"questions":${gateQuestions(ctx, it.sid)}`;
    o += `,"answer":${gateAnswerJson(ctx, it.sid)}`;
  } else if (it.kind === "autopilot-stopped") {
    const [q, at] = readTabs(it.extra, 2) as [string, string];
    o += `,"question":${jsonStrOrNull(undash(q))},"stopped_at":${jsonStrOrNull(undash(at))}`;
  } else if (it.kind.startsWith("upgrade-pull-request-")) {
    const [b, base, st, at, to] = readTabs(it.extra, 5) as [string, string, string, string, string];
    o += `,"pull_request":{"branch":${jsonQuote(b)},"base":${jsonQuote(base)},"state":${jsonQuote(st)},"fetched_at":${jsonStrOrNull(at === "-" ? "" : at)}}`;
    o += `,"versions":{"to":${jsonStrOrNull(to === "-" ? "" : to)}}`;
  } else if (isPrItem(it.kind)) {
    const f = readTabs(it.extra, 10).map((v, i) => (i === 7 || i === 9 ? v : undash(v)));
    const [b, base, st, at, url, ci, mg, move, rv, wf] = f as [string, string, string, string, string, string, string, string, string, string];
    if (st === "") {
      // No state: the forge cache has no entry for it yet. The object is null then, never one whose `state` is null.
      o += `,"pull_request":null`;
    } else {
      o +=
        `,"pull_request":{"branch":${jsonQuote(b)},"base":${jsonQuote(base)},"state":${jsonQuote(st)},"fetched_at":${jsonStrOrNull(at)}` +
        `,"url":${jsonStrOrNull(url)},"ci":${jsonStrOrNull(ci)},"mergeable":${jsonStrOrNull(mg)},"review":${reviewJson(rv, wf)}}`;
    }
    const rows = await actionsTable(ctx, it.sid, { state: st, ci, mergeable: mg, urlState: st, baseState: st }, await listing());
    const kept = rows.filter((r) => r.id === move || r.id === "pr-status");
    o += `,"actions":[${kept.map((r) => `{"id":${jsonQuote(r.id)},"command":${jsonQuote(r.command)},"offered":${r.reason === ""},"reason":${jsonStrOrNull(r.reason)}}`).join(",")}]`;
  } else if (it.kind === "promotion-conflicting") {
    // The staging drift report's data (schemas/json.md).
    const [b, base, st, at] = readTabs(it.extra, 4) as [string, string, string, string];
    o += `,"pull_request":{"branch":${jsonQuote(b)},"base":${jsonQuote(base)},"state":${jsonQuote(st)},"fetched_at":${jsonStrOrNull(at)}}`;
  } else if (it.kind === "staging-unpromoted") {
    const [b, days] = readTabs(it.extra, 2) as [string, string];
    o += `,"staging":{"branch":${jsonQuote(b)},"days":${days}}`;
  } else if (it.kind === "staging-unowned") {
    // The count is exact; the list is the drift report's listed commits, newest first and capped by it. --expect: the ack
    // refuses when the count moved since this read, so a program never marks a commit its reader was not shown.
    const [count, ...rest] = it.extra.split("\t");
    const list = rest
      .filter((x) => x !== "")
      .map((x) => {
        const [sha, date, ...subject] = x.split("\u001d");
        return `{"sha":${jsonQuote(sha ?? "")},"subject":${jsonQuote(subject.join("\u001d"))},"date":${jsonQuote(date ?? "")}}`;
      });
    o += `,"staging":{"commits":${count ?? ""},"list":[${list.join(",")}],"ack":"jig staging ack --expect ${count ?? ""}"}`;
  }
  return `${o}}`;
}

/** `_status_origin_json`: how this clone stands against origin, as of the last fetch. No network. */
async function originJson(ctx: JigCtx): Promise<string> {
  const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
  const fetched = await originFetchedAt(ctx);
  const c = await originCounts(ctx, base);
  const counts = c === undefined ? `"behind":null,"ahead":null` : `"behind":${c.behind},"ahead":${c.ahead}`;
  return `{"base":${jsonQuote(base)},"fetched_at":${jsonStrOrNull(fetched)},${counts}}`;
}

/** `jig status --json`: the envelope's data, on one line. `ctx.root` is the checkout the command ran in. */
export async function statusJson(ctx: JigCtx): Promise<string> {
  const root = cloneRoot(ctx.root);
  const m: JigCtx = root === ctx.root ? ctx : { ...ctx, root };
  if (!isFile(paths.join(m.root, ".ai", "config.yaml"))) throw new JigError("not-initialised", "status --json: project is not initialised; run: jig init");
  // The counts the last full run saved; without them only the two the items need, saved nowhere.
  let counts: Counts | undefined = readCounts(m);
  if (counts === undefined) counts = { proposals: await proposedCount(m), sources: await changedSourcesCount(m), pending: undefined, at: nowUtc(m.clock) };
  const live = await collectLive(m, true);
  const items = await attention(m, live, counts, await stagingView(m, live));
  // The action rows of the pull request items read the listing once, for the items' tasks.
  const prIds = items.filter((it) => isPrItem(it.kind)).map((it) => it.sid).filter(validTaskId);
  let read: Promise<Listing> | undefined;
  const listing = (): Promise<Listing> => (read ??= listingRead(m, prIds));
  const objs = await inOrder(items, (it) => itemJson(m, it, listing));
  let hk = "null";
  const run = lastRun(m);
  if (run !== undefined) hk = `{"ran_at":${jsonQuote(run.at)},"forge":${jsonStrOrNull(run.forge)},"stale":${hkStale(m, run.at, run.forge)}}`;
  return `{"attention":[${objs.join(",")}],"housekeeping":${hk},"knowledge_counts_at":${jsonStrOrNull(counts.at)},"origin":${await originJson(m)}}`;
}
