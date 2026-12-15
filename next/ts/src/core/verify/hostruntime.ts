// Does the host's runtime match what the project asks for (scripts/lib/hostruntime.sh; adr-20261001-checks-run-where-the-project-runs).
// Asked by `jig verify --explain` when the checks run on this machine. What a project asks for is read from the file its own tool
// reads: php from composer.json `require.php`, node from package.json `engines.node`, python from `.python-version`. The constraint
// forms understood are the common ones (^ ~ >= > <= < = and a bare version, x/* wildcards, comparators joined by a space or a
// comma, alternatives joined by | or ||); anything else is "could not compare", never a quiet ok.

import type { JigCtx } from "../context.ts";
import { programOnPath, text } from "../exec.ts";
import type { ExecCmd } from "../exec.ts";
import { paths } from "../os/paths.ts";
import * as vfs from "../storage/verify-files.ts";

interface Parsed {
  a: number;
  b: number;
  c: number;
  /** How many numeric parts were written. */
  n: number;
  wild: boolean;
}

/** `_hr_parse`: a version or a partial one; undefined when it is not of that shape. */
export function hrParse(v0: string): Parsed | undefined {
  const v = v0.replace(/^v/, "");
  const r: Parsed = { a: 0, b: 0, c: 0, n: 0, wild: false };
  if (v === "*" || v === "x" || v === "X") return { ...r, wild: true };
  if (v === "" || /[^0-9.xX*]/.test(v)) return undefined;
  if (v.startsWith(".") || v.includes("..") || v.endsWith(".")) return undefined;
  for (const part of v.split(".")) {
    if (r.wild) return undefined;
    if (part === "*" || part === "x" || part === "X") {
      r.wild = true;
      continue;
    }
    if (part === "" || /[^0-9]/.test(part)) return undefined;
    r.n++;
    if (r.n === 1) r.a = Number(part);
    else if (r.n === 2) r.b = Number(part);
    else if (r.n === 3) r.c = Number(part);
    else return undefined;
  }
  return r;
}

/** `_hr_range`: the comparator as [low (inclusive), high (exclusive)], "" for unbounded; undefined when it cannot be read. */
export function hrRange(op: string, version: string, mode: string): [string, string] | undefined {
  const p = hrParse(version);
  if (p === undefined) return undefined;
  const { a, b, c, n } = p;
  const full = `${a}.${b}.${c}`;
  if (p.wild) {
    if (op !== "" && op !== "=") return undefined;
    if (n === 0) return ["", ""];
    if (n === 1) return [`${a}.0.0`, `${a + 1}.0.0`];
    if (n === 2) return [`${a}.${b}.0`, `${a}.${b + 1}.0`];
    return undefined;
  }
  switch (op) {
    case "^": {
      let hi: string;
      if (a > 0) hi = `${a + 1}.0.0`;
      else if (n === 1) hi = "1.0.0";
      else if (b > 0) hi = `0.${b + 1}.0`;
      else if (n === 2) hi = "0.1.0";
      else hi = `0.0.${c + 1}`;
      return [full, hi];
    }
    case "~":
      return [full, n === 1 || (n === 2 && mode === "composer") ? `${a + 1}.0.0` : `${a}.${b + 1}.0`];
    case ">=":
      return [full, ""];
    case "<":
      return ["", full];
    case ">":
    case "<=":
      if (n !== 3) return undefined;
      return op === ">" ? [`${a}.${b}.${c + 1}`, ""] : ["", `${a}.${b}.${c + 1}`];
    case "":
    case "=":
      if (n === 3 || mode === "composer") return [full, `${a}.${b}.${c + 1}`];
      if (n === 2) return [full, `${a}.${b + 1}.0`];
      return [full, `${a + 1}.0.0`];
    default:
      return undefined;
  }
}

/** `jig_version_lt`: a numeric comparison of the first three dot-separated parts. */
function versionLt(x: string, y: string): boolean {
  if (!/^[0-9]/.test(x)) return true;
  const xs = x.split(".");
  const ys = y.split(".");
  for (let i = 0; i < 3; i++) {
    const av = Number(xs[i] === undefined || xs[i] === "" ? "0" : xs[i]);
    const bv = Number(ys[i] === undefined || ys[i] === "" ? "0" : ys[i]);
    if (Number.isNaN(av) || Number.isNaN(bv)) continue;
    if (av < bv) return true;
    if (av > bv) return false;
  }
  return false;
}

/** `_hr_satisfies`: 0 when the host version meets the constraint, 1 when it does not, 2 when the constraint cannot be judged. */
export function hrSatisfies(host0: string, constraint: string, mode: string): 0 | 1 | 2 {
  const hp = hrParse(host0);
  if (hp === undefined || hp.wild || hp.n < 1) return 2;
  const host = `${hp.a}.${hp.b}.${hp.c}`;
  if (` ${constraint} `.includes(" - ")) return 2;
  const words = constraint.replaceAll("|", "\n").replaceAll(",", " ").replace(/([<>=^~])[ \t\n\v\f\r]+/g, "$1");
  let anyalt = false;
  let anyunknown = false;
  let anytrue = false;
  for (const alt of words.split("\n")) {
    const toks = alt.split(/[ \t]+/).filter((t) => t !== "");
    if (toks.length === 0) continue;
    anyalt = true;
    let altfalse = false;
    let altunknown = false;
    for (const tok of toks) {
      const i = tok.search(/[0-9vxX*]/);
      const op = i < 0 ? tok : tok.slice(0, i);
      const ver = tok.slice(op.length);
      if (!["", "=", "^", "~", ">=", ">", "<=", "<"].includes(op)) {
        altunknown = true;
        continue;
      }
      const range = hrRange(op, ver, mode);
      if (range === undefined) {
        altunknown = true;
        continue;
      }
      if (range[0] !== "" && versionLt(host, range[0])) altfalse = true;
      if (range[1] !== "" && !versionLt(host, range[1])) altfalse = true;
    }
    if (altfalse) continue;
    if (altunknown) anyunknown = true;
    else anytrue = true;
  }
  if (!anyalt) return 2;
  if (anytrue) return 0;
  if (anyunknown) return 2;
  return 1;
}

/** `_hostruntime_json_string`: the string value of `key` inside the object named `obj` of a JSON file; "" when it is not there. */
function jsonString(file: string, obj: string, key: string): string {
  const raw = vfs.readText(file);
  if (raw === undefined) return "";
  const line = raw.replace(/[\r\n]/g, "");
  const i = line.indexOf(`"${obj}"`);
  if (i < 0) return "";
  let s = line.slice(i + obj.length + 2);
  const open = /^[ \t]*:[ \t]*\{/.exec(s);
  if (open === null) return "";
  s = s.slice(open[0].length);
  const j = s.indexOf("}");
  if (j >= 0) s = s.slice(0, j);
  const m = new RegExp(`"${key}"[ \\t]*:[ \\t]*"[^"]*"`).exec(s);
  if (m === null) return "";
  return m[0].replace(/^[^:]*:[ \t]*"/, "").replace(/"$/, "");
}

/** `_hostruntime_required`: [constraint, where it came from, mode], or undefined when the project asks for nothing. */
function required(root: string, rt: string): [string, string, string] | undefined {
  if (rt === "php") {
    const c = jsonString(`${root}/composer.json`, "require", "php");
    return c === "" ? undefined : [c, "composer.json require.php", "composer"];
  }
  if (rt === "node") {
    const c = jsonString(`${root}/package.json`, "engines", "node");
    return c === "" ? undefined : [c, "package.json engines.node", "npm"];
  }
  const raw = vfs.readText(`${root}/.python-version`);
  if (raw === undefined) return undefined;
  const first = (raw.split("\n")[0] ?? "").replaceAll("\r", "").replace(/#.*/, "").replace(/^[ \t\n\v\f\r]+/, "").replace(/[ \t\n\v\f\r]+$/, "");
  return first === "" ? undefined : [first, ".python-version", "prefix"];
}

/** `_hostruntime_version`: the version of the runtime the project's commands would meet here; undefined when there is none. */
async function hostVersion(ctx: JigCtx, rt: string, pathFirst: string): Promise<string | undefined> {
  const env: Record<string, string | undefined> = {};
  if (pathFirst !== "") env["PATH"] = `${pathFirst}${paths.delimiter}${ctx.env["PATH"] ?? ""}`;
  const lookup = { ...ctx.env, ...env };
  const ask = async (cmd: ExecCmd, args: readonly string[], merged: boolean): Promise<string | undefined> => {
    try {
      const r = await ctx.exec(cmd, args, { env });
      if (r.code !== 0) return undefined;
      return text(r.stdout) + (merged ? text(r.stderr) : "");
    } catch {
      return undefined;
    }
  };
  let out: string | undefined;
  if (rt === "php") {
    if (!programOnPath("php", lookup)) return undefined;
    out = await ask("php", ["-r", "echo PHP_VERSION;"], false);
  } else if (rt === "node") {
    if (!programOnPath("node", lookup)) return undefined;
    out = await ask("node", ["--version"], false);
  } else {
    if (programOnPath("python3", lookup)) out = await ask("python3", ["--version"], true);
    else if (programOnPath("python", lookup)) out = await ask("python", ["--version"], true);
    else return undefined;
    if (out !== undefined) out = out.replace(/^Python /, "");
  }
  if (out === undefined) return undefined;
  out = out.replace(/\n+$/, "").replace(/^v/, "");
  const nums: string[] = [];
  for (const l of out.split("\n")) {
    const m = /^([0-9]+(\.[0-9]+)*)/.exec(l);
    if (m !== null) nums.push(m[1] as string);
  }
  return nums.length === 0 ? undefined : nums.join("\n");
}

/** `hostruntime_report`: one row per runtime the project states a requirement for: [state, runtime, text]. */
export async function hostRuntimeReport(ctx: JigCtx, pathFirst: string): Promise<Array<[string, string, string]>> {
  const rows: Array<[string, string, string]> = [];
  for (const rt of ["php", "node", "python"]) {
    const req = required(ctx.root, rt);
    if (req === undefined) continue;
    const [constraint, where, mode] = req;
    const host = await hostVersion(ctx, rt, pathFirst);
    if (host === undefined) {
      rows.push(["unknown", rt, `could not compare: ${rt} is not available on this machine (${where} asks for ${constraint})`]);
      continue;
    }
    const rc = hrSatisfies(host, constraint, mode);
    if (rc === 0) rows.push(["ok", rt, `${rt} ${host} meets ${constraint} (${where})`]);
    else if (rc === 1) rows.push(["mismatch", rt, `${rt} ${host} on this machine does not meet ${constraint} (${where})`]);
    else rows.push(["unknown", rt, `could not compare: ${rt} ${host} against ${constraint} (${where}) is a form jig does not read`]);
  }
  return rows;
}
