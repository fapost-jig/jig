// Profiles as `jig verify` reads them (scripts/lib/profiles.sh): the flat `profile.yaml`, the stack `extends` makes, the
// check table and the layers over it, the covers of one profile over another's check, and `requires`.
//
// Everything here reads the project's installed profiles (`.ai/profiles/<name>`), exactly as bash reads them: line by line,
// no YAML. A refusal that bash makes with `jig_die` is a thrown JigError; a `jig_warn` is `warn`.

import type { JigCtx } from "../context.ts";
import { die } from "../errors.ts";
import { isSourceRoot } from "../storage/framework.ts";
import { cfg } from "../storage/config.ts";
import { configValue, lines, trim, trimEnd, trimStart } from "../storage/flat.ts";
import * as vfs from "../storage/verify-files.ts";
import { fnmatchRegExp } from "./fnmatch.ts";
import { profileModules } from "./profiles/index.ts";

/** `_profiles_valid_name`: a letter or digit first, then letters, digits, `_` and `-`. */
export function validName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name);
}

/** What `profiles_stack_v` gives back when the stack does not resolve. */
export interface StackError {
  readonly error: string;
  readonly layer: string;
}

export type Edge = readonly [string, string];

/** One row of the check table as `profiles_check_rows --lines` prints it. */
export interface CheckRow {
  readonly n: number;
  readonly role: string;
  readonly field: string;
  readonly value: string;
}

/** One row of the layers' overrides: `<role> <field> <value> <layer>`. */
export interface OverrideRow {
  readonly role: string;
  readonly field: string;
  readonly value: string;
  readonly layer: string;
}

/** One row of the merged table handed to a profile: `<role> <field> <value>`. */
export interface MergedRow {
  readonly role: string;
  readonly field: string;
  readonly value: string;
}

export type Warn = (message: string) => void;

const NO_TABLE_FIELDS = ["command", "full", "narrowed", "drop"];

/** `cfg_list <key> [<default>]`: an inline list as words: brackets dropped wherever they stand, commas read as blanks, quotes kept. */
export function cfgWords(ctx: JigCtx, key: string, fallback = ""): string[] {
  let v = cfg(ctx, ctx.keys, key, fallback);
  v = v.replaceAll("[", "").replaceAll("]", "").replaceAll(",", " ");
  return v.split(" ").filter((w) => w !== "");
}

/** `_profiles_dedup`: first occurrences, in order. */
function dedup(words: readonly string[]): string[] {
  return [...new Set(words)];
}

export class Profiles {
  readonly ctx: JigCtx;
  readonly warn: Warn;
  private readonly texts = new Map<string, string | undefined>();
  private trackedCache: Set<string> | undefined;

  constructor(ctx: JigCtx, warn: Warn) {
    this.ctx = ctx;
    this.warn = warn;
  }

  // --- directories --------------------------------------------------------------

  /** `profiles_installed_dir`. */
  installedDir(): string {
    return `${this.ctx.root}/.ai/profiles`;
  }

  /** `profiles_source_dir`: the `profiles/` of the framework source this jig runs from, or "" when it is not one. */
  sourceDir(): string {
    const lib = this.ctx.lib;
    if (lib !== undefined) {
      const candidate = vfs.physicalDir(`${lib}/../..`);
      if (candidate !== undefined && isSourceRoot(candidate)) return `${candidate}/profiles`;
    }
    const src = this.ctx.env["JIG_SOURCE"];
    if (src !== undefined && src !== "" && isSourceRoot(src)) return `${src}/profiles`;
    return "";
  }

  /** `profiles_dir <root> <name>`: refuses a name that is not shaped like one. */
  dir(root: string, name: string): string {
    if (!validName(name)) throw die(`invalid profile name: ${name}`);
    return `${root}/${name}`;
  }

  // --- profile.yaml ---------------------------------------------------------------

  private text(dir: string): string | undefined {
    if (!this.texts.has(dir)) this.texts.set(dir, vfs.readText(`${dir}/profile.yaml`));
    return this.texts.get(dir);
  }

  /** `profile_get_v`: the value of `key`, "" when the key is absent, undefined when there is no profile.yaml. */
  getV(dir: string, key: string): string | undefined {
    const text = this.text(dir);
    if (text === undefined) return undefined;
    return configValue(text, key) ?? "";
  }

  get(dir: string, key: string): string {
    return this.getV(dir, key) ?? "";
  }

  /**
   * `_profiles_list_lines`: the items of an inline list `key: [a, b]`, each trimmed and with one pair of double quotes off,
   * empty ones dropped. A scalar (generic's `detect: always`) or an absent key has none.
   */
  listLines(dir: string, key: string): string[] {
    const raw = this.getV(dir, key);
    if (raw === undefined || raw.length < 2 || !raw.startsWith("[") || !raw.endsWith("]")) return [];
    const out: string[] = [];
    for (const piece of raw.slice(1, -1).split(",")) {
      let item = trim(piece);
      if (item.length >= 2 && item.startsWith('"') && item.endsWith('"')) item = item.slice(1, -1);
      if (item !== "") out.push(item);
    }
    return out;
  }

  /** `profiles_is_fallback`: the profile declares `verifies: nothing`. */
  isFallback(dir: string): boolean {
    return this.getV(dir, "verifies") === "nothing";
  }

  /** `profiles_supports`: `capability` is listed under `scope`. */
  supports(dir: string, capability: string): boolean {
    return this.listLines(dir, "scope").includes(capability);
  }

  /** `profiles_names_check`: `check` is listed under `checks`. */
  namesCheck(dir: string, check: string): boolean {
    return this.listLines(dir, "checks").includes(check);
  }

  /** `profiles_applies`: `detect` is `always`, absent, or one of its globs matches a path of the project. */
  applies(dir: string): boolean {
    const raw = this.get(dir, "detect");
    if (raw === "" || raw === "always") return true;
    if (!(raw.length >= 2 && raw.startsWith("[") && raw.endsWith("]"))) return false;
    for (const glob of this.listLines(dir, "detect")) if (this.globMatches(glob)) return true;
    return false;
  }

  /** `_profiles_glob_matches`: the glob matches at least one path of the project, outside the directories no stack's source is in. */
  globMatches(glob: string): boolean {
    const root = this.ctx.root;
    const pattern = glob.replaceAll("**/", "*").replaceAll("**", "*");
    const re = fnmatchRegExp(`${root}/${pattern}`);
    return vfs.findPath(root, ["node_modules", "vendor", ".venv", "venv", ".dart_tool", ".ai"], (p) => re.test(p));
  }

  // --- the check table --------------------------------------------------------------

  /**
   * `profiles_check_table`: the first line of the check table that cannot be read, as `<line>: <reason>`; undefined when the
   * table is fine, and for a profile with no profile.yaml. `baseRoles` are the roles of its bases it may write beside its
   * own; `note` names the chain in the error for a role nobody in it lists.
   */
  checkTable(dir: string, baseRoles: readonly string[], note = ""): string | undefined {
    const text = this.text(dir);
    if (text === undefined) return undefined;
    const roles = new Set(this.listLines(dir, "checks"));
    const baser = new Set(baseRoles);
    const seen = new Set<string>();
    const dropped = new Set<string>();
    const touched = new Set<string>();
    const tok = "{selection}";
    let n = 0;
    const err = (reason: string): string => `${n}: ${reason}`;
    for (const raw of lines(text)) {
      n++;
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (/^[ \t\n\v\f\r]+checks\./.test(line)) return err("an indented checks.* key is invisible to the reader; write it at column 0");
      if (!line.startsWith("checks.")) continue;
      const colon = line.indexOf(":");
      if (colon < 0) return err("no ':' after the key");
      const key = line.slice(0, colon);
      const after = key.slice("checks.".length);
      const dot = after.indexOf(".");
      if (dot < 0) return err("the key must be checks.<role>.<field>");
      const role = after.slice(0, dot);
      const field = after.slice(dot + 1);
      if (!/^[a-z0-9_-]+$/.test(role)) return err(`role '${role}' must be lowercase letters, digits, '_' and '-'`);
      if (!NO_TABLE_FIELDS.includes(field)) return err(`unknown field '${field}' (command, full, narrowed)`);
      const isBase = baser.has(role);
      if (!roles.has(role)) {
        if (!isBase && note !== "") return err(`role '${role}' is in no checks: of ${note}`);
        if (!isBase) return err(`role '${role}' is not listed in checks:`);
      }
      if (field === "drop" && !isBase) return err(`field 'drop' removes the check of a base; role '${role}' is not one of a base's`);
      if (seen.has(`${role}.${field}`)) return err(`checks.${role}.${field} is set twice`);
      seen.add(`${role}.${field}`);
      if (dropped.has(role)) return err(`checks.${role}.drop cannot be combined with another field of ${role}`);
      let value = line.slice(line.indexOf(":") + 1);
      const hash = value.indexOf("#");
      if (hash >= 0) value = value.slice(0, hash);
      value = trim(value);
      if (field === "drop") {
        if (value !== "true") return err("drop must be exactly true");
        if (touched.has(role)) return err(`checks.${role}.drop cannot be combined with another field of ${role}`);
        dropped.add(role);
        continue;
      }
      touched.add(role);
      if (/["'$`\\]/.test(value)) return err("a value cannot contain quotes, $, backtick or backslash");
      if (value === "") return err("empty value; write [] for no words");
      if (value === "[]") {
        if (field === "command") return err("command cannot be []");
      } else if (value.startsWith("[") && value.endsWith("]")) {
        return err("inline lists are not supported; write plain words separated by blanks");
      }
      let sub = 0;
      let rest = value;
      while (rest.includes(tok)) {
        sub++;
        rest = rest.slice(rest.indexOf(tok) + tok.length);
      }
      const whole = value.split(/[ \t]+/).filter((w) => w === tok).length;
      if (field === "narrowed") {
        if (sub < 1) return err(`narrowed needs exactly one ${tok}, found none`);
        if (sub > 1) return err(`narrowed has more than one ${tok}`);
        if (whole !== 1) return err(`${tok} must be a whole word, not part of one`);
      } else if (sub !== 0) {
        return err(`${tok} is only for narrowed, not ${field}`);
      }
    }
    return undefined;
  }

  /** `profiles_check_rows --lines`: the table's rows as written, with the line number. */
  checkRows(dir: string): CheckRow[] {
    const text = this.text(dir);
    if (text === undefined) return [];
    const out: CheckRow[] = [];
    let n = 0;
    for (const raw of lines(text)) {
      n++;
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      const m = /^checks\.([a-z0-9_-]+)\.([a-z]+):/.exec(line);
      if (m === null) continue;
      let value = line.slice(m[0].length);
      const hash = value.indexOf("#");
      if (hash >= 0) value = value.slice(0, hash);
      out.push({ n, role: m[1] as string, field: m[2] as string, value: trim(value) });
    }
    return out;
  }

  // --- layers over a check table --------------------------------------------------------

  /**
   * `_profiles_is_pure`: an `extends` and no checks of its own: no verify.sh, and no module of the directory's name (a
   * stock profile has its module in place of the script, which the source no longer ships).
   */
  isPure(dir: string): boolean {
    if (this.text(dir) === undefined || vfs.isFile(`${dir}/verify.sh`)) return false;
    if (hasModule(dir.slice(dir.lastIndexOf("/") + 1))) return false;
    return this.get(dir, "extends") !== "";
  }

  /** `_profiles_roles_v`: the roles `checks:` lists. */
  roles(dir: string): string[] {
    return this.listLines(dir, "checks");
  }

  /** `_profiles_chain_v`: the name, the base it extends, that one's base, and so on. */
  chain(name: string, edges: readonly Edge[]): string[] {
    const out = [name];
    let cur = name;
    for (;;) {
      const next = edges.find((e) => e[0] === cur)?.[1];
      if (next === undefined || next === "") break;
      out.push(next);
      cur = next;
    }
    return out;
  }

  /** `_profiles_role_owner_v`: the first profile of `chain` that is no pure layer and lists `role`; "" when nobody does. */
  roleOwner(role: string, chain: readonly string[], root: string): string {
    for (const n of chain) {
      const d = `${root}/${n}`;
      if (!vfs.isDir(d)) continue;
      if (this.isPure(d)) continue;
      if (this.roles(d).includes(role)) return n;
    }
    return "";
  }

  /** `profiles_layer_maps_v`: the pure layers of `edges` whose `tests` run in `name`, topmost first. */
  layerMaps(root: string, name: string, edges: readonly Edge[]): string[] {
    const out: string[] = [];
    if (edges.length === 0) return out;
    for (const [layer] of edges) {
      if (layer === "") continue;
      if (!vfs.isDir(`${root}/${layer}`)) continue;
      if (!this.isPure(`${root}/${layer}`)) continue;
      if (out.includes(layer)) continue;
      const chain = this.chain(layer, edges);
      if (this.roleOwner("tests", chain, root) !== name) continue;
      out.push(layer);
    }
    return out;
  }

  /** `_profiles_base_roles_v`: the roles the bases in `name`'s chain list and `name` itself does not. */
  baseRoles(name: string, root: string, edges: readonly Edge[]): string[] {
    const chain = this.chain(name, edges);
    const bases = chain.slice(1);
    let own = new Set<string>();
    if (vfs.isDir(`${root}/${name}`) && !this.isPure(`${root}/${name}`)) own = new Set(this.roles(`${root}/${name}`));
    const out: string[] = [];
    for (const b of bases) {
      if (!vfs.isDir(`${root}/${b}`)) continue;
      if (this.isPure(`${root}/${b}`)) continue;
      for (const r of this.roles(`${root}/${b}`)) {
        if (own.has(r) || out.includes(r)) continue;
        out.push(r);
      }
    }
    return out;
  }

  /** `_profiles_key_line_v`: the line number of `<key>:` in profile.yaml (0 when there is none). */
  private keyLine(dir: string, key: string): number {
    const text = this.text(dir);
    if (text === undefined) return 0;
    let n = 0;
    for (const line of lines(text)) {
      n++;
      if (line.startsWith(`${key}:`)) return n;
    }
    return 0;
  }

  /** `_profiles_check_layer`: the first problem of one layer as `[name, line, reason]`, or undefined. `claims` is read and extended. */
  private checkLayer(root: string, edges: readonly Edge[], name: string, claims: Array<readonly [string, string]>): readonly [string, string, string] | undefined {
    const dir = `${root}/${name}`;
    const chain = this.chain(name, edges);
    const bases = chain.slice(1).join(", ");
    if (this.isPure(dir) && this.roles(dir).length > 0) {
      return [name, String(this.keyLine(dir, "checks")), "a layer with no verify.sh runs no check of its own, so checks: must be empty; its checks.<role>.* rows name roles of its bases"];
    }
    const baseRoles = this.baseRoles(name, root, edges);
    const err = this.checkTable(dir, baseRoles, `${name}'s chain (${bases})`);
    if (err !== undefined) {
      const i = err.indexOf(": ");
      return [name, err.slice(0, i), err.slice(i + 2)];
    }
    const claimed: string[] = [];
    for (const { n, role, field } of this.checkRows(dir)) {
      const owner = this.roleOwner(role, chain, root);
      if (owner === "" || owner === name) continue;
      const brows = this.checkRows(`${root}/${owner}`);
      if (brows.length === 0) return [name, String(n), `${owner} declares no check table; an override of ${owner}:${role} would not be read`];
      for (const lyr of chain.slice(1)) {
        if (lyr === owner) break;
        for (const row of this.checkRows(`${root}/${lyr}`)) {
          if (row.role === role && row.field === "drop") return [name, String(n), `${owner}:${role} is dropped by ${lyr}; an override here would never be read`];
        }
      }
      if (field === "narrowed" && !brows.some((r) => r.role === role && r.field === "narrowed")) {
        return [name, String(n), `${owner}:${role} does not narrow; a narrowed override would never be read`];
      }
      const key = `${owner}:${role}`;
      if (claimed.includes(key)) continue;
      claimed.push(key);
      for (const [other, lyr] of claims) {
        if (other !== key) continue;
        const ochain = this.chain(lyr, edges);
        if (ochain.includes(name)) continue;
        if (chain.includes(lyr)) continue;
        return [name, String(n), `${lyr} and ${name} both override ${key}; ${owner} runs once, so one of them would be ignored`];
      }
    }
    for (const key of claimed) claims.push([key, name]);
    return undefined;
  }

  /**
   * `profiles_check_layers`: the first problem of each layer among `names` (every profile with an `extends`), as
   * `[layer, line, reason]`, before any profile runs.
   */
  checkLayers(root: string, edges: readonly Edge[], names: readonly string[]): Array<readonly [string, string, string]> {
    const failed: Array<readonly [string, string, string]> = [];
    const claims: Array<readonly [string, string]> = [];
    for (const name of names) {
      const ext = this.getV(`${root}/${name}`, "extends");
      if (ext === undefined || ext === "") continue;
      const bad = this.checkLayer(root, edges, name, claims);
      if (bad !== undefined) failed.push(bad);
    }
    return failed;
  }

  // --- what the layers above a profile change of its table -------------------------------------

  /** `profiles_check_overrides_v`: the rows of the layers above `dir` for the roles it owns, the top layer winning field by field. */
  overrides(dir: string, edges: readonly Edge[]): OverrideRow[] {
    const root = dir.slice(0, dir.lastIndexOf("/"));
    const name = dir.slice(dir.lastIndexOf("/") + 1);
    if (edges.length === 0) return [];
    let frontier = new Set([name]);
    const above: string[] = [];
    for (;;) {
      const next: string[] = [];
      for (const [l, b] of edges) {
        if (l !== "" && frontier.has(b)) next.push(l);
      }
      if (next.length === 0) break;
      above.push(...next);
      frontier = new Set(next);
    }
    let acc: OverrideRow[] = [];
    for (const lyr of above) {
      const chain = this.chain(lyr, edges);
      for (const { role, field, value } of this.checkRows(`${root}/${lyr}`)) {
        if (this.roleOwner(role, chain, root) !== name) continue;
        acc = acc.filter((a) => !(a.role === role && a.field === field));
        acc.push({ role, field, value: field === "drop" ? "true" : value, layer: lyr });
      }
    }
    const drops = new Set(acc.filter((a) => a.field === "drop").map((a) => a.role));
    return acc.filter((a) => !drops.has(a.role) || a.field === "drop");
  }

  /** `_profiles_tab_find_v`: the row of `table` for `role` and `field`. */
  static find(table: readonly OverrideRow[], role: string, field: string): OverrideRow | undefined {
    return table.find((r) => r.role === role && r.field === field);
  }

  /**
   * `profiles_check_merged`: the table a profile is handed as JIG_VERIFY_CHECKS: a `listed` row for every role of `checks`,
   * then the profile's own rows with the layers' fields on them, a dropped role as one `drop` row. None for a profile
   * without table rows: the rows are the declaration.
   */
  merged(dir: string, edges: readonly Edge[]): MergedRow[] {
    const ovr = this.overrides(dir, edges);
    const ext = this.get(dir, "extends");
    const roles = new Set(this.roles(dir));
    const rows: MergedRow[] = [];
    for (const r of this.checkRows(dir)) {
      if (ext !== "") {
        if (!roles.has(r.role)) continue;
        if (this.isPure(dir)) continue;
      }
      rows.push({ role: r.role, field: r.field, value: r.value });
    }
    if (rows.length === 0) return [];
    const out: MergedRow[] = [];
    for (const r of this.listLines(dir, "checks")) out.push({ role: r, field: "listed", value: "" });
    const used = new Set<string>();
    for (const row of rows) {
      if (Profiles.find(ovr, row.role, "drop") !== undefined) continue;
      const hit = Profiles.find(ovr, row.role, row.field);
      out.push({ role: row.role, field: row.field, value: hit !== undefined ? hit.value : row.value });
      used.add(`${row.role}.${row.field}`);
    }
    for (const o of ovr) {
      if (o.field === "drop") {
        out.push({ role: o.role, field: "drop", value: o.layer });
      } else if (!used.has(`${o.role}.${o.field}`)) {
        out.push({ role: o.role, field: o.field, value: o.value });
      }
    }
    return out;
  }

  // --- activation -----------------------------------------------------------------------------

  /** `profiles_active`: `generic` first, then the configured `profiles`, duplicates dropped; a name that is not one is refused. */
  active(): string[] {
    const configured = cfgWords(this.ctx, "profiles", "generic");
    for (const p of configured) if (!validName(p)) throw die(`invalid profile name: ${p}`);
    return dedup(["generic", ...configured]);
  }

  // --- the stack ------------------------------------------------------------------------------

  /** `_profiles_tracked_v`: the profiles the install manifest tracks a file of. */
  private tracked(): Set<string> {
    if (this.trackedCache !== undefined) return this.trackedCache;
    const out = new Set<string>();
    const text = vfs.readText(`${this.ctx.root}/.ai/manifest`);
    if (text !== undefined) {
      let body = false;
      const prefix = ".ai/profiles/";
      for (const raw of lines(text)) {
        let line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (!body) {
          if (line === "---") body = true;
          continue;
        }
        const sp = line.indexOf(" ");
        line = sp < 0 ? line : line.slice(sp + 1);
        if (!line.startsWith(prefix)) continue;
        const rest = line.slice(prefix.length);
        if (!rest.includes("/")) continue;
        out.add(rest.slice(0, rest.indexOf("/")));
      }
    }
    this.trackedCache = out;
    return out;
  }

  /** `_profiles_tracked_v` as the words bash joins: for the verify loop's one question per profile. */
  trackedProfiles(): ReadonlySet<string> {
    return this.tracked();
  }

  /** `_profiles_stock_in`. */
  private stockIn(name: string, srcRoot: string): boolean {
    if (srcRoot !== "" && vfs.isDir(`${srcRoot}/${name}`)) return true;
    if (vfs.isSymlink(`${this.installedDir()}/${name}`)) return true;
    return this.tracked().has(name);
  }

  /** `_profiles_project_in`: a real, untracked directory that is not byte for byte the source's copy. */
  private projectIn(name: string, srcRoot: string): boolean {
    const dir = `${this.installedDir()}/${name}`;
    if (!vfs.isDir(dir) || vfs.isSymlink(dir)) return false;
    if (this.tracked().has(name)) return false;
    if (srcRoot === "" || !vfs.isDir(`${srcRoot}/${name}`)) return true;
    for (const rel of vfs.filesUnder(dir)) {
      const there = `${srcRoot}/${name}/${rel}`;
      if (!vfs.isFile(there) || !vfs.sameBytes(`${dir}/${rel}`, there)) return true;
    }
    return false;
  }

  /** `_profiles_extends_v`: the base `name` extends, or "" (and sets the layer a refusal names). */
  private extendsOf(name: string, extRoot: string): { base: string } | StackError {
    let dir = `${extRoot}/${name}`;
    if (!vfs.isDir(dir)) dir = `${this.installedDir()}/${name}`;
    const raw = this.getV(dir, "extends");
    if (raw === undefined || raw === "") return { base: "" };
    if (raw.startsWith("[")) return { error: `${name}: extends names one profile, not a list (${raw})`, layer: name };
    if (!validName(raw)) return { error: `${name}: extends '${raw}' is not a profile name`, layer: name };
    if (raw === "generic") return { error: `${name}: extends 'generic', which is always first and is no base`, layer: name };
    return { base: raw };
  }

  /**
   * `profiles_stack_v`: the stack of `names` (default: generic and `profiles:`) in run order, a layer before its base, and
   * the `<layer> <base>` edges in the order of the layers. A stack that does not resolve answers with the reason.
   */
  stack(names: readonly string[], stockRoot = ""): { names: string[]; edges: Edge[] } | StackError {
    let given = [...names];
    if (given.length === 0) given = ["generic", ...cfgWords(this.ctx, "profiles", "generic")];
    const installed = this.installedDir();
    // `--stock-root`: a layer's `extends` is read from the source's profiles first, as `jig init` resolves a stack it has
    // not installed yet.
    const extRoot = stockRoot === "" ? installed : stockRoot;
    const order: string[] = [];
    const edgelist: Edge[] = [];
    for (const name of given) {
      if (!validName(name)) return { error: `${name}: invalid profile name`, layer: name };
      let cur = name;
      const chain: string[] = [];
      for (;;) {
        if (chain.includes(cur)) return { error: `${cur}: extends cycle: ${[...chain, cur].join(" -> ")}`, layer: cur };
        chain.push(cur);
        const seen = order.includes(cur);
        if (!seen) order.push(cur);
        if (seen) break;
        const ext = this.extendsOf(cur, extRoot);
        if ("error" in ext) return ext;
        if (ext.base === "") break;
        if (!vfs.isDir(`${extRoot}/${ext.base}`) && !vfs.isDir(`${installed}/${ext.base}`)) {
          if (stockRoot !== "") {
            return { error: `${cur}: extends '${ext.base}', which is neither shipped with jig nor in .ai/profiles`, layer: cur };
          }
          return { error: `${cur}: extends '${ext.base}', which is not installed (run jig upgrade)`, layer: cur };
        }
        edgelist.push([cur, ext.base]);
        cur = ext.base;
      }
    }
    const src = stockRoot === "" ? this.sourceDir() : stockRoot;
    for (const name of order) {
      if (name === "generic") continue;
      if (this.projectIn(name, src) && this.stockIn(name, src)) {
        return {
          error: `${name}: profile '.ai/profiles/${name}' is the project's own, but '${name}' is a stock profile; rename the project's (and its extends: lines), or, if it is an interrupted install of the stock one, remove the directory and run jig upgrade`,
          layer: name,
        };
      }
    }
    const emitted: string[] = [];
    for (let progress = true; progress; ) {
      progress = false;
      for (const n of order) {
        if (emitted.includes(n)) continue;
        let ok = true;
        for (const [layer, base] of edgelist) {
          if (base !== n) continue;
          if (!emitted.includes(layer)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        emitted.push(n);
        progress = true;
        break;
      }
    }
    const edges: Edge[] = [];
    for (const n of emitted) for (const e of edgelist) if (e[0] === n) edges.push(e);
    return { names: emitted, edges };
  }

  /**
   * `profiles_detect <root>`: generic, every profile under `root` (in name order) whose `detect` is `always` or has a glob
   * that matches a path of the project, and then, until a pass adds nothing, every profile those `requires`.
   */
  detect(root: string): string[] {
    const result = ["generic"];
    if (root !== "" && vfs.isDir(root)) {
      for (const name of vfs.subdirs(root)) {
        if (name === "generic") continue;
        const p = `${root}/${name}`;
        const d = this.getV(p, "detect") ?? "";
        if (d === "always") result.push(name);
        else if (d.length >= 2 && d.startsWith("[") && d.endsWith("]")) {
          if (this.listLines(p, "detect").some((g) => this.globMatches(g))) result.push(name);
        }
      }
      for (let changed = true; changed; ) {
        changed = false;
        for (const name of [...result]) {
          const p = this.dir(root, name);
          if (!vfs.isDir(p)) continue;
          for (const req of this.listLines(p, "requires")) {
            if (!result.includes(req)) {
              result.push(req);
              changed = true;
            }
          }
        }
      }
    }
    return dedup(result);
  }

  // --- requires ---------------------------------------------------------------------------------

  /** `profiles_check_requires`: a warning for every profile of the stack whose `requires` are not all in it. */
  checkRequires(): void {
    const s = this.stack([]);
    const active = "error" in s ? this.active() : s.names;
    const installed = this.installedDir();
    for (const name of active) {
      const p = this.dir(installed, name);
      if (!vfs.isDir(p)) continue;
      for (const req of this.listLines(p, "requires")) {
        if (!active.includes(req)) this.warn(`profile '${name}' requires '${req}', which is not active`);
      }
    }
  }
}

export { trimEnd, trimStart };

/** Whether the stock profile `name` is written in TypeScript: it then runs without a `verify.sh` installed. */
export function hasModule(name: string): boolean {
  return profileModules(name) !== undefined;
}
