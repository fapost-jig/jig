// A profile covers a check of another (adr-20261107-a-profile-covers-a-check-of-another), and what `jig verify` says about the
// layers that changed a base's checks. Ported from scripts/lib/verify.sh: _verify_covers and its helpers,
// _verify_profile_maps_v, _verify_covered_words, _verify_handed_maps, _verify_override_lines, _verify_all_dropped_v.

import * as vfs from "../storage/verify-files.ts";
import { validName } from "./profiles.ts";
import type { Edge, MergedRow, OverrideRow, Profiles, Warn } from "./profiles.ts";

/** A cover that holds, followed to the profile that finally runs the check (`_verify_covers_resolve`'s rows). */
export interface Cover {
  /** The covered profile. */
  readonly b: string;
  readonly check: string;
  /** The profile that runs the check. */
  readonly runner: string;
  readonly depth: number;
  /** The profile the cover was written against. */
  readonly named: string;
}

interface Raw {
  readonly b: string;
  readonly check: string;
  readonly u: string;
  readonly named: string;
}

interface Lifted extends Raw {
  readonly dropper: string;
}

/** `_verify_profile_maps_v`: the project maps that exist for `profile`, each as `.ai/verify/<name>.map`: its layers' maps topmost first, then its own. */
export function profileMaps(p: Profiles, root: string, dir: string, profile: string, edges: readonly Edge[]): string[] {
  const out: string[] = [];
  for (const n of [...p.layerMaps(dir, profile, edges), profile]) {
    if (vfs.isFile(`${root}/.ai/verify/${n}.map`)) out.push(`.ai/verify/${n}.map`);
  }
  return out;
}

/** `_verify_covers_resolve`: each cover followed to the profile that runs the check; a circle, or a map that would be dropped, is warned about and left out. */
function resolve(p: Profiles, root: string, dir: string, all: readonly Raw[], narrowed: boolean, edges: readonly Edge[], warn: Warn): Cover[] {
  const out: Cover[] = [];
  for (const { b, check, u, named } of all) {
    let final = u;
    let depth = 1;
    const seen = new Set([b, u]);
    let cycle = false;
    for (;;) {
      const found = all.find((r) => r.b === final && r.check === check)?.u;
      if (found === undefined) break;
      if (seen.has(found)) {
        cycle = true;
        break;
      }
      final = found;
      depth++;
      seen.add(found);
    }
    if (cycle) {
      warn(`profile '${u}' covers '${b}:${check}' in a circle of covers that runs it nowhere; ignored, so it still runs`);
      continue;
    }
    if (narrowed && check === "tests") {
      const mapfile = profileMaps(p, root, dir, b, edges)[0] ?? "";
      if (mapfile !== "") {
        const bdir = p.dir(dir, b);
        const wdir = p.dir(dir, final);
        if (p.supports(bdir, "map") && p.supports(wdir, "changed") && !p.supports(wdir, "map")) {
          warn(`profile '${final}' runs '${b}:${check}' but reads no map, so ${mapfile} keeps '${b}' running it`);
          continue;
        }
      }
    }
    out.push({ b, check, runner: final, depth, named });
  }
  return out;
}

function held(resolved: readonly Cover[], profile: string, check: string): boolean {
  return resolved.some((c) => c.b === profile && c.check === check);
}

/** `_verify_covers_lifted_lines`: one line per cover a drop lifted, naming the profile that really runs the check. */
function liftedLines(p: Profiles, dir: string, resolved: readonly Cover[], lifted: readonly Lifted[], edges: readonly Edge[], say: Warn): void {
  for (const { b, check, u, dropper } of lifted) {
    let r = b;
    let runner = "";
    for (let hops = 0; hops < 32; hops++) {
      const hit = resolved.find((c) => c.b === r && c.check === check);
      if (hit !== undefined) {
        // `nu` of the table is the covering profile: the row's runner
        runner = hit.runner;
        break;
      }
      const nb = lifted.find((l) => l.u === r && l.check === check)?.b;
      if (nb === undefined || nb === "") break;
      r = nb;
    }
    if (runner === "") {
      runner = r;
      const ov = p.overrides(p.dir(dir, r), edges);
      if (ov.length > 0 && findRow(ov, check, "drop") !== undefined) runner = "";
    }
    if (runner !== "") say(`verify: ${u}:${check} is dropped by ${dropper}, so ${u} no longer covers ${b}:${check}; ${runner} runs it`);
    else say(`verify: ${u}:${check} is dropped by ${dropper}, so ${u} no longer covers ${b}:${check}; nothing runs it`);
  }
}

function findRow(table: readonly OverrideRow[], role: string, field: string): OverrideRow | undefined {
  return table.find((r) => r.role === role && r.field === field);
}

/**
 * `_verify_covers`: the covers that hold in this run, first covering profile in run order kept. `run` are the profiles the
 * run will start. A cover holds only where the covering profile applies, only for a check the covered profile names, and
 * not when the covering profile's own check of that name is dropped by a layer above it. `say` is the stderr line of a
 * drop that lifted a cover (printed as it is, `verify: ...`), `warn` a `jig_warn`.
 */
export function covers(p: Profiles, root: string, dir: string, run: readonly string[], narrowed: boolean, edges: readonly Edge[], warn: Warn, say: Warn): Cover[] {
  const seen = new Set<string>();
  const raw: Raw[] = [];
  let lifted: Lifted[] = [];
  for (const u of run) {
    const udir = p.dir(dir, u);
    const ovr = p.overrides(udir, edges);
    for (const item of p.listLines(udir, "covers")) {
      const colon = item.indexOf(":");
      let b = colon < 0 ? item : item.slice(0, colon);
      const check = colon < 0 ? item : item.slice(colon + 1);
      if (b === item || check === "" || !validName(b)) {
        warn(`profile '${u}' covers '${item}', which is not <profile>:<check>; ignored`);
        continue;
      }
      if (/[^abcdefghijklmnopqrstuvwxyz0123456789_-]/.test(check)) {
        warn(`profile '${u}' covers '${item}', which is not <profile>:<check>; ignored`);
        continue;
      }
      const named = b;
      if (edges.length > 0) {
        const chain = p.chain(b, edges);
        const owner = p.roleOwner(check, chain, dir);
        if (owner !== "") b = owner;
        else if (chain.length > 1 && p.isPure(p.dir(dir, b))) {
          warn(`profile '${u}' covers '${item}', but no profile of ${b}'s chain names a check '${check}' (checks:), so nothing is covered`);
          continue;
        }
      }
      if (b === u) continue;
      if (!run.includes(b)) continue;
      if (seen.has(`${b}:${check}`)) continue;
      if (!p.applies(udir)) continue;
      const bdir = p.dir(dir, b);
      if (!p.namesCheck(bdir, check)) {
        warn(`profile '${u}' covers '${b}:${check}', but '${b}' names no check '${check}' (checks:), so it still runs`);
        continue;
      }
      if (ovr.length > 0) {
        const drop = findRow(ovr, check, "drop");
        if (drop !== undefined) {
          lifted.push({ b, check, u, named, dropper: drop.layer });
          continue;
        }
      }
      seen.add(`${b}:${check}`);
      raw.push({ b, check, u, named });
    }
  }
  while (lifted.length > 0) {
    const resolved = resolve(p, root, dir, raw, narrowed, edges, () => {});
    const rest: Lifted[] = [];
    let changed = false;
    for (const l of lifted) {
      if (held(resolved, l.u, l.check)) {
        if (!seen.has(`${l.b}:${l.check}`)) {
          seen.add(`${l.b}:${l.check}`);
          raw.push({ b: l.b, check: l.check, u: l.u, named: l.named });
        }
        changed = true;
      } else {
        rest.push(l);
      }
    }
    lifted = rest;
    if (!changed) break;
  }
  const resolved = resolve(p, root, dir, raw, narrowed, edges, warn);
  liftedLines(p, dir, resolved, lifted, edges, say);
  return resolved;
}

/** `_verify_covered_words`: the JIG_VERIFY_COVERED words for `profile`: `<check>=<covering profile>`, space-separated. */
export function coveredWords(all: readonly Cover[], profile: string): string {
  return all
    .filter((c) => c.b === profile)
    .map((c) => `${c.check}=${c.runner}`)
    .join(" ");
}

/** `_verify_handed_maps`: the covered profiles whose map follows their tests to `profile`, as `[depth, name]`, nearest first. */
export function handedMaps(p: Profiles, dir: string, all: readonly Cover[], profile: string): string[] {
  const rows: Array<readonly [number, string]> = [];
  for (const c of all) {
    if (c.runner !== profile || c.check !== "tests") continue;
    if (!p.supports(p.dir(dir, c.b), "map")) continue;
    rows.push([c.depth, c.b]);
  }
  // `LC_ALL=C sort -n -k1,1`: by depth, equal depths by the whole line
  return rows
    .sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0))
    .map((r) => r[1]);
}

/** `_verify_all_dropped_v`: when every role the table lists is dropped by a layer, those layers, comma-separated; "" otherwise. */
export function allDropped(rows: readonly MergedRow[]): string {
  let listed = 0;
  let dropped = 0;
  const layers: string[] = [];
  for (const r of rows) {
    if (r.field === "listed") listed++;
    else if (r.field === "drop") {
      dropped++;
      if (!layers.includes(r.value)) layers.push(r.value);
    }
  }
  return listed > 0 && dropped >= listed ? layers.join(", ") : "";
}

/**
 * `_verify_override_lines`: what `jig verify` says before a base runs about the layers that changed its checks, one line per
 * overridden role (`verify: <base>:<role>: <field>[, <field>] from <layer>`), and a warning for a role another profile covers.
 */
export function overrideLines(p: Profiles, base: string, overrides: readonly OverrideRow[], all: readonly Cover[], edges: readonly Edge[]): string[] {
  const out: string[] = [];
  const roles: string[] = [];
  for (const o of overrides) if (o.role !== "" && !roles.includes(o.role)) roles.push(o.role);
  for (const role of roles) {
    const lyrs: string[] = [];
    for (const field of ["command", "full", "narrowed"]) {
      for (const o of overrides) {
        if (o.role === role && o.field === field && !lyrs.includes(o.layer)) lyrs.push(o.layer);
      }
    }
    const parts: string[] = [];
    for (const lyr of lyrs) {
      const c: string[] = [];
      for (const field of ["command", "full", "narrowed"]) {
        for (const o of overrides) if (o.role === role && o.field === field && o.layer === lyr) c.push(field);
      }
      parts.push(`${c.join(", ")} from ${lyr}`);
    }
    if (parts.length > 0) out.push(`verify: ${base}:${role}: ${parts.join("; ")}`);
  }
  const warned = new Set<string>();
  for (const o of overrides) {
    if (o.role === "") continue;
    const hit = all.find((c) => c.b === base && c.check === o.role);
    if (hit === undefined) continue;
    const runner = hit.runner;
    const named = hit.named;
    if (named !== "" && edges.length > 0) {
      const nchain = p.chain(named, edges);
      let inchain = false;
      for (const nl of nchain) {
        if (nl === o.layer) inchain = true;
        if (nl === base) break;
      }
      if (inchain) continue;
    }
    const key = `${o.layer}:${o.role}`;
    if (warned.has(key)) continue;
    warned.add(key);
    out.push(`verify: warning: ${o.layer} overrides ${base}:${o.role}, but ${runner} runs it in this run (covers), so the override has no effect`);
  }
  return out;
}
