// The jvm module (core/verify/profiles/jvm.ts) against stub `gradle` and `mvn` on a PATH of the test's own.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jvm } from "../src/core/verify/profiles/jvm.ts";
import type { MergedRow } from "../src/core/verify/profiles.ts";
import type { ProfileInput, ProfileResult } from "../src/core/verify/profile-run.ts";
import { tmpDir } from "./helpers.ts";

const TABLE: MergedRow[] = [{ role: "tests", field: "narrowed", value: "{selection}" }];

interface Project {
  root: string;
  bin: string;
  log: string;
}

/** A project with files, and a `bin/` holding a `gradle` and an `mvn` that answer `--version` and log every other call. */
function project(t: { after(fn: () => void): void }, files: Record<string, string>): Project {
  const base = tmpDir(t);
  const root = path.join(base, "proj");
  const bin = path.join(base, "bin");
  const log = path.join(base, "calls.log");
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  const stub = (name: string, version: string): void =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\ncase "$*" in *--version) echo "${version}"; exit 0 ;; esac\necho "${name} $*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  stub("gradle", "Gradle 8.5");
  stub("mvn", "Apache Maven 3.9.6");
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return { root, bin, log };
}

function calls(p: Project): string[] {
  return fs.existsSync(p.log) ? fs.readFileSync(p.log, "utf8").split("\n").filter((l) => l !== "") : [];
}

function run(p: Project, over: Partial<ProfileInput> = {}, withTool = true): Promise<ProfileResult> {
  const input: ProfileInput = { name: "jvm", dir: "", explain: false, scope: undefined, mapped: undefined, covered: "", checks: TABLE, streams: "merged", ...over };
  return jvm(input, { root: p.root, env: { PATH: withTool ? `${p.bin}:/usr/bin:/bin` : path.join(p.root, "no-bin") }, tmpDir: p.root });
}

const changed = (...files: string[]) => ({ files, base: "", fullRun: "" });
const skipOnWindows = { skip: process.platform === "win32" };

test("a change inside a Gradle subproject runs that subproject's check task", skipOnWindows, async (t) => {
  const p = project(t, { "settings.gradle": "", "build.gradle": "", "services/api/build.gradle": "", "services/api/src/Api.java": "" });
  const r = await run(p, { scope: changed("services/api/src/Api.java") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "jvm: tests (gradle check): pass (8.5, scope: 1 subprojects)\n");
  assert.deepEqual(calls(p), ["gradle :services:api:check"]);
});

test("a Maven module change runs -pl <module> -am test, and a root pom.xml runs the full set", skipOnWindows, async (t) => {
  const p = project(t, { "pom.xml": "", "core/pom.xml": "", "core/src/Core.java": "" });
  const r = await run(p, { scope: changed("core/src/Core.java") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6, scope: 1 modules)\n");
  const all = await run(p, { scope: changed("pom.xml") });
  assert.equal(all.output, "jvm: tests (mvn test): pass (Apache Maven 3.9.6, scope: not narrowable, ran full set)\n");
  assert.deepEqual(calls(p), ["mvn -pl core -am test", "mvn test"]);
});

test("without gradle or a wrapper the check skips and the run ends 2; with no build file both skip", skipOnWindows, async (t) => {
  const p = project(t, { "build.gradle": "" });
  const r = await run(p, {}, false);
  assert.equal(r.code, 2);
  assert.equal(r.output, "jvm: tests (gradle check): skip (gradlew not found and gradle not found on PATH)\n");
  const bare = project(t, {});
  const none = await run(bare);
  assert.equal(none.code, 2);
  assert.equal(none.output, "jvm: tests (gradle check): skip (no build.gradle(.kts) or settings.gradle(.kts) at the repository root)\njvm: tests (mvn test): skip (no pom.xml at the repository root)\n");
});

test("a plan names the Gradle subprojects, and the Maven side that is absent", skipOnWindows, async (t) => {
  const p = project(t, { "build.gradle": "", "app/build.gradle.kts": "", "app/src/A.kt": "" });
  const r = await run(p, { explain: true, scope: changed("app/src/A.kt") });
  assert.equal(r.code, 0, r.output);
  assert.equal(r.output, "PLAN jvm: tests (gradle check): filtered (Gradle subprojects: app)\nPLAN jvm: tests (mvn test): skip (no root pom.xml)\n");
});
