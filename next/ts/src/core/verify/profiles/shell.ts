// The shell profile (profiles/shell/verify.sh) as a module: shellcheck on the scripts and the project's tests/run.sh, narrowed to
// the changed scripts and to the tests the changed paths map to — through the project's map, the built-in rules, and for a script
// with no test file of its own the functions the change edited and their callers. A line-by-line port: the same checks, the same
// lines, the same exit codes; the comments of the script carry over.
//
// This profile prints its own verdict lines and ends with its own status; the library is used for the plan format, the tools and
// the check table, whose fail line (`checkCmd`) is folded into that status at the end.

import * as vfs from "../../storage/verify-files.ts";
import { sortBytes } from "../../storage/bytes.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

const LINT_LABEL = "lint (shellcheck)";
const TESTS_LABEL = "tests (tests/run.sh)";

/** `LC_ALL=C sort -u` of lines, the empty ones left out (they never reach a caller that reads them). */
function sortedUnique(lines: readonly string[]): string[] {
  return sortBytes([...new Set(lines.filter((l) => l !== ""))]);
}

/** Words as an unquoted `for tok in $decision` splits them, never globbed. */
function words(text: string): string[] {
  return text.split(/[ \t\n]+/).filter((w) => w !== "");
}

/** Whether a selection holds the line ALL (`case $'\n'"$x"$'\n' in *$'\n'ALL$'\n'*`). */
function hasAll(lines: readonly string[]): boolean {
  return lines.includes("ALL");
}

/** The project's tests as the profile reads them from tests/*.t.sh: `<file>::<function>`, and whether a file may define others its text does not show. */
export interface ListedTests {
  readonly names: readonly string[];
  readonly hidden: boolean;
}

/**
 * Whether the test file `text` may define a test that is not among `names`, what the profile read in it: it runs `eval` or
 * sources a file, or defines a `test_…` in a form the profile does not read (a dash in the name, not first on its line).
 * Only a comment line is left out: a text taken for a definition by mistake costs a second run, a missed one loses a test.
 */
export function hiddenTests(text: string, names: ReadonlySet<string>): boolean {
  if (/^(?![ \t]*#)(?:.*[;&|({ \t])?\\?(?:eval|\.|source)[ \t]/m.test(text)) return true;
  const defined = [...text.matchAll(/(?<![\w-])(test_[^\s()'"$`;&|<>]*)[ \t]*\([ \t]*\)|\bfunction[ \t]+(test_[^\s()]*)/g)];
  return defined.some((m) => !names.has((m[1] ?? m[2]) as string));
}

/**
 * `filters` without those whose tests another of them selects as well, so that no test runs twice; of two that select the same
 * tests the first stays. tests/run.sh selects by substring, and so does this, on the names: a filter that shares only some of its
 * tests stays. Where a file may hide a test (`hiddenTests`), the names prove nothing, and only a filter that contains
 * the other is dropped, which holds for every name there can be.
 */
export function distinctFilters(filters: readonly string[], tests: ListedTests): string[] {
  const within = (a: string, b: string): boolean => a.includes(b) || (!tests.hidden && tests.names.every((n) => !n.includes(a) || n.includes(b)));
  return filters.filter((f, i) => !filters.some((g, j) => j !== i && within(f, g) && (j < i || !within(g, f))));
}

/** A function of a script: `<name> <first line> <last line>`. */
interface Span {
  readonly name: string;
  readonly first: number;
  readonly last: number;
}

const FN_START = /^[A-Za-z_][A-Za-z0-9_]*[ \t\r\n\v\f]*\(\)/;
const ONE_LINE = /\{.*\}[ \t\r\n\v\f]*$/;
const fnName = (line: string): string => line.replace(/[ \t\r\n\v\f]*\(\).*/, "");

/**
 * `_shell_fn_spans`: a script's top-level functions. A function is a `name() {` at column 0 closed by a `}` at column 0, the
 * layout every script in this repository uses; a script written another way yields fewer spans, which only makes the narrowing
 * below give up (ALL), never narrow wrongly.
 */
function fnSpans(text: string): Span[] {
  const spans: Span[] = [];
  let name = "";
  let first = 0;
  const lines = text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  lines.forEach((line, i) => {
    const nr = i + 1;
    if (FN_START.test(line) && name === "") {
      name = fnName(line);
      first = nr;
      // A one-line function closes where it opens.
      if (ONE_LINE.test(line)) {
        spans.push({ name, first, last: nr });
        name = "";
      }
      return;
    }
    if (line.startsWith("}") && name !== "") {
      spans.push({ name, first, last: nr });
      name = "";
    }
  });
  return spans;
}

/** The function of `spans` that holds line `n`, or ALL. */
function owner(n: number, spans: readonly Span[]): string {
  for (const s of spans) if (n >= s.first && n <= s.last) return s.name;
  return "ALL";
}

export const shell: ProfileModule = async (input, host) => {
  const p = new ProfileRun("shell", input, host);
  const root = host.root;
  const at = (f: string): string => (f.startsWith("/") ? f : `${root}/${f}`);

  // A check another profile took over (`covered`) prints its own skip line — the only line it prints — and is left out of
  // everything below: it is neither run nor failed, and sets no state of its own, so a run where everything is covered ends 2
  // ("nothing ran"). Asked before any tool is looked for.
  const lintCovered = p.covered("lint", LINT_LABEL);
  const testsCovered = p.covered("tests", TESTS_LABEL);

  let status = 0;
  let ranAny = false;
  let incomplete = false;

  // `_shell_tests_verdict <rc> <note>`: read one tests/run.sh exit code. 3 is the runner saying a test was killed rather than
  // failing; 128+N is the runner itself killed by signal N. Neither is a verdict on the code. Sets `incomplete` or `status`.
  const testsVerdict = (rc: number, note: string): void => {
    const paren = note === "" ? "" : ` (${note})`;
    if (rc === 0) {
      p.line(`shell: ${TESTS_LABEL}: pass${paren}`);
      return;
    }
    if (rc === 3 || rc >= 128) {
      incomplete = true;
      if (rc >= 128) p.line(`shell: ${TESTS_LABEL}: incomplete (killed by signal ${rc - 128}${note === "" ? "" : `, ${note}`})`);
      else p.line(`shell: ${TESTS_LABEL}: incomplete (a test did not finish${note === "" ? "" : `, ${note}`})`);
      return;
    }
    p.line(`shell: ${TESTS_LABEL}: fail${paren}`);
    status = 1;
  };

  const scoped = p.scoped();
  const changedFiles = input.scope?.files ?? [];
  const fullRunCi = input.scope?.fullRun === "ci";

  // `_shell_is_script <path>`: a .sh file or a shebang'd script.
  const isScript = (f: string): boolean => {
    if (f.endsWith(".sh")) return true;
    if (!vfs.isFile(at(f))) return false;
    const text = vfs.readText(at(f)) ?? "";
    const nl = text.indexOf("\n");
    const head = nl < 0 ? text : text.slice(0, nl);
    if (!head.startsWith("#!")) return false;
    return /bash/.test(head.slice(2)) || head.endsWith("/sh") || head.endsWith("env sh");
  };

  // `_shell_all_scripts`: every script in the tree. Inside a git work tree the listing comes from git, not the filesystem: an
  // agent runtime's nested worktrees, submodules, anything gitignored or generated are not the project's code. Outside one, the
  // filesystem walk, in the order `find` takes the entries.
  let allScriptsMemo: string[] | undefined;
  const allScripts = async (): Promise<string[]> => {
    if (allScriptsMemo !== undefined) return allScriptsMemo;
    const out: string[] = [];
    if ((await p.git(["rev-parse", "--is-inside-work-tree"])).code === 0) {
      // `-c` answers from the index, so a tracked script deleted but not yet staged is still listed; the file test keeps
      // shellcheck from failing on it.
      const r = await p.git(["ls-files", "-co", "--exclude-standard"]);
      for (const f of r.stdout.split("\n")) {
        if (f === "" || !vfs.isFile(at(f))) continue;
        if (isScript(f)) out.push(f);
      }
    } else {
      const prune = new Set(["./.git", "./node_modules", "./vendor", "./.ai/runtime", "./.ai/workspace"]);
      const walk = (dir: string): void => {
        for (const e of vfs.dirEntriesInFindOrder(at(dir))) {
          const rel = `${dir}/${e.name}`;
          if (prune.has(rel)) continue;
          if (e.kind === "dir") walk(rel);
          else if (e.kind === "file" && isScript(rel)) out.push(rel);
        }
      };
      walk(".");
    }
    allScriptsMemo = out;
    return out;
  };

  // `_shell_changed_scripts`: the changed paths that are scripts and still exist (a deleted file has nothing left to lint).
  const changedScripts = (): string[] => changedFiles.filter((f) => f !== "" && vfs.isFile(at(f)) && isScript(f));

  // `_shell_changed_functions <file>`: the functions of <file> the change edited; ALL when that cannot be told. Read from
  // `git diff` against the base the run narrows to (HEAD without one): an added line belongs to the function that holds it in the
  // new file, a removed one to the function that held it in the old. Anything but comments and blank lines changed outside a
  // function, a function that is new, or one removed, is ALL.
  const changedFunctions = async (f: string): Promise<string[]> => {
    const base = input.scope?.base !== undefined && input.scope.base !== "" ? input.scope.base : "HEAD";
    if ((await p.git(["cat-file", "-e", `${base}:${f}`])).code !== 0) return ["ALL"];
    const newSpans = fnSpans(vfs.readText(at(f)) ?? "");
    const shown = await p.git(["show", `${base}:${f}`]);
    const oldSpans = shown.code === 0 ? fnSpans(shown.stdout) : [];
    const diff = await p.git(["diff", "-U0", "--no-color", "--no-ext-diff", base, "--", f]);
    let hits: string[];
    if (diff.code !== 0) {
      hits = ["ALL"];
    } else {
      const raw: string[] = [];
      let inHunk = false;
      let oldl = 0;
      let newl = 0;
      const lines = diff.stdout === "" ? [] : (diff.stdout.endsWith("\n") ? diff.stdout.slice(0, -1) : diff.stdout).split("\n");
      for (const line of lines) {
        if (line.startsWith("@@")) {
          inHunk = true;
          const fields = line.split(/[ \t]+/);
          oldl = parseInt((fields[1] ?? "").replace(/^-/, "").split(",")[0] ?? "", 10) || 0;
          newl = parseInt((fields[2] ?? "").replace(/^\+/, "").split(",")[0] ?? "", 10) || 0;
          continue;
        }
        if (!inHunk) continue;
        if (line.startsWith("+") || line.startsWith("-")) {
          const blank = /^[ \t\r\n\v\f]*(#.*)?$/.test(line.slice(1));
          if (line.startsWith("+")) {
            if (!blank) raw.push(owner(newl, newSpans));
            newl++;
          } else {
            if (!blank) raw.push(owner(oldl, oldSpans));
            oldl++;
          }
        }
      }
      hits = sortedUnique(raw);
    }
    if (hasAll(hits)) return ["ALL"];
    const out: string[] = [];
    for (const name of hits) {
      // In both versions, or the change is a new or a removed function.
      if (!newSpans.some((s) => s.name === name) || !oldSpans.some((s) => s.name === name)) return [...out, "ALL"];
      out.push(name);
    }
    return out;
  };

  const mappedAll = input.mapped?.all ?? [];

  // `_shell_caller_filters <path>`: what a script that calls a changed function needs: the project map's answer when it names the
  // path, the built-in rules otherwise.
  const callerFilters = async (f: string): Promise<string[]> => {
    let decision = "?";
    for (const line of mappedAll) {
      const cols = line.split("\t");
      if (cols[0] === f) {
        decision = cols[1] ?? "";
        break;
      }
    }
    if (decision === "") decision = "?";
    if (decision === "?") return builtinFilters(f, false);
    if (decision === "-") return [];
    return words(decision);
  };

  // `_shell_function_filters <file>`: the tests a script with no test file of its own reaches, found through the functions the
  // change edited and their callers. The edited functions are looked up by word in every other script (not the tests); each
  // function that mentions one joins the set, until no new function joins (twenty rounds at most, past which it is ALL).
  const functionFilters = async (f: string): Promise<string[]> => {
    const names = await changedFunctions(f);
    if (hasAll(names)) return ["ALL"];
    if (names.length === 0) return [];
    const scripts = (await allScripts()).filter((s) => !s.startsWith("tests/"));
    const texts = scripts.map((s) => {
      const t = vfs.readText(at(s)) ?? "";
      return t === "" ? [] : (t.endsWith("\n") ? t.slice(0, -1) : t).split("\n");
    });
    let seen = names;
    let found: string[] = [];
    let depth = 0;
    for (;;) {
      const pat = new RegExp(`(^|[^A-Za-z0-9_])(${seen.join("|")})([^A-Za-z0-9_]|$)`);
      // One pass over every script: the files that mention a name, and the functions that do.
      const hitFiles: string[] = [];
      const fns: string[] = [];
      let one = false;
      scripts.forEach((s, i) => {
        let fn = "";
        let hit = false;
        for (const line of texts[i] as string[]) {
          if (FN_START.test(line) && fn === "") {
            fn = fnName(line);
            // A one-line function ends where it starts.
            one = ONE_LINE.test(line);
          }
          if (pat.test(line)) {
            hit = true;
            if (fn !== "") fns.push(fn);
          }
          if (line.startsWith("}") || one) {
            fn = "";
            one = false;
          }
        }
        if (hit) hitFiles.push(s);
      });
      found = sortedUnique(hitFiles);
      const next = sortedUnique([...seen, ...fns]);
      if (next.join("\n") === sortedUnique(seen).join("\n")) break;
      depth++;
      if (depth >= 20) return ["ALL"];
      seen = next;
    }
    // No script but its own mentions the edited functions: a call by a computed name, or only by a test. Nobody can say what
    // reaches it, so no test is named — ALL, never a pass that ran nothing.
    if (found.filter((s) => s !== f).length === 0) return ["ALL"];
    const out: string[] = [];
    for (const s of found) if (s !== f) out.push(...(await callerFilters(s)));
    return out;
  };

  // `_shell_builtin_filters <path> [scan|noscan]`: the profile's own answer for one path, true for any project: a tests/run.sh
  // filter per line, ALL for "run everything", nothing when the path cannot affect a test. Anything specific to one project's
  // layout belongs in its map, never here.
  const builtinFilters = async (f: string, scan = true): Promise<string[]> => {
    // Documentation, knowledge and plans carry no shell behaviour.
    if (f.endsWith(".md") || f.startsWith("docs/") || f.startsWith(".ai/knowledge/") || f.startsWith(".ai/workspace/") || f.startsWith(".ai/specs/")) return [];
    // Linter configuration changes lint verdicts, not tests (see shellcheck).
    if (f === ".shellcheckrc" || f.endsWith("/.shellcheckrc")) return [];
    // The harness itself: any change to it can affect every test.
    if (f === "tests/run.sh" || f.startsWith("tests/lib/")) return ["ALL"];
    // A test file tests its own command.
    if (f.startsWith("tests/") && f.endsWith(".t.sh") && f.length >= "tests/.t.sh".length) {
      return [`${f.slice("tests/".length, f.length - ".t.sh".length)}::`];
    }
    // A script maps to the test file named after it, when there is one.
    if (f.endsWith(".sh")) {
      const file = f.slice(f.lastIndexOf("/") + 1);
      const base = file.slice(0, file.length - ".sh".length);
      if (vfs.isFile(at(`tests/${base}.t.sh`))) return [`${base}::`];
      return scan ? functionFilters(f) : ["ALL"];
    }
    return ["ALL"];
  };

  // `_shell_test_filters`: every changed path mapped to tests/run.sh filters. With a project map, `jig verify` has already decided
  // each path (`<path><TAB><decision>`); `?` means the map had no line for it and the built-in rules answer.
  const testFilters = async (): Promise<string[]> => {
    const out: string[] = [];
    if (input.mapped !== undefined) {
      for (const line of input.mapped.changed) {
        const tab = line.indexOf("\t");
        const f = tab < 0 ? line : line.slice(0, tab);
        const decision = tab < 0 ? "" : line.slice(tab + 1).replace(/^\t+|\t+$/g, "");
        if (f === "") continue;
        if (decision === "?") out.push(...(await builtinFilters(f)));
        else if (decision !== "-") out.push(...words(decision));
      }
      return out;
    }
    for (const f of changedFiles) if (f !== "") out.push(...(await builtinFilters(f)));
    return out;
  };

  // `_shell_trim_ci`: with `verify.full_run: ci` an ALL that sits beside filters is dropped and the filters run here; an ALL alone
  // is not run either. Sets `ciFull` under `ci`, and `ciLeft` when an ALL was dropped.
  let ciLeft = false;
  let ciFull = false;
  const trimCi = (filters: string[]): string[] => {
    ciLeft = false;
    ciFull = false;
    if (!fullRunCi) return filters;
    ciFull = true;
    if (!hasAll(filters)) return filters;
    const rest = filters.filter((l) => l !== "ALL" && l !== "");
    if (rest.length === 0) return filters;
    ciLeft = true;
    return rest;
  };

  // `_shell_test_names`: the tests tests/run.sh would discover, as `<file>::<function>`, read from the text, never by sourcing.
  const listedTests = (): ListedTests => {
    const out: string[] = [];
    let hidden = false;
    for (const e of vfs.dirEntries(at("tests"))) {
      if (e.name.startsWith(".") || !e.name.endsWith(".t.sh") || !vfs.isFile(at(`tests/${e.name}`))) continue;
      const base = e.name.slice(0, e.name.length - ".t.sh".length);
      const text = vfs.readText(at(`tests/${e.name}`)) ?? "";
      const names = new Set<string>();
      for (const line of text.split("\n")) {
        let m = /^[ \t\r\v\f]*(function[ \t\r\v\f]+)?(test_[A-Za-z0-9_]*)[ \t\r\v\f]*\(\).*/.exec(line);
        if (m !== null) {
          names.add(m[2] as string);
          continue;
        }
        m = /^[ \t\r\v\f]*function[ \t\r\v\f]+(test_[A-Za-z0-9_]*)[ \t\r\v\f]*(\{.*)?$/.exec(line);
        if (m !== null) names.add(m[1] as string);
      }
      for (const n of names) out.push(`${base}::${n}`);
      hidden ||= hiddenTests(text, names);
    }
    return { names: out, hidden };
  };

  // What tests/run.sh is started with for the changed paths, for the plan and the run alike: `["ALL"]` with the reason, no filter,
  // or the filters, one start each. A filter that selects no test is not a narrowing: tests/run.sh answers "no test matched" and
  // exits 1. Such a filter runs the full set. A substring, as tests/run.sh selects.
  const settledFilters = async (): Promise<{ filters: string[]; reason: string }> => {
    const filters = trimCi(sortedUnique(await testFilters()));
    if (hasAll(filters)) return { filters: ["ALL"], reason: "not narrowable" };
    if (filters.length === 0) return { filters, reason: "" };
    const tests = listedTests();
    const missing = filters.find((f) => !tests.names.some((n) => n.includes(f)));
    if (missing !== undefined) return { filters: ["ALL"], reason: `filter '${missing}' selects no tests` };
    return { filters: distinctFilters(filters, tests), reason: "" };
  };

  const shellcheckrcChanged = (): boolean => scoped && changedFiles.some((f) => /(^|\/)\.shellcheckrc$/.test(f));
  const runnable = (): boolean => vfs.isExecutableFile(at("tests/run.sh"));

  // --- shellcheck --------------------------------------------------------------

  if (p.explain) {
    // Every lint call is `narrowed`, one script each; the first script stands for the check here.
    if (lintCovered) {
      // another profile's check
    } else if (!(await p.have("shellcheck"))) {
      p.plan(LINT_LABEL, "skip", "shellcheck not found");
    } else if (shellcheckrcChanged()) {
      const scripts = await allScripts();
      if (scripts.length === 0) p.plan(LINT_LABEL, "skip", "no shell scripts found");
      else if (p.checkCmd("lint", LINT_LABEL, "narrowed", ["shellcheck"], [scripts[0] as string])) p.planFull(LINT_LABEL, ".shellcheckrc changed; whole script set");
    } else if (scoped) {
      const scripts = changedScripts();
      if (scripts.length === 0) p.plan(LINT_LABEL, "skip", "no changed shell scripts");
      else if (p.checkCmd("lint", LINT_LABEL, "narrowed", ["shellcheck"], [scripts[0] as string])) p.plan(LINT_LABEL, "filtered", `changed scripts: ${scripts.join(",")}`);
    } else {
      const scripts = await allScripts();
      if (scripts.length === 0) p.plan(LINT_LABEL, "skip", "no shell scripts found");
      else if (p.checkCmd("lint", LINT_LABEL, "narrowed", ["shellcheck"], [scripts[0] as string])) p.plan(LINT_LABEL, "full", "full script set");
    }

    if (testsCovered) {
      // another profile's check
    } else if (!runnable()) {
      p.plan(TESTS_LABEL, "skip", "not found or not executable");
    } else if (!scoped) {
      if (p.checkCmd("tests", TESTS_LABEL, "full", ["tests/run.sh"])) p.plan(TESTS_LABEL, "full", "full scope");
    } else {
      const { filters } = await settledFilters();
      if (hasAll(filters)) {
        if (p.checkCmd("tests", TESTS_LABEL, "full", ["tests/run.sh"])) p.planFull(TESTS_LABEL, "changed paths require the full set");
      } else if (filters.length === 0) {
        p.planSelection(TESTS_LABEL, filters, "test filters");
      } else if (p.checkCmd("tests", TESTS_LABEL, "narrowed", ["tests/run.sh"], [filters[0] as string])) {
        p.planSelection(TESTS_LABEL, filters, ciLeft ? "test filters, full set left to CI" : "test filters");
      }
    }
    return p.exit(0);
  }

  if (lintCovered) {
    // another profile's check
  } else if (await p.have("shellcheck")) {
    // Every shellcheck verdict names the version that produced it: rule sets move between releases, so the same tree honestly
    // passes on one machine and fails on another. Reported, never enforced, and a version probe never fails the check it annotates.
    const probe = await p.ask(["shellcheck", "--version"]);
    let scVersion = "";
    for (const line of probe.stdout.split("\n")) {
      if (line.startsWith("version: ")) {
        scVersion = line.slice("version: ".length);
        break;
      }
    }
    if (scVersion === "") scVersion = "unknown";

    // A changed .shellcheckrc changes the verdict for every script, not only the changed ones, so it widens the lint to the
    // whole tree; under `verify.full_run: ci` the whole script set is CI's, as the full set of tests is.
    const scWide = shellcheckrcChanged();
    const scCi = scWide && fullRunCi;
    const list = scCi ? [] : scoped && !scWide ? changedScripts() : await allScripts();

    let scChecked = 0;
    let scFailed = false;
    // Set when the check table cannot build the lint command line: `checkCmd` has printed the check's fail line, and no verdict
    // follows it.
    let scTable = false;
    for (const f of list) {
      if (f === "") continue;
      scChecked++;
      const cmd = p.checkCmd("lint", LINT_LABEL, "narrowed", ["shellcheck"], [f]);
      if (cmd === undefined) {
        scTable = true;
        break;
      }
      if ((await p.exec(cmd)) !== 0) scFailed = true;
    }

    if (scTable) {
      // the table's fail line was printed
    } else if (scCi) {
      p.line(`shell: ${LINT_LABEL}: skip (scope: .shellcheckrc changed; whole script set, full set left to CI)`);
    } else if (scChecked === 0) {
      if (scoped && !scWide) p.line(`shell: ${LINT_LABEL}: skip (scope: no changed shell scripts)`);
      else p.line(`shell: ${LINT_LABEL}: skip (no shell scripts found)`);
    } else {
      ranAny = true;
      if (scFailed) {
        p.line(`shell: ${LINT_LABEL}: fail (shellcheck ${scVersion})`);
        status = 1;
      } else if (scWide) {
        p.line(`shell: ${LINT_LABEL}: pass (shellcheck ${scVersion}, scope: .shellcheckrc changed, whole tree)`);
      } else if (scoped) {
        p.line(`shell: ${LINT_LABEL}: pass (shellcheck ${scVersion}, scope: ${scChecked} files)`);
      } else {
        p.line(`shell: ${LINT_LABEL}: pass (shellcheck ${scVersion})`);
      }
    }
  } else {
    p.line(`shell: ${LINT_LABEL}: skip (shellcheck not found)`);
  }

  // --- tests/run.sh ------------------------------------------------------------

  // The suite gets the scope it ran for (JIG_VERIFY_SCOPE, JIG_VERIFY_FILES), as 0.51.2's verify.sh gave it, and tests/run.sh drops
  // them for each test. What only the decision needed is not inherited. Under an environment nothing is handed on: its prefix
  // carries neither the host's environment nor its paths.
  const suiteUnset = ["JIG_VERIFY_BASE", "JIG_VERIFY_FULL_RUN", "JIG_VERIFY_MAPPED_ALL"];

  if (testsCovered) {
    // another profile's check
  } else if (runnable()) {
    // The list of changed files for the suite, made when tests/run.sh is about to run and removed after.
    let listFile: string | undefined;
    const suiteSet = (): Record<string, string> => {
      if (host.exec !== undefined) return {};
      if (listFile === undefined) {
        // A list that cannot be made fails the run, as the compatibility path does (profile-run.ts runCompat): a suite started
        // without it would read as a narrowed pass that checked nothing.
        listFile = vfs.makeTempText(host.tmpDir, "jig-verify-files", changedFiles.map((c) => `${c}\n`).join(""));
        if (listFile === undefined) throw new Error("verify: cannot create temporary file");
      }
      return { JIG_VERIFY_SCOPE: "changed", JIG_VERIFY_FILES: listFile };
    };
    if (scoped) {
      try {
        const { filters, reason } = await settledFilters();
        const full = hasAll(filters);

        if (full && ciFull) {
          p.line(`shell: ${TESTS_LABEL}: skip (scope: ${reason}, full set left to CI)`);
        } else if (full) {
          ranAny = true;
          const cmd = p.checkCmd("tests", TESTS_LABEL, "full", ["tests/run.sh"]);
          if (cmd !== undefined) testsVerdict(await p.exec(cmd, suiteUnset, suiteSet()), `scope: ${reason}, ran full set`);
        } else if (filters.length === 0) {
          p.line(`shell: ${TESTS_LABEL}: skip (scope: no changed file maps to a test)`);
        } else {
          ranAny = true;
          let worst = 0;
          let table = false;
          for (const filter of filters) {
            // One narrowed command line per filter. A table that cannot build it has printed the check's fail line: stop, and
            // print no verdict.
            const cmd = p.checkCmd("tests", TESTS_LABEL, "narrowed", ["tests/run.sh"], [filter]);
            if (cmd === undefined) {
              table = true;
              break;
            }
            const rc = await p.exec(cmd, suiteUnset, suiteSet());
            // The worst answer of the filters decides, and "did not finish" is worse than "failed".
            if (rc >= 128 || rc === 3) worst = rc;
            else if (rc !== 0 && worst === 0) worst = 1;
          }
          if (table) {
            // the table's fail line was printed
          } else if (ciLeft) {
            testsVerdict(worst, `scope: ${filters.length} filters, full set left to CI`);
          } else {
            testsVerdict(worst, `scope: ${filters.length} filters`);
          }
        }
      } finally {
        if (listFile !== undefined) vfs.removeFile(listFile);
      }
    } else {
      ranAny = true;
      const cmd = p.checkCmd("tests", TESTS_LABEL, "full", ["tests/run.sh"]);
      if (cmd !== undefined) testsVerdict(await p.exec(cmd), "");
    }
  } else {
    p.line(`shell: ${TESTS_LABEL}: skip (not found or not executable)`);
  }

  // A check the table could not build was reported as a fail by `checkCmd`.
  if (p.failed) {
    status = 1;
    ranAny = true;
  }

  if (incomplete) return p.exit(3);
  if (!ranAny) return p.exit(2);
  return p.exit(status);
};
