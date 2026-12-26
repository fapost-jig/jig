// The registry of `jig config` against everything that has to agree with it: the call sites in the port, the table in
// schemas/config.md, the template, the docs page and the jig-setup skill, and what its own rows promise. Moved from v0.51.2
// tests/config.t.sh (task bash-tests-to-ts-5, block CF2): test_config_inventory_*, test_config_local_key_lists_are_inside_
// the_inventory, test_jig_setup_names_every_local_key, test_config_registry_*, test_config_json_scope_and_secret_follow_the_
// lists_they_are_derived_from. The bash twin of the call-site check (tests/config-readers.t.sh) greps scripts/ and stays with
// the bash; this one reads the port's own sources.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KEY_ROWS, LOCAL_KEYS, LOCAL_ONLY_KEYS, isKnownKey, isLocalKey, isLocalOnlyKey, isSecretKey, keyScope } from "../src/core/config/registry.ts";
import { configValueProblem } from "../src/core/config/validate.ts";
import { jigConfig, configProject } from "./config-helpers.ts";
import { packageRoot, repoRoot } from "./helpers.ts";

const read = (...p: string[]): string => fs.readFileSync(path.join(repoRoot, ...p), "utf8");

/** `_config_normalise`: a default as a reader is handed it: `[claude, codex]` is `claude codex`. */
const normalise = (d: string): string => d.replace(/[[\]]/g, "").replace(/,/g, " ").replace(/ {2,}/g, " ").trim();

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []));
}

/** The literal calls of the port's readers: `cfg(ctx, ctx.keys, "key", "default")`, `cfgBool`, `cfgList` and the `c(...)`/`cfgOf(...)` wrappers around them. */
function readSites(): Map<string, Set<string>> {
  const re = /(?<!\w)(?:this\.)?(?:cfg\w*|c)\(([^()"]*,\s*)?"([a-z][A-Za-z0-9_.]*)"(?:,\s*("[^"]*"|[\w.]+))?\)/g;
  const sites = new Map<string, Set<string>>();
  for (const file of walk(path.join(packageRoot, "src"))) {
    if (file.endsWith(path.join("core", "config", "registry.ts"))) continue;
    for (const m of fs.readFileSync(file, "utf8").matchAll(re)) {
      const key = m[2] as string;
      const raw = m[3];
      const def = raw === undefined ? "" : raw.startsWith('"') ? raw.slice(1, -1) : raw;
      const set = sites.get(key) ?? new Set<string>();
      set.add(normalise(def));
      sites.set(key, set);
    }
  }
  return sites;
}

test("the registry and the literal reader calls of the port name the same keys, with the same defaults", () => {
  const sites = readSites();
  const rows = new Map(KEY_ROWS.map((r) => [r.key, r]));
  for (const [key, defaults] of sites) {
    const row = rows.get(key);
    assert.ok(row !== undefined, `${key} is read in src/ and is in no registry row`);
    for (const d of defaults) {
      // `git.worktree_root` is read with no default: _task_worktree_root builds ../<project>.worktrees from the directory's name,
      // which no literal can hold. An empty default elsewhere is a read that only asks whether the key is set.
      if (key === "git.worktree_root" || d === "") continue;
      assert.equal(d, normalise(row.default), `${key} is read with the default ${JSON.stringify(d)}, the registry's is ${JSON.stringify(row.default)}`);
    }
  }
  // A key no literal call reads is one read through a name built from parts: hooks.<gate>, executor.<field>, <runtime>.<stage>_model.
  const built = KEY_ROWS.map((r) => r.key).filter((k) => !sites.has(k));
  assert.deepEqual(built.filter((k) => !/^(hooks\.(ready|consolidate|ship)|executor\.\w+|(claude|codex)\.\w+_model)$/.test(k)), [], "keys no reader reads");
  const source = walk(path.join(packageRoot, "src")).map((f) => fs.readFileSync(f, "utf8")).join("\n");
  for (const pattern of ["`hooks.${", "`executor.${", "`${rt}.${stage}_model`"]) assert.ok(source.includes(pattern), `no reader builds ${pattern}`);
});

test("the registry and the table in schemas/config.md name the same keys with the same defaults", () => {
  const table: Array<[string, string]> = [];
  for (const line of read("schemas", "config.md").split("\n")) {
    const m = /^\| `([a-z][A-Za-z0-9_.]*)` \| (?:`([^`]*)`|-) \|/.exec(line);
    if (m !== null) table.push([m[1] as string, normalise(m[2] ?? "")]);
  }
  // The table groups keys by subject, the registry by the order `jig config keys` lists them in: only the set is compared.
  const byKey = (a: [string, string], b: [string, string]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  assert.deepEqual(
    table.sort(byKey),
    KEY_ROWS.map((r): [string, string] => [r.key, normalise(r.default)]).sort(byKey),
  );
});

test("every key a project's file may answer for is in the template, and every key is named on the docs page", () => {
  const template = read("templates", "config.yaml");
  const docs = read("docs", "configuration.mdx");
  const missingTemplate = KEY_ROWS.map((r) => r.key).filter((k) => !isLocalOnlyKey(k) && !new RegExp(`^#?\\s*${k.replace(/\./g, "\\.")}:`, "m").test(template));
  assert.deepEqual(missingTemplate, [], "templates/config.yaml never mentions these");
  const missingDocs = KEY_ROWS.map((r) => r.key).filter((k) => !docs.includes(`\`${k}\``));
  assert.deepEqual(missingDocs, [], "docs/configuration.mdx never names these");
});

test("the two lists of local keys are inside the registry", () => {
  assert.deepEqual([...LOCAL_KEYS, ...LOCAL_ONLY_KEYS].filter((k) => !isKnownKey(k)), []);
  assert.deepEqual(LOCAL_ONLY_KEYS.filter((k) => !isLocalKey(k)), [], "a local-only key is a local key");
});

test("the jig-setup skill names every local key", () => {
  const skill = read("skills", "jig-setup", "SKILL.md");
  assert.deepEqual(LOCAL_KEYS.filter((k) => !skill.includes(`\`${k}\``)), []);
});

test("every row has a kind and a description, and what a kind promises is true", () => {
  const kinds = ["boolean", "choice", "duration", "number", "text", "list"];
  for (const r of KEY_ROWS) {
    assert.ok(kinds.includes(r.kind), `${r.key}: kind "${r.kind}" is not one of the kinds`);
    assert.ok(r.description !== "", `${r.key}: no description`);
    assert.ok(!r.description.includes("\\"), `${r.key}: backslash in description`);
    assert.ok(!r.description.includes("|"), `${r.key}: a bar in the description would be a sixth field`);
    if (r.kind === "boolean" || r.kind === "choice") assert.ok(r.allowed.length > 0, `${r.key}: a ${r.kind} with no allowed values`);
    else assert.deepEqual(r.allowed, [], `${r.key}: allowed values on a ${r.kind}`);
    if (r.kind === "boolean") assert.deepEqual(r.allowed, ["true", "false"], `${r.key}: a boolean allows true,false`);
    assert.match(r.key, /^[a-z][A-Za-z0-9_.]*$/);
  }
  assert.equal(new Set(KEY_ROWS.map((r) => r.key)).size, KEY_ROWS.length, "a key has two rows");
});

test("the allowed values of a local boolean or choice are what the validator accepts, and nothing else is", () => {
  for (const r of KEY_ROWS) {
    if ((r.kind !== "boolean" && r.kind !== "choice") || !isLocalKey(r.key)) continue;
    for (const v of r.allowed) {
      assert.equal(configValueProblem(r.key, v), undefined, `${r.key}: allowed value ${v} is refused`);
      assert.notEqual(configValueProblem(r.key, v.toUpperCase()), undefined, `${r.key}: ${v} is taken in upper case`);
    }
    assert.notEqual(configValueProblem(r.key, "not-one-of-them"), undefined, `${r.key}: a value outside the set is accepted`);
  }
});

test("the default of a choice or a boolean is one of its allowed values", () => {
  for (const r of KEY_ROWS) {
    if ((r.kind !== "boolean" && r.kind !== "choice") || r.default === "") continue;
    assert.ok(r.allowed.includes(r.default), `${r.key}: default ${r.default} is not allowed`);
  }
});

test("the json scope of every key is the one its lists derive, and exactly one key is a secret", async (t) => {
  const dir = configProject(t);
  const r = await jigConfig(dir, ["keys", "--json"]);
  const keys = (JSON.parse(r.out) as { data: { keys: Array<{ key: string; scope: string; secret: boolean }> } }).data.keys;
  assert.deepEqual(keys.map((k) => [k.key, k.scope]), KEY_ROWS.map((row) => [row.key, keyScope(row.key)]));
  assert.deepEqual(keys.filter((k) => k.secret).map((k) => k.key), ["notify.telegram.token"]);
  assert.deepEqual(KEY_ROWS.filter((row) => isSecretKey(row.key)).map((row) => row.key), ["notify.telegram.token"]);
  assert.equal(r.out.match(/"secret":true/g)?.length, 1);
});

test("a key is a whole word of a list and a whole row of the registry: two neighbours joined by a blank are none", () => {
  for (const [a, b] of [["agent.git", "autopilot.git"], ["housekeeping.cadence", "housekeeping.fetch"]] as const) {
    for (const sep of [" ", "\t", "\n"]) {
      const odd = `${a}${sep}${b}`;
      assert.equal(isLocalKey(odd), false, JSON.stringify(odd));
      assert.equal(isLocalOnlyKey(odd), false, JSON.stringify(odd));
      assert.equal(isKnownKey(odd), false, JSON.stringify(odd));
      assert.equal(keyScope(odd), "project");
    }
  }
  for (const odd of ["", "nope", "agent.git\n", "notify_telegram_token", "notify.telegram.token\n"]) {
    assert.deepEqual([keyScope(odd), isKnownKey(odd), isLocalKey(odd), isLocalOnlyKey(odd), isSecretKey(odd)], ["project", false, false, false, false], JSON.stringify(odd));
  }
  assert.equal(isKnownKey(KEY_ROWS[0]?.key as string), true);
  const adjacentRows = `${KEY_ROWS[0]?.key as string}\n${KEY_ROWS[1]?.key as string}`;
  assert.equal(isKnownKey(adjacentRows), false);
});
