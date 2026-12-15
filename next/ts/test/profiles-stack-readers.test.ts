// The two readers of the profile stack outside `jig verify`: the `profiles unreached:` line of `jig status`, and the paths a
// stack's profiles declare under `carry:` that `jig task start --worktree` carries. Moved from tests/profiles.t.sh (task
// bash-tests-to-ts-6: profiles_reached, profiles_unreached, profiles_carry). Rests on
// adr-20261117-profiles-lists-top-layers-and-jig-resolves-the-stack.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jig, writeFile } from "./task-helpers.ts";
import { commitAll, linkScene, nestedProject, startWorktree } from "./task-worktree-helpers.ts";
import { makeProject, tmpDir } from "./helpers.ts";

type T = { after(fn: () => void): void };

/** A project whose `.ai/config.yaml` is `config` and whose `.ai/profiles` holds `profiles` (name -> profile.yaml lines). */
function project(t: T, config: string, profiles: Record<string, string>): string {
  const root = makeProject(tmpDir(t), config);
  for (const [name, text] of Object.entries(profiles)) {
    fs.mkdirSync(path.join(root, ".ai", "profiles", name), { recursive: true });
    fs.writeFileSync(path.join(root, ".ai", "profiles", name, "profile.yaml"), text);
  }
  return root;
}

const unreached = async (root: string): Promise<string | undefined> => {
  const r = await jig(root, ["status"]);
  assert.equal(r.code, 0, r.err);
  return r.out.split("\n").find((l) => l.startsWith("profiles unreached:"));
};

test("jig status names the installed profile no stack reaches; a base reached through extends is reached", async (t) => {
  const stray = project(t, "profiles: [app]\n", { generic: "name: generic\n", app: "name: app\n", warehouse: "name: warehouse\n" });
  assert.equal(await unreached(stray), "profiles unreached: warehouse (not in profiles: in .ai/config.yaml, so never run)");

  const listed = project(t, "profiles: [app]\n", { generic: "name: generic\n", app: "name: app\n" });
  assert.equal(await unreached(listed), undefined, "everything installed is listed");

  const viaExtends = project(t, "profiles: [warehouse]\n", { generic: "name: generic\n", base: "name: base\n", warehouse: "name: warehouse\nextends: base\n" });
  assert.equal(await unreached(viaExtends), undefined, "a base that runs is never named unreached");
});

test("jig status names nothing when the stack does not resolve, and nothing without a profiles directory", async (t) => {
  const broken = project(t, "profiles: [warehouse]\n", { generic: "name: generic\n", warehouse: "name: warehouse\nextends: missing\n", stray: "name: stray\n" });
  assert.equal(await unreached(broken), undefined, "a stack that does not resolve reaches nothing knowable");

  const none = makeProject(tmpDir(t), "profiles: [php]\n");
  assert.equal(await unreached(none), undefined);
});

test("a task worktree carries what the stack's profiles declare, a base's included; an unresolved stack falls back to the listed profiles", linkScene, async (t) => {
  const layered = nestedProject(t, { config: "profiles: [top]\n" });
  for (const [name, text] of [
    ["generic", "name: generic\ndetect: always\n"],
    ["top", "name: top\nextends: base\n"],
    ["base", "name: base\ncarry: [vendor]\n"],
  ] as const) {
    fs.mkdirSync(path.join(layered, ".ai", "profiles", name), { recursive: true });
    fs.writeFileSync(path.join(layered, ".ai", "profiles", name, "profile.yaml"), text);
  }
  commitAll(layered, "profiles");
  writeFile(layered, "vendor/pkg/autoload.php", "autoload\n");
  const a = await startWorktree(layered, "T-1");
  assert.equal(a.r.code, 0, a.r.err);
  assert.match(a.r.err, /carried vendor/);
  assert.equal(fs.readFileSync(path.join(a.wt, "vendor", "pkg", "autoload.php"), "utf8"), "autoload\n");

  const broken = nestedProject(t, { config: "profiles: [top]\n" });
  for (const [name, text] of [
    ["generic", "name: generic\ndetect: always\n"],
    ["top", "name: top\ncarry: [node_modules]\nextends: ghost\n"],
  ] as const) {
    fs.mkdirSync(path.join(broken, ".ai", "profiles", name), { recursive: true });
    fs.writeFileSync(path.join(broken, ".ai", "profiles", name, "profile.yaml"), text);
  }
  commitAll(broken, "profiles");
  writeFile(broken, "node_modules/pkg/index.js", "module\n");
  const b = await startWorktree(broken, "T-1");
  assert.equal(b.r.code, 0, b.r.err);
  assert.match(b.r.err, /carried node_modules/);
  assert.equal(fs.readFileSync(path.join(b.wt, "node_modules", "pkg", "index.js"), "utf8"), "module\n");
});
