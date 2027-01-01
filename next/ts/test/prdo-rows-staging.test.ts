// The pull request rows on the staging flow (convention-test-layers, layer 2): a pull request into the staging branch is
// landed, not merged, and one an older Jig opened, with no `pr_into` recorded, is placed by the base column of the forge
// cache's line, or offered both rows (adr-20261114-landing-on-staging-has-its-own-git-level). prdo-rows.test.ts has the
// direct flow.

import { test } from "node:test";
import { taskJsonOne } from "../src/core/task/json.ts";
import { PR, landBase, localSet, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { coreCtx, writeFile } from "./kit.ts";

const base = landBase("shipped");

const MERGE = (offered: string): string => `{"id":"merge","command":"jig task merge-pr T-1 --by human","offered":${offered}`;
const LAND = '{"id":"land","command":"jig task land T-1 --by human","offered":true,"reason":null}';
const LANDED = '"reason":"task merge-pr: the pull request of T-1 goes into staging, which is landed, not merged';

const list = (dir: string): Promise<string> => taskJsonOne(coreCtx(dir), "T-1");

test("the merge row is withheld on a pull request into staging, which is landed; a review is still offered", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  const out = await list(dir);
  has(out, `${MERGE("false")},${LANDED}; land it: jig task land T-1 --by human"`);
  has(out, '{"id":"request-review","command":"jig task request-review T-1 --reviewer <login> --by human","offered":true,"reason":null}');
});

test("with no recorded base the cache's line places it: none offers both rows, staging the landing, main the merge", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  rewriteState(dir, (x) => x.replace("pr_into: staging\n", ""));
  const line = (into: string): void => writeFile(dir, ".ai/runtime/forge-cache", into === "" ? "" : `task/T-1\t${into}\topen\tgreen\t2026-11-13T10:00:00Z\t-\t${PR}\tmergeable\n`);

  line("");
  let out = await list(dir);
  has(out, LAND);
  has(out, `${MERGE("true")},"reason":null}`);

  line("staging");
  out = await list(dir);
  has(out, LAND);
  has(out, `${MERGE("false")},${LANDED}`);

  line("main");
  out = await list(dir);
  has(out, `${MERGE("true")},"reason":null}`);
  has(
    out,
    `"id":"land","command":"jig task land T-1 --by human","offered":false,"reason":"task land: ${PR} goes into main, not staging; landing is for a pull request into the staging branch; merge it: jig task merge-pr T-1 --by human`,
  );
});
