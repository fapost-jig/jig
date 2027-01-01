// `jig knowledge check`: the validation of every document under `.ai/knowledge` (km_check and the km_check_* of
// scripts/lib/knowledge.sh). It prints one line per failure or warning and a count; it fails when there is a failure.

import type { JigCtx, Output } from "../context.ts";
import { cfg } from "../storage/config.ts";
import { isFileAt, isDirPath, existsPath, GLOBAL_DOCS, documentFrontmatter, prepareDocuments, textFaults } from "../storage/knowledge.ts";
import { isSymlink } from "../storage/files.ts";
import { paths } from "../os/paths.ts";
import { die } from "../errors.ts";
import { sortBytes } from "../storage/bytes.ts";
import { knowledgeFiles } from "../storage/knowledge.ts";
import { loadDoc, fmGet, fmList, listText, nonEmpty, docSource, repoFiles, trackedFiles } from "./doc.ts";
import type { Doc } from "./doc.ts";
import { exemplarProblem, faultText, list } from "./docs.ts";
import { printable } from "../text.ts";
import { globRegExp, statusResolvable } from "./match.ts";

const AI_DIR = ".ai";
const GLOBALS = new Set(GLOBAL_DOCS.map((g) => `${AI_DIR}/knowledge/${g}`));

/** `jig_valid_stage`. */
function validStage(s: string): boolean {
  return ["analyze", "discover", "specify", "alternatives", "design", "plan", "implement", "review", "architecture-review", "verify", "consolidate"].includes(s);
}

/** `jig_resolving_stage`: a stage some skill resolves its context at. */
function resolvingStage(s: string): boolean {
  return ["discover", "analyze", "implement", "review", "architecture-review", "verify", "consolidate"].includes(s);
}

/** `cfg_bool`'s words for yes. */
function isTrue(v: string): boolean {
  return v === "true" || v === "yes" || v === "1" || v === "on";
}

const lower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** `dirname`: what is left of a path without its last component. */
export function dirnameOf(p: string): string {
  const t = p.replace(/\/+$/, "");
  if (t === "") return p.startsWith("/") ? "/" : ".";
  const i = t.lastIndexOf("/");
  if (i < 0) return ".";
  const d = t.slice(0, i).replace(/\/+$/, "");
  return d === "" ? "/" : d;
}

/** `basename`. */
function basenameOf(p: string): string {
  const t = p.replace(/\/+$/, "");
  if (t === "") return p.startsWith("/") ? "/" : "";
  return t.slice(t.lastIndexOf("/") + 1);
}

/** `cd <dir> && pwd`'s path without the process: the lexical form of an absolute path, `.` and `..` resolved. */
export function canonical(dir: string): string {
  // A Windows path keeps its drive (`C:/…`): `/C:/…` names no file there.
  const drive = /^[A-Za-z]:\//.exec(dir)?.[0].slice(0, 2);
  const out: string[] = [];
  for (const part of (drive === undefined ? dir : dir.slice(2)).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `${drive ?? ""}/${out.join("/")}`;
}

/** `km_source_link_target`: the link from `.ai/knowledge/sources/` to a path of the repository. */
export function sourceLinkTarget(src: string): string {
  return `${"../".repeat(`${AI_DIR}/knowledge/sources`.split("/").length)}${src}`;
}

/** `km_source_problem`: why a `source:` path cannot be linked; empty when it can. */
export function sourceProblem(src: string): string {
  if (src === "") return "empty path";
  if (src.startsWith("/")) return "must be repository-relative";
  if (/[\n\t#"\\()[\]]/.test(src)) return "may not contain '#', '\"', a backslash, brackets, parentheses, a tab or a newline";
  const slashed = `/${src}/`;
  if (slashed.includes("/../") || slashed.includes("/./") || slashed.includes("//")) return "must be a plain file path without dot segments";
  if (src === AI_DIR || src.startsWith(`${AI_DIR}/`)) return `may not point inside ${AI_DIR}/`;
  if (`/${lower(src)}/`.includes("/.git/")) return "may not point inside .git/";
  const base = src.slice(src.lastIndexOf("/") + 1);
  if (lower(base) === "claude.local.md") return "CLAUDE.local.md is never linked";
  return "";
}

/** `IFS=$'\t' read -r a b c d`: tabs are blanks to `read`, so a run of them is one separator and the last name takes the rest. */
export function readTabs(line: string, n: number): string[] {
  const fields: string[] = [];
  let rest = line.replace(/^\t+/, "");
  while (fields.length < n - 1 && rest !== "") {
    const i = rest.indexOf("\t");
    if (i < 0) {
      fields.push(rest);
      rest = "";
      break;
    }
    fields.push(rest.slice(0, i));
    rest = rest.slice(i).replace(/^\t+/, "");
  }
  if (fields.length < n) fields.push(rest.replace(/\t+$/, ""));
  while (fields.length < n) fields.push("");
  return fields;
}

interface MetaRow {
  readonly id: string;
  readonly rel: string;
  readonly status: string;
  readonly reqs: string;
}

class Report {
  failures = 0;
  warnings = 0;
  readonly lines: string[] = [];
  readonly quiet: boolean;
  constructor(quiet: boolean) {
    this.quiet = quiet;
  }
  fail(rel: string, msg: string): void {
    this.failures++;
    this.lines.push(`FAIL ${rel}: ${msg}`);
  }
  warn(rel: string, msg: string): void {
    this.warnings++;
    if (!this.quiet) this.lines.push(`WARN ${rel}: ${msg}`);
  }
}

interface State {
  readonly ctx: JigCtx;
  readonly report: Report;
  readonly requireFm: boolean;
  readonly ids: Set<string>;
  readonly idsAll: Set<string>;
  readonly adrNums: Set<string>;
  readonly tracked: Set<string>;
  readonly repo: readonly string[];
  /** `KM_SOURCES_FILE`: `<source>\t<id>` rows. */
  readonly sources: string[];
}

function globMatchesRepo(st: State, glob: string): boolean {
  const re = globRegExp(glob);
  return st.repo.some((f) => re.test(f));
}

/** `km_check_scalar_yaml`: a scalar jig's reader accepts and a YAML parser reads as a nested mapping; the lines of the file it named. */
function checkScalarYaml(st: State, d: Doc): Set<number> {
  const named = new Set<number>();
  d.block.split("\n").forEach((line, i) => {
    if (line === "" || line.startsWith(" ") || line.startsWith("#")) return;
    if (!line.includes(": ")) return;
    const key = line.slice(0, line.indexOf(":"));
    if (/[^a-z_]/.test(key)) return;
    const value = line.slice(line.indexOf(": ") + 2);
    if (value.startsWith("[")) return;
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return;
    if (value.includes(": ") || value.endsWith(":")) {
      st.report.fail(d.rel, `unquoted '${key}' reads as a nested mapping in YAML; quote it`);
      named.add(i + 2); // the block starts on line 2 of the file
    }
  });
  return named;
}

/**
 * Frontmatter must parse as real YAML (domains/knowledge/RULES.md): every fault YAML finds is a failure. The lines
 * `checkScalarYaml` has just named are read as if they were mended: YAML loses its way after one and would hide the faults below
 * it. Jig reads such a document all the same (adr-20261126).
 */
function checkYaml(st: State, d: Doc, named: ReadonlySet<number>): void {
  const mended = d.text.split("\n").map((l, i) => (named.has(i + 1) ? `${l.slice(0, l.indexOf(":"))}: mended` : l));
  const { refused, unquoted } = textFaults(mended.join("\n"));
  for (const f of refused) {
    st.report.fail(d.rel, `invalid frontmatter, ${faultText(f)}; a field may be missing or wrong: fix it, or quote the value if it is plain text`);
  }
  for (const f of unquoted) st.report.fail(d.rel, `invalid frontmatter, ${faultText(f)}; quote the value`);
}

/** `km_check_links`: the relative links of the body that lead nowhere. `skip` is one target not to follow. */
function checkLinks(st: State, d: Doc, skip: string): void {
  const raw = d.text.split("\n");
  let start = 1;
  if (raw[0] === "---") {
    start = 1;
    for (let i = 1; i < raw.length; i++) {
      if (raw[i] === "---") {
        start = i + 2;
        break;
      }
    }
  }
  const docDir = `${st.ctx.root.replace(/\/$/, "")}/${dirnameOf(d.rel)}`;
  for (const line of raw.slice(start - 1)) {
    for (const m of line.matchAll(/\]\([^)]+\)/g)) {
      let target = m[0].slice(2, -1);
      if (target === "" || target === skip) continue;
      if (/^(https?:\/\/|mailto:|#|\/)/.test(target)) continue;
      const hash = target.indexOf("#");
      if (hash >= 0) target = target.slice(0, hash);
      if (target === "") continue;
      const dir = canonical(dirnameOf(`${docDir}/${target}`));
      const base = basenameOf(target);
      if (!isDirPath(dir) || !existsPath(`${dir}/${base}`)) st.report.fail(d.rel, `broken link: ${target}`);
    }
  }
}

/** `km_check_source`: a stub's link to an existing document (ADR-0036). */
function checkSource(st: State, rel: string, type: string, status: string, src: string, id: string): void {
  if (type !== "adr" && type !== "convention" && type !== "feature") {
    st.report.fail(rel, `source: links adr, convention or feature documents, not: ${type === "" ? "none" : type}`);
  }
  const problem = sourceProblem(src);
  if (problem !== "") {
    st.report.fail(rel, `invalid source '${src}': ${problem}`);
  } else if (status !== "proposed" && !statusResolvable(status)) {
    // A stub that hands nobody its source is checked for the shape of the path only.
  } else if (!(st.tracked.has(src) && isFileAt(st.ctx, src) && !isSymlink(paths.join(st.ctx.root, src)))) {
    st.report.fail(rel, `source is missing, a symlink, or not tracked by git with this exact case: ${src}`);
  }
  let seen = "";
  for (const row of st.sources) {
    const f = row.split("\t");
    if (f[0] === src) {
      seen = f[1] ?? "";
      break;
    }
  }
  if (seen !== "") st.report.fail(rel, `source already linked by ${seen}: ${src}`);
  else st.sources.push(`${src}\t${id === "" ? rel : id}`);
}

/**
 * Why the `exemplars:` of a document cannot be relied on as a list; empty when they can. `jig context` reads them with the
 * YAML library and the knowledge commands line by line, so a list the two read differently is no list: a scalar, items
 * not indented by two spaces, a comment between them. Await `prepareDocuments` first.
 */
export function exemplarsListProblem(ctx: Pick<JigCtx, "root">, d: Doc): string {
  const unreadable = "exemplars: expected a list of paths, each on its own line as '  - <path>' under 'exemplars:' (or 'exemplars: []'), with no comment, blank line or single quotes among them";
  const data = documentFrontmatter(ctx, d.rel)?.data ?? {};
  const line = d.block.split("\n").find((l) => l.startsWith("exemplars:"));
  // `exemplars :` and a quoted key are the field to YAML and nothing to the line reader, which would add a second one.
  if (line === undefined) return "exemplars" in data ? unreadable : "";
  const read = nonEmpty(fmList(d, "exemplars"));
  const yaml = list(data, "exemplars");
  const empty = /^\[\s*\]\s*(#.*)?$/.test(line.slice("exemplars:".length).trim());
  return (read.length === 0 && !empty) || read.join("\n") !== yaml.join("\n") ? unreadable : "";
}

/** Whether `path` is a file of the repository with exactly this case (`repo`, from `repoFiles`), there now and no symlink. */
export function exemplarThere(ctx: Pick<JigCtx, "root">, repo: readonly string[], path: string): boolean {
  return repo.includes(path) && isFileAt(ctx, path) && !isSymlink(paths.join(ctx.root, path));
}

/** Whether a document of this status is asked that its exemplars exist: a retired one must not keep code from going. */
export function exemplarsMustExist(status: string): boolean {
  return status === "proposed" || statusResolvable(status);
}

/** `exemplars:` of a document: each a plain path, and a file that is there unless the document is retired. */
function checkExemplars(st: State, d: Doc, status: string, id: string): void {
  const unreadable = exemplarsListProblem(st.ctx, d);
  if (unreadable !== "") return st.report.fail(d.rel, unreadable);
  for (const path of nonEmpty(fmList(d, "exemplars"))) {
    const shown = printable(path);
    const word = /[^A-Za-z0-9._/@-]/.test(shown) ? `'${shown.replaceAll("'", "'\\''")}'` : shown;
    const mend = id === "" ? "" : `; if it is gone: jig knowledge exemplars remove ${id} ${word}, and add its new path if it moved`;
    const problem = exemplarProblem(path);
    if (problem !== "") st.report.fail(d.rel, `invalid exemplar '${shown}': ${problem}${mend}`);
    else if (exemplarsMustExist(status) && !exemplarThere(st.ctx, st.repo, path)) {
      st.report.fail(d.rel, `exemplar is not a file of the repository with this exact case: ${shown}${mend}`);
    }
  }
}

function checkAdrName(st: State, d: Doc, source: string): void {
  const rel = d.rel;
  const base = paths.basename(d.rel);
  if (/^[0-9]{8}-.*\.md$/s.test(base)) {
    const stamp = base.slice(0, 8);
    const slug = base.replace(/^[0-9]{8}-/, "").replace(/\.md$/, "");
    const dayOk = /^[0-9]{4}(0[1-9]|1[0-2])(0[1-9]|[12][0-9]|3[01])$/.test(stamp);
    if (!dayOk) {
      st.report.fail(rel, `ADR file name starts with an invalid date: ${stamp}`);
    } else {
      if (slug === "" || /[^a-z0-9-]/.test(slug)) st.report.fail(rel, "ADR file name must match YYYYMMDD-<slug>.md (or a legacy NNNN-<slug>.md)");
      const date = fmGet(d, "date");
      if (source === "" && stamp !== date.replaceAll("-", "")) st.report.fail(rel, `ADR file date ${stamp} does not match date: ${date === "" ? "none" : date}`);
    }
  } else if (/^[0-9]{4}-.*\.md$/s.test(base)) {
    const num = base.slice(0, 4);
    const slug = base.replace(/^[0-9]{4}-/, "").replace(/\.md$/, "");
    if (slug === "" || /[^a-z0-9-]/.test(slug)) {
      st.report.fail(rel, "ADR file name must match YYYYMMDD-<slug>.md (or a legacy NNNN-<slug>.md)");
    } else if (st.adrNums.has(num)) {
      st.report.fail(rel, `duplicate ADR number: ${num}`);
    } else {
      st.adrNums.add(num);
    }
  } else {
    st.report.fail(rel, "ADR file name must match YYYYMMDD-<slug>.md (or a legacy NNNN-<slug>.md)");
  }
}

/** `km_check_doc_frontmatter`. */
function checkDocFrontmatter(st: State, d: Doc): void {
  const rel = d.rel;
  const r = st.report;
  const id = fmGet(d, "id");
  const type = fmGet(d, "type");
  const status = fmGet(d, "status");
  const source = docSource(d);

  if (id === "" || /[^a-z0-9-]/.test(id)) {
    r.fail(rel, "missing or invalid id");
  } else if (st.ids.has(id)) {
    r.fail(rel, `duplicate id: ${id}`);
  } else {
    st.ids.add(id);
  }

  if (!["feature", "adr", "convention", "domain", "glossary", "rule"].includes(type)) r.fail(rel, "missing or invalid type");

  const allowed =
    type === "adr"
      ? ["proposed", "accepted", "superseded", "deprecated", "rejected"]
      : ["feature", "convention", "domain", "glossary", "rule"].includes(type)
        ? ["proposed", "active", "deprecated", "superseded", "rejected"]
        : ["proposed", "active", "deprecated", "superseded", "accepted", "rejected"];
  if (!allowed.includes(status)) r.fail(rel, "missing or invalid status");

  const underAdr = rel.slice(`${AI_DIR}/knowledge/`.length).startsWith("adr/");
  if (underAdr) {
    checkAdrName(st, d, source);
    if (type === "feature" || type === "convention") r.fail(rel, "document under adr/ must have type: adr");
  }

  if (type === "adr" && source === "") {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(fmGet(d, "date"))) r.fail(rel, "missing or invalid date");
  }

  const reviewed = fmGet(d, "reviewed_at");
  if (reviewed !== "" && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(reviewed)) r.fail(rel, `invalid reviewed_at: ${reviewed} (expected YYYY-MM-DD)`);

  const supersedes = fmGet(d, "supersedes");
  if (supersedes !== "" && !st.idsAll.has(supersedes)) r.fail(rel, `supersedes unknown id: ${supersedes}`);

  const domains = fmList(d, "domains");
  const pathsList = fmList(d, "paths");
  if (listText(domains) === "" && listText(pathsList) === "" && fmGet(d, "load") !== "stage") {
    r.warn(rel, "document has neither domains nor paths: listed in every catalog, never required");
  }
  for (const glob of nonEmpty(pathsList)) {
    if (!globMatchesRepo(st, glob)) r.warn(rel, `paths glob matches no file: ${glob}`);
  }

  if (statusResolvable(status) && fmGet(d, "summary") === "") r.warn(rel, "no summary; it reads as (no summary) in the context catalog");

  checkLoad(st, d);
  checkTopics(st, d);
  checkStages(st, d);
  checkExemplars(st, d, status, id);
  checkDomainPlacement(st, d, nonEmpty(domains));
  if (source !== "") checkSource(st, rel, type, status, source, id);
}

/** `km_check_load`: `load` defaults to `matched`; an unknown value is a failure, not a fallback. */
function checkLoad(st: State, d: Doc): void {
  const load = fmGet(d, "load");
  if (load === "") return;
  if (load === "always" || load === "domain" || load === "matched") return;
  if (load === "stage") {
    if (listText(fmList(d, "stages")) === "") st.report.fail(d.rel, "load: stage without stages: the document is required at no stage");
    return;
  }
  st.report.fail(d.rel, `invalid load: ${load} (expected always, domain, matched or stage)`);
}

/** `km_check_topics`: tags, the same shape as domains. */
function checkTopics(st: State, d: Doc): void {
  for (const topic of nonEmpty(fmList(d, "topics"))) {
    if (topic.startsWith("-") || topic.endsWith("-") || /[^a-z0-9-]/.test(topic)) {
      st.report.fail(d.rel, `invalid topic: ${topic} (expected [a-z0-9-], no leading or trailing '-')`);
    }
  }
}

function checkStages(st: State, d: Doc): void {
  for (const stage of nonEmpty(fmList(d, "stages"))) {
    if (!validStage(stage)) {
      st.report.fail(d.rel, `invalid stage: ${stage}`);
      continue;
    }
    if (!resolvingStage(stage)) st.report.warn(d.rel, `stage ${stage} is resolved by no skill: the document is never read at it`);
  }
}

/** `km_check_domain_placement`: a document filed under `domains/<d>/` must claim `<d>`. */
function checkDomainPlacement(st: State, d: Doc, domains: readonly string[]): void {
  const prefix = `${AI_DIR}/knowledge/domains/`;
  if (!d.rel.startsWith(prefix)) return;
  const rest = d.rel.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash < 0) return;
  const dir = rest.slice(0, slash);
  if (!domains.includes(dir)) st.report.fail(d.rel, `filed under domains/${dir}/ but does not declare domain: ${dir}`);
}

/** `km_check_doc`. */
function checkDoc(st: State, d: Doc): void {
  const isGlobal = GLOBALS.has(d.rel);
  let skip = "";
  if (d.has) {
    const src = docSource(d);
    const status = fmGet(d, "status");
    if (src !== "" && status !== "proposed" && !statusResolvable(status)) skip = sourceLinkTarget(src);
  }
  if (!isGlobal) {
    if (!d.has) {
      if (st.requireFm) st.report.fail(d.rel, "missing frontmatter");
      else st.report.warn(d.rel, "missing frontmatter");
    } else {
      checkYaml(st, d, checkScalarYaml(st, d));
      checkDocFrontmatter(st, d);
    }
  }
  checkLinks(st, d, skip);
}

/** `km_meta_field <meta> <want> 3`: the third column of the first row whose first column is `want`. */
function metaStatus(rows: readonly MetaRow[], want: string): string {
  for (const r of rows) if (r.id === want) return r.status;
  return "";
}

/**
 * `km_check_requires`: the `requires` graph as a whole. Rows are written with tabs and read back with `read`, as bash
 * does, so a document with no status has its requirements read as the status.
 */
function checkRequires(st: State, meta: readonly MetaRow[]): void {
  if (meta.length === 0) return;
  const settled = new Set<string>();
  let unsettled: { id: string; rel: string; reqs: string }[] = [];
  const split = (reqs: string): string[] => reqs.split(",").filter((r) => r !== "");
  const rows = meta.map((m) => `${m.id}\t${m.rel}\t${m.status}\t${m.reqs}`);
  const awkRows = meta;
  for (const row of rows) {
    const [id, rel, status, reqs] = readTabs(row, 4) as [string, string, string, string];
    void status;
    if (id === "") continue;
    if (reqs === "") {
      settled.add(id);
      continue;
    }
    unsettled.push({ id, rel, reqs });
    for (const req of split(reqs)) {
      const targetStatus = metaStatus(awkRows, req);
      if (targetStatus === "") {
        st.report.fail(rel, `requires unknown id: ${req}`);
        settled.add(req);
      } else if (!statusResolvable(targetStatus)) {
        st.report.fail(rel, `requires inactive document: ${req} (status: ${targetStatus})`);
      }
    }
  }
  let progress = true;
  while (progress) {
    progress = false;
    const next: { id: string; rel: string; reqs: string }[] = [];
    for (const u of unsettled) {
      const [id, rel, reqs] = readTabs(`${u.id}\t${u.rel}\t${u.reqs}`, 3) as [string, string, string];
      if (id === "") continue;
      let all = true;
      for (const req of split(reqs)) if (!settled.has(req)) all = false;
      if (all) {
        settled.add(id);
        progress = true;
      } else {
        next.push({ id, rel, reqs });
      }
    }
    unsettled = next;
  }
  for (const u of unsettled) {
    const [id, rel] = readTabs(`${u.id}\t${u.rel}\t${u.reqs}`, 3) as [string, string, string];
    if (id === "") continue;
    st.report.fail(rel, `requires cycle through: ${id}`);
  }
}

/** `knowledge check [--quiet]`: returns the exit status (1 when something failed). */
export async function knowledgeCheck(ctx: JigCtx, args: readonly string[], out: Output): Promise<number> {
  let quiet = false;
  for (const a of args) {
    if (a === "--quiet") quiet = true;
    else throw die("usage: jig knowledge check [--quiet]");
  }
  const report = new Report(quiet);
  const requireFm = isTrue(cfg(ctx, ctx.keys, "knowledge.require_frontmatter", "true"));
  const tracked = await trackedFiles(ctx);
  const files = sortBytes(knowledgeFiles(ctx));
  await prepareDocuments(ctx);
  const repo = await repoFiles(ctx);
  const st: State = {
    ctx,
    report,
    requireFm,
    ids: new Set(),
    idsAll: new Set(),
    adrNums: new Set(),
    tracked,
    repo,
    sources: [],
  };

  // Pass 1: every declared id, so `supersedes` may name a document that sorts after it and `requires` runs both ways.
  const meta: MetaRow[] = [];
  const supersedesAll: string[] = [];
  const superseded: { id: string; rel: string }[] = [];
  const docs = new Map<string, Doc>();
  for (const rel of files) {
    const d = loadDoc(ctx, rel);
    docs.set(rel, d);
    if (GLOBALS.has(rel)) continue;
    if (!d.has) continue;
    const id = fmGet(d, "id");
    if (id === "") continue;
    st.idsAll.add(id);
    const status = fmGet(d, "status");
    const sup = fmGet(d, "supersedes");
    if (sup !== "") supersedesAll.push(sup);
    if (status === "superseded") superseded.push({ id, rel });
    const reqs = nonEmpty(fmList(d, "requires")).join(",");
    meta.push({ id, rel, status, reqs });
  }

  // Pass 2: the full validation.
  for (const rel of files) checkDoc(st, docs.get(rel) as Doc);

  // Pass 3: the graph.
  checkRequires(st, meta);

  // Pass 4: every superseded document is named by some other document's `supersedes`.
  for (const s of superseded) {
    if (s.id !== "" && !supersedesAll.includes(s.id)) {
      report.warn(s.rel, `status superseded but no document names it in supersedes (jig knowledge supersede ${s.id} --by <new-id>)`);
    }
  }

  if (!quiet) report.lines.push(`knowledge check: ${files.length} documents, ${report.failures} failures, ${report.warnings} warnings`);
  if (report.lines.length > 0) out.out(`${report.lines.join("\n")}\n`);
  return report.failures === 0 ? 0 : 1;
}
