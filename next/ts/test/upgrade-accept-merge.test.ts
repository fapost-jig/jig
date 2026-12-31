// What the consent list says of a commit whose files the combined diff does not show (core/install/upgrade-accept.ts
// `branchCommits`, `commitList`; convention-test-layers, layer 2): a merge that keeps another version than a parent that changed
// a file, and a root commit that was merged in.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import { test } from "node:test";
import { branchCommits, commitList } from "../src/core/install/upgrade-accept.ts";
import { Hist, has, lacks } from "./promote-kit.ts";
import { LABEL, tiny, upgradeCommit } from "./upgrade-kit.ts";
import { coreCtx, git } from "./kit.ts";

test("a merge that keeps another version than the side that changed a file is listed with that file, and a clean merge is quiet", async (t) => {
  const dir = tiny()(t);
  const up = upgradeCommit();
  const h = new Hist("none")
    .exists("main")
    .commit("main", "a config", { "cfg.json": "base\n" })
    .commit("ours", up.message, up.files, { from: "main" })
    .commit("sours", up.message, up.files, { from: "main" })
    .commit("clean", up.message, up.files, { from: "main" })
    .commit("eight", up.message, up.files, { from: "main" })
    .commit("orphan", "a history of its own", { "r.txt": "r\n" }, { root: true })
    .commit("side", "a side branch", { "side.txt": "side\n" }, { from: "main" })
    .commit("main", "the colleague's version", { "cfg.json": "main\n", "added.txt": "added\n" })
    .commit("ours", "the branch's version", { "cfg.json": "branch\n" })
    .commit("ours", "merge main, resolved to ours", { "cfg.json": "branch\n", "added.txt": "added\n" }, { merge: ["main"] })
    .commit("sours", "merge -s ours main", { "cfg.json": "base\n", "added.txt": null }, { merge: ["main"] })
    .commit("clean", "merge main", { "cfg.json": "main\n" }, { merge: ["main"] })
    .commit("eight", "merge three, dropping the rest", { "cfg.json": "base\n", "added.txt": null, "side.txt": null, "r.txt": null }, { merge: ["main", "side", "orphan"] });
  h.write(dir);
  const ctx = coreCtx(dir);
  const mainTip = git(dir, "rev-parse", "main").trim().slice(0, 12);
  const sideTip = git(dir, "rev-parse", "side").trim().slice(0, 12);
  const orphan = git(dir, "rev-parse", "orphan").trim().slice(0, 12);
  const list = async (branch: string): Promise<string> => commitList((await branchCommits(ctx, "refs/heads/main", [`refs/heads/${branch}`], LABEL)).foreign);

  const ours = await list("ours");
  has(ours, `keeps another version than ${mainTip} "the colleague's version" has of: cfg.json`);
  lacks(ours, "added.txt");

  const sours = await list("sours");
  has(sours, `keeps another version than ${mainTip} "the colleague's version" has of: added.txt, cfg.json`);
  lacks(sours, "no change of its own");

  const clean = await list("clean");
  lacks(clean, "keeps another version");
  has(clean, "(no change of its own)");

  const eight = await list("eight");
  for (const part of [`than ${mainTip}`, `than ${sideTip}`, `than ${orphan}`, "side.txt", "added.txt"]) has(eight, part);
  // The root commit's own file.
  has(eight, "a history of its own\n      r.txt");
});
