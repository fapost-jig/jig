// The project maps of `jig verify`: which `.ai/verify/<name>.map` files exist for a profile and its pure layers
// (core/verify/covers.ts profileMaps), and this repository's own `.ai/verify/shell.map` held to the map protocol
// (core/verify/map.ts). The own-map tests are structural: another task edits that file, so no literal line is asserted.
// Moved from tests/verify-bash.t.sh (task bash-tests-to-ts-6): test_verify_profile_maps_lists_the_existing_maps_layers_first
// and test_verify_own_shell_map_*.
// Rests on adr-20261118-a-layer-overrides-its-bases-checks-by-role (pure layers) and ADR-0041 (the map protocol).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { systemClock } from "../src/core/clock.ts";
import { KEY_LISTS } from "../src/core/config/registry.ts";
import { exec } from "../src/core/exec.ts";
import { profileMaps } from "../src/core/verify/covers.ts";
import { mapApply, mapCheck } from "../src/core/verify/map.ts";
import { Profiles } from "../src/core/verify/profiles.ts";
import type { Edge } from "../src/core/verify/profiles.ts";
import { repoRoot, tmpDir } from "./helpers.ts";

function profile(root: string, name: string, lines: readonly string[], verify: boolean): void {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "profile.yaml"), [`name: ${name}`, ...lines].map((l) => `${l}\n`).join(""));
  if (verify) fs.writeFileSync(path.join(dir, "verify.sh"), "#!/usr/bin/env bash\nexit 0\n");
}

test("the maps that exist for a profile: its pure layers' first, topmost first, then its own; a layer with a verify.sh has none of its own here", (t) => {
  const project = tmpDir(t);
  const root = path.join(project, "root");
  profile(root, "php", ["checks: [tests]", "checks.tests.command: phpunit"], true);
  profile(root, "laravel", ["extends: php"], true);
  profile(root, "warehouse", ["extends: laravel"], false);
  profile(root, "shop", ["extends: warehouse"], false);
  fs.mkdirSync(path.join(project, ".ai", "verify"), { recursive: true });
  const edges: Edge[] = [["shop", "warehouse"], ["warehouse", "laravel"], ["laravel", "php"]];
  const ctx = { root: project, exec, clock: systemClock({}), env: {}, keys: KEY_LISTS, lib: undefined };
  const p = new Profiles(ctx, () => {});
  assert.deepEqual(profileMaps(p, project, root, "php", edges), []);
  fs.writeFileSync(path.join(project, ".ai", "verify", "shop.map"), "");
  fs.writeFileSync(path.join(project, ".ai", "verify", "php.map"), "");
  assert.deepEqual(profileMaps(p, project, root, "php", edges), [".ai/verify/shop.map", ".ai/verify/php.map"]);
});

// --- this repository's own map --------------------------------------------------------------------------------------

const OWN_MAP = path.join(repoRoot, ".ai", "verify", "shell.map");
const ownMap = (): string => fs.readFileSync(OWN_MAP, "utf8");

/** The decision tokens of every rule: `[line number, filter tokens]`, comments and blank lines left out. */
function decisions(): Array<[number, string[]]> {
  const out: Array<[number, string[]]> = [];
  ownMap().split("\n").forEach((raw, i) => {
    const words = raw.replace(/\r$/, "").replace(/#.*$/, "").split(/\s+/).filter((w) => w !== "");
    if (words.length > 1) out.push([i + 1, words.slice(1)]);
  });
  return out;
}

const decide = (...paths: string[]): Map<string, string> => new Map(mapApply(ownMap(), paths).map((l) => [l.split("\t")[0] as string, l.split("\t")[1] as string]));

test("the repository's own shell.map is a valid map", () => {
  assert.equal(mapCheck(ownMap()), undefined);
});

test("the repository's own shell.map decides the paths of its areas: tests for code, nothing for prose, and a specific line beats a general one", () => {
  const code = [
    "scripts/jig-session-hook",
    "adapters/claude/adapter.sh",
    "profiles/shell/verify.sh",
    "scripts/jig",
    "templates/gitignore",
    "skills/jig-review/SKILL.md",
    "tests/routing/jig-review.cases",
    "templates/AGENTS.md",
    "docs/install.mdx",
  ];
  const prose = ["docs/concepts.mdx", "AGENTS.md", ".ai/manifest"];
  const got = decide(...code, ...prose);
  for (const p of code) {
    const d = got.get(p) as string;
    assert.ok(d !== "?" && d !== "-" && d !== "ALL", `${p} is decided by no line, or runs no test or all of them: ${d}`);
  }
  // Prose affects no test, stated by a line and not left to the built-in rules: the one decision a run cannot confirm.
  for (const p of prose) assert.equal(got.get(p), "-", p);
  // One template is read by a suite the general templates/** line does not name, and the specific line above it must win.
  assert.notEqual(got.get("templates/AGENTS.md"), got.get("templates/gitignore"));
});

// Every filter the map names selects a test: tests/run.sh takes a filter as a substring of <file>::<test>, and one that matches
// nothing narrows a run to fewer tests than the line promises, green all the same.
test("every filter of the repository's own shell.map names a test file, and a test of it when it gives a name", () => {
  const missing: string[] = [];
  for (const [line, tokens] of decisions()) {
    for (const tok of tokens) {
      if (tok === "-" || tok === "ALL") continue;
      const at = tok.indexOf("::");
      const file = at < 0 ? tok : tok.slice(0, at);
      const name = at < 0 ? "" : tok.slice(at + 2);
      const path_ = path.join(repoRoot, "tests", `${file}.t.sh`);
      if (!fs.existsSync(path_)) missing.push(`line ${line}: ${tok}`);
      else if (name !== "" && !fs.readFileSync(path_, "utf8").split("\n").some((l) => l.startsWith(name))) missing.push(`line ${line}: ${tok}`);
    }
  }
  assert.deepEqual(missing, [], "shell.map filters that select no test");
});

test("a change to the TypeScript port runs the TypeScript suite, and no path runs a parity replay", () => {
  const got = decide("next/ts/src/core/task/ship.ts", "next/ts/src/cli/task.ts", "next/ts/src/core/verify/profiles/node.ts", "next/ts/src/core/verify/profile-run.ts", "tests/lib/next-ts.sh");
  for (const [p, d] of got) {
    assert.ok(d.split(" ").includes("next-ts::"), `${p} does not run the TypeScript suite: ${d}`);
    assert.ok(!d.includes("parity"), `${p} runs a parity replay: ${d}`);
  }
  // A profile module and what it runs on are held by the TypeScript suite alone, not by the hooks' scenes.
  assert.equal(got.get("next/ts/src/core/verify/profiles/node.ts"), "next-ts::");
  assert.equal(got.get("next/ts/src/core/verify/profile-run.ts"), "next-ts::");
});
