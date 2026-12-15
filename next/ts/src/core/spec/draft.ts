// `jig spec draft write|rename|list|drop` (spec_draft and its helpers in scripts/lib/spec.sh): a `jig-idea`
// conversation kept on disk before there is a spec, in the gitignored workspace of the clone's main checkout.
// A draft raises no revision: no `--json` read reports one.

import type { Clock } from "../clock.ts";
import { today } from "../clock.ts";
import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { paths } from "../os/paths.ts";
import { cloneRoot, oddCommon } from "../storage/revision.ts";
import {
  exists,
  isDir,
  isFile,
  isReadableFile,
  isSymlink,
  makeDirs,
  move,
  mtimeSeconds,
  nonEmptyFile,
  readByteString,
  removeEmptyDir,
  removeQuiet,
  subdirNames,
  writeByteString,
} from "../storage/spec.ts";
import type { SpecOut } from "./out.ts";
import { bytesOf, padBytes } from "./out.ts";
import { AI_DIR, specsDir, validId } from "./project.ts";
import { pageDirty } from "../status/dirty.ts";

export const DRAFT_USAGE =
  "usage: jig spec draft write <id> --from <file>|- | jig spec draft rename <id> <new-id> | jig spec draft list | jig spec draft drop <id>";

/** What a draft command needs: the project (asked for only after its words are read) and the process's own. */
export interface DraftRun {
  /** `jig_require_repo`. */
  readonly repo: () => Promise<JigCtx>;
  /** `jig_require_init`. */
  readonly init: () => Promise<JigCtx>;
  readonly cwd: string;
  readonly stdin: () => Promise<Buffer>;
  readonly clock: Clock;
  readonly out: SpecOut;
}

/** `spec_draft_root`. */
export function draftRoot(root: string): string {
  const common = oddCommon(root);
  if (common !== undefined) return paths.join(common, "jig", "ideas");
  return paths.join(cloneRoot(root), AI_DIR, "workspace", "ideas");
}

/** `_spec_draft_shown`: relative to the project when inside it, else as it is. */
function shown(root: string, p: string): string {
  const base = root.endsWith("/") ? root : `${root}/`;
  return p.startsWith(base) ? p.slice(base.length) : p;
}

const INVALID = "(letters, digits, '.', '_', '-'; no leading dot or dash)";

async function write(r: DraftRun, args: readonly string[]): Promise<void> {
  if (args.length < 1) throw die("spec draft write: missing draft id (usage: jig spec draft write <id> --from <file>|-)");
  const id = args[0] as string;
  let from = "";
  let seen = false;
  for (let i = 1; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--from") {
      if (args.length - i < 2) throw die("spec draft write: --from requires a value");
      if (seen) throw die("spec draft write: duplicate --from");
      seen = true;
      from = args[i + 1] as string;
      i += 2;
    } else {
      throw die(`spec draft write: unexpected argument: ${a}`);
    }
  }
  if (!validId(id)) throw die(`spec draft write: invalid draft id: ${id} ${INVALID}`);
  const ctx = await r.init();
  const src = from !== "" && from !== "-" ? paths.resolve(r.cwd, from) : "";
  if (src !== "") {
    if (!exists(src)) throw die(`spec draft write: --from: no such file: ${from}`);
    if (!isFile(src)) throw die(`spec draft write: --from: not a regular file: ${from}`);
    if (!isReadableFile(src)) throw die(`spec draft write: --from: file not readable: ${from}`);
  }
  const dir = paths.join(draftRoot(ctx.root), id);
  const dest = paths.join(dir, "draft.md");
  if (isSymlink(dir) || isSymlink(dest)) {
    throw die(`spec draft write: ${shown(ctx.root, dest)} is reached through a link; remove the link first`);
  }
  const made = !isDir(dir);
  if (!makeDirs(dir)) throw die(`spec draft write: cannot create ${shown(ctx.root, dir)}`);
  const tmp = `${dest}.tmp.${process.pid}`;
  let body: string | undefined;
  if (src === "") {
    body = (await r.stdin()).toString("latin1");
  } else {
    body = readByteString(src);
    if (body === undefined) {
      removeQuiet(tmp);
      throw die(`spec draft write: could not read ${from}`);
    }
  }
  if (!writeByteString(tmp, body)) {
    removeQuiet(tmp);
    throw die(src === "" ? "spec draft write: could not read the input" : `spec draft write: could not read ${from}`);
  }
  if (!nonEmptyFile(tmp)) {
    removeQuiet(tmp);
    if (made) removeEmptyDir(dir);
    throw die("spec draft write: refusing to write an empty draft: nothing on the input");
  }
  if (!move(tmp, dest)) throw die(`spec draft write: could not write ${shown(ctx.root, dest)}`);
  // The page shows the count of drafts; the revision stays: no `--json` read reports a draft (schemas/json.md).
  pageDirty();
  r.out.out(`${bytesOf(shown(ctx.root, dest))}\n`);
}

async function rename(r: DraftRun, args: readonly string[]): Promise<void> {
  if (args.length < 2) throw die("spec draft rename: missing argument (usage: jig spec draft rename <id> <new-id>)");
  if (args.length > 2) throw die(`spec draft rename: unexpected argument: ${args[2] as string}`);
  const [id, next] = args as [string, string];
  if (!validId(id)) throw die(`spec draft rename: invalid draft id: ${id}`);
  if (!validId(next)) throw die(`spec draft rename: invalid draft id: ${next} ${INVALID}`);
  const ctx = await r.init();
  const from = paths.join(draftRoot(ctx.root), id);
  const to = paths.join(draftRoot(ctx.root), next);
  if (!isFile(paths.join(from, "draft.md"))) throw die(`spec draft rename: no such draft: ${id}`);
  if (id === next) throw die(`spec draft rename: the draft is already named ${next}`);
  if (exists(to) || isSymlink(to)) throw die(`spec draft rename: a draft ${next} already exists`);
  if (!move(from, to)) throw die(`spec draft rename: could not rename ${id} to ${next}`);
  pageDirty();
  r.out.out(bytesOf(`renamed: ${id} -> ${next}\n${shown(ctx.root, paths.join(to, "draft.md"))}\n`));
}

/** `jig_utc_ago` of a file's mtime: "just now", "N min", "N h", "N days". */
function ago(clock: Clock, mtime: number): string {
  const d = clock.epoch() - mtime;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)} min`;
  if (d < 172800) return `${Math.floor(d / 3600)} h`;
  return `${Math.floor(d / 86400)} days`;
}

async function list(r: DraftRun, args: readonly string[]): Promise<void> {
  if (args.length > 0) throw die(`spec draft list: unexpected argument: ${args[0] as string}`);
  const ctx = await r.repo();
  const root = draftRoot(ctx.root);
  const rows: Array<[string, string, string, string]> = [];
  for (const id of subdirNames(root)) {
    if (!validId(id)) continue;
    const file = paths.join(root, id, "draft.md");
    if (!isFile(file)) continue;
    const mtime = mtimeSeconds(file);
    let age = mtime === undefined ? "" : ago(r.clock, mtime);
    if (age === "") age = "age unknown";
    else if (age === "just now") age = "updated just now";
    else age = `updated ${age} ago`;
    const spec = isDir(paths.join(specsDir(ctx.root), id)) ? "spec exists" : "no spec";
    rows.push([bytesOf(id), bytesOf(shown(ctx.root, file)), age, spec]);
  }
  if (rows.length === 0) {
    r.out.out("no drafts\n");
    return;
  }
  let wi = 0;
  let wp = 0;
  let wa = 0;
  for (const [i, p, a] of rows) {
    wi = Math.max(wi, i.length);
    wp = Math.max(wp, p.length);
    wa = Math.max(wa, a.length);
  }
  for (const [i, p, a, s] of rows) r.out.out(`${padBytes(i, wi)}   ${padBytes(p, wp)}   ${padBytes(a, wa)}   ${s}\n`);
}

/** `jig_trash_dest <name>` under <root> (`spec draft drop` passes the clone's main checkout, `spec close` its own): `.ai/runtime/trash/<today>/<name>`, or `-2`, `-3`, … */
export function trashDest(root: string, clock: Clock, name: string): string {
  const base = paths.join(root, AI_DIR, "runtime", "trash", today(clock), name);
  let dest = base;
  for (let n = 2; exists(dest) || isSymlink(dest); n++) dest = `${base}-${n}`;
  return dest;
}

async function drop(r: DraftRun, args: readonly string[]): Promise<void> {
  if (args.length < 1) throw die("spec draft drop: missing draft id (usage: jig spec draft drop <id>)");
  if (args.length > 1) throw die(`spec draft drop: unexpected argument: ${args[1] as string}`);
  const id = args[0] as string;
  if (!validId(id)) throw die(`spec draft drop: invalid draft id: ${id}`);
  const ctx = await r.init();
  const dir = paths.join(draftRoot(ctx.root), id);
  if (!isFile(paths.join(dir, "draft.md"))) throw die(`spec draft drop: no such draft: ${id}`);
  const dest = trashDest(cloneRoot(ctx.root), r.clock, `idea-${id}`);
  if (!makeDirs(paths.dirname(dest)) || !move(dir, dest)) throw die(`spec draft drop: could not move the draft ${id} to trash`);
  pageDirty();
  r.out.out(bytesOf(`dropped: ${id} -> ${shown(ctx.root, dest)}\n`));
}

/** `spec_draft <sub> <args>`. */
export async function draft(r: DraftRun, args: readonly string[]): Promise<void> {
  const sub = args[0] ?? "";
  const rest = args.slice(1);
  switch (sub) {
    case "write":
      return write(r, rest);
    case "rename":
      return rename(r, rest);
    case "list":
      return list(r, rest);
    case "drop":
      return drop(r, rest);
    case "":
      throw die(`spec draft: missing subcommand (${DRAFT_USAGE})`);
    default:
      throw die(`spec draft: unknown subcommand: ${sub} (${DRAFT_USAGE})`);
  }
}

/**
 * `_spec_draft_consume <id>`: the draft of the spec a commit has just put into git goes to trash. Silent when there is no
 * draft; never fails the ship it is called from: a draft that could not be moved is said in a warning and stays.
 */
export function draftConsume(ctx: JigCtx, clock: Clock, id: string, out: SpecOut): void {
  if (!validId(id)) return;
  const dir = paths.join(draftRoot(ctx.root), id);
  if (!isFile(paths.join(dir, "draft.md"))) return;
  const dest = trashDest(cloneRoot(ctx.root), clock, `idea-${id}`);
  if (makeDirs(paths.dirname(dest)) && move(dir, dest)) {
    pageDirty();
    out.out(bytesOf(`draft consumed: ${id} -> ${shown(ctx.root, dest)}\n`));
    return;
  }
  out.err(
    `jig: warning: spec ship: could not move the draft ${id} to trash; it is still listed by \`jig spec draft list\`, and \`jig spec draft drop ${id}\` removes it\n`,
  );
}
