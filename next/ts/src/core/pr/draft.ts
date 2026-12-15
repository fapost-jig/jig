// `jig pr draft <n|url> [--from <file>]` (_pr_draft, _pr_draft_check in scripts/lib/pr.sh): the review as it will be
// shown, checked against the fetched pull request's record and kept at <state dir>/draft.md.

import { JigError, die } from "../errors.ts";
import { text } from "../exec.ts";
import { isFile, readText, recordGet, writeAtomic } from "../storage/pr.ts";
import { PR_USAGE, newPr, prGit, project, resolveArg, stateDir, validNumber } from "./common.ts";
import type { PrEnv } from "./common.ts";
import { inInterdiff } from "./shared.ts";

/** `${s%%sep*}`. */
function before(s: string, sep: string): string {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(0, i);
}

/**
 * `_pr_draft_check <draft> <record>`: the draft with CRs dropped when it keeps skills/jig-pr-review/references/draft.md
 * and agrees with the record; dies naming the first line that does not. A draft with `follows:` is a follow-up: it
 * agrees with the `followup` file beside the record, answers each of its threads once, and comments only on lines the
 * author added since the head reviewed last.
 */
export async function draftCheck(p: PrEnv, file: string, rec: string): Promise<string> {
  let phase = "head";
  let have = "";
  let seenSummary = false;
  let blocks = 0;
  let body = false;
  let kind = "";
  let follows = "";
  let fuFollows = "";
  let fuLogin = "";
  let fuReviewed = "";
  let nthreads = 0;
  let replied = " ";
  let dlogin = "";
  let levels = false;
  let nlevels = 0;
  let title = false;
  let out = "";
  const url = recordGet(rec, "url");
  const head = recordGet(rec, "head");
  const mb = recordGet(rec, "merge_base");
  const accounts = recordGet(rec, "accounts");
  const tok = recordGet(rec, "token_env");
  const fu = `${rec.slice(0, rec.length - "/record".length)}/followup`;
  if (isFile(fu)) {
    fuFollows = recordGet(fu, "follows");
    fuLogin = recordGet(fu, "login");
    fuReviewed = recordGet(fu, "reviewed");
    if (recordGet(fu, "head") !== head) {
      fuFollows = "";
      fuLogin = "";
    }
    const n = recordGet(fu, "threads");
    nthreads = /^[0-9]+$/.test(n) ? Number(n) : 0;
  }
  const lines = (readText(file) ?? "").split("\n");
  // `while read || [ -n "$line" ]`: a last line without its newline still counts, the piece after a final newline does not.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  let no = 0;
  for (const raw of lines) {
    no++;
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    out += `${line}\n`;
    if (no === 1) {
      if (line !== "jig-pr-draft: 1") throw die("pr draft: line 1 must be 'jig-pr-draft: 1'");
      continue;
    }
    if (phase === "head") {
      if (line === "") {
        phase = "gap";
        continue;
      }
      const key = before(line, ": ");
      const val = line.includes(": ") ? line.slice(line.indexOf(": ") + 2) : line;
      if (key === line) throw die(`pr draft: line ${no}: a header line is '<key>: <value>'`);
      if (` ${have} `.includes(` ${key} `)) throw die(`pr draft: line ${no}: ${key} is given twice`);
      have += ` ${key}`;
      switch (key) {
        case "url":
          if (val !== url) throw die(`pr draft: line ${no}: url is ${val}, but the fetched pull request is ${url}`);
          break;
        case "head":
          if (val !== head) throw die(`pr draft: line ${no}: head is ${val}, but the reviewed head is ${head}; review what changed, or fetch again`);
          break;
        case "follows":
          if (fuFollows === "") throw die(`pr draft: line ${no}: a follow-up needs jig pr followup of the reviewed head first`);
          if (val !== fuFollows) throw die(`pr draft: line ${no}: follows is ${val}, but jig pr followup found ${fuFollows}; run it again, or follow that head`);
          follows = val;
          break;
        case "login":
          if (val === "" || val === "ask") throw die(`pr draft: line ${no}: login names no account`);
          dlogin = val;
          if (!` ${accounts} `.includes(` ${val} `)) {
            if (tok === "" && val !== fuLogin) throw die(`pr draft: line ${no}: gh holds no account ${val} for this host (accounts: ${accounts === "" ? "none" : accounts})`);
          }
          break;
        case "language":
          if (val === "") throw die(`pr draft: line ${no}: language is empty`);
          break;
        default:
          throw die(`pr draft: line ${no}: unknown header key: ${key}`);
      }
      continue;
    }
    if (line.startsWith("=== ")) {
      if (blocks > 0 && !body) throw die(`pr draft: line ${no}: the block before it is empty`);
      if (kind === "levels" && nlevels !== 4) throw die(`pr draft: line ${no}: '=== levels' names P0, P1, P2 and P3, one a line`);
      blocks++;
      body = false;
      // `set -f; set -- ${line#=== }`: the header words, split on white space with no glob.
      let words = line.slice(4).split(/[ \t\n]+/).filter((w) => w !== "");
      kind = words[0] ?? "";
      switch (kind) {
        case "summary":
          if (words.length !== 1) throw die(`pr draft: line ${no}: '=== summary' takes nothing after it`);
          if (seenSummary) throw die(`pr draft: line ${no}: a second summary`);
          if (blocks !== 1) throw die(`pr draft: line ${no}: the summary comes first`);
          seenSummary = true;
          break;
        case "levels":
          if (words.length !== 1) throw die(`pr draft: line ${no}: '=== levels' takes nothing after it`);
          if (!(seenSummary && blocks === 2)) throw die(`pr draft: line ${no}: '=== levels' comes right after the summary`);
          levels = true;
          break;
        case "reply": {
          if (!seenSummary) throw die(`pr draft: line ${no}: the summary comes first`);
          if (follows === "") throw die(`pr draft: line ${no}: a reply answers a thread of a follow-up; the header has no follows`);
          if (words.length !== 3) throw die(`pr draft: line ${no}: '=== reply <thread> fixed|open'`);
          if (words[2] !== "fixed" && words[2] !== "open") throw die(`pr draft: line ${no}: a reply is fixed or open: ${words[2]}`);
          const k = words[1] as string;
          if (!validNumber(k) || Number(k) > nthreads) throw die(`pr draft: line ${no}: jig pr followup lists no thread ${k} (threads: ${nthreads})`);
          if (replied.includes(` ${k} `)) throw die(`pr draft: line ${no}: thread ${k} is answered twice`);
          replied += `${k} `;
          break;
        }
        case "comment":
        case "personal": {
          if (!seenSummary) throw die(`pr draft: line ${no}: the summary comes first`);
          let prefix = `=== ${kind} `;
          let lvl = "";
          const second = words[1] ?? "";
          if (/^P[0-3]$/.test(second)) lvl = second;
          else if (/^P[0-9]/.test(second)) throw die(`pr draft: line ${no}: a level is P0, P1, P2 or P3: ${second}`);
          if (lvl !== "") {
            if (!levels) throw die(`pr draft: line ${no}: level ${lvl} needs a '=== levels' block right after the summary`);
            prefix += `${lvl} `;
            title = true;
            words = [kind, ...words.slice(2)];
          } else if (levels) {
            throw die(`pr draft: line ${no}: the draft has '=== levels', so every ${kind} names its level: '=== ${kind} P<0-3> <position> <path>'`);
          }
          if (words.length < 3) throw die(`pr draft: line ${no}: '=== ${kind} [P<0-3>] <R|L><line>[-<end>] <path>'`);
          const pos = words[1] as string;
          // `${line#"$prefix$pos "}`: unchanged when the line spells its words differently.
          const path = line.startsWith(`${prefix}${pos} `) ? line.slice(`${prefix}${pos} `.length) : line;
          const side = pos.slice(0, 1);
          let a = pos.slice(1);
          let b = "";
          if (a.includes("-")) {
            b = a.slice(a.indexOf("-") + 1);
            a = a.slice(0, a.indexOf("-"));
          }
          if (side !== "R" && side !== "L") throw die(`pr draft: line ${no}: a position is R<line> or L<line>, with -<end> for a range: ${pos}`);
          if (!validNumber(a) || (b !== "" && !validNumber(b))) throw die(`pr draft: line ${no}: a position is R<line> or L<line>, with -<end> for a range: ${pos}`);
          if (b !== "" && Number(b) <= Number(a)) throw die(`pr draft: line ${no}: a range ends after it starts: ${pos}`);
          const slashed = `/${path}/`;
          if (slashed.includes("/../") || slashed.includes("/./") || slashed.startsWith("//")) {
            throw die(`pr draft: line ${no}: a path is relative to the repository, without . or ..: ${path}`);
          }
          const sha = side === "R" ? head : mb;
          let entry = "";
          try {
            const r = await prGit(p, project(p), ["-c", "core.quotepath=false", "ls-tree", sha, "--", path]);
            if (r.code === 0) entry = text(r.stdout).replace(/\n+$/, "");
          } catch {
            entry = "";
          }
          // `*" blob "*"$tab$path"`: a blob entry, whose path ends the listing.
          const tail = `\t${path}`;
          const blobAt = entry.indexOf(" blob ");
          const isBlob = blobAt >= 0 && entry.endsWith(tail) && entry.length - tail.length >= blobAt + " blob ".length;
          if (!isBlob) {
            if (side === "R") throw die(`pr draft: line ${no}: ${path} is not a file of the reviewed head`);
            throw die(`pr draft: line ${no}: ${path} is not a file of the merge base (L is the old side)`);
          }
          // A follow-up's new findings come only from what the author changed since the head reviewed last.
          if (kind === "comment" && follows !== "" && fuReviewed !== "unreachable") {
            if (side !== "R") throw die(`pr draft: line ${no}: a follow-up comments only on lines added since ${follows} (R lines): ${pos}`);
            if (!(await inInterdiff(p, follows, mb, head, path, Number(a), Number(b !== "" ? b : a)))) {
              throw die(`pr draft: line ${no}: ${pos} ${path} is not on a line the author added since ${follows}; a follow-up comments only on what changed`);
            }
          }
          break;
        }
        default:
          throw die(`pr draft: line ${no}: unknown block: === ${kind}`);
      }
      continue;
    }
    if (blocks === 0) {
      if (line !== "") throw die(`pr draft: line ${no}: text before the first '=== ' block`);
    } else if (title) {
      // The first line of a comment with a level is its title: jig puts the number before it and lists it in the
      // summary, so it is plain text.
      if (line === "" || /^(```|~~~|#|>|---|\||<| |\t)/.test(line)) {
        throw die(`pr draft: line ${no}: a comment with a level starts with a one-line title in plain text`);
      }
      title = false;
      body = true;
    } else if (line !== "") {
      body = true;
      if (kind === "levels") {
        // `"P$nlevels "[!\ ]*`.
        const lead = `P${nlevels} `;
        if (line.startsWith(lead) && line.length > lead.length && line[lead.length] !== " ") nlevels++;
        else throw die(`pr draft: line ${no}: '=== levels' names P0, P1, P2 and P3 in order, one a line: 'P<n> <word>[ — <meaning>]'`);
      }
    }
  }
  if (kind === "levels" && nlevels !== 4) throw die("pr draft: '=== levels' names P0, P1, P2 and P3, one a line");
  for (const key of ["url", "head", "login", "language"]) {
    if (!` ${have} `.includes(` ${key} `)) throw die(`pr draft: the header has no ${key}`);
  }
  if (!seenSummary) throw die("pr draft: there is no '=== summary' block");
  if (!body) throw die("pr draft: the last block is empty");
  if (follows !== "") {
    if (dlogin !== fuLogin) throw die(`pr draft: the follow-up answers threads of ${fuLogin}; the draft's login is ${dlogin}`);
    for (let k = 1; k <= nthreads; k++) {
      if (!replied.includes(` ${k} `)) throw die(`pr draft: thread ${k} of jig pr followup has no '=== reply ${k} fixed|open'`);
    }
  }
  return out;
}

/** `_pr_draft`: checks and keeps the draft given with --from, then prints the kept one. */
export async function prDraft(p: PrEnv, args: readonly string[]): Promise<number> {
  let arg = "";
  let from = "";
  for (let i = 0; i < args.length; ) {
    const a = args[i] as string;
    if (a === "--from") {
      if (args.length - i < 2) throw new JigError("usage", "pr draft: --from requires a file");
      from = args[i + 1] as string;
      i += 2;
    } else if (a.startsWith("-")) {
      throw new JigError("usage", `pr draft: unknown argument: ${a}; ${PR_USAGE}`);
    } else {
      if (arg !== "") throw new JigError("usage", `pr draft: one pull request at a time; ${PR_USAGE}`);
      arg = a;
      i++;
    }
  }
  if (arg === "") throw new JigError("usage", `pr draft: a pull request number or URL is required; ${PR_USAGE}`);
  const pr = newPr();
  await resolveArg(p, pr, "draft", arg);
  const dir = await stateDir(p, pr.n);
  const rec = `${dir}/record`;
  if (!isFile(rec)) throw die(`pr draft: pull request ${pr.n} is not fetched here; jig pr fetch <url>`);
  const draft = `${dir}/draft.md`;
  if (from !== "") {
    if (!isFile(from)) throw die(`pr draft: no such file: ${from}`);
    const content = await draftCheck(p, from, rec);
    writeAtomic(draft, content);
  }
  if (!isFile(draft)) throw die(`pr draft: there is no draft for pull request ${pr.n} yet; jig pr draft ${pr.n} --from <file>`);
  p.err(`jig: draft: ${draft}\n`);
  p.out(readText(draft) ?? "");
  return 0;
}
