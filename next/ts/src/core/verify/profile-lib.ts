// The library of a profile written in TypeScript: the counterpart of scripts/lib/profile.sh (adr-20260918-profiles-narrow-per-check-with-project-tools).
//
// A profile module builds one `ProfileRun` from its name, its input and its host and calls the methods below where a verify.sh
// calls the `jp_*` function named in each method's comment. Every method keeps its bash function's meaning and the exact text it
// prints; a profile port is a line-by-line translation of its verify.sh onto them.
//
// Lines are accumulated as the script would print them. `merged`: the profile's own lines and the output of the tools it runs, in
// the order written, in `output`. `separate`: the tools' stdout beside the lines in `output`, their stderr in `errors`. `live`: the
// lines go through `host.live` as they are written and the tools write to this process's own streams; nothing is kept. Without
// `host.live`, `live` is `separate`.
//
// Under an environment (`run.exec`, a container: `host.exec`) every tool starts through its prefix, as `jp_exec` starts it: the
// prefix's words before the command, `env JIG_VERIFY_RUN=<token>` between them when the run has a token, and stdin closed;
// `have` asks the environment, not this machine (`jp_have`) (adr-20261001-checks-run-where-the-project-runs). The one exception is
// git: a question about the checkout itself (`git()`) is answered on this machine, in the checkout, whatever the environment.

import { runCheckTool, toolOnPath } from "../exec.ts";
import { sortBytes } from "../storage/bytes.ts";
import * as vfs from "../storage/verify-files.ts";
import { fnmatch } from "./fnmatch.ts";
import type { ProfileHost, ProfileInput, ProfileResult } from "./profile-run.ts";

/** What a module's own rule answers for one changed path: nothing (`[]`), the full set (`["ALL"]`), or filters. */
export type Builtin = (path: string) => string[];

const ALL = "ALL";

/** What `ask` and `git` answer: the exit code and the stdout of a question, its stderr dropped. */
export type Answer = { readonly code: number; readonly stdout: string };

/** Blanks as `IFS=$' \t\n'` splits a word list. */
function words(text: string): string[] {
  return text.split(/[ \t\n]+/).filter((w) => w !== "");
}

/** `paste -sd, -`: the lines of a selection on one line. */
function pasted(items: readonly string[]): string {
  return items.join(",");
}

/** Whether a selection is the single token ALL (`[ "$filters" = ALL ]`). */
export function isAll(selection: readonly string[]): boolean {
  return selection.length === 1 && selection[0] === ALL;
}

export class ProfileRun {
  readonly profile: string;
  readonly input: ProfileInput;
  readonly host: ProfileHost;
  /** `JP_SELECTION`: what `select` decided, one filter per item, or `["ALL"]`. */
  selection: string[] = [];
  /** `JP_SELECTION_NOTE`: what a narrowed run must add to the check's line about its selection. */
  selectionNote = "";
  private status = 0;
  private ran = false;
  private incompleteSeen = false;
  private out = "";
  private err = "";

  /** `jp_begin <profile>`: start a profile run: name it and read the scope. */
  constructor(profile: string, input: ProfileInput, host: ProfileHost) {
    this.profile = profile;
    this.input = input;
    this.host = host;
  }

  // --- what is written ------------------------------------------------------------

  private get live(): boolean {
    return this.input.streams === "live" && this.host.live !== undefined;
  }

  private get toolMode(): "merge" | "separate" | "live" {
    return this.input.streams === "merged" ? "merge" : this.live ? "live" : "separate";
  }

  /** One line of the profile's own, as `printf '...\n'` writes it. */
  private say(line: string): void {
    if (this.live) {
      this.host.live?.out(`${line}\n`);
      return;
    }
    this.out += `${line}\n`;
    this.tee?.(`${line}\n`);
  }

  /** Where a narrowed run's output is shown as it is written (`host.onOutput`), when the caller shows it; it is kept as well. */
  private get tee(): ((text: string) => void) | undefined {
    return this.toolMode === "merge" ? this.host.onOutput : undefined;
  }

  /** The path a changed file is read at: relative ones are the project's. */
  private at(p: string): string {
    return p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) ? p : `${this.host.root}/${p}`;
  }

  // --- the run ----------------------------------------------------------------------

  /** `jp_scoped`: this run is narrowed to changed files. */
  scoped(): boolean {
    return this.input.scope !== undefined;
  }

  /** `JIG_VERIFY_EXPLAIN=1`: a plan is asked for, nothing runs. */
  get explain(): boolean {
    return this.input.explain;
  }

  /** The changed paths of a narrowed run, as the files list holds them, empty lines left out; none outside one. */
  private scopeFiles(): string[] {
    return (this.input.scope?.files ?? []).filter((f) => f !== "");
  }

  /** `jp_ci_runs_full`: this run is narrowed and the project declared `verify.full_run: ci`. */
  ciRunsFull(): boolean {
    return this.scoped() && this.input.scope?.fullRun === "ci";
  }

  // --- the explain protocol ------------------------------------------------------------

  /**
   * `jp_plan <check> <state> <reason>`: one `PLAN` line. A narrowed run with no changed files says skip whatever it was given.
   * False (and nothing printed) for a state that is not full, filtered, skip or conditional.
   */
  plan(check: string, state: string, reason: string): boolean {
    if (this.scoped() && (this.input.scope?.files.length ?? 0) === 0) {
      state = "skip";
      reason = "scope: changed, no changed files";
    }
    if (state !== "full" && state !== "filtered" && state !== "skip" && state !== "conditional") return false;
    this.say(`PLAN ${this.profile}: ${check}: ${state} (${reason.replaceAll("\n", ", ")})`);
    return true;
  }

  /** `jp_plan_selection <check> <selection> <label> [reason]`: the plan of a check whose filters come from `decide`. */
  planSelection(check: string, selection: readonly string[], label: string, reason = ""): void {
    if (!this.scoped()) this.plan(check, "full", "full scope");
    else if (selection.length === 0) this.plan(check, "skip", "no changed file maps to this check");
    else if (isAll(selection)) this.plan(check, "full", reason !== "" ? reason : "changed paths require the full set");
    else this.plan(check, "filtered", `${label}: ${pasted(selection)}`);
  }

  /** `jp_plan_full <check> <reason>`: the plan of a check whose narrowed run needs the full set: `skip` under `ci`. */
  planFull(check: string, reason: string): void {
    if (this.ciRunsFull()) this.plan(check, "skip", `scope: ${reason}, full set left to CI`);
    else this.plan(check, "full", reason);
  }

  /** `jp_plan_select <check> <selection> <label> [reason]`: `planSelection` for a selection `select` made. */
  planSelect(check: string, selection: readonly string[], label: string, reason = ""): void {
    if (this.scoped() && isAll(selection)) {
      this.planFull(check, reason !== "" ? reason : "changed paths require the full set");
    } else if (this.scoped() && selection.length > 0 && this.selectionNote !== "") {
      this.plan(check, "filtered", `${label}: ${pasted(selection)}${this.selectionNote}`);
    } else {
      this.planSelection(check, selection, label, reason);
    }
  }

  // --- the check table ---------------------------------------------------------------------

  /** `_jp_dropped_by_v <var> <role>`: the layer that dropped `role` (the first `<role> drop <layer>` row), "" for none. */
  private droppedBy(role: string): string {
    for (const row of this.input.checks) if (row.role === role && row.field === "drop") return row.value;
    return "";
  }

  /**
   * `jp_covered <check> <label>`: true when another profile took over this profile's check `check` (`JIG_VERIFY_COVERED`'s
   * `<check>=<profile>` words), or a layer dropped it, after printing the skip line under `label` — a PLAN skip when explaining.
   * A cover wins over a drop.
   */
  covered(check: string, label: string): boolean {
    let by = "";
    for (const word of words(this.input.covered)) {
      if (word.startsWith(`${check}=`) && word.length > check.length + 1) {
        by = word.slice(word.indexOf("=") + 1);
        break;
      }
    }
    let reason: string;
    if (by !== "") {
      reason = `scope: covered by ${by}, ${this.profile}:${check}`;
    } else {
      const dropper = this.droppedBy(check);
      if (dropper === "") return false;
      reason = `scope: dropped by ${dropper}, ${this.profile}:${check}`;
    }
    if (this.explain) this.plan(label, "skip", reason);
    else this.skip(label, reason);
    return true;
  }

  /**
   * `jp_check_cmd <role> <label> full|narrowed <default-cmd>... [-- <selection>...]`: the command line of check `role`, from the
   * check table: its `command` words or `defaults` when it has none, then the mode's argument words, `{selection}` replaced by
   * `selection` (narrowed only). The first row of a field wins; `[]` is no words; words split on blanks, never globbed; an
   * absent `full` is no arguments. Undefined, after printing the check's fail line (a PLAN skip when explaining), when the role
   * was dropped, is not in the table, has no `narrowed` field in narrowed mode, or gives no command.
   */
  checkCmd(role: string, label: string, mode: "full" | "narrowed", defaults: readonly string[], selection: readonly string[] = []): string[] | undefined {
    const stop = (reason: string, dropped: boolean): undefined => {
      if (this.explain) this.plan(label, "skip", reason);
      else if (dropped) this.skip(label, reason);
      else this.fail(label, reason);
      return undefined;
    };
    const dropper = this.droppedBy(role);
    if (dropper !== "") return stop(`scope: dropped by ${dropper}, ${this.profile}:${role}`, true);
    const seen = new Map<string, string>();
    let known = false;
    for (const row of this.input.checks) {
      if (row.role !== role) continue;
      known = true;
      if ((row.field === "command" || row.field === "full" || row.field === "narrowed") && !seen.has(row.field)) seen.set(row.field, row.value);
    }
    const carry = "carry your edits onto the stock profile's new profile.yaml";
    if (!known) return stop(`profile.yaml names no check '${role}'; ${carry}`, false);
    if (mode === "narrowed" && !seen.has("narrowed")) return stop(`profile.yaml has no checks.${role}.narrowed; ${carry}`, false);
    const split = (v: string): string[] => v.split(/[ \t]+/).filter((w) => w !== "");
    const cmdValue = seen.get("command");
    const cmdWords = cmdValue !== undefined && cmdValue !== "[]" ? split(cmdValue) : [...defaults];
    const argValue = mode === "narrowed" ? (seen.get("narrowed") as string) : (seen.get("full") ?? "[]");
    const argWords = argValue !== "[]" ? split(argValue) : [];
    const cmd = [...cmdWords];
    for (const w of argWords) {
      if (mode === "narrowed" && w === "{selection}") cmd.push(...selection);
      else cmd.push(w);
    }
    if (cmd.length === 0) return stop(`profile.yaml gives no command for '${role}'; ${carry}`, false);
    this.host.onCheck?.(label);
    return cmd;
  }

  // --- the changed files --------------------------------------------------------------------------

  /** `jp_changed [<ext>...]`: the changed paths that still exist as files; with extensions (`py`, `ts`), only those. None outside a narrowed run. */
  changed(exts: readonly string[] = []): string[] {
    if (!this.scoped()) return [];
    const out: string[] = [];
    for (const f of this.scopeFiles()) {
      if (!vfs.isFile(this.at(f))) continue;
      if (exts.length === 0 || exts.some((e) => f.endsWith(`.${e}`))) out.push(f);
    }
    return out;
  }

  /** `jp_changed_any <glob>...`: a changed path, a deleted one included, matches one of the globs (`*` crosses `/`). */
  changedAny(globs: readonly string[]): boolean {
    if (!this.scoped()) return false;
    return this.scopeFiles().some((f) => globs.some((g) => fnmatch(g, f)));
  }

  /** `jp_path_matches <path> <glob-list>`: `path` matches one of the space-separated globs (`*` crosses `/`), never expanded against the disk. */
  pathMatches(path: string, globList: string): boolean {
    return words(globList).some((g) => fnmatch(g, path));
  }

  /** `jp_is_doc <path>`: documentation and jig's own state: prose (`*.md`, `*.mdx`, `*.rst`, `docs/`) and anything under `.ai/`. */
  isDoc(path: string): boolean {
    return path.endsWith(".md") || path.endsWith(".mdx") || path.endsWith(".rst") || path.startsWith("docs/") || path.startsWith(".ai/");
  }

  /** `[ -e <path> ]`: a file or a directory, relative to the project. */
  exists(path: string): boolean {
    return vfs.isFile(this.at(path)) || vfs.isDir(this.at(path));
  }

  /** `jp_first_missing <path>...`: the first path that is not an existing file or directory; undefined when all exist. */
  firstMissing(items: readonly string[]): string | undefined {
    return items.find((p) => !this.exists(p));
  }

  // --- the map's decisions -------------------------------------------------------------------------------

  /** `_jp_decide_raw <builtin-fn>`: the decisions per changed path before deduplication: the project's map, `builtin` where it has no line (`?`). */
  private decideRaw(builtin: Builtin): string[] {
    const out: string[] = [];
    if (this.input.mapped !== undefined) {
      for (const line of this.input.mapped.changed) {
        const tab = line.indexOf("\t");
        const f = tab < 0 ? line : line.slice(0, tab);
        const decision = tab < 0 ? "" : line.slice(tab + 1).replace(/^\t+|\t+$/g, "");
        if (f === "") continue;
        if (decision === "?") out.push(...builtin(f));
        else if (decision !== "-") out.push(...words(decision));
      }
    } else {
      for (const f of this.scopeFiles()) out.push(...builtin(f));
    }
    return out;
  }

  /** `sed '/^$/d' | LC_ALL=C sort -u`. */
  private distinct(lines: readonly string[]): string[] {
    return sortBytes([...new Set(lines.filter((l) => l !== ""))]);
  }

  /** `jp_decide <builtin-fn>`: the tests a narrowed run needs: filters, sorted and deduplicated, or `["ALL"]`, which wins over everything. */
  decide(builtin: Builtin): string[] {
    if (!this.scoped()) return [];
    const raw = this.decideRaw(builtin);
    return raw.includes(ALL) ? [ALL] : this.distinct(raw);
  }

  /**
   * `jp_select <builtin-fn>`: `decide`'s answer in `selection`, with what the narrowed run must say about it in `selectionNote`.
   * Under `ci` an ALL beside filters is dropped and the note is ", full set left to CI"; ALL alone stays ALL.
   */
  select(builtin: Builtin): void {
    this.selection = [];
    this.selectionNote = "";
    if (!this.scoped()) return;
    const raw = this.decideRaw(builtin);
    if (!raw.includes(ALL)) {
      this.selection = this.distinct(raw);
      return;
    }
    this.selection = [ALL];
    if (!this.ciRunsFull()) return;
    const rest = this.distinct(raw.filter((l) => l !== ALL));
    if (rest.length > 0) {
      this.selection = rest;
      this.selectionNote = ", full set left to CI";
    }
  }

  /**
   * `jp_decide_cause <builtin-fn>`: the first changed path whose own rule makes `decide` answer ALL; "" when nothing forces ALL, and
   * when the project's own map said ALL (that line's author knows why).
   */
  decideCause(builtin: Builtin): string {
    if (!this.scoped()) return "";
    if (this.input.mapped !== undefined) {
      for (const line of this.input.mapped.changed) {
        const tab = line.indexOf("\t");
        const f = tab < 0 ? line : line.slice(0, tab);
        const decision = tab < 0 ? "" : line.slice(tab + 1).replace(/^\t+|\t+$/g, "");
        if (f !== "" && decision === "?" && builtin(f).includes(ALL)) return f;
      }
      return "";
    }
    return this.scopeFiles().find((f) => builtin(f).includes(ALL)) ?? "";
  }

  /**
   * `jp_full_left_to_ci <check> <why>`: where a narrowed run would start `check`'s full set because of `why`: under `ci`, print the
   * skip line and return true so the caller runs nothing; otherwise false.
   */
  fullLeftToCi(check: string, why: string): boolean {
    if (!this.ciRunsFull()) return false;
    this.say(`${this.profile}: ${check}: skip (scope: ${why}, full set left to CI)`);
    return true;
  }

  // --- the tools -----------------------------------------------------------------------------------------

  /** The run's checks run in an environment (`JIG_RUN_EXEC`), not on this machine. */
  get inEnvironment(): boolean {
    return this.host.exec !== undefined;
  }

  /**
   * `jp_have <cmd>`: `cmd` can be run where the project runs: on the PATH of the run (`command -v`), or under an environment the
   * environment's own `command -v`, asked through its prefix.
   */
  async have(tool: string): Promise<boolean> {
    if (this.host.exec === undefined) return toolOnPath(tool, this.host.env);
    try {
      return (await this.start(["sh", "-c", 'command -v "$1" >/dev/null 2>&1', "sh", tool], "separate")).code === 0;
    } catch {
      return false;
    }
  }

  /** `command -v <cmd>` on this machine, whatever the environment: a tool the profile itself runs here (poetry's query). */
  hostHas(tool: string): boolean {
    return toolOnPath(tool, this.host.env);
  }

  /** `jp_exec`'s command line: `argv` as it is on this machine, behind the prefix (and the run's token) under an environment. */
  private where(argv: readonly string[]): readonly string[] {
    const e = this.host.exec;
    if (e === undefined) return argv;
    return [...e.prefix, ...(e.token === "" ? [] : ["env", `JIG_VERIFY_RUN=${e.token}`]), ...argv];
  }

  private async start(argv: readonly string[], mode: "merge" | "separate" | "live", env: Record<string, string | undefined> = {}) {
    const full = this.where(argv);
    // A check of a narrowed run shown as it comes: both streams in one, handed on as they are written and kept for the verdict.
    const say = mode === "merge" ? this.tee : undefined;
    const tee = say !== undefined ? teeOf(say) : undefined;
    let shown = 0;
    const r = await runCheckTool(full[0] as string, full.slice(1), {
      cwd: this.host.root,
      baseEnv: this.host.env,
      env,
      mode,
      tmpDir: this.host.tmpDir,
      ...(this.host.exec !== undefined ? { stdin: "closed" as const } : {}),
      ...(tee !== undefined
        ? {
            onOutput: (b: Buffer) => {
              shown += b.length;
              tee.chunk(b);
            },
          }
        : {}),
    });
    if (tee !== undefined) {
      // What the file did not hold (a tool that could not be started: its 127 line) is shown too, before the verdict.
      if (r.stdout.length > shown) tee.chunk(r.stdout.subarray(shown));
      tee.end();
    }
    return r;
  }

  /**
   * `<cmd...> 2>/dev/null`, a question the profile asks one of the project's own tools rather than a check (`cargo metadata`,
   * `go list`): its exit code and stdout, the stderr dropped. Started where the checks run — on the run's PATH, in the project, and
   * under an environment behind its prefix, as `run` starts a check's tool — and never fails: a tool that cannot be started answers
   * 127, as a shell does. A question about the checkout itself (git) is not for `ask`: it goes to `git()`.
   */
  async ask(argv: readonly string[]): Promise<Answer> {
    try {
      const r = await this.start(argv, "separate");
      return { code: r.code, stdout: r.stdout.toString("utf8") };
    } catch {
      return { code: 127, stdout: "" };
    }
  }

  /**
   * `git <args...> 2>/dev/null`: a question about the checkout itself, answered on this machine, in the checkout, whatever the
   * environment: its exit code and stdout, the stderr dropped. Never behind the environment's prefix and with no run token: a linked
   * worktree's `.git` names an absolute path on the host that a container does not have, and the changed-file list and the base the
   * run narrows to live on the host too; 0.51.2 (`jp_files` and the profiles' own git calls) ran git bare, here. Like `ask`, it
   * never fails: a git that cannot be started answers 127. Started in the core's form, `git -c core.fsmonitor=false -C <root>`
   * (core/exec.ts `git`), on the run's PATH. A tool of the project (cargo, go, a test runner) is not asked here: it goes through
   * `ask`, where the project runs.
   */
  async git(args: readonly string[]): Promise<Answer> {
    try {
      const r = await runCheckTool("git", ["-c", "core.fsmonitor=false", "-C", this.host.root, ...args], { cwd: this.host.root, baseEnv: this.host.env, env: {}, mode: "separate", tmpDir: this.host.tmpDir });
      return { code: r.code, stdout: r.stdout.toString("utf8") };
    } catch {
      return { code: 127, stdout: "" };
    }
  }

  /**
   * `jp_exec <cmd...>`: run a tool and keep its output as `run` does, with no verdict line: its exit code, for a profile that reads
   * it itself (shell). `unset` names variables the tool must not inherit; `set` gives it variables of its own, applied after `unset`,
   * so a name in both is set. A tool that cannot be started answers 127.
   */
  async exec(argv: readonly string[], unset: readonly string[] = [], set: Readonly<Record<string, string>> = {}): Promise<number> {
    const env: Record<string, string | undefined> = {};
    for (const name of unset) env[name] = undefined;
    for (const [name, value] of Object.entries(set)) env[name] = value;
    const r = await this.start(argv, this.toolMode, env);
    if (this.toolMode !== "live") {
      this.out += r.stdout.toString("utf8");
      this.err += r.stderr.toString("utf8");
    }
    return r.code;
  }

  /** `echo <line>`: a line of the profile's own, written as it is, for a profile that prints its own verdicts (shell). */
  line(text: string): void {
    this.say(text);
  }

  /** `JP_STATUS` is not 0: a fail line was printed through the library (`fail`, or `checkCmd`'s). */
  get failed(): boolean {
    return this.status !== 0;
  }

  /** `jp_version <cmd...>`: the first non-blank line of a tool's stdout, or `unknown`. Never fails: a tool that cannot answer only annotates. */
  async version(tool: string, ...args: string[]): Promise<string> {
    try {
      const r = await this.start([tool, ...args], "separate");
      for (const line of r.stdout.toString("utf8").split("\n")) if (!/^[ \t\r\v\f]*$/.test(line)) return line;
    } catch {
      // a tool that cannot answer is `unknown`
    }
    return "unknown";
  }

  /**
   * `jp_run <check> <note> <cmd...>`: run a check and print its line; `note` is what the verdict carries (version, scope), "" for none.
   * A tool killed by a signal (128 + N) is `incomplete (killed by signal N...)`, not a fail.
   */
  async run(check: string, note: string, argv: readonly string[]): Promise<void> {
    this.ran = true;
    this.host.onCheck?.(check);
    const r = await this.start(argv, this.toolMode);
    if (this.toolMode !== "live") {
      this.out += r.stdout.toString("utf8");
      this.err += r.stderr.toString("utf8");
    }
    const suffix = note === "" ? "" : ` (${note})`;
    if (r.code === 0) {
      this.say(`${this.profile}: ${check}: pass${suffix}`);
    } else if (r.code >= 128) {
      this.incomplete(check, `killed by signal ${r.code - 128}${note === "" ? "" : `, ${note}`}`);
    } else {
      this.say(`${this.profile}: ${check}: fail${suffix}`);
      this.status = 1;
    }
  }

  // --- verdicts ----------------------------------------------------------------------------------------------

  /** `jp_pass <check> <note>`: a verdict the profile computed itself. */
  pass(check: string, note = ""): void {
    this.ran = true;
    this.say(`${this.profile}: ${check}: pass${note === "" ? "" : ` (${note})`}`);
  }

  /** `jp_fail <check> <note>`. */
  fail(check: string, note = ""): void {
    this.ran = true;
    this.status = 1;
    this.say(`${this.profile}: ${check}: fail${note === "" ? "" : ` (${note})`}`);
  }

  /** `jp_incomplete <check> <reason>`: a check that started and did not finish; neither a pass nor a fail. */
  incomplete(check: string, reason = ""): void {
    this.ran = true;
    this.incompleteSeen = true;
    this.say(`${this.profile}: ${check}: incomplete${reason === "" ? "" : ` (${reason})`}`);
  }

  /** `jp_skip <check> <reason>`: a check that did not run, and why. */
  skip(check: string, reason: string): void {
    this.say(`${this.profile}: ${check}: skip (${reason})`);
  }

  /** `jp_end`: 3 when a check did not finish, 2 when no check ran, else 0 or 1. */
  end(): ProfileResult {
    return this.exit(this.incompleteSeen ? 3 : !this.ran ? 2 : this.status);
  }

  /** `exit <code>`: stop with a code of the profile's own (a plan ends with 0 whatever ran). */
  exit(code: number): ProfileResult {
    return { code, output: this.out, errors: this.err, ...(this.tee !== undefined ? { shown: true } : {}) };
  }

  // --- the project's files ---------------------------------------------------------------------------------

  /**
   * `jp_files`: the project's files, one path per item relative to the root: in a git work tree the tracked and untracked ones
   * git does not ignore that exist as files (`git ls-files -co --exclude-standard`, as git prints them); elsewhere a walk that
   * skips `.git`, `node_modules`, `vendor`, `.venv`, `venv`, `target`, `build` and `.dart_tool` at any depth.
   */
  async files(): Promise<string[]> {
    if ((await this.git(["rev-parse", "--is-inside-work-tree"])).code === 0) {
      const listed = await this.git(["ls-files", "-co", "--exclude-standard"]);
      return listed.stdout.split("\n").filter((f) => f !== "" && vfs.isFile(this.at(f)));
    }
    const prune = [".git", "node_modules", "vendor", ".venv", "venv", "target", "build", ".dart_tool"];
    const out: string[] = [];
    const walk = (rel: string): void => {
      for (const e of vfs.dirEntries(rel === "" ? this.host.root : `${this.host.root}/${rel}`)) {
        const r = rel === "" ? e.name : `${rel}/${e.name}`;
        if (prune.includes(e.name)) continue;
        if (e.kind === "dir") walk(r);
        else if (e.kind === "file") out.push(r);
      }
    };
    walk("");
    return out;
  }
}

/** Bytes as they come, handed on as text: a character cut between two reads waits for its other half. */
export function teeOf(say: (text: string) => void): { chunk: (b: Buffer) => void; end: () => void } {
  let held = Buffer.alloc(0);
  return {
    chunk: (b) => {
      const all = held.length === 0 ? b : Buffer.concat([held, b]);
      let cut = all.length;
      // Back up over the bytes of a character not yet complete (at most three).
      for (let i = 1; i <= Math.min(3, all.length); i++) {
        const c = all[all.length - i] as number;
        if ((c & 0xc0) === 0x80) continue;
        const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
        if (need > i) cut = all.length - i;
        break;
      }
      held = Buffer.from(all.subarray(cut));
      if (cut > 0) say(all.subarray(0, cut).toString("utf8"));
    },
    end: () => {
      if (held.length > 0) say(held.toString("utf8"));
      held = Buffer.alloc(0);
    },
  };
}
