// The GitLab half of `jig pr comments` (scripts/lib/prgitlab.sh, `_pr_gl_read_files` to `_pr_gl_position_json`): a
// merge request's diff read as lines, the line pair of a position, the review read back from its discussions, and one
// part posted as a discussion of its own. adr-20261110-a-merge-request-review-is-posted-as-discussions.

import { die } from "../errors.ts";
import { jsonQuote } from "../json.ts";
import { isFile, recordGet, removeFile, writeAtomic } from "../storage/pr.ts";
import type { Cm } from "./comments-state.ts";
import { afterFirst, beforeFirst } from "./comments-state.ts";
import { glAs, glMrInfo, glab, jsonLines } from "./gitlab.ts";
import { marker, hunk } from "./shared.ts";

/** `_pr_gl_diff_line <file> <line>`: one line of GitLab's `diff` text of file <i>. */
function glDiffLine(c: Cm, i: number, l: string): void {
  if (l.startsWith("@@ -")) {
    const h = hunk(l);
    if (h === undefined) throw die(`pr comments: GitLab gave a hunk header jig cannot read: ${l}`);
    (c.f.hunks[i] as Array<[number, number, number, number]>).push(h);
    (c.f.kinds[i] as string[]).push("");
    return;
  }
  const ks = c.f.kinds[i] as string[];
  if (ks.length === 0) return;
  const last = ks.length - 1;
  if (l.startsWith(" ")) ks[last] = `${ks[last]}c`;
  else if (l.startsWith("+")) ks[last] = `${ks[last]}a`;
  else if (l.startsWith("-")) ks[last] = `${ks[last]}d`;
}

/** `_pr_gl_file_done <file> <renamed_file> <too_large>`: whether GitLab shows the file. */
function glFileDone(c: Cm, i: number, ren: string, big: string): void {
  if (c.f.old[i] === c.f.name[i]) c.f.old[i] = "";
  if (big === "true") c.f.shown[i] = 0;
  else if ((c.f.hunks[i] as unknown[]).length > 0) c.f.shown[i] = 1;
  else if (ren === "true") c.f.shown[i] = 1;
  else c.f.shown[i] = 0;
}

/**
 * `_pr_gl_read_files`: merge request n's files as GitLab's diff has them, from `merge_requests/<n>/diffs`, or
 * `/changes` on a GitLab older than 15.7. jig runs under pipefail: a failing glab fails `glab | _pr_json_lines`.
 */
async function glReadFiles(c: Cm): Promise<void> {
  const { p, pr } = c;
  c.f = { name: [], old: [], shown: [], hunks: [], kinds: [] };
  let diffs = true;
  const r1 = await glab(p, pr, ["--paginate", `projects/${pr.glPid}/merge_requests/${pr.n}/diffs?per_page=100`]);
  let lines = jsonLines(r1.stdout);
  if (r1.code !== 0) {
    diffs = false;
    const r2 = await glab(p, pr, [`projects/${pr.glPid}/merge_requests/${pr.n}/changes`]);
    if (r2.code !== 0) throw die(`pr comments: GitLab did not give the diff of merge request ${pr.n}`);
    lines = jsonLines(r2.stdout);
  }
  let i = -1;
  let infield = "";
  let ren = "";
  let big = "";
  let seen = "0";
  for (const line of lines) {
    if (line === "!") throw die(`pr comments: GitLab gave a diff of merge request ${pr.n} that jig cannot read`);
    if (line.startsWith("\t")) {
      if (infield === "diff") glDiffLine(c, i, line.slice(1));
      else if (infield === "new_path" || infield === "old_path") throw die(`pr comments: merge request ${pr.n} has a file whose name holds a newline; jig cannot place comments in it`);
      continue;
    }
    let l = line;
    if (!diffs) {
      if (!l.startsWith("0.changes.")) {
        infield = "";
        continue;
      }
      l = l.slice("0.changes.".length);
    }
    const rec = beforeFirst(l, ".");
    const pre = afterFirst(l, ".");
    const field = beforeFirst(pre, "\t");
    const v = afterFirst(l, "\t");
    if (rec === "" || /[^0-9]/.test(rec)) {
      infield = "";
      continue;
    }
    if (rec !== seen || i < 0) {
      if (i >= 0) glFileDone(c, i, ren, big);
      i++;
      seen = rec;
      ren = "";
      big = "";
      c.f.name[i] = "";
      c.f.old[i] = "";
      c.f.shown[i] = 0;
      c.f.hunks[i] = [];
      c.f.kinds[i] = [];
    }
    infield = field;
    if (field === "new_path") c.f.name[i] = v;
    else if (field === "old_path") c.f.old[i] = v;
    else if (field === "renamed_file") ren = v;
    else if (field === "too_large") big = v;
    else if (field === "diff") glDiffLine(c, i, v);
  }
  if (i >= 0) glFileDone(c, i, ren, big);
}

/**
 * `_pr_gl_lines <R|L> <line>`: the line pair of a position on GitLab's diff, for the hunk `place` found, into
 * c.glOld and c.glNew (either empty when the line has no number on that side). False when the line is not in the hunk.
 */
export function glLines(c: Cm, side: string, t: string): boolean {
  c.glOld = "";
  c.glNew = "";
  const h = (c.f.hunks[c.placedF] as Array<[number, number, number, number]>)[c.placedH] as [number, number, number, number];
  const k = ((c.f.kinds[c.placedF] as string[])[c.placedH] ?? "");
  let o = h[0];
  let nn = h[2];
  for (const ch of k) {
    if (ch === "c") {
      if ((side === "R" && String(nn) === t) || (side === "L" && String(o) === t)) {
        c.glOld = String(o);
        c.glNew = String(nn);
        return true;
      }
      o++;
      nn++;
    } else if (ch === "a") {
      if (side === "R" && String(nn) === t) {
        c.glNew = String(nn);
        return true;
      }
      nn++;
    } else if (ch === "d") {
      if (side === "L" && String(o) === t) {
        c.glOld = String(o);
        return true;
      }
      o++;
    }
  }
  return false;
}

/** `_pr_gl_position_json <old path> <new path>`: a GitLab position on the line pair `glLines` found. */
export function glPositionJson(c: Cm, oldPath: string, newPath: string): string {
  const mr = c.mr as NonNullable<Cm["mr"]>;
  let j = `{"position_type":"text","base_sha":"${mr.base}","start_sha":"${mr.start}","head_sha":"${c.head}","old_path":${jsonQuote(oldPath)},"new_path":${jsonQuote(newPath)}`;
  if (c.glOld !== "") j += `,"old_line":${c.glOld}`;
  if (c.glNew !== "") j += `,"new_line":${c.glNew}`;
  return `${j}}`;
}

/**
 * `_pr_gl_comments_prepare <who>`: the GitLab half of `_pr_comments_prepare` — the draft's login confirmed, the merge
 * request's head and diff checked against the review, GitLab's diff read. `c.changed` is set; the caller names the
 * files the diff does not show.
 */
export async function glPrepare(c: Cm, who: string): Promise<void> {
  const { p, pr } = c;
  pr.glPid = recordGet(`${c.dir}/record`, "project_id");
  if (pr.glPid === "" || /[^0-9]/.test(pr.glPid)) throw die(`pr comments ${who}: the record of merge request ${pr.n} names no GitLab project; fetch it again`);
  await glAs(p, pr, `comments ${who}`, c.d.login);
  const acc = pr.acc;
  const mr = await glMrInfo(p, pr);
  if (mr === undefined) throw die(`pr comments ${who}: GitLab did not answer for ${pr.url}`);
  c.mr = mr;
  if (mr.sha !== c.head || mr.headSha !== c.head) {
    throw die(`pr comments ${who}: merge request ${pr.n} moved since it was reviewed (GitLab's head is ${mr.sha === "" ? "unknown" : mr.sha}, its diff's ${mr.headSha === "" ? "unknown" : mr.headSha}, the reviewed head ${c.head}); fetch it again and review what changed — nothing was posted`);
  }
  if (mr.locked === "true" && acc !== "comment") throw die(`pr comments ${who}: the discussion of merge request ${pr.n} is locked, and ${c.d.login} is not a member who may still comment`);
  if (mr.base !== c.mb) throw die(`pr comments ${who}: GitLab's diff starts at ${mr.base === "" ? "an unknown commit" : mr.base}, the review at ${c.mb}; fetch it again — old-side lines would point elsewhere`);
  if (mr.start === "" || /[^0-9a-f]/.test(mr.start)) throw die(`pr comments ${who}: GitLab named no start commit for the diff of ${pr.url}`);
  // `1000+` is GitLab's own ceiling: more files than it lists.
  let changed = mr.changes.endsWith("+") ? mr.changes.slice(0, -1) : mr.changes;
  if (mr.changes.endsWith("+")) changed = String((/^[0-9]+$/.test(changed) ? Number(changed) : 0) + 1);
  c.changed = changed;
  await glReadFiles(c);
}

/** `_pr_gl_readback_one`: one note, counted as `glReadback` says. */
function glReadbackOne(c: Cm, me: string, login: string, body: string, nid: string, haspos: boolean, npath: string, nold: string, nnew: string, ni: string, d: string): void {
  if (!body.includes("jig-pr-review id=")) return;
  if (login.toLowerCase() !== me) return;
  let m = body.slice(body.lastIndexOf("jig-pr-review ") + "jig-pr-review ".length);
  m = beforeFirst(m, "-->");
  const mk = marker(m);
  if (mk.head !== c.head) return;
  const url = `${c.pr.url}#note_${nid}`;
  if (mk.id !== c.h) {
    if (c.other === "") c.other = url;
    return;
  }
  c.glSeen.add(nid);
  if (mk.part === "" || /[^0-9]/.test(mk.part)) return;
  const part = Number(mk.part);
  if (part > c.np) return;
  if (part > c.nc) {
    // A reply has landed only as a later note of the thread it was shown for.
    if (ni !== "0" && d === c.rThread[part]) {
      c.landed.add(part);
      c.landedAt[part] = `thread ${d}`;
    } else {
      c.misplaced.add(part);
      c.misplacedAt[part] = `thread ${d === "" ? "none" : d}`;
    }
    return;
  }
  if (ni !== "0") return;
  // Where the note sits, on the side it was posted on: a context line has a number on both.
  const want = c.cWant[part] ?? "";
  let at = "no line";
  if (haspos) at = want.startsWith("L") ? `L${nold} ${npath}` : `R${nnew} ${npath}`;
  if (part === 0) {
    if (!haspos) {
      c.landed.add(0);
      c.reviewUrl = url;
    } else {
      c.misplaced.add(0);
      c.misplacedAt[0] = at;
    }
    return;
  }
  if (haspos && at === want) {
    c.landed.add(part);
    c.landedAt[part] = at;
  } else {
    c.misplaced.add(part);
    c.misplacedAt[part] = at;
  }
}

/** `_pr_gl_readback`: the review as GitLab holds it, from the merge request's discussions. */
export async function glReadback(c: Cm): Promise<void> {
  const { p, pr } = c;
  const me = c.d.login.toLowerCase();
  c.landed = new Set();
  c.reviewUrl = "";
  c.other = "";
  c.misplaced = new Set();
  c.glSeen = new Set();
  c.landedAt = [];
  c.misplacedAt = [];
  const dr = await glab(p, pr, ["--paginate", `projects/${pr.glPid}/merge_requests/${pr.n}/discussions?per_page=100`]);
  // Under pipefail a failing glab fails the pipeline: `|| jig_die`.
  if (dr.code !== 0) throw die(`pr comments: could not read back the discussions of merge request ${pr.n}`);
  const out = jsonLines(dr.stdout);
  const dids = new Map<number, string>();
  // Each discussion's id first: a reply is counted by the thread it is in.
  for (const line of out) {
    if (line === "!") throw die(`pr comments: GitLab gave discussions of merge request ${pr.n} that jig cannot read`);
    if (line.includes(".id\t")) {
      let key = beforeFirst(line, "\t");
      if (key.endsWith(".id")) key = key.slice(0, -3);
      if (key !== "" && !/[^0-9]/.test(key)) dids.set(Number(key), afterFirst(line, "\t"));
    }
  }
  let cur = "";
  let infield = "";
  let body = "";
  let login = "";
  let nid = "";
  let npath = "";
  let nold = "";
  let nnew = "";
  let haspos = false;
  const flush = (): void => {
    const rec = beforeFirst(cur, ".");
    glReadbackOne(c, me, login, body, nid, haspos, npath, nold, nnew, afterFirst(cur, "."), (/^[0-9]+$/.test(rec) ? dids.get(Number(rec)) : undefined) ?? "");
  };
  for (const line of out) {
    if (line.startsWith("\t")) {
      if (infield === "body") body = `${body}\n${line.slice(1)}`;
      continue;
    }
    const v = afterFirst(line, "\t");
    const key = beforeFirst(line, "\t");
    const rec = beforeFirst(key, ".");
    let f = afterFirst(key, ".");
    if (!f.startsWith("notes.")) {
      infield = "";
      continue;
    }
    f = f.slice("notes.".length);
    const ni = beforeFirst(f, ".");
    f = afterFirst(f, ".");
    if (`${rec}.${ni}` !== cur) {
      if (cur !== "") flush();
      cur = `${rec}.${ni}`;
      body = "";
      login = "";
      nid = "";
      npath = "";
      nold = "";
      nnew = "";
      haspos = false;
    }
    infield = f;
    if (f === "body") body = v;
    else if (f === "id") nid = v;
    else if (f === "author.username") login = v;
    else if (f === "position") haspos = false;
    else if (f.startsWith("position.")) haspos = true;
    if (f === "position.new_path") npath = v;
    else if (f === "position.old_line") nold = v;
    else if (f === "position.new_line") nnew = v;
  }
  if (cur !== "") flush();
}

/**
 * `_pr_gl_refuse_a_lost_note`: a note GitLab took for this version (an id in `posted`) that the read-back does not
 * find with its marker was deleted or edited since, so nothing is posted again blindly.
 */
export function glRefuseLostNote(c: Cm): void {
  const posted = `${c.dir}/posted`;
  if (!isFile(posted)) return;
  if (recordGet(posted, "hash") !== c.h) return;
  for (const id of recordGet(posted, "review").split(" ")) {
    if (id === "") continue;
    if (!c.glSeen.has(id)) throw die(`pr comments post: GitLab took note ${id} of this version, but it does not come back with its marker; look at ${c.pr.url} before posting anything again — nothing was posted`);
  }
}

/** `_pr_gl_post_part <k>`: post part <k> (0 the summary) as a discussion of its own; false with c.out the complaint. */
export async function glPostPart(c: Cm, k: number): Promise<boolean> {
  const { p, pr } = c;
  const file = `${c.dir}/part-${k}.json`;
  let ep = `projects/${pr.glPid}/merge_requests/${pr.n}/discussions`;
  let idkey = "0.notes.0.id";
  writeAtomic(file, k === 0 ? `{${c.summaryFields}}` : `{${c.cFields[k]}}`);
  // A follow-up's reply is a note of the thread it answers.
  if (k > c.nc) {
    ep = `${ep}/${c.rThread[k]}/notes`;
    idkey = "0.id";
  }
  // glab's stderr goes straight into the capture; its stdout through the reader.
  const r = await glab(p, pr, ["--method", "POST", ep, "--input", file]);
  removeFile(file);
  const lines = jsonLines(r.stdout);
  const out = (r.stderr + lines.map((l) => `${l}\n`).join("")).replace(/\n+$/, "");
  let id = "";
  for (const line of out.split("\n")) if (line.startsWith(`${idkey}\t`)) id = afterFirst(line, "\t");
  // The subshell's status is glab's (pipefail).
  if (r.code === 0 && id !== "" && /^[0-9]+$/.test(id)) {
    c.out = id;
    return true;
  }
  c.out = out.replace(/[\t\r]/g, " ");
  return false;
}
