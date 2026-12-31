// Which of the project's own fast checks one edited file gets (the edit hook, core/editcheck/hook.ts).
//
// The stack is the file's, found from the nearest manifest walking up from the file to the project root, not from the
// `profiles:` the project activated: a sub-package (`next/ts` with its own package.json) is checked though the root activates
// no node profile. The profiles still give the verdict its tool and its arguments: the tool is the project's own
// (`node_modules/.bin`, `vendor/bin`, the Python environment, `.cmd` and `.exe` probed by what exists, never by OS name:
// adr-20260918-profiles-narrow-per-check-with-project-tools; shellcheck from PATH as the shell profile has it), and the
// arguments are the narrowed ones of the profile's check table with the project's layers over it (core/verify/profiles.ts).
// A project that does not have the profile installed gets the stock arguments, which are the ones the profiles ship.
//
// Where the checks run in an environment (core/editcheck/container.ts), a check is named for it: the tool from the check's own
// folder, by the one name a POSIX environment runs (no `.cmd` or `.exe`), `tsconfig.json` by that name, nothing of this
// machine's `$VIRTUAL_ENV` or PATH. That the project has the tool and its configuration is still asked of the files here.
//
// Only checks that take one file, and tsc and mypy, which take the project and whose output is cut down to the file
// (core/editcheck/filter.ts). Never a test, never a check that rewrites the file.

import type { JigCtx } from "../context.ts";
import { toolOnPath } from "../exec.ts";
import { paths } from "../os/paths.ts";
import type { PathRules } from "../os/paths.ts";
import * as vfs from "../storage/verify-files.ts";
import { Profiles } from "../verify/profiles.ts";

/** What a check's output is cut down to before it is shown: the diagnostics of the edited file. */
export type Filter = "tsc" | "mypy";

/** One check of one edited file: a tool of the project's, its arguments, and where it runs. */
export interface Check {
  /** The check's name in the message and in the memory of slow checks: `eslint`, `prettier`, `tsc`, `phpstan`, `pint`, `ruff`, `ruff format`, `mypy`, `shellcheck`. */
  readonly id: string;
  /** The directory it runs in: the manifest's (the project root for shell). */
  readonly dir: string;
  /** What is started: the path of the project's tool, or a name on PATH. */
  readonly exe: string;
  /** In an environment, where more than `exe` may be the tool: the candidates in order, the first that runs there. */
  readonly candidates?: readonly string[];
  readonly args: readonly string[];
  /** The command line as the message shows it: the tool relative to the project root. */
  readonly shown: string;
  /** Whether an exit status means the file failed the check (anything else: the tool did not do its job, which is silent). */
  readonly fails: (code: number) => boolean;
  /** Set for a check that looks at the whole project: only the file's diagnostics count. */
  readonly filter?: Filter;
}

const JS_EXTS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
const TS_EXTS = ["ts", "tsx", "mts", "cts"];
const DOC_EXTS = ["md", "mdx", "rst"];

/** The file's extension without the dot, lower case; "" for none. */
function extOf(file: string): string {
  const base = file.slice(file.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/** Whether `file` (under `root`) is documentation or Jig's own state: nothing to check there. */
export function isDocument(root: string, file: string, rules: PathRules = paths): boolean {
  const rel = rules.relTo(root, file) ?? "";
  return rel.startsWith(".ai/") || DOC_EXTS.includes(extOf(file));
}

/** The directories from `start` up to `root`, both included, the nearest first. */
function ascend(start: string, root: string, rules: PathRules): string[] {
  const out: string[] = [];
  let dir = start;
  for (;;) {
    out.push(dir);
    if (rules.same(dir, root)) return out;
    const up = rules.dirname(dir);
    if (up === dir || !rules.inside(root, up)) return out;
    dir = up;
  }
}

/** The nearest directory from the file's up to the root that holds one of `names`; undefined when none does. */
function nearest(file: string, root: string, names: readonly string[], rules: PathRules): string | undefined {
  for (const dir of ascend(rules.dirname(file), root, rules)) {
    if (names.some((n) => vfs.isFile(`${dir}/${n}`))) return dir;
  }
  return undefined;
}

/** The stock arguments of the checks Jig's profiles ship, taken where the project has no installed profile or no row for the role. */
const STOCK: Readonly<Record<string, string>> = {
  "node.lint": "{selection}",
  "php.static": "analyse --no-progress {selection}",
  "php.style": "--test {selection}",
  "python.lint": "check {selection}",
  "python.typecheck": "{selection}",
  "shell.lint": "-s bash -e SC1091 {selection}",
};

/**
 * The narrowed arguments of the check `role` of the profile `profile` with `{selection}` replaced by `selection`: from the
 * installed profile's check table with the layers over it (`Profiles.merged`), the stock ones where the profile is not installed
 * or declares no table. Undefined when a layer dropped the check: the project does not want it.
 */
function narrowedArgs(ctx: JigCtx, profile: string, role: string, selection: string): string[] | undefined {
  const profiles = new Profiles(ctx, () => undefined);
  const dir = `${profiles.installedDir()}/${profile}`;
  let value = STOCK[`${profile}.${role}`] ?? "{selection}";
  if (vfs.isDir(dir)) {
    const stack = profiles.stack([]);
    const rows = profiles.merged(dir, "error" in stack ? [] : stack.edges);
    if (rows.some((r) => r.role === role && r.field === "drop")) return undefined;
    const row = rows.find((r) => r.role === role && r.field === "narrowed");
    if (row !== undefined) value = row.value;
  }
  if (value === "[]") return [];
  return value
    .split(/[ \t]+/)
    .filter((w) => w !== "")
    .map((w) => (w === "{selection}" ? selection : w));
}

/** The names a tool may have: on this machine, probed by what exists; in an environment, the plain one alone. */
const HOST_SUFFIXES = ["", ".cmd", ".bat", ".exe"];
const ENVIRONMENT_SUFFIXES = [""];

/** `<dir>/<sub>/<name>` with one of `suffixes`; undefined when the tool is not there. */
function binIn(dir: string, sub: string, name: string, suffixes: readonly string[]): string | undefined {
  for (const s of suffixes) if (vfs.isFile(`${dir}/${sub}/${name}${s}`)) return `${dir}/${sub}/${name}${s}`;
  return undefined;
}

/** A node tool of the package: `node_modules/.bin/<name>` of the package's directory or of one above it up to the root (hoisting). */
function nodeBin(pkgDir: string, root: string, name: string, rules: PathRules, suffixes: readonly string[]): string | undefined {
  for (const dir of ascend(pkgDir, root, rules)) {
    const found = binIn(dir, "node_modules/.bin", name, suffixes);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Whether any directory from the package's up to the root holds one of `files`, or the package's `package.json` names `key`. */
function hasConfig(pkgDir: string, root: string, files: readonly string[], key: string, rules: PathRules): boolean {
  for (const dir of ascend(pkgDir, root, rules)) {
    if (files.some((f) => vfs.isFile(`${dir}/${f}`))) return true;
  }
  const pkg = vfs.readText(`${pkgDir}/package.json`);
  return pkg !== undefined && new RegExp(`"${key}"[ \\t\\r\\n]*:`).test(pkg);
}

const ESLINT_CONFIGS = [
  "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts",
  ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yaml", ".eslintrc.yml",
];
const PRETTIER_CONFIGS = [
  ".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.json5", ".prettierrc.js", ".prettierrc.cjs",
  ".prettierrc.mjs", ".prettierrc.toml", "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs", "prettier.config.ts",
];

/** A relative file named to a tool: one that starts with `-` would be read as an option, so it is `./`-prefixed. */
export function fileArg(rel: string): string {
  return rel.startsWith("-") ? `./${rel}` : rel;
}

/** The check's command line as the message shows it: the tool relative to the project root, then the arguments. */
function shownLine(root: string, exe: string, args: readonly string[], rules: PathRules): string {
  const rel = rules.relTo(root, exe);
  return [rel === undefined || rel === "" ? exe : rel, ...args].join(" ");
}

/** A check of `tools`, the files of the tool on this machine or names on the environment's PATH; `args` as given to it. */
function check(ctx: JigCtx, rules: PathRules, inEnvironment: boolean, c: Omit<Check, "exe" | "shown" | "candidates">, tools: readonly string[], shownArgs: readonly string[] = c.args): Check {
  const first = tools[0] as string;
  const shown = shownLine(ctx.root, first, shownArgs, rules);
  if (!inEnvironment) return { ...c, exe: first, shown };
  const named = tools.map((t) => (rules.isAbsolute(t) ? rules.relative(c.dir, t) : t));
  return { ...c, exe: named[0] as string, ...(named.length > 1 ? { candidates: named } : {}), shown };
}

/** Exit status 1 only: what eslint, prettier, phpstan, pint, ruff and mypy answer for findings; 2 and above is the tool's own trouble. */
const ONE = (code: number): boolean => code === 1;

/** The checks of a TypeScript or JavaScript file: eslint, prettier, tsc. */
function nodeChecks(ctx: JigCtx, file: string, pkgDir: string, rules: PathRules, inEnvironment: boolean): Check[] {
  const root = ctx.root;
  const rel = fileArg(rules.relTo(pkgDir, file) ?? file);
  const suffixes = inEnvironment ? ENVIRONMENT_SUFFIXES : HOST_SUFFIXES;
  const out: Check[] = [];
  const eslint = nodeBin(pkgDir, root, "eslint", rules, suffixes);
  if (eslint !== undefined && hasConfig(pkgDir, root, ESLINT_CONFIGS, "eslintConfig", rules)) {
    const args = narrowedArgs(ctx, "node", "lint", rel);
    if (args !== undefined) out.push(check(ctx, rules, inEnvironment, { id: "eslint", dir: pkgDir, args, fails: ONE }, [eslint]));
  }
  const prettier = nodeBin(pkgDir, root, "prettier", rules, suffixes);
  if (prettier !== undefined && hasConfig(pkgDir, root, PRETTIER_CONFIGS, "prettier", rules)) {
    out.push(check(ctx, rules, inEnvironment, { id: "prettier", dir: pkgDir, args: ["--check", rel], fails: ONE }, [prettier]));
  }
  if (TS_EXTS.includes(extOf(file))) {
    const tsDir = nearest(file, root, ["tsconfig.json"], rules);
    const tsc = tsDir === undefined ? undefined : nodeBin(tsDir, root, "tsc", rules, suffixes);
    if (tsDir !== undefined && tsc !== undefined) {
      const args = ["--noEmit", "-p", inEnvironment ? "tsconfig.json" : `${tsDir}/tsconfig.json`, "--pretty", "false"];
      out.push(check(ctx, rules, inEnvironment, { id: "tsc", dir: tsDir, args, fails: (c) => c !== 0, filter: "tsc" }, [tsc], ["--noEmit", "-p", "tsconfig.json"]));
    }
  }
  return out;
}

/** The checks of a PHP file: phpstan when the project has its configuration, pint. */
function phpChecks(ctx: JigCtx, file: string, dir: string, rules: PathRules, inEnvironment: boolean): Check[] {
  const rel = fileArg(rules.relTo(dir, file) ?? file);
  const suffixes = inEnvironment ? ENVIRONMENT_SUFFIXES : HOST_SUFFIXES;
  const out: Check[] = [];
  const phpstan = binIn(dir, "vendor/bin", "phpstan", suffixes);
  if (phpstan !== undefined && (vfs.isFile(`${dir}/phpstan.neon`) || vfs.isFile(`${dir}/phpstan.neon.dist`))) {
    const args = narrowedArgs(ctx, "php", "static", rel);
    if (args !== undefined) out.push(check(ctx, rules, inEnvironment, { id: "phpstan", dir, args, fails: ONE }, [phpstan]));
  }
  const pint = binIn(dir, "vendor/bin", "pint", suffixes);
  if (pint !== undefined) {
    const args = narrowedArgs(ctx, "php", "style", rel);
    if (args !== undefined) out.push(check(ctx, rules, inEnvironment, { id: "pint", dir, args, fails: ONE }, [pint]));
  }
  return out;
}

/**
 * The candidates for a tool of the project's Python environment, the first that may be it first. On this machine:
 * `$VIRTUAL_ENV`, then `.venv/` and `venv/`, `bin/` and `Scripts/` both probed. In an environment, as `jig verify` picks it
 * (core/verify/profiles/python.ts): `.venv/bin` and `venv/bin` of the project's, then the name on the environment's PATH.
 */
function pythonTool(ctx: JigCtx, dir: string, name: string, rules: PathRules, inEnvironment: boolean): string[] {
  if (inEnvironment) return [...[".venv", "venv"].map((env) => `${dir}/${env}/bin/${name}`).filter((f) => vfs.isFile(f)), name];
  const virtualEnv = ctx.env["VIRTUAL_ENV"] ?? "";
  const envs = [virtualEnv === "" ? "" : rules.isAbsolute(rules.fromOs(virtualEnv)) ? rules.fromOs(virtualEnv) : `${dir}/${virtualEnv}`, `${dir}/.venv`, `${dir}/venv`];
  for (const env of envs) {
    if (env === "") continue;
    for (const b of ["bin", "Scripts"]) {
      const found = binIn(env, b, name, HOST_SUFFIXES);
      if (found !== undefined) return [found];
    }
  }
  return [];
}

/** Whether the project configures mypy: `[tool.mypy]` in pyproject.toml, `[mypy]` in setup.cfg, or a mypy.ini. */
function hasMypyConfig(dir: string): boolean {
  if (vfs.isFile(`${dir}/mypy.ini`) || vfs.isFile(`${dir}/.mypy.ini`)) return true;
  const pyproject = vfs.readText(`${dir}/pyproject.toml`);
  if (pyproject !== undefined && /^\[tool\.mypy[\].]/m.test(pyproject)) return true;
  const cfg = vfs.readText(`${dir}/setup.cfg`);
  return cfg !== undefined && /^\[mypy[\]:]/m.test(cfg);
}

/** The checks of a Python file: ruff (lint, and the format check, which never rewrites), mypy when the project configures it. */
function pythonChecks(ctx: JigCtx, file: string, dir: string, rules: PathRules, inEnvironment: boolean): Check[] {
  const rel = fileArg(rules.relTo(dir, file) ?? file);
  const out: Check[] = [];
  const ruff = pythonTool(ctx, dir, "ruff", rules, inEnvironment);
  if (ruff.length > 0) {
    const args = narrowedArgs(ctx, "python", "lint", rel);
    if (args !== undefined) out.push(check(ctx, rules, inEnvironment, { id: "ruff", dir, args, fails: ONE }, ruff));
    out.push(check(ctx, rules, inEnvironment, { id: "ruff format", dir, args: ["format", "--check", rel], fails: ONE }, ruff));
  }
  const mypy = pythonTool(ctx, dir, "mypy", rules, inEnvironment);
  if (mypy.length > 0 && hasMypyConfig(dir)) {
    const args = narrowedArgs(ctx, "python", "typecheck", rel);
    if (args !== undefined) out.push(check(ctx, rules, inEnvironment, { id: "mypy", dir, args, fails: ONE, filter: "mypy" }, mypy));
  }
  return out;
}

/** Whether the file is a shell script: `.sh`, `.bash`, or no extension and a `sh` or `bash` shebang. */
function isShell(file: string): boolean {
  const ext = extOf(file);
  if (/^(ba)?sh$/.test(ext)) return true;
  if (ext !== "") return false;
  const head = (vfs.readText(file) ?? "").split("\n", 1)[0] ?? "";
  return /^#!\s*\S*\/(env\s+(-\S+\s+)*)?(ba)?sh(\s|$)/.test(head);
}

/** The shellcheck of a shell script, from PATH as the shell profile asks it: this machine's, or the environment's own. */
function shellChecks(ctx: JigCtx, file: string, rules: PathRules, inEnvironment: boolean): Check[] {
  const root = ctx.root;
  if (!inEnvironment && !toolOnPath("shellcheck", ctx.env)) return [];
  const args = narrowedArgs(ctx, "shell", "lint", fileArg(rules.relTo(root, file) ?? file));
  if (args === undefined) return [];
  return [{ id: "shellcheck", dir: root, exe: "shellcheck", args, shown: ["shellcheck", ...args].join(" "), fails: ONE }];
}

/**
 * The checks the file gets: by its extension and the nearest manifest, each from the project's own tools. Nothing for a stack
 * the hook does not know, a file with no manifest above it, and a check the project has no tool or no configuration for.
 */
export function planChecks(ctx: JigCtx, file: string, rules: PathRules = paths, inEnvironment = false): Check[] {
  const root = ctx.root;
  const ext = extOf(file);
  if (JS_EXTS.includes(ext)) {
    const pkgDir = nearest(file, root, ["package.json"], rules);
    return pkgDir === undefined ? [] : nodeChecks(ctx, file, pkgDir, rules, inEnvironment);
  }
  if (ext === "php") {
    const dir = nearest(file, root, ["composer.json"], rules);
    return dir === undefined ? [] : phpChecks(ctx, file, dir, rules, inEnvironment);
  }
  if (ext === "py") {
    const dir = nearest(file, root, ["pyproject.toml", "setup.cfg", "setup.py", "requirements.txt"], rules);
    return dir === undefined ? [] : pythonChecks(ctx, file, dir, rules, inEnvironment);
  }
  if (isShell(file)) return shellChecks(ctx, file, rules, inEnvironment);
  return [];
}
