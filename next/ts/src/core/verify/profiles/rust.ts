// The rust profile (profiles/rust/verify.sh) as a module: `cargo fmt`, `cargo clippy` and `cargo test`, narrowed to the crates
// the changed paths belong to (`-p <crate>`), with the full set where a change can touch every crate. A line-by-line port: the
// same checks, the same notes, the same lines; the comments of the script carry over.

import * as vfs from "../../storage/verify-files.ts";
import { ProfileRun } from "../profile-lib.ts";
import type { ProfileModule } from "../profile-run.ts";

const FMT_LABEL = "style (cargo fmt)";
const CLIPPY_LABEL = "lint (cargo clippy)";
const TEST_LABEL = "tests (cargo test)";

// Files whose change can alter every crate: the lockfile, cargo's own configuration, the toolchain pin.
const ALL_GLOBS = "Cargo.lock .cargo/* rust-toolchain*";

/** `dirname <path>` of a relative path. */
function dirname(p: string): string {
  const t = p.replace(/\/+$/, "");
  const i = t.lastIndexOf("/");
  if (i < 0) return ".";
  return i === 0 ? "/" : t.slice(0, i).replace(/\/+$/, "") || "/";
}

export const rust: ProfileModule = async (input, host) => {
  const p = new ProfileRun("rust", input, host);
  const at = (f: string): string => (f.startsWith("/") ? f : `${host.root}/${f}`);

  if (!p.explain && !(await p.have("cargo"))) {
    if (!p.covered("style", FMT_LABEL)) p.skip(FMT_LABEL, "cargo not found on PATH");
    if (!p.covered("lint", CLIPPY_LABEL)) p.skip(CLIPPY_LABEL, "cargo not found on PATH");
    if (!p.covered("tests", TEST_LABEL)) p.skip(TEST_LABEL, "cargo not found on PATH");
    return p.end();
  }

  // `_rust_has_package <manifest>`: a Cargo.toml that declares a package (not a bare workspace root).
  const hasPackage = (manifest: string): boolean =>
    vfs.isFile(at(manifest)) && (vfs.readText(at(manifest)) ?? "").split("\n").some((l) => l.startsWith("[package]"));

  // `_rust_crate_name <manifest>`: the `name` of its [package] section.
  const crateName = (manifest: string): string => {
    let inSection = false;
    for (const line of (vfs.readText(at(manifest)) ?? "").split("\n")) {
      if (line.startsWith("[package]")) {
        inSection = true;
        continue;
      }
      if (line.startsWith("[")) inSection = false;
      if (inSection && /^[ \t\r\v\f]*name[ \t\r\v\f]*=/.test(line)) {
        return line.replace(/^[^=]*=[ \t\r\v\f]*/, "").replace(/^"|"[ \t\r\v\f]*$/g, "");
      }
    }
    return "";
  };

  // `_rust_crate_dir <path>`: the nearest directory above a path whose Cargo.toml declares a package; undefined when none does.
  const crateDir = (f: string): string | undefined => {
    let d = dirname(f);
    for (;;) {
      if (hasPackage(`${d}/Cargo.toml`)) return d;
      if (d === "." || d === "/") return undefined;
      d = dirname(d);
    }
  };

  // `_rust_builtin <path>`: the crate a changed path belongs to; ALL for a workspace-wide file or one outside any crate; nothing
  // for documentation.
  const builtin = (f: string): string[] => {
    if (p.isDoc(f)) return [];
    if (p.pathMatches(f, ALL_GLOBS)) return ["ALL"];
    const dir = crateDir(f);
    if (dir !== undefined) {
      const crate = crateName(`${dir}/Cargo.toml`);
      if (crate !== "") return [crate];
    }
    return ["ALL"];
  };

  // `_rust_known_crates`: the names of every crate the project declares, read from its files.
  let files: string[] | undefined;
  const knownCrates = async (): Promise<string[]> => {
    files ??= await p.files();
    return files.filter((f) => (f === "Cargo.toml" || f.endsWith("/Cargo.toml")) && hasPackage(f)).map(crateName);
  };

  // `_rust_scope`: what a narrowed run passes to cargo — `-p <crate>` per changed crate — and how its line reads. False, with the
  // reason in `skipReason`, when no changed file affects a check.
  let note = "";
  let args: string[] = [];
  let skipReason = "";
  let fullWhy = "";
  const scope = async (): Promise<boolean> => {
    note = "";
    args = [];
    skipReason = "";
    fullWhy = "";
    if (!p.scoped()) return true;
    p.select(builtin);
    const sel = p.selection;
    const selectNote = p.selectionNote;
    if (sel.length === 0) {
      skipReason = "scope: no changed file affects this check";
      return false;
    }
    if (sel.length === 1 && sel[0] === "ALL") {
      fullWhy = "full (root manifest, lockfile, toolchain pin or a file outside any crate changed)";
      note = `, scope: ${fullWhy}`;
      return true;
    }
    const known = await knownCrates();
    const missing = sel.find((name) => !known.includes(name));
    if (missing !== undefined) {
      fullWhy = `crate '${missing}' not declared`;
      note = `, scope: ${fullWhy}, ran full set`;
      return true;
    }
    note = `, scope: crates ${sel.join(",")}${selectNote}`;
    for (const c of sel) args.push("-p", c);
    return true;
  };
  const mode = (): "full" | "narrowed" => (args.length === 0 ? "full" : "narrowed");
  // `printf '%s\n' "$RUST_ARGS" | paste -sd, -`: the words, then the empty line the list's own last newline leaves.
  const argList = (): string => `${args.join(",")},`;

  const fmtCovered = p.covered("style", FMT_LABEL);
  const clippyCovered = p.covered("lint", CLIPPY_LABEL);
  const testsCovered = p.covered("tests", TEST_LABEL);

  if (p.explain) {
    if (!(await p.have("cargo"))) {
      if (!fmtCovered) p.plan(FMT_LABEL, "skip", "cargo not found on PATH");
      if (!clippyCovered) p.plan(CLIPPY_LABEL, "skip", "cargo not found on PATH");
      if (!testsCovered) p.plan(TEST_LABEL, "skip", "cargo not found on PATH");
      return p.exit(0);
    }
    if (!(await scope())) {
      if (!fmtCovered) p.plan(FMT_LABEL, "skip", skipReason);
      if (!clippyCovered) p.plan(CLIPPY_LABEL, "skip", skipReason);
      if (!testsCovered) p.plan(TEST_LABEL, "skip", skipReason);
    } else {
      const explainMode = args.length > 0 ? "narrowed" : "full";
      const scopeState = args.length > 0 ? "filtered" : "full";
      const scopeReason = args.length > 0 ? `crates ${argList()}` : "full crate set";
      if (fullWhy !== "" && p.ciRunsFull()) {
        if (!fmtCovered) p.plan(FMT_LABEL, "skip", `scope: ${fullWhy}, full set left to CI`);
        if (!clippyCovered) p.plan(CLIPPY_LABEL, "skip", `scope: ${fullWhy}, full set left to CI`);
      } else {
        if (fmtCovered) {
          // another profile's check
        } else if (p.checkCmd("style", FMT_LABEL, explainMode, ["cargo"])) {
          p.plan(FMT_LABEL, "conditional", `${scopeState} if rustfmt is installed; otherwise skip; component probe not run${p.selectionNote}`);
        }
        if (clippyCovered) {
          // another profile's check
        } else if (p.checkCmd("lint", CLIPPY_LABEL, explainMode, ["cargo"])) {
          p.plan(CLIPPY_LABEL, "conditional", `${scopeState} if clippy is installed; otherwise skip; component probe not run${p.selectionNote}`);
        }
      }
      if (testsCovered) {
        // another profile's check
      } else if (fullWhy !== "") {
        if (p.ciRunsFull() || p.checkCmd("tests", TEST_LABEL, "full", ["cargo"])) p.planFull(TEST_LABEL, "full crate set");
      } else if (p.checkCmd("tests", TEST_LABEL, explainMode, ["cargo"])) {
        if (args.length > 0) p.plan(TEST_LABEL, "filtered", `crates ${argList()}${p.selectionNote}`);
        else p.plan(TEST_LABEL, scopeState, scopeReason);
      }
    }
    return p.exit(0);
  }

  // --- style: cargo fmt, when the rustfmt component is installed ------------------

  if (fmtCovered) {
    // another profile's check
  } else if ((await p.ask(["cargo", "fmt", "--version"])).code === 0) {
    const v = await p.version("cargo", "fmt", "--version");
    if (await scope()) {
      if (fullWhy === "" || !p.fullLeftToCi(FMT_LABEL, fullWhy)) {
        const cmd = p.checkCmd("style", FMT_LABEL, mode(), ["cargo"], args);
        if (cmd !== undefined) await p.run(FMT_LABEL, `${v}${note}`, cmd);
      }
    } else {
      p.skip(FMT_LABEL, skipReason);
    }
  } else {
    p.skip(FMT_LABEL, "rustfmt not installed");
  }

  // --- lint: cargo clippy, when the clippy component is installed -----------------

  if (clippyCovered) {
    // another profile's check
  } else if ((await p.ask(["cargo", "clippy", "--version"])).code === 0) {
    const v = await p.version("cargo", "clippy", "--version");
    if (await scope()) {
      if (fullWhy === "" || !p.fullLeftToCi(CLIPPY_LABEL, fullWhy)) {
        const cmd = p.checkCmd("lint", CLIPPY_LABEL, mode(), ["cargo"], args);
        if (cmd !== undefined) await p.run(CLIPPY_LABEL, `${v}${note}`, cmd);
      }
    } else {
      p.skip(CLIPPY_LABEL, skipReason);
    }
  } else {
    p.skip(CLIPPY_LABEL, "clippy not installed");
  }

  // --- tests: cargo test ------------------------------------------------------------

  if (testsCovered) {
    // another profile's check
  } else if (await scope()) {
    const v = await p.version("cargo", "--version");
    if (fullWhy === "" || !p.fullLeftToCi(TEST_LABEL, fullWhy)) {
      const cmd = p.checkCmd("tests", TEST_LABEL, mode(), ["cargo"], args);
      if (cmd !== undefined) await p.run(TEST_LABEL, `${v}${note}`, cmd);
    }
  } else {
    p.skip(TEST_LABEL, skipReason);
  }

  return p.end();
};
