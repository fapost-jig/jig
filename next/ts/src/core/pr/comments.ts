// `jig pr comments check|post` (scripts/lib/pr.sh, "comments"): the kept draft and the forge's own diff make the one
// review that would be posted — comments placed on lines of that diff, the rest moved into the summary, the files the
// diff does not show named there. `check` prints it with its hash and records the hash as the version shown; `post`
// builds it again, refuses unless the hash is the one shown and named, and posts it (GitHub: one review with the event
// COMMENT; GitLab: one discussion a part), each part carrying a hidden marker that the read-back looks for.

import { nowUtc } from "../clock.ts";
import { JigError, die } from "../errors.ts";
import { text } from "../exec.ts";
import { both } from "../forge/net.ts";
import { jsonQuote } from "../json.ts";
import { isFile, readText, recordGet, removeFile, writeAtomic } from "../storage/pr.ts";
import type { Cm, Draft } from "./comments-state.ts";
import { afterFirst, beforeFirst, chomp, newCm } from "./comments-state.ts";
import { glLines, glPositionJson, glPostPart, glPrepare, glReadback, glRefuseLostNote } from "./comments-gitlab.ts";
import { PR_USAGE, newPr, prGit, project, resolveArg, stateDir } from "./common.ts";
import type { PrEnv } from "./common.ts";
import { draftCheck } from "./draft.ts";
import { gh, ghAs, pullInfo } from "./github.ts";
import { fuLoad, hunk, marker, trimNl } from "./shared.ts";

const MARK = ["🔴", "🟠", "🟡", "🟢"];

export async function prComments(p: PrEnv, args: readonly string[]): Promise<number> {
  const [sub = "", ...rest] = args;
  switch (sub) {
    case "check":
      return check(p, rest);
    case "post":
      return post(p, rest);
    case "":
      throw new JigError("usage", `pr comments: check or post is required; ${PR_USAGE}`);
    default:
      throw new JigError("usage", `pr comments: unknown subcommand: ${sub}; ${PR_USAGE}`);
  }
}

/** `_pr_read_draft <file>`: the kept (already checked) draft, block by block. */
export function readDraft(file: string): Draft {
  const d: Draft = { login: "", follows: "", summary: "", kind: [], pos: [], path: [], level: [], body: [] };
  const lines = (readText(file) ?? "").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  let phase = "head";
  let n = -1;
  let body = "";
  for (const line of lines) {
    if (phase === "head") {
      if (line.startsWith("login: ")) d.login = line.slice(7);
      else if (line.startsWith("follows: ")) d.follows = line.slice(9);
      else if (line === "") phase = "blocks";
      continue;
    }
    if (line.startsWith("=== ")) {
      if (n >= 0) d.body[n] = trimNl(body);
      n++;
      body = "";
      let rest = line.slice(4);
      const kind = beforeFirst(rest, " ");
      d.kind[n] = kind;
      d.level[n] = "";
      if (kind === "summary" || kind === "levels") {
        d.pos[n] = "";
        d.path[n] = "";
      } else {
        rest = afterFirst(rest, " ");
        if (/^(comment|personal) P[0-3] /.test(`${kind} ${rest}`)) {
          d.level[n] = beforeFirst(rest, " ");
          rest = afterFirst(rest, " ");
        }
        d.pos[n] = beforeFirst(rest, " ");
        d.path[n] = afterFirst(rest, " ");
      }
    } else if (n >= 0) {
      body += `${line}\n`;
    }
  }
  if (n >= 0) d.body[n] = trimNl(body);
  if (d.kind[0] === "summary") d.summary = d.body[0] ?? "";
  return d;
}

/** `_pr_read_files <owner/repo>`: the pull request's files as GitHub's diff has them. */
async function readFiles(c: Cm, slug: string): Promise<void> {
  const { p, pr } = c;
  c.f = { name: [], old: [], shown: [], hunks: [], kinds: [] };
  const r = await gh(p, pr, [
    "--paginate",
    `repos/${slug}/pulls/${pr.n}/files?per_page=100`,
    "--jq",
    String.raw`.[] | if ((.filename + (.previous_filename | tostring)) | contains("\n")) then "X" else ("F\t" + .status + "\t" + (.changes | tostring) + "\t" + (if .patch then "1" else "0" end)), ("N\t" + .filename), (if .previous_filename then "O\t" + .previous_filename else empty end), ((.patch | tostring) | split("\n") | .[] | select(startswith("@@ ")) | "H\t" + .) end`,
  ]);
  if (r.code !== 0) throw die(`pr comments: GitHub did not give the files of pull request ${pr.n}`);
  let i = -1;
  for (const raw of chomp(r.stdout).split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "X") throw die(`pr comments: pull request ${pr.n} has a file whose name holds a newline; jig cannot place comments in it`);
    if (line.startsWith("F\t")) {
      i++;
      const rest = line.slice(2);
      c.f.shown[i] = 1;
      if (rest.startsWith("renamed\t0\t")) {
        // renamed with nothing changed: shown
      } else if (rest.endsWith("\t0")) c.f.shown[i] = 0;
      c.f.name[i] = "";
      c.f.old[i] = "";
      c.f.hunks[i] = [];
    } else if (line.startsWith("N\t")) {
      if (i >= 0) c.f.name[i] = line.slice(2);
    } else if (line.startsWith("O\t")) {
      if (i >= 0) c.f.old[i] = line.slice(2);
    } else if (line.startsWith("H\t")) {
      if (i < 0) continue;
      const h = hunk(line.slice(2));
      if (h === undefined) throw die(`pr comments: GitHub gave a hunk header jig cannot read: ${line.slice(2)}`);
      (c.f.hunks[i] as Array<[number, number, number, number]>).push(h);
    }
  }
}

/**
 * `_pr_place <R|L> <start> <end> <path>`: whether lines <start>..<end> of <path> lie inside one hunk of the forge's
 * diff on that side; c.placed, c.placedF and c.placedH say where.
 */
function place(c: Cm, side: string, a: number, b: number, path: string): boolean {
  const n = c.f.name.length;
  let f = -1;
  if (side === "L") {
    for (let i = 0; i < n; i++) {
      if (c.f.old[i] === path) {
        f = i;
        break;
      }
    }
    for (let i = 0; f < 0 && i < n; i++) if (c.f.name[i] === path && (c.f.old[i] ?? "") === "") f = i;
  } else {
    for (let i = 0; i < n; i++) {
      if (c.f.name[i] === path) {
        f = i;
        break;
      }
    }
  }
  if (f < 0) return false;
  const hs = c.f.hunks[f] as Array<[number, number, number, number]>;
  for (let j = 0; j < hs.length; j++) {
    const h = hs[j] as [number, number, number, number];
    const s = side === "L" ? h[0] : h[2];
    const cnt = side === "L" ? h[1] : h[3];
    if (cnt > 0 && a >= s && b <= s + cnt - 1) {
      c.placed = c.f.name[f] as string;
      c.placedF = f;
      c.placedH = j;
      return true;
    }
  }
  return false;
}

/** `_pr_unshown <merge base> <head> <changed files>`: the files the forge's diff does not show, newline-terminated. */
async function unshown(c: Cm, mb: string, head: string, changedStr: string): Promise<void> {
  const n = c.f.name.length;
  let out = "";
  const listed = new Set<string>();
  for (let i = 0; i < n; i++) {
    if (c.f.shown[i] === 0) out += `${c.f.name[i]}\n`;
    listed.add(c.f.name[i] as string);
    if ((c.f.old[i] ?? "") !== "") listed.add(c.f.old[i] as string);
  }
  const changed = /^[0-9]+$/.test(changedStr) ? Number(changedStr) : 0;
  if (changed > n) {
    let names = "";
    try {
      const r = await prGit(c.p, project(c.p), ["-c", "core.quotepath=false", "diff", "--no-renames", "--name-only", mb, head]);
      names = r.code === 0 ? chomp(text(r.stdout)) : "";
    } catch {
      names = "";
    }
    for (const name of names.split("\n")) {
      if (name === "") continue;
      if (listed.has(name)) continue;
      out += `${name}\n`;
    }
  }
  c.unshown = out;
}

/**
 * `_pr_comments_prepare <who> <n|url>`: everything a post is built from, each checked against the forge as the draft's
 * login; dies on the first thing that does not hold. A record without `forge:` is GitHub's.
 */
async function prepare(c: Cm, who: string, arg: string): Promise<void> {
  const { p, pr } = c;
  await resolveArg(p, pr, `comments ${who}`, arg);
  c.dir = await stateDir(p, pr.n);
  const rec = `${c.dir}/record`;
  if (!isFile(rec)) throw die(`pr comments ${who}: pull request ${pr.n} is not fetched here; jig pr fetch <url>`);
  const draft = `${c.dir}/draft.md`;
  if (!isFile(draft)) throw die(`pr comments ${who}: there is no draft for pull request ${pr.n}; jig pr draft ${pr.n} --from <file>`);
  // The draft again, against the record as it is now: a fetch since may have moved the reviewed head.
  await draftCheck(p, draft, rec);
  c.d = readDraft(draft);
  c.ft = { n: 0, id: new Map(), desc: new Map() };
  if (c.d.follows !== "") c.ft = fuLoad(c.dir, pr.n);
  pr.host = recordGet(rec, "host");
  pr.url = recordGet(rec, "url");
  pr.slug = recordGet(rec, "repo");
  c.head = recordGet(rec, "head");
  c.mb = recordGet(rec, "merge_base");
  pr.forge = recordGet(rec, "forge") as typeof pr.forge;
  if (pr.forge === "gitlab") {
    pr.forgeName = "GitLab";
    await glPrepare(c, who);
    await unshown(c, c.mb, c.head, c.changed);
    return;
  }
  pr.forge = "github";
  pr.forgeName = "GitHub";
  await ghAs(p, pr, `comments ${who}`, c.d.login);
  const acc = pr.acc;
  const info = await pullInfo(p, pr, pr.slug);
  if (info === undefined) throw die(`pr comments ${who}: GitHub did not answer for ${pr.url}`);
  // `IFS=<tab> read -r base api_head state base_sha locked changed`: a tab is white space, so runs of tabs are one.
  const f = info.replace(/^\t+/, "").split(/\t+/);
  const apiHead = f[1] ?? "";
  const baseSha = f[3] ?? "";
  const locked = f[4] ?? "";
  const changed = f.slice(5).join("\t");
  if (apiHead !== c.head) throw die(`pr comments ${who}: pull request ${pr.n} moved since it was reviewed (GitHub's head is ${apiHead === "" ? "unknown" : apiHead}, the reviewed head ${c.head}); fetch it again and review what changed — nothing was posted`);
  if (locked === "true" && acc !== "comment") throw die(`pr comments ${who}: the conversation of pull request ${pr.n} is locked, and ${c.d.login} is not a member who may still comment`);
  if (baseSha === "" || /[^0-9a-f]/.test(baseSha)) throw die(`pr comments ${who}: GitHub named no base commit for ${pr.url}`);
  const r = await gh(p, pr, [`repos/${pr.slug}/compare/${baseSha}...${c.head}`, "--jq", ".merge_base_commit.sha"]);
  // Under pipefail a failing gh fails `gh | tr`: `|| mb=""`.
  const mb = r.code === 0 ? chomp(r.stdout.replace(/\r/g, "")) : "";
  if (mb !== c.mb) throw die(`pr comments ${who}: GitHub's diff starts at ${mb === "" ? "an unknown commit" : mb}, the review at the merge base ${c.mb}; fetch it again — old-side lines would point elsewhere`);
  c.changed = changed;
  await readFiles(c, pr.slug);
  await unshown(c, c.mb, c.head, changed);
}

/** `_pr_levels`: the marks a review carries (c.levelNum, c.levelIndex) when the draft has `=== levels`. */
function levels(c: Cm): void {
  const d = c.d;
  const n = d.kind.length;
  const textOf: string[] = ["", "", "", ""];
  let have = 0;
  c.levelNum = new Map();
  c.levelIndex = "";
  for (let i = 1; i < n; i++) {
    if (d.kind[i] !== "levels") continue;
    for (const line of (d.body[i] ?? "").split("\n")) {
      if (/^P[0-3] /.test(line)) {
        textOf[Number(line[1])] = line.slice(3);
        have++;
      }
    }
  }
  if (have !== 4) return;
  let legend = "";
  for (let l = 0; l < 4; l++) legend += `${legend !== "" ? " · " : ""}${MARK[l]} ${textOf[l]}`;
  c.levelIndex = `\n\n${legend}`;
  let num = 0;
  for (let l = 0; l < 4; l++) {
    let list = "";
    for (let i = 1; i < n; i++) {
      if (d.kind[i] === "comment" && d.level[i] === `P${l}`) {
        num++;
        c.levelNum.set(i, num);
        list += `\n${num}. ${beforeFirst(d.body[i] ?? "", "\n")}`;
      }
    }
    if (list === "") continue;
    const t = textOf[l] as string;
    const word = t.includes(" — ") ? t.slice(0, t.indexOf(" — ")) : t;
    c.levelIndex += `\n\n**${MARK[l]} ${word}**\n${list}`;
  }
}

/** `_pr_comments_render <summary> <hash or empty> <bodies>`: the text a person is shown. */
function render(c: Cm, sbody: string, bodies: readonly string[]): string {
  let out: string;
  if (c.pr.forge === "gitlab") {
    const mr = c.mr as NonNullable<Cm["mr"]>;
    out = `jig-pr-post: 1\nurl: ${c.pr.url}\nhead: ${c.head}\nbase: ${mr.base}\nstart: ${mr.start}\n`;
  } else out = `jig-pr-post: 1\nurl: ${c.pr.url}\nhead: ${c.head}\n`;
  if (c.d.follows !== "") out += `follows: ${c.d.follows}\n`;
  out += c.pr.forge === "gitlab" ? `login: ${c.d.login}\nevent: discussions\n\n` : `login: ${c.d.login}\nevent: COMMENT\n\n`;
  out += `=== summary\n${sbody}\n`;
  for (let i = 1; i <= c.np; i++) {
    out += i > c.nc ? `=== reply ${c.cDesc[i]}\n${bodies[i]}\n` : `=== comment ${c.cDesc[i]}\n${bodies[i]}\n`;
  }
  return out;
}

/** `_pr_comments_build`: from what `prepare` read, the review to post (c.shown, c.h, c.payload, the parts' fields). */
async function build(c: Cm): Promise<void> {
  const { p, pr, d } = c;
  const n = d.kind.length;
  const cbody: string[] = [];
  const cside: string[] = [];
  const cline: string[] = [];
  const cstart: string[] = [];
  const cpath: string[] = [];
  const cpos: string[] = [];
  let moved = "";
  let k = 0;
  const replies: number[] = [];
  c.cFields = [];
  c.cDesc = [];
  c.cWant = [];
  c.cLabel = [];
  c.rThread = [];
  c.rVerdict = [];
  c.moved = 0;
  c.personal = 0;
  const head = c.head;
  levels(c);
  for (let i = 1; i < n; i++) {
    const kind = d.kind[i];
    if (kind === "levels") continue;
    if (kind === "personal") {
      c.personal++;
      continue;
    }
    if (kind === "reply") {
      replies.push(i);
      continue;
    }
    const pos = d.pos[i] as string;
    const path = d.path[i] as string;
    let body = d.body[i] as string;
    const num = c.levelNum.get(i);
    if (num !== undefined) body = `${MARK[Number((d.level[i] as string).slice(1))]} **${num}.** ${body}`;
    const side = pos.slice(0, 1);
    let a = pos.slice(1);
    let b = a;
    if (a.includes("-")) {
      b = afterFirst(a, "-");
      a = beforeFirst(a, "-");
    }
    if (place(c, side, Number(a), Number(b), path)) {
      k++;
      cpath[k] = c.placed;
      cbody[k] = body;
      cline[k] = b;
      cstart[k] = b !== a ? a : "";
      cside[k] = side === "L" ? "LEFT" : "RIGHT";
      c.cDesc[k] = `${pos} ${c.placed}`;
      c.cLabel[k] = `comment ${pos} ${c.placed}`;
      if (pr.forge === "gitlab") {
        // GitLab takes a range only with a line code (a SHA-1 of the path), which jig does not compute: a range is
        // posted at its last line, and the text shown says so.
        if (b !== a) {
          c.cDesc[k] = `${pos} ${c.placed}, at ${side}${b}`;
          c.cLabel[k] = `comment ${c.cDesc[k]}`;
        }
        c.cWant[k] = `${side}${b} ${c.placed}`;
        if (!glLines(c, side, b)) throw die(`pr comments: line ${b} of ${path} is in GitLab's hunk but not in its lines`);
        cpos[k] = glPositionJson(c, c.f.old[c.placedF] || c.placed, c.placed);
      }
    } else {
      c.moved++;
      moved += `\n**${pos} \`${path}\`**\n\n${body}\n`;
    }
  }
  c.nc = k;
  // A follow-up's replies, each to the thread jig pr followup listed under its number: the thread's id is part of the
  // text shown, and so of the hash.
  for (const r of replies) {
    const t = d.pos[r] as string;
    const v = d.path[r] as string;
    const tid = /^[0-9]+$/.test(t) ? c.ft.id.get(Number(t)) : undefined;
    if (tid === undefined || tid === "") throw die(`pr comments: jig pr followup lists no thread ${t}; run it again and write the draft again`);
    k++;
    cbody[k] = d.body[r] as string;
    c.rThread[k] = tid;
    c.rVerdict[k] = v;
    c.cDesc[k] = `${t} ${v} ${c.ft.desc.get(Number(t)) ?? ""}, thread ${tid}`;
    c.cLabel[k] = `reply ${c.cDesc[k]}`;
  }
  c.np = k;

  let sbody = `${d.summary}${c.levelIndex}`;
  if (moved !== "") sbody += `\n\n---\n${trimNl(moved)}`;
  if (c.unshown !== "") {
    let list = "";
    for (const line of c.unshown.split("\n")) {
      if (line === "") continue;
      list += `${list !== "" ? ", " : ""}\`${line}\``;
    }
    sbody += `\n\nNot in ${pr.forgeName}'s diff, so not commented on: ${list}.`;
  }

  // The hash is taken over the text without markers; the markers carry it.
  const canon = render(c, sbody, cbody);
  let hr;
  try {
    hr = await prGit(p, project(p), ["hash-object", "--stdin"], { input: canon });
  } catch {
    throw die("pr comments: could not hash the review");
  }
  if (hr.code !== 0) throw die("pr comments: could not hash the review");
  c.h = chomp(text(hr.stdout));
  const mk = `<!-- jig-pr-review id=${c.h} head=${head}`;
  sbody += `\n\n${mk} part=0 -->`;
  for (let i = 1; i <= k; i++) {
    cbody[i] = i > c.nc ? `${cbody[i]}\n\n${mk} part=${i} verdict=${c.rVerdict[i]} -->` : `${cbody[i]}\n\n${mk} part=${i} -->`;
  }
  c.shown = render(c, sbody, cbody);

  c.summaryFields = `"body":${jsonQuote(sbody)}`;
  const replyFields = (): void => {
    for (let i = c.nc + 1; i <= c.np; i++) c.cFields[i] = `"body":${jsonQuote(cbody[i] as string)}`;
  };
  if (pr.forge === "gitlab") {
    // One discussion a part; payload.json is the list of them, for reading.
    let pl = `[{${c.summaryFields}}`;
    for (let i = 1; i <= c.nc; i++) {
      c.cFields[i] = `"body":${jsonQuote(cbody[i] as string)},"position":${cpos[i]}`;
      pl += `,{${c.cFields[i]}}`;
    }
    c.payload = `${pl}]`;
    replyFields();
    return;
  }
  replyFields();
  for (let i = 1; i <= c.nc; i++) {
    let f = `"path":${jsonQuote(cpath[i] as string)}`;
    f += `,"body":${jsonQuote(cbody[i] as string)},"line":${cline[i]},"side":"${cside[i]}"`;
    if ((cstart[i] ?? "") !== "") f += `,"start_line":${cstart[i]},"start_side":"${cside[i]}"`;
    c.cFields[i] = f;
  }
  let pl = `{"commit_id":${jsonQuote(head)},"event":"COMMENT",${c.summaryFields}`;
  if (c.nc > 0) {
    pl += ',"comments":[';
    for (let i = 1; i <= c.nc; i++) {
      if (i > 1) pl += ",";
      pl += `{${c.cFields[i]}}`;
    }
    pl += "]";
  }
  c.payload = `${pl}}`;
}

async function check(p: PrEnv, args: readonly string[]): Promise<number> {
  let arg = "";
  for (const a of args) {
    if (a.startsWith("-")) throw new JigError("usage", `pr comments check: unknown argument: ${a}; ${PR_USAGE}`);
    if (arg !== "") throw new JigError("usage", `pr comments check: one pull request at a time; ${PR_USAGE}`);
    arg = a;
  }
  if (arg === "") throw new JigError("usage", `pr comments check: a pull request number or URL is required; ${PR_USAGE}`);
  const c = newCm(p, newPr());
  await prepare(c, "check", arg);
  await build(c);
  writeAtomic(`${c.dir}/payload.json`, c.payload);
  writeAtomic(`${c.dir}/shown.md`, c.shown);
  const now = nowUtc(p.base.clock);
  writeAtomic(`${c.dir}/shown`, `hash: ${c.h}\nshown_at: ${now}\n`);
  p.err(`jig: to post: ${c.dir}/shown.md\n`);
  if (c.moved > 0) p.err(`jig: moved into the summary: ${c.moved} comment(s) outside ${c.pr.forgeName}'s diff\n`);
  if (c.personal > 0) p.err(`jig: left out: ${c.personal} personal block(s), never posted\n`);
  p.out(c.shown);
  p.out(`hash: ${c.h}\n`);
  return 0;
}

// --- read back and post ---------------------------------------------------------------------

/** `_pr_readback`: what of this review is on the pull request already, by the draft's login. */
async function readback(c: Cm): Promise<void> {
  if (c.pr.forge === "gitlab") return glReadback(c);
  const { p, pr } = c;
  const me = c.d.login.toLowerCase();
  c.misplaced = new Set();
  c.landed = new Set();
  c.reviewUrl = "";
  c.other = "";
  c.ghSeen = new Set();
  c.landedAt = [];
  c.misplacedAt = [];
  let r = await gh(p, pr, [
    "--paginate",
    `repos/${pr.slug}/pulls/${pr.n}/reviews?per_page=100`,
    "--jq",
    String.raw`.[] | select(.body | tostring | contains("<!-- jig-pr-review ")) | (.id | tostring) + "\t" + .user.login + "\t" + (.body | split("<!-- jig-pr-review ")[1] | split(" -->")[0]) + "\t" + .html_url`,
  ]);
  if (r.code !== 0) throw die(`pr comments: could not read back the reviews of pull request ${pr.n}`);
  for (const raw of chomp(r.stdout).split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "") continue;
    let rest = afterFirst(line, "\t");
    const login = beforeFirst(rest, "\t");
    rest = afterFirst(rest, "\t");
    const mk = beforeFirst(rest, "\t");
    const url = afterFirst(rest, "\t");
    if (login.toLowerCase() !== me) continue;
    const m = marker(mk);
    if (m.head !== c.head) continue;
    if (m.id === c.h) {
      if (m.part === "0") {
        c.landed.add(0);
        c.reviewUrl = url;
      }
    } else if (c.other === "") c.other = url;
  }
  r = await gh(p, pr, [
    "--paginate",
    `repos/${pr.slug}/pulls/${pr.n}/comments?per_page=100`,
    "--jq",
    String.raw`.[] | select(.body | tostring | contains("<!-- jig-pr-review ")) | (.id | tostring) + "\t" + .user.login + "\t" + (.body | split("<!-- jig-pr-review ")[1] | split(" -->")[0]) + "\t" + (.line | tostring) + "\t" + (.side | tostring) + "\t" + (.start_line | tostring) + "\t" + (.in_reply_to_id | tostring) + "\t" + .html_url + "\t" + .path`,
  ]);
  if (r.code !== 0) throw die(`pr comments: could not read back the comments of pull request ${pr.n}`);
  for (const raw of chomp(r.stdout).split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line === "") continue;
    let rest = afterFirst(line, "\t");
    const login = beforeFirst(rest, "\t");
    rest = afterFirst(rest, "\t");
    const mk = beforeFirst(rest, "\t");
    rest = afterFirst(rest, "\t");
    const lline = beforeFirst(rest, "\t");
    rest = afterFirst(rest, "\t");
    const lside = beforeFirst(rest, "\t");
    rest = afterFirst(rest, "\t");
    const lstart = beforeFirst(rest, "\t");
    rest = afterFirst(rest, "\t");
    const lirt = beforeFirst(rest, "\t");
    rest = afterFirst(rest, "\t");
    const url = beforeFirst(rest, "\t");
    const lpath = afterFirst(rest, "\t");
    if (login.toLowerCase() !== me) continue;
    const m = marker(mk);
    if (m.head !== c.head) continue;
    if (m.id !== c.h) {
      if (c.other === "") c.other = url;
      continue;
    }
    c.ghSeen.add(beforeFirst(line, "\t"));
    if (m.part === "" || m.part === "0" || /[^0-9]/.test(m.part)) continue;
    const part = Number(m.part);
    if (part > c.np) continue;
    if (part > c.nc) {
      // A reply has landed only in the thread it was shown for.
      if (lirt === c.rThread[part]) {
        c.landed.add(part);
        c.landedAt[part] = `thread ${lirt}`;
      } else {
        c.misplaced.add(part);
        c.misplacedAt[part] = `thread ${lirt}`;
      }
      continue;
    }
    c.landed.add(part);
    const w = lstart !== "null" && lstart !== "" ? `${lstart}-${lline}` : lline;
    c.landedAt[part] = `${lside} ${w} ${lpath}`;
  }
}

/** `_pr_misplaced_list`: the parts c.misplaced holds, with where each is. */
function misplacedList(c: Cm): string {
  let out = "";
  for (let k = 0; k <= c.np; k++) {
    if (!c.misplaced.has(k)) continue;
    out += `${out !== "" ? "; " : ""}${k === 0 ? "summary" : c.cLabel[k]} at ${c.misplacedAt[k]}`;
  }
  return out;
}

/** `_pr_count_landed <last part>`: how many of the review's parts, up to <last>, c.landed holds. */
function countLanded(c: Cm, last: number): number {
  let n = 0;
  for (let k = 0; k <= last; k++) if (c.landed.has(k)) n++;
  return n;
}

/** `_pr_post_file <name> <json> <endpoint>`: POST <json> through a file of the state directory; c.out the new id or the complaint. */
async function postFile(c: Cm, name: string, json: string, endpoint: string): Promise<boolean> {
  const file = `${c.dir}/${name}`;
  writeAtomic(file, json);
  const r = await gh(c.p, c.pr, ["--method", "POST", endpoint, "--input", file, "--jq", ".id"]);
  c.out = chomp(chomp(both(r)).replace(/\r/g, ""));
  removeFile(file);
  return r.code === 0;
}

/** `_pr_gh_posted <review id> <reply ids>`: `posted` for this version on GitHub. */
function ghPosted(c: Cm, review: string, replies: string): void {
  const now = nowUtc(c.p.base.clock);
  writeAtomic(`${c.dir}/posted`, `hash: ${c.h}\nreview: ${review}\nreplies: ${replies}\nlogin: ${c.d.login}\nposted_at: ${now}\n`);
}

/** `_pr_gh_refuse_a_lost_reply`: a reply GitHub took for this version that does not come back with its marker. */
function ghRefuseLostReply(c: Cm): void {
  const posted = `${c.dir}/posted`;
  if (!isFile(posted)) return;
  if (recordGet(posted, "hash") !== c.h) return;
  for (const id of recordGet(posted, "replies").split(/[ \t\n]+/)) {
    if (id === "") continue;
    if (!c.ghSeen.has(id)) throw die(`pr comments post: GitHub took reply ${id} of this version, but it does not come back with its marker; look at ${c.pr.url} before posting anything again — nothing was posted`);
  }
}

/** `_pr_gh_post_replies`: a follow-up's replies GitHub does not hold yet, each into its thread; returns the complaint to add to `err`. */
async function ghPostReplies(c: Cm): Promise<string> {
  let rid = "";
  let rids = "";
  const posted = `${c.dir}/posted`;
  if (isFile(posted) && recordGet(posted, "hash") === c.h) {
    rid = recordGet(posted, "review");
    rids = recordGet(posted, "replies");
  }
  for (let k = c.nc + 1; k <= c.np; k++) {
    if (c.landed.has(k)) continue;
    if (!(await postFile(c, `part-${k}.json`, `{${c.cFields[k]}}`, `repos/${c.pr.slug}/pulls/${c.pr.n}/comments/${c.rThread[k]}/replies`))) return `${c.out}\n`;
    rids += `${rids !== "" ? " " : ""}${c.out}`;
    ghPosted(c, rid, rids);
  }
  return "";
}

async function post(p: PrEnv, args: readonly string[]): Promise<number> {
  let arg = "";
  let shown = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--shown") {
      if (i + 1 >= args.length) throw new JigError("usage", "pr comments post: --shown requires the hash check printed");
      shown = args[i + 1] as string;
      i++;
    } else if (a.startsWith("-")) throw new JigError("usage", `pr comments post: unknown argument: ${a}; ${PR_USAGE}`);
    else {
      if (arg !== "") throw new JigError("usage", `pr comments post: one pull request at a time; ${PR_USAGE}`);
      arg = a;
    }
  }
  if (arg === "") throw new JigError("usage", `pr comments post: a pull request number or URL is required; ${PR_USAGE}`);
  if (shown === "") throw new JigError("usage", "pr comments post: --shown <hash> is required: the hash of the version the person said yes to");
  const c = newCm(p, newPr());
  const { pr } = c;
  await resolveArg(p, pr, "comments post", arg);
  let recorded = "";
  const prev = `${await stateDir(p, pr.n)}/shown`;
  if (isFile(prev)) recorded = recordGet(prev, "hash");
  if (recorded === "") throw die(`pr comments post: nothing was shown for pull request ${pr.n}; jig pr comments check ${pr.n}, and show what it prints`);
  if (shown !== recorded) throw die(`pr comments post: ${shown} is not the version shown last (${recorded}); show the latest jig pr comments check and ask again`);

  await prepare(c, "post", arg);
  await build(c);
  if (c.h !== shown) throw die(`pr comments post: what would be posted now (${c.h}) is not what was shown (${shown}); run jig pr comments check ${pr.n} and show it again — nothing was posted`);

  await readback(c);
  const total = c.np + 1;
  const landed = countLanded(c, c.np);
  if (c.misplaced.size > 0) throw die(`pr comments post: a part of this version is on ${pr.url}, but not where it was shown (${misplacedList(c)}); decide there what stays — nothing was posted`);
  if (pr.forge === "gitlab") glRefuseLostNote(c);
  else ghRefuseLostReply(c);
  const posted = `${c.dir}/posted`;
  if (landed === 0 && c.other !== "") throw die(`pr comments post: ${c.d.login} already posted another version of a review of this head: ${c.other}; decide there what stays — nothing was posted`);
  if (landed === 0 && isFile(posted) && recordGet(posted, "hash") === c.h) {
    throw die(`pr comments post: this version was posted as review ${recordGet(posted, "review")}, but ${pr.forgeName} shows none of its markers; look at ${pr.url} before posting anything again`);
  }

  let err = "";
  let postedId = "";
  if (landed === total) {
    p.out("already posted: nothing is missing\n");
  } else if (pr.forge === "gitlab") {
    // One discussion a call, the summary first; the first refusal stops the rest (a rate limit refuses them too), and a
    // run again posts only what is missing. Each id goes into `posted` as soon as GitLab gives it.
    let ids = "";
    if (isFile(posted) && recordGet(posted, "hash") === c.h) ids = recordGet(posted, "review");
    for (let k = 0; k <= c.np; k++) {
      if (c.landed.has(k)) continue;
      if (!(await glPostPart(c, k))) {
        err = c.out;
        break;
      }
      if (postedId === "") postedId = c.out;
      ids += `${ids !== "" ? " " : ""}${c.out}`;
      writeAtomic(posted, `hash: ${c.h}\nreview: ${ids}\nlogin: ${c.d.login}\nposted_at: ${nowUtc(p.base.clock)}\n`);
    }
  } else if (countLanded(c, c.nc) === 0) {
    const ok = await postFile(c, "post.json", c.payload, `repos/${pr.slug}/pulls/${pr.n}/reviews`);
    const out = c.out;
    if (ok) {
      postedId = out;
      ghPosted(c, postedId, "");
      err += await ghPostReplies(c);
    } else err = out;
  } else {
    // Some parts landed and the answer was lost: post only the rest, each alone — the summary as a review without
    // comments, a comment by itself.
    const commit = jsonQuote(c.head);
    if (!c.landed.has(0)) {
      if (!(await postFile(c, "part-0.json", `{"commit_id":${commit},"event":"COMMENT",${c.summaryFields}}`, `repos/${pr.slug}/pulls/${pr.n}/reviews`))) err += `${c.out}\n`;
    }
    for (let k = 1; k <= c.nc; k++) {
      if (c.landed.has(k)) continue;
      if (!(await postFile(c, `part-${k}.json`, `{"commit_id":${commit},${c.cFields[k]}}`, `repos/${pr.slug}/pulls/${pr.n}/comments`))) err += `${c.out}\n`;
    }
    if (err === "") err += await ghPostReplies(c);
  }

  await readback(c);
  let missing = 0;
  let misplaced = 0;
  p.out(`posted as: ${c.d.login}\n`);
  p.out(`review: ${c.reviewUrl !== "" ? c.reviewUrl : postedId !== "" ? postedId : "not found"}\n`);
  if (c.landed.has(0)) p.out("landed: summary\n");
  else {
    p.out("missing: summary\n");
    missing++;
  }
  for (let k = 1; k <= c.np; k++) {
    if (c.landed.has(k)) p.out(`landed: ${c.cLabel[k]} at ${c.landedAt[k]}\n`);
    else {
      p.out(`missing: ${c.cLabel[k]}\n`);
      missing++;
    }
  }
  for (let k = 0; k <= c.np; k++) {
    if (!c.misplaced.has(k)) continue;
    p.out(k === 0 ? `misplaced: summary at ${c.misplacedAt[0]}\n` : `misplaced: ${c.cLabel[k]} at ${c.misplacedAt[k]}\n`);
    misplaced++;
  }
  if (err !== "") p.err(`jig: warning: pr comments post: ${pr.forgeName} answered: ${err.replace(/\n/g, " ")}\n`);
  if (misplaced > 0) throw die(`pr comments post: ${misplaced} part(s) landed where they were not shown; do not post again — look at ${pr.url}`);
  if (missing === total && postedId !== "") throw die(`pr comments post: ${pr.forgeName} took review ${postedId}, but none of its markers came back; do not post again — look at ${pr.url}`);
  if (missing === total) throw die(`pr comments post: nothing landed on ${pr.url}`);
  if (missing > 0) throw die(`pr comments post: half-done: ${total - missing} of ${total} parts landed; run jig pr comments post ${pr.n} --shown ${c.h} again to post only what is missing`);
  return 0;
}
