// `jig init --hooks` (adr-20261221-jig-connects-its-hooks-into-the-runtime-config): connects the hooks of the settings files git
// hides, in the one copy of the project it is run in, and changes nothing else: no manifest, no `.gitignore`, no framework file.
// The groups are the running jig's own (hook-entries.ts), so no framework source is needed, and a jig of another version than the
// project's is refused. A shared file is only reported on: its hooks come with the project.

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import * as fsi from "../storage/install.ts";
import { versionCore, versionNewer } from "../version.ts";
import { connectedAt } from "./hook-connected.ts";
import { ownedHooks, pasteLine } from "./hook-entries.ts";
import { CODEX_APPROVAL_NOTE, applyHooks, hiddenFiles, hookLine, hookNote, hookRecords, hooksStep, planHooks } from "./hooks.ts";
import type { HookOutcome } from "./hooks.ts";
import { manifestHeader } from "./manifest.ts";

export interface InitHooks {
  readonly ctx: JigCtx;
  readonly out: Output;
  readonly runtimes: readonly string[];
  readonly running: string;
  readonly sessionHook: boolean;
  readonly quiet: boolean;
}

/** The exit status: 1 when a file that may be hidden was left without its hook (not editable, or git could not answer). */
export async function initHooks(o: InitHooks): Promise<number> {
  const { ctx, out } = o;
  if (!fsi.isFile(`${ctx.root}/.ai/manifest`)) {
    throw die("init: --hooks connects the hooks of an installed project, and this one has no .ai/manifest; nothing was changed; run `jig init`");
  }
  // The manifest decides here: this refusal is the project's own jig's too, and a link has no version of its own to compare.
  const project = versionCore(manifestHeader(ctx, "jig.version") ?? "");
  const mine = versionCore(o.running);
  if (manifestHeader(ctx, "jig.mode") !== "link" && project !== "" && mine !== "" && project !== mine) {
    throw die(`init: this jig is ${mine} and the project's is ${project}; nothing was changed; run ${hooksStep(versionNewer(mine, project) ? "upgrade" : "project")}`);
  }

  const files = [...new Set(o.runtimes.flatMap((r) => ownedHooks(r, o.sessionHook).map((e) => e.file)))];
  const asked = await hiddenFiles(ctx, ctx.root, files);
  const hidden = { files: asked.hidden, failed: asked.failed, connect: true, root: ctx.root };
  const planned = planHooks(ctx.root, o.runtimes, { sessionHook: o.sessionHook, records: hookRecords(ctx), hidden });
  // Only a hidden file is written: a shared one comes with the project.
  const done = applyHooks(ctx.root, planned.filter((p) => p.hidden === true));

  const say = (line: string): void => {
    if (!o.quiet) out.out(`${line}\n`);
  };
  let left = 0;
  /** What was not done is said under --quiet too. */
  const problem = (line: string): void => {
    out.out(`${line}\n`);
  };
  for (const file of asked.failed) {
    problem(`${file}: git could not tell whether this file is ignored, so nothing was changed there`);
    left = 1;
  }
  for (const p of done) {
    if (p.action === "install" || p.action === "replace") say(hookLine(p) as string);
    else if (p.action === "nothing") say(thereAlready(ctx.root, p));
    else {
      problem(hookLine(p) as string);
      problem(`  ${hookNote(p) ?? ""}`);
      problem(`  ${byHand(p)}`);
      left = 1;
    }
  }
  for (const p of planned) if (p.hidden !== true && !asked.failed.has(p.entry.file)) say(shared(ctx.root, p));
  if (done.some((p) => p.entry.runtime === "codex" && (p.action === "install" || p.action === "replace"))) say(CODEX_APPROVAL_NOTE);
  return left;
}

/** The step of a person for a file Jig leaves alone. Beside two entries, adding the lines would make a third. */
function byHand(p: HookOutcome): string {
  const line = pasteLine(p.entry, false);
  if (p.action === "keep-conflict") return `keep only one of the entries that call ${p.entry.marker}; as Jig writes it: ${line}`;
  return `add this to the file's own "hooks" yourself: ${line}`;
}

/** Names the file that holds the hook: the person's local settings may hold it while the file Jig writes is not there. */
function thereAlready(root: string, p: HookOutcome): string {
  return `${connectedAt(root, p.entry) ?? p.entry.file}: the ${p.entry.label} is there already`;
}

/** What `--hooks` says of a hook in a file git does not hide, from what a run would do for it. */
function shared(root: string, p: HookOutcome): string {
  const { file, label } = p.entry;
  const add = `add this to the file's own "hooks": ${pasteLine(p.entry, false)}`;
  switch (p.action) {
    case "install":
    case "replace":
      return `${file}: this project's .gitignore does not hide it, so its hooks come with the project; \`${p.entry.auto ? "jig upgrade" : "jig init --session-hook"}\` connects them`;
    case "keep-removed":
      return `${file}: the ${label} was removed, so jig upgrade does not add it back; to turn it on again, ${add}`;
    case "keep-malformed":
    case "keep-conflict":
      return `${file}: Jig does not edit it for the ${label} (${hookNote(p) ?? ""}); ${byHand(p)}`;
    default:
      return thereAlready(root, p);
  }
}
