// `jig pr followup <n|url> [--login <login>]` (_pr_followup and its readers in scripts/lib/pr.sh and prgitlab.sh): an
// earlier review of a fetched pull request read back from the forge — the head it reviewed, the threads still open —
// kept beside the record as `followup` and printed.

import { nowUtc } from "../clock.ts";
import { JigError, die } from "../errors.ts";
import { net } from "../forge/net.ts";
import { batchSsh } from "./fetch.ts";
import { isFile, recordGet, writeAtomic } from "../storage/pr.ts";
import { PR_USAGE, newPr, prGit, prGitOut, project, resolveArg, stateDir } from "./common.ts";
import type { Pr, PrEnv } from "./common.ts";
import { gh, ghAs, ghMergeBase } from "./github.ts";
import { glAs, glab, jsonLines } from "./gitlab.ts";
import { fetchOpts, marker, methodLines, trimNl, validSha, validThread } from "./shared.ts";

/** One marker of the login (_PR_I_*): a `top` opens a thread, a `reply` is a note in one, a `summary` is a review's. */
interface Item {
  kind: string;
  id: string;
  head: string;
  part: string;
  verdict: string;
  at: string;
  pos: string;
  path: string;
  url: string;
  body: string;
}

/** `${s%%<tab>*}` and `${s#*<tab>}` of one split: without a tab the first is all of <s>, and so is the second. */
function tabSplit(s: string): [string, string] {
  const i = s.indexOf("\t");
  return i < 0 ? [s, s] : [s.slice(0, i), s.slice(i + 1)];
}

/**
 * `_pr_fu_add <me> <login> <kind> <id> <marker> <at> <pos> <path> <url> <body>`: one item, kept when it is the login's
 * and its marker names a head and a part.
 */
function fuAdd(items: Item[], me: string, login: string, kindIn: string, id: string, markerText: string, at: string, pos: string, path: string, url: string, bodyIn: string): void {
  let kind = kindIn;
  if (login.toLowerCase() !== me) return;
  const m = marker(markerText);
  if (!validSha(m.head)) return;
  if (m.part === "" || /[^0-9]/.test(m.part)) return;
  if (kind === "top" && m.part === "0") kind = "summary";
  if (kind !== "summary" && !validThread(id)) return;
  // The body's lines but the marker's, as the heredoc read them (the body and one more newline).
  const lines = `${bodyIn}\n`.split("\n");
  lines.pop();
  let body = "";
  for (const line of lines) {
    if (line.includes("jig-pr-review id=")) continue;
    body += `${line}\n`;
  }
  items.push({ kind, id, head: m.head, part: m.part, verdict: m.verdict, at, pos, path, url, body: trimNl(body) });
}

// The reviews and the review comments of the login that carry a marker, each followed by the lines of its body (`B`).
const GH_REVIEWS_JQ = String.raw`.[] | select(.body | tostring | contains("<!-- jig-pr-review ")) | ("S\t" + (.id | tostring) + "\t" + .user.login + "\t" + (.body | split("<!-- jig-pr-review ")[1] | split(" -->")[0]) + "\t" + (.submitted_at | tostring) + "\t" + .html_url), (.body | split("\n") | .[] | "B\t" + .)`;
const GH_COMMENTS_JQ = String.raw`.[] | select(.body | tostring | contains("<!-- jig-pr-review ")) | ("C\t" + (.id | tostring) + "\t" + .user.login + "\t" + (.body | split("<!-- jig-pr-review ")[1] | split(" -->")[0]) + "\t" + (.created_at | tostring) + "\t" + (.in_reply_to_id | tostring) + "\t" + (.original_line | tostring) + "\t" + (.side | tostring) + "\t" + (.original_start_line | tostring) + "\t" + .html_url + "\t" + (.path | tostring | gsub("\n"; " "))), (.body | split("\n") | .[] | "B\t" + .)`;

/** `_pr_gh_followup_read <login>`: the login's markers on pull request pr.n: its reviews (the summary) and its review comments. */
async function ghFollowupRead(p: PrEnv, pr: Pr, login0: string): Promise<Item[]> {
  const me = login0.toLowerCase();
  const items: Item[] = [];
  const r1 = await gh(p, pr, ["--paginate", `repos/${pr.slug}/pulls/${pr.n}/reviews?per_page=100`, "--jq", GH_REVIEWS_JQ]);
  if (r1.code !== 0) throw die(`pr followup: could not read the reviews of pull request ${pr.n}`);
  const r2 = await gh(p, pr, ["--paginate", `repos/${pr.slug}/pulls/${pr.n}/comments?per_page=100`, "--jq", GH_COMMENTS_JQ]);
  if (r2.code !== 0) throw die(`pr followup: could not read the comments of pull request ${pr.n}`);
  const out = `${r1.stdout.replace(/\n+$/, "")}\n${r2.stdout.replace(/\n+$/, "")}`;
  let kind = "";
  let id = "";
  let login = "";
  let mk = "";
  let at = "";
  let pos = "";
  let path = "";
  let url = "";
  let body = "";
  for (const raw of out.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.startsWith("B\t")) {
      body += `${line.slice(2)}\n`;
      continue;
    }
    if (!line.startsWith("S\t") && !line.startsWith("C\t")) continue;
    if (kind !== "") fuAdd(items, me, login, kind, id, mk, at, pos, path, url, body);
    body = "";
    let rest = line.slice(2);
    [id, rest] = tabSplit(rest);
    [login, rest] = tabSplit(rest);
    [mk, rest] = tabSplit(rest);
    [at, rest] = tabSplit(rest);
    pos = "";
    path = "";
    if (line.startsWith("S")) {
      kind = "top";
      url = rest;
    } else {
      let irt: string;
      let oline: string;
      let side: string;
      let ostart: string;
      [irt, rest] = tabSplit(rest);
      [oline, rest] = tabSplit(rest);
      [side, rest] = tabSplit(rest);
      [ostart, rest] = tabSplit(rest);
      [url, path] = tabSplit(rest);
      pos = side === "LEFT" ? "L" : "R";
      if (ostart !== "" && ostart !== "null" && ostart !== oline) pos = `${pos}${ostart}-${oline}`;
      else pos = `${pos}${oline}`;
      if (irt !== "" && irt !== "null") {
        kind = "reply";
        id = irt;
      } else kind = "top";
    }
  }
  if (kind !== "") fuAdd(items, me, login, kind, id, mk, at, pos, path, url, body);
  return items;
}

/**
 * `_pr_gl_followup_read <login>`: the GitLab half — every note of every discussion of merge request pr.n; a
 * discussion's first note opens a thread (or is a summary), the notes after it are replies in it.
 */
async function glFollowupRead(p: PrEnv, pr: Pr, login0: string): Promise<Item[]> {
  const me = login0.toLowerCase();
  const items: Item[] = [];
  const r = await glab(p, pr, ["--paginate", `projects/${pr.glPid}/merge_requests/${pr.n}/discussions?per_page=100`]);
  const all = jsonLines(r.stdout).join("\n").replace(/\n+$/, "").split("\n");
  // The id of each discussion, by its record number.
  const dids = new Map<string, string>();
  for (const line of all) {
    if (line === "!") throw die(`pr followup: GitLab gave discussions of merge request ${pr.n} that jig cannot read`);
    if (line.includes(".id\t")) {
      const key = tabSplit(line)[0].replace(/\.id$/, "");
      if (key !== "" && !/[^0-9]/.test(key)) dids.set(String(Number(key)), tabSplit(line)[1]);
    }
  }
  let cur = "";
  let infield = "";
  let body = "";
  let login = "";
  let nid = "";
  let at = "";
  let npath = "";
  let opath = "";
  let nnew = "";
  let nold = "";
  // `_pr_gl_followup_note`: the note gathered so far.
  const note = (): void => {
    if (!body.includes("jig-pr-review id=")) return;
    const r0 = cur.slice(0, cur.indexOf("."));
    const i = cur.slice(cur.indexOf(".") + 1);
    let mk = body.slice(body.lastIndexOf("jig-pr-review ") + "jig-pr-review ".length);
    const e = mk.indexOf("-->");
    if (e >= 0) mk = mk.slice(0, e);
    let pos = "";
    let path = "";
    if (nnew !== "" && nnew !== "null") {
      pos = `R${nnew}`;
      path = npath;
    } else if (nold !== "" && nold !== "null") {
      pos = `L${nold}`;
      path = opath;
    }
    fuAdd(items, me, login, i === "0" ? "top" : "reply", dids.get(String(Number(r0))) ?? "", mk, at, pos, path, `${pr.url}#note_${nid}`, body);
  };
  for (const line of all) {
    if (line.startsWith("\t")) {
      if (infield === "body") body += `\n${line.slice(1)}`;
      continue;
    }
    const [key, v] = tabSplit(line);
    const dot = key.indexOf(".");
    const rec = dot < 0 ? key : key.slice(0, dot);
    let rest = dot < 0 ? key : key.slice(dot + 1);
    if (!rest.startsWith("notes.")) {
      infield = "";
      continue;
    }
    rest = rest.slice("notes.".length);
    const d2 = rest.indexOf(".");
    const ni = d2 < 0 ? rest : rest.slice(0, d2);
    const f = d2 < 0 ? rest : rest.slice(d2 + 1);
    if (`${rec}.${ni}` !== cur) {
      if (cur !== "") note();
      cur = `${rec}.${ni}`;
      body = "";
      login = "";
      nid = "";
      at = "";
      npath = "";
      opath = "";
      nnew = "";
      nold = "";
    }
    infield = f;
    switch (f) {
      case "body":
        body = v;
        break;
      case "id":
        nid = v;
        break;
      case "author.username":
        login = v;
        break;
      case "created_at":
        at = v;
        break;
      case "position.new_path":
        npath = v;
        break;
      case "position.old_path":
        opath = v;
        break;
      case "position.new_line":
        nnew = v;
        break;
      case "position.old_line":
        nold = v;
        break;
    }
  }
  if (cur !== "") note();
  return items;
}

/** What `_pr_fu_pick` finds: the head to follow, the summary posted with it, the threads to answer. */
interface Picked {
  head: string;
  summary: string;
  closed: number;
  threads: Array<{ id: string; desc: string; url: string; body: string }>;
}

/**
 * `_pr_fu_pick`: from the items, the head to follow (that of the latest item of a head other than the one fetched now),
 * the summary posted with it, and the threads to answer, in the order the forge gave them. A thread is closed by a reply
 * of the login whose verdict was fixed, on an earlier head; what the current head's own post holds never closes one.
 */
function fuPick(items: readonly Item[], current: string): Picked {
  const out: Picked = { head: "", summary: "", closed: 0, threads: [] };
  let last = "";
  for (const it of items) {
    if (it.head !== current && (last === "" || it.at > last || it.at === last)) {
      last = it.at;
      out.head = it.head;
    }
  }
  for (const it of items) {
    if (it.kind === "summary" && it.head === out.head) out.summary = it.body;
    if (it.kind === "top" && it.head !== current) {
      const closed = items.some((j) => j.kind === "reply" && j.id === it.id && j.head !== current && j.verdict === "fixed");
      if (closed) out.closed++;
      else out.threads.push({ id: it.id, desc: `${it.pos === "" ? "?" : it.pos} ${it.path}`, url: it.url, body: it.body });
    }
  }
  return out;
}

/**
 * `_pr_fu_keep <sha> <remote>`: pin the head reviewed last at refs/jig/pr/<n>/reviewed — from this clone when it still
 * holds the commit, else fetched from <remote> by its id. `here`, `fetched` or `unreachable`.
 */
async function fuKeep(p: PrEnv, pr: Pr, sha: string, remote: string): Promise<"here" | "fetched" | "unreachable"> {
  const ref = `refs/jig/pr/${pr.n}/reviewed`;
  let how: "here" | "fetched" | "unreachable" = "unreachable";
  let have = false;
  try {
    have = (await prGit(p, project(p), ["cat-file", "-e", `${sha}^{commit}`])).code === 0;
  } catch {
    have = false;
  }
  if (have) how = "here";
  else {
    const opts = await fetchOpts(p);
    const ssh = await batchSsh(p);
    const r = await net(p.base, p.deadline, "git", ["-C", project(p), "-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false", "fetch", "-q", ...opts, remote, `+${sha}:${ref}`], {
      env: { GIT_LFS_SKIP_SMUDGE: "1", GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: ssh },
    });
    if (r.code === 0) how = "fetched";
  }
  if (how !== "unreachable") {
    let ok = false;
    try {
      ok = (await prGit(p, project(p), ["update-ref", ref, sha])).code === 0;
    } catch {
      ok = false;
    }
    if (!ok) throw die(`pr followup: could not keep ${sha} at ${ref}`);
    const got = await prGitOut(p, project(p), ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if ((got ?? "") !== sha) how = "unreachable";
  }
  return how;
}

/** `_pr_followup`. */
export async function prFollowup(p: PrEnv, args: readonly string[]): Promise<number> {
  let arg = "";
  let login = "";
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--login") {
      if (args.length - i < 2) throw new JigError("usage", "pr followup: --login requires the account that reviewed it");
      login = args[i + 1] as string;
      i += 2;
    } else if (a.startsWith("-")) {
      throw new JigError("usage", `pr followup: unknown argument: ${a}; ${PR_USAGE}`);
    } else {
      if (arg !== "") throw new JigError("usage", `pr followup: one pull request at a time; ${PR_USAGE}`);
      arg = a;
      i++;
    }
  }
  if (arg === "") throw new JigError("usage", `pr followup: a pull request number or URL is required; ${PR_USAGE}`);
  const pr = newPr();
  await resolveArg(p, pr, "followup", arg);
  const dir = await stateDir(p, pr.n);
  const rec = `${dir}/record`;
  if (!isFile(rec)) throw die(`pr followup: pull request ${pr.n} is not fetched here; jig pr fetch <url> first, to read its new head`);
  pr.host = recordGet(rec, "host");
  pr.url = recordGet(rec, "url");
  pr.slug = recordGet(rec, "repo");
  const head = recordGet(rec, "head");
  const mb = recordGet(rec, "merge_base");
  const forge = recordGet(rec, "forge");
  const remote = recordGet(rec, "remote");
  const baseSha = recordGet(rec, "base_sha");
  // The merge base the fetch read from is GitHub's, below the pull request's own base commit; the earlier head's is
  // measured from the same commit, or a base that moved alone would read as a rebase. A record from before the field
  // measured both from the base branch's tip.
  let prBase = recordGet(rec, "pr_base_sha");
  const fromForge = prBase !== "";
  if (prBase === "") prBase = baseSha;
  if (login === "") login = recordGet(rec, "login");
  if (login === "" || login === "ask") {
    throw die(`pr followup: the fetch could not tell which account to read the earlier review of; name it: jig pr followup ${pr.n} --login <login>`);
  }
  if (/[^A-Za-z0-9._-]/.test(login)) throw die(`pr followup: not a login: ${login}`);

  let items: Item[];
  if (forge === "gitlab") {
    pr.forge = "gitlab";
    pr.forgeName = "GitLab";
    pr.glPid = recordGet(rec, "project_id");
    if (pr.glPid === "" || /[^0-9]/.test(pr.glPid)) throw die(`pr followup: the record of merge request ${pr.n} names no GitLab project; fetch it again`);
    await glAs(p, pr, "followup", login);
    items = await glFollowupRead(p, pr, login);
  } else {
    pr.forge = "github";
    pr.forgeName = "GitHub";
    await ghAs(p, pr, "followup", login);
    items = await ghFollowupRead(p, pr, login);
  }
  const picked = fuPick(items, head);
  if (picked.head === "") throw die(`pr followup: ${login} has posted no review of an earlier head of ${pr.url}; review it as a first review`);

  const how = await fuKeep(p, pr, picked.head, remote);
  let reviewed: string;
  let oldMb = "";
  if (how === "unreachable") reviewed = "unreachable";
  else {
    reviewed = "available";
    const gitMb = async (): Promise<string> => (await prGitOut(p, project(p), ["merge-base", prBase, picked.head])) ?? "";
    if (forge === "gitlab" || !fromForge) oldMb = await gitMb();
    else {
      // As the fetch of this Jig takes it: GitHub's merge base, which differs from git's pick on a history with
      // several. A commit GitHub names counts only when this clone holds it below that head; when GitHub does not
      // answer (a commit a force-push left behind, a failed call), git's is the best measure left. A record without
      // pr_base_sha predates the field and measured from the base branch's tip, so git is asked for it too.
      const named = await ghMergeBase(p, pr.slug, pr, prBase, picked.head);
      if (named === "") oldMb = await gitMb();
      else if (validSha(named) && (await prGit(p, project(p), ["merge-base", "--is-ancestor", named, picked.head])).code === 0) oldMb = named;
    }
  }

  let threads = "";
  picked.threads.forEach((t, i) => {
    threads += `thread: ${i + 1} ${t.id} ${t.desc}\n`;
  });
  const fu = `${dir}/followup`;
  const now = nowUtc(p.base.clock);
  writeAtomic(fu, `login: ${login}\nhead: ${head}\nfollows: ${picked.head}\nreviewed: ${reviewed}\nold_merge_base: ${oldMb}\nthreads: ${picked.threads.length}\n${threads}read_at: ${now}\n`);

  const prj = project(p);
  let o = `pull request: ${pr.url}\nlogin: ${login}\nhead: ${head} (the head to review now)\nfollows: ${picked.head} (the head ${login} reviewed last)\n`;
  if (how === "here") o += `reviewed: in this clone, kept at refs/jig/pr/${pr.n}/reviewed\n`;
  else if (how === "fetched") o += `reviewed: fetched from ${remote}, kept at refs/jig/pr/${pr.n}/reviewed\n`;
  else o += `reviewed: unreachable — neither this clone nor ${remote} has ${picked.head} (a force-push made it unreachable); judge each thread against the new head, and take new findings from the whole diff\n`;
  if (reviewed === "available") {
    o += `interdiff: git -C ${prj} diff ${picked.head} ${head}\n`;
    if (oldMb !== "" && oldMb !== mb) o += `range-diff: git -C ${prj} range-diff ${oldMb}..${picked.head} ${mb}..${head}   (the base moved: a rebase)\n`;
  } else o += `diff: git -C ${prj} diff ${mb} ${head}\n`;
  o += `state: ${fu}\n`;
  o += methodLines(p);
  o += `threads: ${picked.threads.length} to answer`;
  if (picked.closed > 0) o += ` (${picked.closed} answered fixed before)`;
  o += "\n";
  picked.threads.forEach((t, i) => {
    o += `=== thread ${i + 1} ${t.desc}\n${t.url}\n${t.body}\n`;
  });
  if (picked.summary !== "") o += `=== earlier summary\n${picked.summary}\n`;
  p.out(o);
  return 0;
}
