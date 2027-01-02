// `jig knowledge new`: a template instantiated as a new document (km_new), a stub linking a tracked file
// (`--source`, ADR-0036), or an untracked file copied in under the template's frontmatter (`--copy`, km_copy_check,
// km_secret_scan, km_copy_build). The document is assembled in full and moved into place in one step.

import type { JigCtx, Output } from "../context.ts";
import { die } from "../errors.ts";
import { git, text as gitText } from "../exec.ts";
import { today } from "../clock.ts";
import { revisionBump } from "../storage/revision.ts";
import { isDir, isFile } from "../storage/files.ts";
import {
  existsAt,
  isLinkAt,
  linkCountAt,
  physicalDirOf,
  physicalRoot,
  placeNewDoc,
  readBinary,
  textBinary,
  binaryText,
} from "../storage/knowledge.ts";
import { paths } from "../os/paths.ts";
import { sourceLinkTarget, sourceProblem } from "./check.ts";
import { allDocs, docSource, fmGet } from "./doc.ts";
import { KM_USAGE } from "./usage.ts";
import { buildDoc, setBuildList, setBuildScalar } from "./write.ts";
import { pageDirty } from "../status/dirty.ts";

const DOC_TYPES = "feature adr convention domain glossary rule";

/** `km_doc_file`'s and `km_domain_dir`'s test of a caller-supplied name. */
function validName(name: string): boolean {
  return /^[a-z0-9-]+$/.test(name) && !name.startsWith("-") && !name.endsWith("-");
}

/** `km_doc_file <dir> <name>`: the path of a document, relative to the root. */
function docFile(dir: string, name: string): string {
  if (!validName(name)) throw die(`knowledge: invalid name '${name}': expected [a-z0-9-], no leading or trailing '-'`);
  return `.ai/knowledge/${dir}/${name}.md`;
}

/** `km_domain_file <type> <domain>`. */
function domainFile(type: string, domain: string): string {
  const base = type === "domain" ? "OVERVIEW.md" : type === "glossary" ? "GLOSSARY.md" : "RULES.md";
  if (!validName(domain)) throw die(`knowledge: invalid domain '${domain}': expected [a-z0-9-], no leading or trailing '-'`);
  return `.ai/knowledge/domains/${domain}/${base}`;
}

/** `km_type_dir <type>`. */
function typeDir(type: string): string {
  if (type === "feature") return "features";
  if (type === "convention") return "conventions";
  if (type === "adr") return "adr";
  throw die(`knowledge: unknown type '${type}' (expected one of: ${DOC_TYPES})`);
}

/** `jig_is_source_root`. */
function isSourceRoot(dir: string): boolean {
  return isDir(paths.join(dir, "skills")) && isDir(paths.join(dir, "templates")) && isFile(paths.join(dir, "scripts", "jig"));
}

/** `km_template <type>`: the installed template first, the framework checkout's as a fallback; absolute. */
function template(ctx: JigCtx, type: string): string {
  const rel = type === "domain" ? "domain/OVERVIEW.md" : type === "glossary" ? "domain/GLOSSARY.md" : type === "rule" ? "domain/RULES.md" : `${type}.md`;
  const installed = paths.join(ctx.root, ".ai", "templates", "knowledge", rel);
  if (isFile(installed)) return installed;
  // `jig_source_root`: the checkout this script runs from, or JIG_SOURCE.
  const candidates: string[] = [];
  if (ctx.lib !== undefined) candidates.push(paths.join(ctx.lib, "..", ".."));
  const env = ctx.env.JIG_SOURCE ?? "";
  if (env !== "") candidates.push(env);
  const src = candidates.find(isSourceRoot);
  if (src !== undefined && isFile(paths.join(src, "templates", "knowledge", rel))) return paths.join(src, "templates", "knowledge", rel);
  throw die(`knowledge: no template for type '${type}'; run: jig upgrade`);
}

/** `km_csv_lines`: "a, b" as one item per line, each trimmed, empty ones dropped. */
function csvLines(csv: string): string[] {
  return csv
    .split(/[,\n]/)
    .map((s) => s.replace(/^[ \t\v\f\r]+/, "").replace(/[ \t\v\f\r]+$/, ""))
    .filter((s) => s !== "");
}

/** `awk { print }` over a binary text: every record ends in a newline. */
function records(text: string): string[] {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** `km_source_link_body`: the first `{{SOURCE_LINK}}` of each line replaced by the link to `src`. */
function linkBody(text: string, src: string): string {
  const link = textBinary(`[${src}](${sourceLinkTarget(src)})`);
  return records(text)
    .map((l) => {
      const i = l.indexOf("{{SOURCE_LINK}}");
      return `${i < 0 ? l : l.slice(0, i) + link + l.slice(i + 15)}\n`;
    })
    .join("");
}

/** `km_copy_build`: the template's frontmatter, a blank line, then the copied file's body; another tool's frontmatter is dropped and shown. */
function copyBuild(templateText: string, copied: string, out: Output): string {
  let head = "";
  const t = records(templateText);
  if (t[0] === "---") {
    head += "---\n";
    for (let i = 1; i < t.length; i++) {
      head += `${t[i] as string}\n`;
      if (t[i] === "---") break;
    }
  }
  let body = "";
  let buf = "";
  let infm = false;
  records(copied).forEach((l, i) => {
    if (i === 0 && l === "---") {
      buf = `${l}\n`;
      infm = true;
      return;
    }
    if (infm && l === "---") {
      infm = false;
      out.err(binaryText(`removed frontmatter:\n${buf}---\n`));
      return;
    }
    if (infm) {
      buf += `${l}\n`;
      return;
    }
    body += `${l}\n`;
  });
  if (infm) body += buf;
  return `${head}\n${body}`;
}

/** `km_secret_scan`'s patterns, in its order; `i` is case-insensitive. */
const SECRET_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["aws-access-key", /AKIA[0-9A-Z]{16}/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["github-token", /gh[pousr]_[A-Za-z0-9]{36,}/],
  ["github-token", /github_pat_[A-Za-z0-9_]{20,}/],
  ["slack-token", /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ["openai-anthropic-key", /sk-(ant-)?[A-Za-z0-9_-]{20,}/],
  ["jwt", /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./],
  ["assignment", /(api[_-]?key|secret|token|passw(or)?d)[A-Za-z0-9_]*["' ]*[:=][ "']*[^ "'<>$]{8,}/i],
];

/** `km_secret_scan | sort -t ' ' -k2,2n -u`: "line <n>: <kind>" per line that looks like it holds a secret, the first kind of each line. */
function secretScan(text: string): string[] {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const found = new Map<number, string>();
  for (const [kind, re] of SECRET_PATTERNS) {
    lines.forEach((l, i) => {
      if (!found.has(i + 1) && re.test(l)) found.set(i + 1, kind);
    });
  }
  return [...found.keys()].sort((a, b) => a - b).map((n) => `line ${n}: ${found.get(n) as string}`);
}

/** `km_copy_check <path> <secrets-reviewed>`: everything that can refuse a copy, before anything is written. */
async function copyCheck(ctx: JigCtx, src: string, reviewed: boolean, out: Output): Promise<void> {
  const problem = sourceProblem(src);
  if (problem !== "") throw die(`knowledge new: invalid --copy '${src}': ${problem}`);
  if (!isFile(paths.join(ctx.root, src)) || isLinkAt(ctx, src)) throw die(`knowledge new: --copy is not a regular file (symlinks are refused): ${src}`);
  const root = physicalRoot(ctx);
  if (root === undefined) throw die("knowledge new: cannot resolve the repository root");
  const dir = physicalDirOf(ctx, src);
  if (dir === undefined) throw die(`knowledge new: cannot resolve the directory of ${src}`);
  if (!`${dir}/`.startsWith(`${root}/`)) throw die(`knowledge new: --copy leaves the repository through a symlinked directory: ${src}`);
  const links = linkCountAt(ctx, src);
  if (links === undefined) throw die(`knowledge new: cannot tell whether ${src} is a hard link; copy refused`);
  if (links !== 1) throw die(`knowledge new: --copy is a hard link (${links} links); a hard link can be a file outside the repository: ${src}`);
  const listed = await git(ctx, ctx.root, ["ls-files", "--", `:(literal)${src}`]);
  if (listed.code === 0 && gitText(listed.stdout) !== "") throw die(`knowledge new: ${src} is tracked by git; link it in place with --source instead`);
  const hits = secretScan(readBinary(paths.join(ctx.root, src)) ?? "");
  if (hits.length > 0) {
    out.err(hits.map((h) => `  ${h}\n`).join(""));
    if (!reviewed) {
      throw die(`knowledge new: possible secrets in ${src} (above); look at those lines, remove real secrets from the file, then run again with --secrets-reviewed`);
    }
    out.err(`jig: warning: knowledge new: copying ${src} with the possible secrets above marked reviewed\n`);
  } else {
    out.err(`jig: warning: knowledge new: no obvious secrets in ${src}; the check finds obvious ones only, so read the file before it is committed\n`);
  }
}

/** `km_tracked_list` as a set; refuses as `knowledge new` does when git cannot say. */
async function tracked(ctx: JigCtx): Promise<Set<string>> {
  const r = await git(ctx, ctx.root, ["ls-files", "-z"]);
  if (r.code !== 0) throw die("knowledge new: could not list the files git tracks");
  return new Set(gitText(r.stdout).replaceAll("\0", "\n").split("\n").filter((f) => f !== ""));
}

/** `km_source_linked_by <path>`: the id of the document whose `source:` is `src`, or empty. */
function linkedBy(ctx: JigCtx, src: string): string {
  for (const d of allDocs(ctx)) {
    if (d.has && docSource(d) === src) return fmGet(d, "id");
  }
  return "";
}

/** `knowledge new <type> <slug> [options]`. */
export async function knowledgeNew(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  if (args.length < 2) throw die(KM_USAGE);
  const type = args[0] as string;
  const slug = args[1] as string;
  // `knowledge new adr --help` asks what the command takes; it files nothing named after the word.
  if (slug.startsWith("-")) throw die(`knowledge new: a name does not start with '-': ${slug}\n${KM_USAGE}`);
  let domains = "";
  let pathsIn = "";
  let proposed = false;
  let source = "";
  let hasSource = false;
  let copy = "";
  let hasCopy = false;
  let secretsReviewed = false;
  for (let i = 2; i < args.length; ) {
    const a = args[i] as string;
    const value = (flag: string): string => {
      if (args.length - i < 2) throw die(`knowledge new: ${flag} requires a value`);
      return args[i + 1] as string;
    };
    if (a === "--domains") {
      domains = value(a);
      i += 2;
    } else if (a === "--paths") {
      pathsIn = value(a);
      i += 2;
    } else if (a === "--source") {
      source = value(a);
      hasSource = true;
      i += 2;
    } else if (a === "--copy") {
      copy = value(a);
      hasCopy = true;
      i += 2;
    } else if (a === "--secrets-reviewed") {
      secretsReviewed = true;
      i += 1;
    } else if (a === "--proposed") {
      proposed = true;
      i += 1;
    } else {
      throw die(`knowledge new: unknown argument: ${a}`);
    }
  }

  if (hasSource && hasCopy) throw die("knowledge new: --source links a tracked file and --copy copies an untracked one; give one of them");
  if (secretsReviewed && !hasCopy) throw die("knowledge new: --secrets-reviewed goes with --copy");
  const linkable = type === "adr" || type === "convention" || type === "feature";
  if (hasCopy) {
    if (!linkable) throw die(`knowledge new: --copy makes adr, convention or feature documents, not: ${type}`);
    await copyCheck(ctx, copy, secretsReviewed, out);
    // What a skill writes is proposed until a human accepts it (ADR-0016).
    proposed = true;
  }
  let file: string;
  let id: string;
  let tpl: string;
  if (hasSource) {
    if (!linkable) throw die(`knowledge new: --source links adr, convention or feature documents, not: ${type}`);
    if (!proposed) throw die("knowledge new: --source requires --proposed; a human accepts every link with jig knowledge accept");
    const problem = sourceProblem(source);
    if (problem !== "") throw die(`knowledge new: invalid --source '${source}': ${problem}`);
    const list = await tracked(ctx);
    if (!list.has(source) || !isFile(paths.join(ctx.root, source)) || isLinkAt(ctx, source)) {
      throw die(`knowledge new: --source is not a regular file git tracks with this exact case (symlinks are refused): ${source}`);
    }
    const linked = linkedBy(ctx, source);
    if (linked !== "") throw die(`knowledge new: ${source} is already linked by ${linked}`);
    file = docFile("sources", slug);
    id = `${type}-${slug}`;
    tpl = template(ctx, "source");
  } else {
    if (type === "domain" || type === "glossary" || type === "rule") {
      // The slug is the domain: the pack's file name is fixed by its type.
      file = domainFile(type, slug);
      id = `${type}-${slug}`;
      if (domains === "") domains = slug;
    } else if (type === "adr") {
      // Named by the day it is written (adr-20260918-adr-names-are-dated).
      typeDir(type);
      const stamp = today(ctx.clock).replaceAll("-", "");
      file = docFile("adr", `${stamp}-${slug}`);
      id = `adr-${stamp}-${slug}`;
    } else {
      file = docFile(typeDir(type), slug);
      id = `${type}-${slug}`;
    }
    tpl = template(ctx, type);
  }

  if (existsAt(ctx, file)) throw die(`knowledge: document already exists: ${file}`);

  const writeFailed = `knowledge new: could not write ${file}`;
  const tplText = readBinary(tpl);
  if (tplText === undefined) throw die(writeFailed);
  let text: string;
  if (hasCopy) {
    const copied = readBinary(paths.join(ctx.root, copy));
    if (copied === undefined) throw die(writeFailed);
    text = copyBuild(tplText, copied, out);
  } else {
    text = tplText;
  }

  const step = (next: string | undefined, message: string): void => {
    if (next === undefined) throw die(message);
    text = next;
  };
  step(setBuildScalar(buildDoc(file, text), "id", id, out), `knowledge new: could not write id: ${id}`);
  if (hasSource) {
    step(setBuildScalar(buildDoc(file, text), "type", type, out), "knowledge new: could not write type");
    step(setBuildScalar(buildDoc(file, text), "source", source, out), "knowledge new: could not write source");
    text = linkBody(text, source);
  } else if (type === "adr") {
    step(setBuildScalar(buildDoc(file, text), "date", today(ctx.clock), out), "knowledge new: could not write date");
  }
  if (proposed) step(setBuildScalar(buildDoc(file, text), "status", "proposed", out), "knowledge new: could not write status");
  if (domains !== "") step(setBuildList(buildDoc(file, text), "domains", csvLines(domains), out), `knowledge new: invalid --domains value: ${domains}`);
  if (pathsIn !== "") step(setBuildList(buildDoc(file, text), "paths", csvLines(pathsIn), out), `knowledge new: invalid --paths value: ${pathsIn}`);

  const placed = placeNewDoc(ctx, file, text);
  if (placed === "unwritable") throw die(writeFailed);
  if (placed === "unmovable") throw die(`knowledge new: could not move the finished document into place: ${file}`);
  revisionBump(ctx.root, ctx.clock);
  pageDirty();

  if (hasCopy) {
    out.out(`copied ${copy} -> ${file} (proposed)\n`);
    if ((ctx.env.JIG_QUIET ?? "") === "") {
      out.err(`jig: the original ${copy} stays where it is; another tool may still load it, and jig never deletes it\n`);
    }
    return 0;
  }
  out.out(`${file}\n`);
  return 0;
}
