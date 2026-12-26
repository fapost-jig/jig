// What the local file may hold for the keys that decide what one person's agent does, and that the project's file never
// answers for them. Moved from v0.51.2 tests/config.t.sh (task bash-tests-to-ts-5, block CF2): test_config_set_route_depth_
// validation, _release_merge_validation, _upgrade_merge_validation, _model_keys_take_any_value_the_file_can_hold,
// test_config_executor_runtime_keys_accept_only_supported_local_runtimes, test_config_github_account_is_local_only_text_set_
// shown_and_unset, test_config_*_is_local_only, test_config_model_keys_are_local_only_and_off_by_default,
// test_config_codex_model_keys_are_opaque_local_only_and_off_by_default, test_git_flow_is_not_a_local_key, and the same
// -named live tests of tests/config-readers.t.sh that run `jig status`.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KEY_ROWS } from "../src/core/config/registry.ts";
import { accepts, configProject, jigConfig, local, rejects } from "./config-helpers.ts";
import { jig } from "./task-helpers.ts";

/** What `jig config keys` shows for `key` while nothing sets it: the registry's default, or `-` when it has none. */
const registryDefault = (key: string): string => (KEY_ROWS.find((r) => r.key === key)?.default ?? "") || "-";

/**
 * `jig status` says the project's value for `key` is ignored, and `jig config keys` lists `key` as local only with the
 * default `def` (`-` for a key that is off by default).
 */
async function localOnly(dir: string, key: string, value: string, def: string): Promise<void> {
  fs.appendFileSync(path.join(dir, ".ai/config.yaml"), `${key}: ${value}\n`);
  const status = await jig(dir, ["status"]);
  assert.equal(status.code, 0, status.err);
  assert.ok(
    status.out.split("\n").includes(`config.local: ${key} in .ai/config.yaml is ignored (set it in .ai/config.local.yaml)`),
    `${key}: ${status.out}`,
  );
  const keys = await jigConfig(dir, ["keys"]);
  assert.equal(keys.code, 0, keys.err);
  assert.ok(keys.out.split("\n").includes(`${key.padEnd(31)}${def.padEnd(25)}${"default".padEnd(9)}local only`), `${key}: ${keys.out}`);
}

test("route.depth, release.merge and upgrade.merge take their two words and nothing else", async (t) => {
  const dir = configProject(t);
  await accepts(dir, "route.depth", "full");
  await accepts(dir, "route.depth", "lean");
  for (const v of ["light", "Lean"]) await rejects(dir, "route.depth", v);
  for (const key of ["release.merge", "upgrade.merge"]) {
    await accepts(dir, key, "agent");
    await accepts(dir, key, "human");
    await rejects(dir, key, "nobody");
  }
});

test("the model keys take any value the file can hold, and only what it cannot hold is refused", async (t) => {
  const dir = configProject(t);
  await accepts(dir, "claude.implement_model", "sonnet");
  await accepts(dir, "claude.review_model", "claude-opus-4-1");
  await accepts(dir, "claude.review_model", "opus[1m]");
  await accepts(dir, "claude.implement_model", "a model nobody has heard of");
  const file = local(dir) ?? "";
  assert.match(file, /^claude\.implement_model: a model nobody has heard of$/m);
  assert.match(file, /^claude\.review_model: opus\[1m\]$/m);
  await rejects(dir, "claude.review_model", "opus#1");
  await rejects(dir, "claude.review_model", "");
  await accepts(dir, "codex.implement_model", "gpt-6-luna");
  await accepts(dir, "codex.review_model", "a model nobody has heard of");
  assert.match(local(dir) ?? "", /^codex\.implement_model: gpt-6-luna$/m);
  assert.match(local(dir) ?? "", /^codex\.review_model: a model nobody has heard of$/m);
  await rejects(dir, "codex.review_model", "gpt#6");
  await rejects(dir, "codex.implement_model", "");
});

test("the executor runtime keys take claude or codex, and the executor models take any value", async (t) => {
  const dir = configProject(t);
  await accepts(dir, "executor.implement_runtime", "claude");
  await accepts(dir, "executor.review_runtime", "codex");
  await rejects(dir, "executor.implement_runtime", "gemini");
  const r = await jigConfig(dir, ["set", "executor.implement_runtime", "gemini", "--local"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("not a runtime: claude or codex"), r.err);
  await rejects(dir, "executor.review_runtime", "");
  await accepts(dir, "executor.implement_model", "a future model");
  await accepts(dir, "executor.review_model", "opus[1m]");
});

test("github.account is free text: set, shown, unset, and refused empty", async (t) => {
  const dir = configProject(t);
  await accepts(dir, "github.account", "bob");
  assert.match(local(dir) ?? "", /^github\.account: bob$/m);
  const shown = await jigConfig(dir, ["show", "--local"]);
  assert.equal(shown.code, 0, shown.err);
  assert.ok(shown.out.includes("github.account: bob"), shown.out);
  assert.ok(!shown.out.includes("ignored:"), shown.out);
  const unset = await jigConfig(dir, ["unset", "github.account", "--local"]);
  assert.equal(unset.code, 0, unset.err);
  assert.ok(!(await jigConfig(dir, ["show", "--local"])).out.includes("github.account"));
  await rejects(dir, "github.account", "");
});

test("the project's file never answers for route.depth, release.merge, upgrade.merge, a model, a runtime or github.account, and status says so", async (t) => {
  const dir = configProject(t);
  // The models, the runtime and github.account are off by default: their row says `-` (v0.51.2 asserted `- local only`).
  const cases: Array<[string, string, string]> = [
    ["release.merge", "human", registryDefault("release.merge")],
    ["upgrade.merge", "human", registryDefault("upgrade.merge")],
    ["route.depth", "lean", registryDefault("route.depth")],
    ["claude.review_model", "opus", "-"],
    ["codex.review_model", "gpt-6.1-sol", "-"],
    ["executor.review_runtime", "claude", "-"],
    ["github.account", "carol", "-"],
  ];
  for (const [key, value, def] of cases) await localOnly(dir, key, value, def);
});

test("git.flow is not a local key", async (t) => {
  const dir = configProject(t);
  const r = await jigConfig(dir, ["set", "git.flow", "staging", "--local"]);
  assert.equal(r.code, 1);
  assert.ok(r.err.includes("git.flow is not a local key"), r.err);
  assert.equal(local(dir), undefined);
});
