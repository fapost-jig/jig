// The rust module (core/verify/profiles/rust.ts) against a stub `cargo` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { rust } from "../src/core/verify/profiles/rust.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [
  { role: "style", field: "full", value: "fmt --all -- --check" },
  { role: "style", field: "narrowed", value: "fmt {selection} -- --check" },
  { role: "lint", field: "full", value: "clippy" },
  { role: "lint", field: "narrowed", value: "clippy {selection}" },
  { role: "tests", field: "full", value: "test" },
  { role: "tests", field: "narrowed", value: "test {selection}" },
];

interface Project {
  root: string;
  bin: string;
  log: string;
}

/** A workspace of two crates, and a `bin/` with a `cargo` that answers `--version` and logs every other call. */
function project(t: { after(fn: () => void): void }): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "cargo"), `#!/bin/sh\ncase "$*" in *--version) echo "cargo 1.80"; exit 0 ;; esac\necho "cargo $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  const files: Record<string, string> = {
    "Cargo.toml": "[workspace]\nmembers = [\"core\", \"cli\"]\n",
    "core/Cargo.toml": "[package]\nname = \"demo-core\"\n",
    "core/src/lib.rs": "",
    "cli/Cargo.toml": "[package]\nname = \"demo-cli\"\n",
    "cli/src/main.rs": "",
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}): Promise<ProfileResult> {
  const input: ProfileInput = { name: "rust", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return rust(input, { root: p.root, env: { PATH: `${p.bin}:/usr/bin:/bin` }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a change inside one crate narrows every check to -p <crate>", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, { scope: changed("core/src/lib.rs") });
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(calls(p), ["cargo fmt -p demo-core -- --check", "cargo clippy -p demo-core", "cargo test -p demo-core"]);
  assert.match(r.output, /rust: tests \(cargo test\): pass \(cargo 1\.80, scope: crates demo-core\)\n/);
});

test("the lockfile runs the full set, and a plan lists the crates as cargo receives them", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, { scope: changed("Cargo.lock") });
  assert.match(r.output, /tests \(cargo test\): pass \(cargo 1\.80, scope: full \(root manifest, lockfile, toolchain pin or a file outside any crate changed\)\)/);
  const plan = await run(p, { explain: true, scope: changed("cli/src/main.rs") });
  assert.match(plan.output, /PLAN rust: tests \(cargo test\): filtered \(crates -p,demo-cli,\)/);
});

test("documentation alone skips every check, and without cargo the run ends 2", skipOnWindows, async (t) => {
  const p = project(t);
  const r = await run(p, { scope: changed("README.md") });
  assert.equal(r.code, 2);
  assert.match(r.output, /rust: style \(cargo fmt\): skip \(scope: no changed file affects this check\)/);
  const none = await rust(
    { name: "rust", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged" },
    { root: p.root, env: { PATH: path.join(p.root, "no-bin") }, tmpDir: p.root },
  );
  assert.equal(none.code, 2);
  assert.match(none.output, /rust: tests \(cargo test\): skip \(cargo not found on PATH\)/);
});
