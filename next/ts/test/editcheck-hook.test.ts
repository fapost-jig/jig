// The edit hook's run (core/editcheck/hook.ts) on a project with fake tools: the verdict, the message, the silences, the
// limit and the memory of a check that was stopped at it. The tools are `sh` scripts that record their calls.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { checkOnEdit, MAX_CHARS } from "../src/core/editcheck/hook.ts";
import { PLACEMENT_TTL_SECONDS, placementFile, placementOf } from "../src/core/editcheck/placement.ts";
import type { Resolver } from "../src/core/editcheck/placement.ts";
import type { RunEnv, RunEnvIo } from "../src/core/verify/runenv.ts";
import { isSlow, memoryFile, rememberSlow, SLOW_HOLD_SECONDS } from "../src/core/editcheck/memory.ts";
import { CAN_RUN, calls, claudePayload, codexPayload, NOW, project } from "./editcheck-helpers.ts";
import type { Proj } from "./editcheck-helpers.ts";

const opts = { skip: !CAN_RUN };

/** A package with eslint (a fake tool that answers `script`) and its config, and one source file. */
function eslintProject(t: Parameters<typeof project>[0], script: string, config = "git.base_branch: main\n"): { p: Proj; file: string } {
  const p = project(t, config);
  p.put("pkg/package.json", "{}\n");
  p.put("pkg/eslint.config.js", "");
  p.tool("pkg/node_modules/.bin/eslint", script);
  return { p, file: p.put("pkg/src/a.ts", "export const a = 1;\n") };
}

test("a failing check: status 2, a header naming the file, the check and the command, then the tool's output", opts, async (t) => {
  const { p, file } = eslintProject(t, "echo '  1:7  error  no-unused-vars'\necho '1 problem'\nexit 1");
  const v = await checkOnEdit(p.loose(), claudePayload(p.root, file));
  assert.equal(v.code, 2);
  assert.equal(v.message, "jig check-on-edit: pkg/src/a.ts: eslint failed (pkg/node_modules/.bin/eslint src/a.ts)\n  1:7  error  no-unused-vars\n1 problem\n");
  assert.deepEqual(calls(p), ["eslint src/a.ts"]);
});

test("a clean file, a tool that cannot do its job, and a tool that is not there are all silent", opts, async (t) => {
  const clean = eslintProject(t, "exit 0");
  assert.deepEqual(await checkOnEdit(clean.p.loose(), claudePayload(clean.p.root, clean.file)), { code: 0, message: "" });
  // eslint answers 2 for its own trouble (a broken configuration): not a finding.
  const broken = eslintProject(t, "echo 'Oops! Something went wrong'\nexit 2");
  assert.deepEqual(await checkOnEdit(broken.p.loose(), claudePayload(broken.p.root, broken.file)), { code: 0, message: "" });
  const killed = eslintProject(t, "kill -9 $$");
  assert.deepEqual(await checkOnEdit(killed.p.loose(), claudePayload(killed.p.root, killed.file)), { code: 0, message: "" });
  const cannot = eslintProject(t, "");
  fs.writeFileSync(`${cannot.p.root}/pkg/node_modules/.bin/eslint`, "#!/nonexistent/interpreter\n");
  assert.deepEqual(await checkOnEdit(cannot.p.loose(), claudePayload(cannot.p.root, cannot.file)), { code: 0, message: "" });
});

test("the output is cut to 40 lines a check and 8000 characters in all", opts, async (t) => {
  const many = eslintProject(t, "i=0; while [ $i -lt 100 ]; do echo \"line $i\"; i=$((i+1)); done; exit 1");
  const v = await checkOnEdit(many.p.loose(), claudePayload(many.p.root, many.file));
  const lines = v.message.trimEnd().split("\n");
  assert.equal(lines.length, 1 + 40 + 1);
  assert.equal(lines[1], "line 0");
  assert.equal(lines[40], "line 39");
  assert.equal(lines[41], "... (60 more lines)");
  const wide = eslintProject(t, "i=0; while [ $i -lt 40 ]; do printf '%0300d\\n' 0; i=$((i+1)); done; exit 1");
  const w = await checkOnEdit(wide.p.loose(), claudePayload(wide.p.root, wide.file));
  assert.equal(w.code, 2);
  assert.ok(w.message.length <= MAX_CHARS + "\n... (output cut)\n".length, String(w.message.length));
  assert.ok(w.message.endsWith("... (output cut)\n"));
});

test("tsc runs on the whole project and only the edited file's diagnostics are shown", opts, async (t) => {
  const p = project(t);
  p.put("pkg/package.json", "{}\n");
  p.put("pkg/tsconfig.json", "{}\n");
  p.tool(
    "pkg/node_modules/.bin/tsc",
    "echo \"src/other.ts(1,1): error TS1: other\"\necho \"src/a.ts(2,3): error TS2322: mine\"\necho \"  because\"\necho \"src/other.ts(4,4): error TS2: again\"\nexit 2",
  );
  const a = p.put("pkg/src/a.ts", "x\n");
  const b = p.put("pkg/src/b.ts", "x\n");
  const v = await checkOnEdit(p.loose(), claudePayload(p.root, a));
  assert.equal(v.code, 2);
  assert.equal(
    v.message,
    "jig check-on-edit: pkg/src/a.ts: tsc failed (pkg/node_modules/.bin/tsc --noEmit -p tsconfig.json)\nsrc/a.ts(2,3): error TS2322: mine\n  because\n",
  );
  // The same run, for a file with no error of its own: a pass, though tsc failed.
  assert.deepEqual(await checkOnEdit(p.loose(), claudePayload(p.root, b)), { code: 0, message: "" });
});

test("a patch of two files asks a project-wide check once and answers for each file", opts, async (t) => {
  const p = project(t);
  p.put("pkg/package.json", "{}\n");
  p.put("pkg/tsconfig.json", "{}\n");
  p.tool("pkg/node_modules/.bin/tsc", "echo \"src/a.ts(1,1): error TS1: in a\"\necho \"src/b.ts(1,1): error TS2: in b\"\nexit 2");
  p.put("pkg/src/a.ts", "x\n");
  p.put("pkg/src/b.ts", "x\n");
  const patch = "*** Begin Patch\n*** Update File: pkg/src/a.ts\n@@\n-1\n+2\n*** Update File: pkg/src/b.ts\n@@\n-1\n+2\n*** End Patch\n";
  const v = await checkOnEdit(p.loose(), codexPayload(p.root, patch));
  assert.equal(v.code, 2);
  assert.ok(v.message.includes("jig check-on-edit: pkg/src/a.ts: tsc failed"));
  assert.ok(v.message.includes("jig check-on-edit: pkg/src/b.ts: tsc failed"));
  assert.equal(calls(p).length, 1);
});

test("silent for documentation, Jig's own state, ignored files, missing files and files outside the project", opts, async (t) => {
  const { p } = eslintProject(t, "exit 1");
  p.put(".gitignore", "pkg/gen/\n");
  const docs = p.put("pkg/src/readme.md", "x\n");
  const own = p.put(".ai/knowledge/a.ts", "x\n");
  const ignored = p.put("pkg/gen/a.ts", "x\n");
  const outside = project(t).put("a.ts", "x\n");
  for (const f of [docs, own, ignored, outside, `${p.root}/pkg/src/missing.ts`, `${p.root}/pkg/src/note.rst`]) {
    assert.deepEqual(await checkOnEdit(p.loose(), claudePayload(p.root, f)), { code: 0, message: "" }, f);
  }
  assert.deepEqual(calls(p), []);
});

test("silent for an unreadable payload and outside an initialised project", opts, async (t) => {
  const { p, file } = eslintProject(t, "exit 1");
  for (const payload of ["", "nonsense", '{"tool_input":{"file_path":', '{"tool_input":{}}']) {
    assert.deepEqual(await checkOnEdit(p.loose(), payload), { code: 0, message: "" }, payload);
  }
  const bare = project(t);
  fs.rmSync(`${bare.root}/.ai/config.yaml`);
  assert.deepEqual(await checkOnEdit(bare.loose(), claudePayload(bare.root, file)), { code: 0, message: "" });
  assert.deepEqual(calls(p), []);
});

/** The resolver of a test: answers `env` and counts its calls. */
function resolver(env: Partial<RunEnv>): { resolve: Resolver; asked: () => number } {
  let n = 0;
  const resolve: Resolver = async () => {
    n++;
    return { exec: "", where: "host", path: "", refusal: "", ...env };
  };
  return { resolve, asked: () => n };
}

const PAYLOAD = (p: Proj, file: string): string => claudePayload(p.root, file);

test("silent wherever verify would run the checks elsewhere or refuse to run them", opts, async (t) => {
  const { p, file } = eslintProject(t, "exit 1");
  const refused = resolver({ refusal: "the environment is not running" });
  assert.deepEqual(await checkOnEdit(p.loose(), PAYLOAD(p, file), undefined, undefined, refused.resolve), { code: 0, message: "" });
  const prefixed = project(t);
  prefixed.put("pkg/package.json", "{}\n");
  prefixed.put("pkg/eslint.config.js", "");
  prefixed.tool("pkg/node_modules/.bin/eslint", "exit 1");
  const f2 = prefixed.put("pkg/src/a.ts", "x\n");
  const exec = resolver({ exec: "docker compose exec -T app", where: "docker compose exec -T app (detected)" });
  assert.deepEqual(await checkOnEdit(prefixed.loose(), PAYLOAD(prefixed, f2), undefined, undefined, exec.resolve), { code: 0, message: "" });
  assert.deepEqual(calls(p), []);
  assert.deepEqual(calls(prefixed), []);
  // On the host, the same project is checked (the refusal was kept for ten minutes: forget it).
  fs.rmSync(placementFile(p.ctx));
  const host = resolver({});
  assert.equal((await checkOnEdit(p.loose(), PAYLOAD(p, file), undefined, undefined, host.resolve)).code, 2);
});

test("a directory the resolver names (run.path, Herd) goes first on PATH for the tools, and for finding shellcheck", opts, async (t) => {
  const { p, file } = eslintProject(t, 'echo "PATH=$PATH"\nexit 1');
  const v = await checkOnEdit(p.loose(), PAYLOAD(p, file), undefined, undefined, resolver({ path: "/opt/herd/bin" }).resolve);
  assert.equal(v.code, 2);
  assert.ok(v.message.includes("PATH=/opt/herd/bin:"), v.message);
  // shellcheck is on no PATH of the hook's own, only in the directory the resolver names.
  const q = project(t, "git.base_branch: main\n", { PATH: "/nonexistent" });
  q.tool("herd/shellcheck", "exit 1");
  const sh = q.put("scripts/x.sh", "echo\n");
  assert.deepEqual(await checkOnEdit(q.loose(), PAYLOAD(q, sh), undefined, undefined, resolver({}).resolve), { code: 0, message: "" });
  assert.equal((await checkOnEdit(q.loose(), PAYLOAD(q, sh), undefined, undefined, resolver({ path: `${q.root}/herd` }).resolve)).code, 0, "still the kept answer: host, no path");
  fs.rmSync(placementFile(q.ctx));
  assert.equal((await checkOnEdit(q.loose(), PAYLOAD(q, sh), undefined, undefined, resolver({ path: `${q.root}/herd` }).resolve)).code, 2);
});

test("the placement is kept for ten minutes, per root and per run.exec and run.path, and asked again after", opts, async (t) => {
  const { p, file } = eslintProject(t, "exit 1");
  const r = resolver({});
  const run = (at = NOW): Promise<unknown> => {
    const loose = p.loose();
    return checkOnEdit({ ...loose, base: { ...loose.base, clock: fixedClock(at) } }, PAYLOAD(p, file), undefined, undefined, r.resolve);
  };
  await run();
  await run(NOW + 30);
  assert.equal(r.asked(), 1);
  assert.ok(fs.readFileSync(placementFile(p.ctx), "utf8").startsWith(`${NOW}\t${p.root}|auto|auto\t0\t`));
  await run(NOW + PLACEMENT_TTL_SECONDS - 1);
  assert.equal(r.asked(), 1);
  await run(NOW + PLACEMENT_TTL_SECONDS);
  assert.equal(r.asked(), 2);
  // A changed setting is a new key: asked again at once.
  fs.writeFileSync(`${p.root}/.ai/config.yaml`, "git.base_branch: main\nrun.exec: host\n");
  await run(NOW + PLACEMENT_TTL_SECONDS);
  assert.equal(r.asked(), 3);
  // A resolver that fails is silence, and a damaged file is asked again.
  fs.writeFileSync(placementFile(p.ctx), "garbage\n");
  const failing: Resolver = async () => {
    throw new Error("docker is gone");
  };
  const loose = p.loose();
  assert.deepEqual(await checkOnEdit(loose, PAYLOAD(p, file), undefined, undefined, failing), { code: 0, message: "" });
});

test("each question of the placement is bounded, and an answer a cut-off question led to is silence, kept", opts, async (t) => {
  const p = project(t);
  const limits: Array<number | undefined> = [];
  const answer = (timedOut: boolean) => ({ code: timedOut ? 143 : 0, stdout: Buffer.from(""), stderr: Buffer.from(""), timedOut });
  const io = (timedOut: boolean): RunEnvIo => ({
    exec: async (_cmd, _args, o = {}) => {
      limits.push(o.timeoutMs);
      return answer(timedOut);
    },
    environment: async (_prefix, _args, o = {}) => {
      limits.push(o.timeoutMs);
      return answer(timedOut);
    },
    onPath: () => true,
  });
  // A resolver that asks docker once and then answers "the host": its answer stands unless the question was cut off.
  const asks: Resolver = async (_ctx, via) => {
    await via.exec("docker", ["ps", "-q"]);
    return { exec: "", where: "host", path: "", refusal: "" };
  };
  assert.deepEqual(await placementOf(p.ctx, NOW, asks, io(false), 3), { silent: false, path: "" });
  assert.deepEqual(limits, [3000]);
  // The environment's prefix is never started: a resolver that probes one is answered without it, and its environment is silence.
  fs.rmSync(placementFile(p.ctx));
  const probes: Resolver = async (_ctx, via) => {
    const r = await via.environment(["./bin/wrapper"], ["sh", "-c", "exit 0"]);
    return { exec: "./bin/wrapper", where: "run.exec", path: "", refusal: r.code === 0 ? "" : "not running" };
  };
  assert.deepEqual(await placementOf(p.ctx, NOW, probes, io(false), 3), { silent: true, path: "" });
  assert.deepEqual(limits, [3000], "the prefix was not started");
  fs.rmSync(placementFile(p.ctx));
  assert.deepEqual(await placementOf(p.ctx, NOW, asks, io(true), 3), { silent: true, path: "" });
  assert.ok(fs.readFileSync(placementFile(p.ctx), "utf8").startsWith(`${NOW}\t${p.root}|auto|auto\t1\t`), "the silence is kept");
});

test("a file name that starts with a dash reaches the tool as ./name", opts, async (t) => {
  const p = project(t);
  p.put("package.json", "{}\n");
  p.put("eslint.config.js", "");
  p.tool("node_modules/.bin/eslint", "exit 1");
  const file = p.put("-x.js", "x\n");
  await checkOnEdit(p.loose(), PAYLOAD(p, file), undefined, undefined, resolver({}).resolve);
  assert.deepEqual(calls(p), ["eslint ./-x.js"]);
});

test("a check stopped at its limit is silent, remembered, and not started again for a day", opts, async (t) => {
  const { p, file } = eslintProject(t, "sleep 30");
  const started = Date.now();
  const v = await checkOnEdit(p.loose(), claudePayload(p.root, file), undefined, 1);
  assert.deepEqual(v, { code: 0, message: "" });
  assert.ok(Date.now() - started < 20_000, "the tool's whole tree was stopped at the limit");
  assert.deepEqual(calls(p), ["eslint src/a.ts"]);
  assert.equal(fs.readFileSync(memoryFile(p.ctx), "utf8"), `${NOW}\teslint\t${p.root}/pkg\n`);
  // Remembered: not started again within the day.
  await checkOnEdit(p.loose(), claudePayload(p.root, file), undefined, 1);
  assert.equal(calls(p).length, 1);
  // A day later it runs again.
  const later = p.loose();
  const aDayLater = { ...later, base: { ...later.base, clock: fixedClock(NOW + SLOW_HOLD_SECONDS) } };
  await checkOnEdit(aDayLater, claudePayload(p.root, file), undefined, 1);
  assert.equal(calls(p).length, 2);
});

test("the memory keeps a check by its name and directory for a day and forgets it after", (t) => {
  const p = project(t);
  assert.equal(isSlow(p.ctx, "tsc", "/p/a", NOW), false);
  rememberSlow(p.ctx, "tsc", "/p/a", NOW);
  rememberSlow(p.ctx, "eslint", "/p/a", NOW + 10);
  assert.equal(isSlow(p.ctx, "tsc", "/p/a", NOW + 100), true);
  assert.equal(isSlow(p.ctx, "tsc", "/p/b", NOW + 100), false);
  assert.equal(isSlow(p.ctx, "eslint", "/p/a", NOW + 100), true);
  assert.equal(isSlow(p.ctx, "tsc", "/p/a", NOW + SLOW_HOLD_SECONDS), false);
  // Remembering again moves the time; entries a day old are dropped when it writes.
  rememberSlow(p.ctx, "tsc", "/p/a", NOW + SLOW_HOLD_SECONDS + 5);
  assert.equal(fs.readFileSync(memoryFile(p.ctx), "utf8"), `${NOW + 10}\teslint\t/p/a\n${NOW + SLOW_HOLD_SECONDS + 5}\ttsc\t/p/a\n`);
  fs.writeFileSync(memoryFile(p.ctx), "garbage\n\t\nabc\ttsc\t/p\n");
  assert.equal(isSlow(p.ctx, "tsc", "/p", NOW), false);
});

/** The `additionalContext` of a verdict's stdout; undefined when it has none. */
function contextOf(v: { readonly stdout?: string }): string | undefined {
  return v.stdout === undefined ? undefined : (JSON.parse(v.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
}

/** Knowledge for `pkg/**`: the three global documents and a convention. */
function withKnowledge(p: Proj): void {
  for (const g of ["GLOSSARY", "RULES", "ARCHITECTURE"]) p.put(`.ai/knowledge/${g}.md`, `# ${g}\n`);
  p.put(".ai/knowledge/conventions/pkg.md", "---\nid: convention-pkg\ntype: convention\nstatus: active\ndomains: []\npaths:\n  - \"pkg/**\"\nsummary: pkg.\n---\n# pkg\n");
}

test("where the checks run in an environment (they are silent), the first edit is still handed the file's knowledge", opts, async (t) => {
  const { p, file } = eslintProject(t, "exit 1");
  withKnowledge(p);
  const env = resolver({ exec: "docker compose exec -T app", where: "docker compose exec -T app (detected)" });
  const v = await checkOnEdit(p.loose(), PAYLOAD(p, file), undefined, undefined, env.resolve);
  assert.equal(v.code, 0);
  assert.equal(v.message, "");
  assert.ok(contextOf(v)?.includes("matched:   .ai/knowledge/conventions/pkg.md  (paths: pkg/**)"), String(v.stdout));
  assert.deepEqual(calls(p), [], "no check was started");
  // Refused by verify, and the same: the context does not wait for the placement.
  const refused = await checkOnEdit(p.loose(), claudePayload(p.root, file, "Edit", { session: "other" }), undefined, undefined, resolver({ refusal: "not running" }).resolve);
  assert.notEqual(contextOf(refused), undefined);
  // A resolver that throws is silence for the checks and no reason to withhold the context.
  const broken: Resolver = async () => {
    throw new Error("docker is gone");
  };
  assert.notEqual(contextOf(await checkOnEdit(p.loose(), claudePayload(p.root, file, "Edit", { session: "third" }), undefined, undefined, broken)), undefined);
});

test("a finding of a check and the knowledge of the first edit: status 2, the findings, then the context block, and the rows are handed", opts, async (t) => {
  const { p, file } = eslintProject(t, "echo '1 problem'\nexit 1");
  withKnowledge(p);
  const v = await checkOnEdit(p.loose(), PAYLOAD(p, file));
  const findings = "jig check-on-edit: pkg/src/a.ts: eslint failed (pkg/node_modules/.bin/eslint src/a.ts)\n1 problem\n";
  assert.equal(v.code, 2);
  assert.equal(v.stdout, undefined, "nothing on stdout at status 2");
  assert.ok(v.message.startsWith(findings), v.message);
  const rest = v.message.slice(findings.length);
  assert.ok(rest.startsWith("jig context-on-edit: the project's knowledge for the files you just edited"), rest);
  assert.ok(rest.includes("pkg/src/a.ts:\nglobal:    .ai/knowledge/GLOSSARY.md\n") && rest.includes("matched:   .ai/knowledge/conventions/pkg.md  (paths: pkg/**)\n"), rest);
  assert.ok(rest.endsWith("\n"));
  // The next edit of the file: the same finding, no context again.
  const again = await checkOnEdit(p.loose(), PAYLOAD(p, file));
  assert.deepEqual(again, { code: 2, message: findings });
});

test("a clean check and the knowledge of the first edit: status 0 with the context on stdout and nothing on stderr", opts, async (t) => {
  const { p, file } = eslintProject(t, "exit 0");
  withKnowledge(p);
  const v = await checkOnEdit(p.loose(), PAYLOAD(p, file));
  assert.equal(v.code, 0);
  assert.equal(v.message, "");
  assert.notEqual(contextOf(v), undefined);
});

test("a check that cannot do its job does not withhold the context", opts, async (t) => {
  const { p, file } = eslintProject(t, "kill -9 $$");
  withKnowledge(p);
  const v = await checkOnEdit(p.loose(), PAYLOAD(p, file));
  assert.equal(v.code, 0);
  assert.notEqual(contextOf(v), undefined);
});

test("a stub whose source is gone breaks the context, not the findings of the checks", opts, async (t) => {
  const { p, file } = eslintProject(t, "echo '1 problem'\nexit 1");
  withKnowledge(p);
  p.put(".ai/knowledge/conventions/stub.md", "---\nid: convention-stub\ntype: convention\nstatus: active\ndomains: []\npaths:\n  - \"pkg/**\"\nsource: docs/nowhere.md\nsummary: stub.\n---\n# stub\n");
  const v = await checkOnEdit(p.loose(), PAYLOAD(p, file));
  assert.deepEqual(v, { code: 2, message: "jig check-on-edit: pkg/src/a.ts: eslint failed (pkg/node_modules/.bin/eslint src/a.ts)\n1 problem\n" });
  // Nothing was recorded for the failed run: once the link is mended, the same session is handed the documents.
  fs.rmSync(`${p.root}/.ai/knowledge/conventions/stub.md`);
  assert.ok((await checkOnEdit(p.loose(), PAYLOAD(p, file))).message.includes("jig context-on-edit:"));
});
