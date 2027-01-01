// `jig init` (cmd_init in scripts/lib/init.sh): the idempotent bootstrap of a project (domains/install, ADR-0003). It
// places the project-owned files only when they are absent, the framework-owned ones as copies (or, with --link, as
// relative links into the source), never overwrites a file somebody changed, and writes the manifest of what it placed.

import type { JigCtx, Output } from "../context.ts";
import { die, JigError } from "../errors.ts";
import { git, text } from "../exec.ts";
import { hashList } from "../git/hash.ts";
import { bashTempDir, paths } from "../os/paths.ts";
import { cfg } from "../storage/config.ts";
import { firstDeclaredVersion, isSourceRoot } from "../storage/framework.ts";
import * as fsi from "../storage/install.ts";
import { requireReleasedSource, sourceTakenVersion, versionCore, versionNewer } from "../version.ts";
import { Profiles, validName } from "../verify/profiles.ts";
import { requireBundledSource } from "./bundled-source.ts";
import { adapterNamed } from "./adapters.ts";
import type { Adapter } from "./adapters.ts";
import { CODEX_APPROVAL_NOTE, applyHooks, hookLine, hookNote, hiddenHooks, hookRecords, mergeRecords, hooksStepAt, planHooks } from "./hooks.ts";
import { initHooks } from "./init-hooks.ts";
import { manifestEntries, manifestHeader, manifestPaths, writeManifest } from "./manifest.ts";
import { linesToAppend } from "./project-lines.ts";
import { sectionHash, sectionState } from "./section.ts";
import { recordedOrGlobalSource, strictDeclared } from "./source.ts";
import { globalSource } from "../storage/adapters.ts";
import { ownPid } from "../exec.ts";

interface Flags {
  from: string | undefined;
  link: boolean;
  linkGiven: boolean;
  adapters: string | undefined;
  profiles: string | undefined;
  quiet: boolean;
  sessionHook: boolean;
  unreleased: boolean;
  /** Only connect the hooks of the settings files git hides (init-hooks.ts). */
  hooks: boolean;
}

export function parseFlags(args: readonly string[]): Flags {
  const f: Flags = { from: undefined, link: false, linkGiven: false, adapters: undefined, profiles: undefined, quiet: false, sessionHook: false, unreleased: false, hooks: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const value = (): string => {
      if (i + 1 >= args.length) throw die(`init: ${a} requires a value`);
      i++;
      return args[i] as string;
    };
    switch (a) {
      case "--from":
        f.from = value();
        break;
      case "--link":
        f.link = true;
        f.linkGiven = true;
        break;
      case "--adapters":
        f.adapters = value();
        break;
      case "--profiles":
        f.profiles = value();
        break;
      case "--quiet":
        f.quiet = true;
        break;
      case "--session-hook":
        f.sessionHook = true;
        break;
      case "--hooks":
        f.hooks = true;
        break;
      case "--unreleased":
        f.unreleased = true;
        break;
      default:
        throw die(`init: unknown argument: ${a}`);
    }
  }
  if (f.hooks && (f.from !== undefined || f.linkGiven || f.adapters !== undefined || f.profiles !== undefined || f.unreleased)) {
    throw die("init: --hooks takes only --session-hook and --quiet");
  }
  return f;
}

/** Words as the shell splits an unquoted expansion: on blanks, tabs and newlines. */
export function words(s: string): string[] {
  return s.split(/[ \t\n]+/).filter((w) => w !== "");
}

/** `_init_dedup_words`: first occurrences, in order. */
function dedup(ws: readonly string[]): string[] {
  return [...new Set(ws)];
}

/** `_init_csv_words`: commas read as blanks. */
function csvWords(s: string): string[] {
  return words(s.replaceAll(",", " "));
}

/** `_init_words_to_csv`. */
function toCsv(ws: readonly string[]): string {
  return ws.join(", ");
}

/** `cfg_list <key> <default>` as words: the layered value, brackets dropped, commas read as blanks. */
function cfgListWords(ctx: JigCtx, key: string, fallback: string): string[] {
  return words(cfg(ctx, ctx.keys, key, fallback).replaceAll("[", "").replaceAll("]", "").replaceAll(",", " "));
}

/** `jig_relpath_v <file> <base>`: `file` without the leading `<base>/`, or as it is. */
export function relpath(file: string, base: string): string {
  const b = `${base.replace(/\/$/, "")}/`;
  return file.startsWith(b) ? file.slice(b.length) : file;
}

/** `jig_relpath_from_v <from> <to>`: the relative path from directory `from` to `to`, component by component, by text. */
export function relpathFrom(from: string, to: string): string {
  let a = from;
  let b = to;
  let am = a !== "";
  let bm = b !== "";
  const head = (s: string): string => (s.includes("/") ? s.slice(0, s.indexOf("/")) : s);
  const tail = (s: string): string => s.slice(s.indexOf("/") + 1);
  while (am && bm && head(a) === head(b)) {
    if (a.includes("/")) a = tail(a);
    else am = false;
    if (b.includes("/")) b = tail(b);
    else bm = false;
  }
  let up = "";
  let down = "";
  while (am) {
    if (head(a) !== "") up += "../";
    if (a.includes("/")) a = tail(a);
    else am = false;
  }
  while (bm) {
    const x = head(b);
    if (x !== "") down += `${x}/`;
    if (b.includes("/")) b = tail(b);
    else bm = false;
  }
  let r = `${up}${down}`.replace(/\/$/, "");
  if (r === "") r = ".";
  return r;
}

/** sed replacing every line that starts with `<key>:` by `<key>: <value>`. */
function setKeyLine(t: string, key: string, value: string): string {
  return t
    .split("\n")
    .map((l) => (l.startsWith(`${key}:`) ? `${key}: ${value}` : l))
    .join("\n");
}

export interface Tally {
  created: number;
  kept: number;
  conflict: number;
  conflicts: string[];
  /** Every path this run created or found byte-identical to the source, relative to the project. */
  framework: string[];
}

export class Installer {
  readonly ctx: JigCtx;
  readonly t: Tally = { created: 0, kept: 0, conflict: 0, conflicts: [], framework: [] };

  constructor(ctx: JigCtx) {
    this.ctx = ctx;
  }

  private mkdirFor(file: string): void {
    if (file.includes("/")) fsi.makeDirs(file.slice(0, file.lastIndexOf("/")));
  }

  /** `_init_place_if_absent`: a project-owned file, placed only when nothing is there. */
  placeIfAbsent(src: string, dest: string): void {
    if (fsi.isFile(dest)) {
      this.t.kept++;
      return;
    }
    this.mkdirFor(dest);
    fsi.copyFile(src, dest, false);
    this.t.created++;
  }

  /** `_init_copy_framework_file`, for a file staged as `copyOf` or `bytes`: create, keep when identical, else a conflict. */
  placeFramework(dest: string, from: { copyOf?: string | undefined; bytes?: Buffer | undefined }): void {
    const rel = relpath(dest, this.ctx.root);
    if (fsi.isFile(dest)) {
      const have = fsi.readBytes(dest);
      const want = from.bytes ?? (from.copyOf === undefined ? undefined : fsi.readBytes(from.copyOf));
      if (have !== undefined && want !== undefined && have.equals(want)) {
        this.t.kept++;
        this.t.framework.push(rel);
      } else {
        this.t.conflict++;
        this.t.conflicts.push(rel);
      }
      return;
    }
    this.mkdirFor(dest);
    if (from.bytes !== undefined) fsi.writeFile(dest, from.bytes);
    else fsi.copyFile(from.copyOf as string, dest, true);
    this.t.created++;
    this.t.framework.push(rel);
  }

  /** `_init_copy_tree`: every file under `src`, in `find` order, placed as a framework file under `dest`. */
  copyTree(src: string, dest: string): void {
    for (const f of fsi.filesInFindOrder(src)) this.placeFramework(`${dest}/${f}`, { copyOf: `${src}/${f}` });
  }

  /**
   * `_init_place_symlink`: a relative link, kept when it already leads to the target, a conflict when anything else is
   * there. A dry run (`jig upgrade --dry-run`) counts the link it would make and makes none.
   */
  placeSymlink(targetAbs: string, linkAbs: string, dryRun = false): void {
    const rel = relpath(linkAbs, this.ctx.root);
    const linkDir = linkAbs.slice(0, linkAbs.lastIndexOf("/"));
    const targetRel = relpathFrom(linkDir, targetAbs);
    const conflict = (): void => {
      this.t.conflict++;
      this.t.conflicts.push(rel);
    };
    if (fsi.isSymlink(linkAbs)) {
      if (fsi.isDir(linkAbs) && fsi.sameFile(linkAbs, targetAbs)) {
        this.t.kept++;
        return;
      }
      const current = fsi.readLink(linkAbs);
      const samePhysical = fsi.isDir(linkAbs) && (fsi.physicalDir(linkAbs) ?? "") === (fsi.physicalDir(targetAbs) ?? "");
      if (current === targetRel || samePhysical) this.t.kept++;
      else conflict();
      return;
    }
    if (fsi.exists(linkAbs)) {
      conflict();
      return;
    }
    if (!dryRun) {
      this.mkdirFor(linkAbs);
      fsi.makeSymlink(targetRel, linkAbs, fsi.isDir(targetAbs) ? "dir" : "file");
    }
    this.t.created++;
  }
}

/** `_init_default_branch`: origin/HEAD, else the one of main and master that exists, else HEAD's branch; `main` otherwise. */
async function defaultBranch(ctx: JigCtx): Promise<string> {
  const root = ctx.root;
  let b = "";
  const oh = await git(ctx, root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (oh.code === 0) b = text(oh.stdout).replace(/\n$/, "").replace(/^origin\//, "");
  if (b === "") {
    const have = await refsThere(ctx, ["refs/heads/main", "refs/heads/master"]);
    if (have.has("refs/heads/main")) {
      if (!have.has("refs/heads/master")) b = "main";
    } else if (have.has("refs/heads/master")) b = "master";
  }
  if (b === "") {
    const h = await git(ctx, root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    b = h.code === 0 ? text(h.stdout).replace(/\n$/, "") : "";
  }
  if (b === "" || (await git(ctx, root, ["check-ref-format", "--branch", b])).code !== 0) b = "main";
  if (/[^A-Za-z0-9._/-]/.test(b)) b = "main";
  return b;
}

/** `_init_source_version`: the version the source declares (scripts/VERSION, else the first line of a 0.51.2 source's version.sh), "" when none. */
export function sourceDeclared(source: string): string {
  return firstDeclaredVersion(source);
}

/** `jig_staging_offer`: the branches named stage or staging origin has, unless the project has named a flow. */
async function stagingOffer(ctx: JigCtx): Promise<string[]> {
  const t = fsi.readText(`${ctx.root}/.ai/config.yaml`);
  if (t !== undefined && t.split("\n").some((l) => l.startsWith("git.flow:"))) return [];
  const have = await refsThere(ctx, ["refs/remotes/origin/stage", "refs/remotes/origin/staging"]);
  return ["stage", "staging"].filter((b) => have.has(`refs/remotes/origin/${b}`));
}

/**
 * Which of `refs` exist, from one git (`show-ref --verify` asked each in a process of its own): `for-each-ref` also lists
 * the refs below a name, so only an exact name counts. None when git cannot answer.
 */
async function refsThere(ctx: JigCtx, refs: readonly string[]): Promise<Set<string>> {
  const r = await git(ctx, ctx.root, ["for-each-ref", "--format=%(refname)", ...refs]);
  if (r.code !== 0) return new Set();
  return new Set(text(r.stdout).split("\n").filter((l) => refs.includes(l)));
}

export interface InitOpts {
  readonly ctx: JigCtx;
  readonly args: readonly string[];
  /** The directory the command was run in, as the shell names it (logical), for a relative `--from`. */
  readonly cwd: string;
  readonly out: Output;
  /** A seam for tests: whether symbolic links can be made here; the file system is asked when absent. */
  readonly symlinksWork?: (() => boolean) | undefined;
}

/** The directory the shell would name as `$PWD`: the environment's PWD when it is the same directory as `cwd`, else `cwd`. */
export function logicalCwd(env: JigCtx["env"], cwd: string): string {
  const pwd = env["PWD"];
  if (pwd === undefined || pwd === "" || !paths.isAbsolute(pwd)) return cwd;
  const a = fsi.physicalDir(paths.fromOs(pwd));
  const b = fsi.physicalDir(cwd);
  return a !== undefined && a === b ? paths.fromOs(pwd) : cwd;
}

/**
 * A source `jig init` found for an installed project must be at the project's version: otherwise it would keep the old files
 * as conflicts and add the other version's files beside them. Moving a project to another version is `jig upgrade`'s.
 */
async function requireSameVersion(ctx: JigCtx, source: string, installed: string, link: boolean, unreleased: boolean): Promise<void> {
  const taken = link ? sourceDeclared(source) : ((await sourceTakenVersion(ctx, source)) ?? "");
  if (taken === (link ? versionCore(installed) : installed)) return;
  const way = versionNewer(installed, taken) ? "pass --from <dir>" : `run \`jig upgrade${unreleased ? " --unreleased" : ""}\`, then \`jig init\` again`;
  const age = versionNewer(installed, taken) ? "is older than" : "is not at the version of";
  throw die(`init: the framework source ${source} (${taken === "" ? "?" : taken}) ${age} this project (${installed}); nothing was changed; ${way}`);
}

/** The version the manifest records: files kept as conflicts are not the source's, so an installed project then keeps its own. */
export function versionToRecord(recorded: string, taken: string, conflicts: number): string {
  return recorded !== "" && conflicts > 0 ? recorded : taken;
}

/** `jig init <args>`; returns the exit status. A refusal is thrown. */
export async function cmdInit(opts: InitOpts): Promise<number> {
  const { ctx, out } = opts;
  const f = parseFlags(opts.args);
  const say = (line: string): void => {
    if (!f.quiet) out.out(`${line}\n`);
  };
  const root = ctx.root;
  // Before any source is looked for: the hook groups are this jig's own, and nothing else of the project is touched.
  if (f.hooks) {
    const runtimes = dedup(cfgListWords(ctx, "adapters", "claude codex"));
    return initHooks({ ctx, out, runtimes, running: fallbackVersion(ctx), sessionHook: f.sessionHook, quiet: f.quiet });
  }

  let source: string;
  if (f.from !== undefined) {
    const d = fsi.logicalDir(opts.cwd, f.from);
    if (d === undefined) throw die(`init: --from directory does not exist: ${f.from}`);
    source = d;
  } else {
    source = "";
    if (ctx.lib !== undefined) {
      const candidate = paths.resolve(ctx.lib, "..", "..");
      if (isSourceRoot(candidate)) source = candidate;
    }
    const pinned = ctx.env["JIG_SOURCE"];
    if (source === "" && pinned !== undefined && pinned !== "" && isSourceRoot(pinned)) source = pinned;
  }
  // A project's own copy of Jig is no framework checkout: it reads the source `jig upgrade` reads, at the project's version.
  const installed = source === "" && f.from === undefined ? manifestHeader(ctx, "jig.version") : undefined;
  if (installed !== undefined) source = recordedOrGlobalSource(ctx);
  if (source === "") {
    const global = installed === undefined ? undefined : globalSource(ctx.env);
    if (global !== undefined) {
      throw die(`init: cannot determine the framework source root: the global jig (${strictDeclared(global) ?? "?"}) is older than this project (${installed}); run \`jig self-update\`, or pass --from <dir>`);
    }
    throw die("init: cannot determine the framework source root; pass --from <dir>");
  }
  if (!isSourceRoot(source)) throw die(`init: not a framework source root (missing skills/, templates/ or scripts/jig): ${source}`);

  // A re-run keeps the mode the manifest records unless --link says otherwise.
  let link = f.link;
  if (!f.linkGiven && fsi.isFile(`${root}/.ai/manifest`)) link = manifestHeader(ctx, "jig.mode") === "link";

  if (!link) {
    requireBundledSource("init", source);
    await requireReleasedSource(ctx, "init", source, f.unreleased);
  }
  if (installed !== undefined) await requireSameVersion(ctx, source, installed, link, f.unreleased);

  const linksWork = opts.symlinksWork ?? (() => fsi.symlinksWork(bashTempDir(ctx.env)));
  if (link && !linksWork()) {
    throw die("init: --link needs symbolic links, which cannot be made here; use copy mode (without --link)");
  }

  let profiles = f.profiles !== undefined ? dedup(["generic", ...csvWords(f.profiles)]) : dedup(["generic", ...cfgListWords(ctx, "profiles", "generic")]);
  const adapterNames = f.adapters !== undefined ? dedup(csvWords(f.adapters)) : dedup(cfgListWords(ctx, "adapters", "claude codex"));

  for (const p of profiles) if (!validName(p)) throw die(`invalid profile name: ${p}`);
  for (const a of adapterNames) if (!validName(a)) throw die(`invalid adapter name: ${a}`);

  const prof = new Profiles(ctx, (m) => out.err(`jig: warning: ${m}\n`));
  const stockRoot = `${source}/profiles`;
  const detected = prof.detect(stockRoot);
  if (f.profiles === undefined && !fsi.isFile(`${root}/.ai/config.yaml`)) {
    const s = prof.stack(detected, stockRoot);
    if ("error" in s) throw die(`init: the profiles do not resolve: ${s.error}`);
    const bases = new Set(s.edges.map((e) => e[1]));
    profiles = dedup(["generic", ...detected.filter((w) => !bases.has(w))]);
    for (const p of profiles) if (!validName(p)) throw die(`invalid profile name: ${p}`);
    if (profiles.join(" ") !== "generic") say(`detected profiles: ${profiles.filter((_, i) => i > 0).join(" ")}`);
  }

  const stacked = prof.stack(profiles, stockRoot);
  if ("error" in stacked) throw die(`init: the profiles do not resolve: ${stacked.error}`);
  const stack = stacked.names;

  const suggested = detected.filter((w) => !stack.includes(w));
  if (suggested.length > 0) {
    say(`suggested profiles: ${suggested.join(" ")} (run again with --profiles ${suggested.join(",")} or edit .ai/config.yaml)`);
  }

  const ins = new Installer(ctx);
  const t = ins.t;

  // 2. directories
  fsi.makeDirs(`${root}/.ai`);
  for (const d of ["features", "conventions", "adr"]) fsi.makeDirs(`${root}/.ai/knowledge/${d}`);
  for (const d of ["features", "conventions", "adr"]) {
    const dir = `${root}/.ai/knowledge/${d}`;
    if (fsi.isEmptyDir(dir)) fsi.writeFile(`${dir}/.gitkeep`, "");
  }
  fsi.makeDirs(`${root}/.ai/workspace/tasks`);
  fsi.makeDirs(`${root}/.ai/runtime`);

  // 3. .ai/config.yaml
  const cfgDest = `${root}/.ai/config.yaml`;
  if (fsi.isFile(cfgDest)) {
    t.kept++;
    // An explicit flag that disagrees with the config rewrites that one line.
    const update = (key: string, ws: readonly string[]): void => {
      const now = fsi.readText(cfgDest) ?? "";
      fsi.replaceFile(cfgDest, setKeyLine(now, key, `[${toCsv(ws)}]`), `${cfgDest}.tmp.${ownPid()}`);
    };
    if (f.profiles !== undefined && profiles.join(" ") !== dedup(["generic", ...cfgListWords(ctx, "profiles", "generic")]).join(" ")) update("profiles", profiles);
    if (f.adapters !== undefined && adapterNames.join(" ") !== dedup(cfgListWords(ctx, "adapters", "claude codex")).join(" ")) update("adapters", adapterNames);
  } else {
    const branch = await defaultBranch(ctx);
    const tpl = fsi.readText(`${source}/templates/config.yaml`) ?? "";
    const body = tpl
      .split("\n")
      .map((l) => {
        if (l.startsWith("profiles:")) return `profiles: [${toCsv(profiles)}]`;
        if (l.startsWith("adapters:")) return `adapters: [${toCsv(adapterNames)}]`;
        if (l.startsWith("git.base_branch: main ")) return `git.base_branch: ${branch} ${l.slice("git.base_branch: main ".length)}`;
        return l;
      })
      .join("\n");
    fsi.replaceFile(cfgDest, body, `${cfgDest}.tmp.${ownPid()}`);
    t.created++;
  }

  // 4. knowledge templates
  for (const kf of ["GLOSSARY.md", "ARCHITECTURE.md", "RULES.md"]) ins.placeIfAbsent(`${source}/templates/knowledge/${kf}`, `${root}/.ai/knowledge/${kf}`);

  // 5. AGENTS.md and the adapters' instructions
  ins.placeIfAbsent(`${source}/templates/AGENTS.md`, `${root}/AGENTS.md`);
  const adapters: Adapter[] = [];
  for (const a of adapterNames) {
    const adir = `${source}/adapters/${a}`;
    if (!fsi.isFile(`${adir}/adapter.sh`)) throw die(`init: unknown adapter '${a}' (missing ${adir}/adapter.sh)`);
    const known = adapterNamed(a);
    if (known === undefined) throw die(`init: adapter '${a}' is not available in this version of jig`);
    adapters.push(known);
  }
  for (const a of adapters) if (a.installInstructions(root, `${source}/templates`) !== "") t.created++;

  // 6. .gitignore and 6b. .gitattributes: the template's lines a file lacks, appended to it.
  for (const [dest, tpl] of [
    [`${root}/.gitignore`, `${source}/templates/gitignore`],
    [`${root}/.gitattributes`, `${source}/templates/gitattributes`],
  ] as const) {
    if (!fsi.isFile(dest)) fsi.writeFile(dest, "");
    const added = linesToAppend(fsi.readText(dest) ?? "", fsi.readText(tpl) ?? "");
    if (added !== "") {
      fsi.appendText(dest, added);
      t.created++;
    }
  }

  // 7. framework-owned files: scripts, templates, profiles, skills
  const skillDirs = fsi.subdirs(`${source}/skills`).map((n) => `${source}/skills/${n}`);
  const profileDir = (r: string, p: string): string => prof.dir(r, p);
  if (link) {
    ins.placeSymlink(`${source}/scripts`, `${root}/.ai/scripts`);
    ins.placeSymlink(`${source}/templates/knowledge`, `${root}/.ai/templates/knowledge`);
    ins.placeSymlink(`${source}/templates/scheduler`, `${root}/.ai/templates/scheduler`);
    ins.placeSymlink(`${source}/templates/spec`, `${root}/.ai/templates/spec`);
    ins.placeSymlink(`${source}/templates/AGENTS.md`, `${root}/.ai/templates/AGENTS.md`);
    for (const p of stack) {
      const pdir = profileDir(`${source}/profiles`, p);
      if (!fsi.isDir(pdir)) {
        if (fsi.isDir(`${root}/.ai/profiles/${p}`)) continue;
        throw die(`init: profile '${p}' not found in source: ${pdir}`);
      }
      fsi.makeDirs(`${root}/.ai/profiles`);
      ins.placeSymlink(pdir, profileDir(`${root}/.ai/profiles`, p));
    }
    for (const sd of skillDirs) {
      const name = sd.slice(sd.lastIndexOf("/") + 1);
      for (const a of adapters) {
        fsi.makeDirs(`${root}/${a.skillsDir}`);
        ins.placeSymlink(sd, `${root}/${a.skillsDir}/${name}`);
      }
    }
    for (const a of adapters) {
      for (const s of a.stageAgents(`${source}/adapters/${a.name}`)) {
        fsi.makeDirs(`${root}/${a.agentsDir}`);
        ins.placeSymlink(s.copyOf as string, `${root}/${s.rel}`);
      }
    }
  } else {
    ins.copyTree(`${source}/scripts`, `${root}/.ai/scripts`);
    ins.copyTree(`${source}/templates/knowledge`, `${root}/.ai/templates/knowledge`);
    ins.copyTree(`${source}/templates/scheduler`, `${root}/.ai/templates/scheduler`);
    ins.copyTree(`${source}/templates/spec`, `${root}/.ai/templates/spec`);
    ins.placeFramework(`${root}/.ai/templates/AGENTS.md`, { copyOf: `${source}/templates/AGENTS.md` });
    for (const p of stack) {
      const pdir = profileDir(`${source}/profiles`, p);
      if (!fsi.isDir(pdir)) {
        if (fsi.isDir(`${root}/.ai/profiles/${p}`)) continue;
        throw die(`init: profile '${p}' not found in source: ${pdir}`);
      }
      ins.copyTree(pdir, profileDir(`${root}/.ai/profiles`, p));
    }
    for (const sd of skillDirs) {
      for (const a of adapters) {
        for (const s of a.stageSkill(sd)) ins.placeFramework(`${root}/${s.rel}`, s);
      }
    }
    for (const a of adapters) {
      for (const s of a.stageAgents(`${source}/adapters/${a.name}`)) ins.placeFramework(`${root}/${s.rel}`, s);
    }
  }

  // 7b. the hooks of the runtimes: connected into each runtime's own file before the manifest is written, which records them
  // (adr-20261221-jig-connects-its-hooks-into-the-runtime-config). check-on-edit needs no flag; the session hooks come with --session-hook.
  const priorHooks = hookRecords(ctx);
  // A file git hides is written by the first install only: a repeat must not bring back a hook a person removed from it.
  const firstInstall = !fsi.isFile(`${root}/.ai/manifest`);
  const hidden = await hiddenHooks(ctx, adapterNames, { sessionHook: f.sessionHook, records: priorHooks, connect: firstInstall });
  const connected = applyHooks(root, planHooks(root, adapterNames, { sessionHook: f.sessionHook, records: priorHooks, hidden }));
  const hooks = mergeRecords(priorHooks, connected);
  // The files are placed: `.ai/scripts` is the code the person would run.
  const way = hooksStepAt(root, link, fallbackVersion(ctx));
  for (const o of connected) {
    const line = hookLine(o);
    if (line === undefined) continue;
    say(line);
    const note = hookNote(o, { step: !firstInstall, way });
    if (note !== undefined && note !== "") say(`  ${note}`);
    if (o.action === "install" || o.action === "replace") t.created++;
    else t.kept++;
  }
  if (connected.some((o) => o.entry.runtime === "codex" && (o.action === "install" || o.action === "replace"))) say(CODEX_APPROVAL_NOTE);

  // 8. the manifest
  let taken = link ? sourceDeclared(source) : ((await sourceTakenVersion(ctx, source)) ?? "");
  if (taken === "") taken = sourceDeclared(source);
  if (taken === "") taken = fallbackVersion(ctx);
  const version = versionToRecord(manifestHeader(ctx, "jig.version") ?? "", taken, t.conflict);
  const adaptersCsv = toCsv(adapterNames);

  // The marked section is recorded only when it is byte for byte what jig would write; otherwise the record carries on.
  let section = manifestHeader(ctx, "instructions.section") ?? "";
  const agents = `${root}/AGENTS.md`;
  const tplAgents = `${source}/templates/AGENTS.md`;
  if (sectionState(agents) === "ok" && fsi.isFile(tplAgents)) {
    const mine = await sectionHash(ctx, agents);
    if (mine === (await sectionHash(ctx, tplAgents))) section = `${await sectionHash(ctx, agents)} AGENTS.md`;
  }

  if (link) {
    writeManifest(ctx, { version, source, adapters: adaptersCsv, mode: "link", section, hooks: [...hooks] }, []);
  } else {
    // A path the old manifest tracks that this run did not place but that still exists keeps its entry.
    for (const old of manifestPaths(root)) {
      if (t.framework.includes(old)) continue;
      if (fsi.isFile(`${root}/${old}`)) t.framework.push(old);
    }
    const known = new Map<string, string>();
    for (const e of manifestEntries(root)) {
      const sp = e.indexOf(" ");
      const hash = (/^[ \t]*([^ \t]*)/.exec(e)?.[1] ?? "") as string;
      known.set(sp < 0 ? e : e.slice(sp + 1), hash);
    }
    const all = [...new Set(t.framework.filter((p) => p !== ""))].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y)));
    const entries: string[] = [];
    const need: string[] = [];
    for (const p of all) {
      const h = known.get(p);
      if (h !== undefined) entries.push(`${h} ${p}`);
      else need.push(p);
    }
    if (need.length > 0) {
      let hashes: string[];
      try {
        hashes = await hashList(ctx, root, need);
      } catch {
        throw die("init: could not hash installed files");
      }
      need.forEach((p, i) => entries.push(`${hashes[i] ?? ""} ${p}`));
    }
    writeManifest(ctx, { version, source, adapters: adaptersCsv, mode: "copy", section, hooks: [...hooks] }, entries);
  }

  // 8b. the scheduling advisory
  for (const a of adapters) {
    const h = a.sessionHookHint(root);
    const hint = h.code === 0 || h.code === 2 ? h.text.replace(/\n+$/, "") : "";
    if (hint !== "") {
      say("");
      say(hint);
    }
  }

  // 8c. the after-edit check hook, offered where it stays unconnected: a file Jig could not edit, or a hook the person removed
  for (const a of adapters) {
    // Where git hides the file, the line above already names the command that connects it.
    if (connected.some((o) => o.action === "keep-ignored" && o.entry.runtime === a.name)) continue;
    const hint = a.checkHookHint(root).text.replace(/\n+$/, "");
    if (hint !== "") {
      say("");
      say(hint);
    }
  }

  // 9. the summary
  say("");
  say(`jig init: ${t.created} created, ${t.kept} kept, ${t.conflict} conflict(s)`);
  if (t.conflict > 0) {
    say("conflicts (kept existing content, did not overwrite):");
    for (const c of t.conflicts) if (c !== "") say(`  ${c}`);
  }
  if (version !== taken) {
    // A plain `jig upgrade` reads the jig that runs it first, so a source given by --from is named again.
    const upgrade = `jig upgrade${f.from === undefined ? "" : ` --from ${source}`}${f.unreleased ? " --unreleased" : ""}`;
    let why = `the files above are not those of ${taken}; run \`${upgrade}\` to move the project to ${taken}`;
    // `jig upgrade` moves no link that leads elsewhere, so it is not the way out in link mode.
    if (link) why = `the paths above are not links into ${source}; move them away and run \`jig init --from ${source}\` again`;
    if (versionNewer(version, taken)) why = `the source (${taken}) is older than this project`;
    say(`version: the manifest still says ${version}: ${why}`);
  }
  const staging = await stagingOffer(ctx);
  if (staging.length > 0) {
    const base = cfg(ctx, ctx.keys, "git.base_branch", "main");
    say(
      `git flow: tasks now go straight to ${base} (the direct flow). origin has a branch named ${staging.join(" ")}: in the staging flow a task lands there first and reaches ${base} after testing. To turn it on, ask your agent to set up Jig (jig-setup).`,
    );
  }
  say("next: run the jig-init skill to populate knowledge; see .ai/scripts/jig status");
  say("next: to choose how far the agent may go on its own, ask it to set up Jig for you (jig-setup)");

  // 10. the instruction files: printed even with --quiet, the one thing the person must act on.
  for (const a of adapters) {
    const hint = a.instructionsHint(root);
    if (hint !== "") out.out(`\nwarning: ${hint}\n`);
  }
  return 0;
}

/** `$JIG_VERSION`: the version of the jig that runs, read from its own scripts directory. */
export function fallbackVersion(ctx: JigCtx): string {
  if (ctx.lib === undefined) return "";
  return sourceDeclared(paths.resolve(ctx.lib, "..", ".."));
}

export { JigError };
