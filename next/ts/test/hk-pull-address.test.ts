// Where a recorded pull request lives, as the closed task's readers judge it (core/housekeeping/external-review.ts): the host of its
// address and of origin, the project of a merge request, when a reader refuses to ask, and how `gh api` is sent to another host.

import assert from "node:assert/strict";
import { test } from "node:test";
import { forgeRead } from "../src/core/exec.ts";
import { addressRefusal, ghApi, gitlabMergeAddress, originHost, originPath, urlHost } from "../src/core/housekeeping/external-review.ts";

const PR = "https://code.corp.com/example/example/pull/7";
const elsewhere = (pr: string, origin: string): string => `the pull request is on ${pr}, not on origin's host ${origin}`;

test("the host of an address and of origin: lowercase, with no user, token or port, and the SSH endpoints on port 443 are the forge itself", () => {
  assert.equal(urlHost("https://Code.Corp.com:8443/a/b/pull/1"), "code.corp.com");
  assert.equal(urlHost("7"), undefined);
  const rows: Array<[string, { host: string; ssh: boolean } | undefined]> = [
    ["https://x-access-token:secret@GitHub.com/example/example.git", { host: "github.com", ssh: false }],
    ["http://code.corp.com:8080/example/example.git", { host: "code.corp.com", ssh: false }],
    ["ssh://git@code.corp.com:2222/example/example.git", { host: "code.corp.com", ssh: true }],
    ["git@code.corp.com:example/example.git", { host: "code.corp.com", ssh: true }],
    ["ssh://git@ssh.github.com:443/example/example.git", { host: "github.com", ssh: true }],
    ["git@altssh.gitlab.com:example/example.git", { host: "gitlab.com", ssh: true }],
    ["/srv/git/example.git", undefined],
    ["C:/git/example.git", undefined],
    ["../example.git", undefined],
    ["", undefined],
  ];
  for (const [url, want] of rows) assert.deepEqual(originHost(url), want, url);
});

test("a merge request names its project by the whole path, nested groups included, with or without /-/", () => {
  assert.deepEqual(gitlabMergeAddress("https://gitlab.com/a/b/c/-/merge_requests/7"), { project: "a%2Fb%2Fc", iid: "7" });
  assert.deepEqual(gitlabMergeAddress("https://git.corp.com/group/proj/merge_requests/12/diffs"), { project: "group%2Fproj", iid: "12" });
  assert.equal(gitlabMergeAddress("https://gitlab.com/a/b/-/issues/7"), undefined);
  assert.equal(gitlabMergeAddress("7"), undefined);
  // Origin's own project is glab's `:id`, also on a GitLab served under a path of its host when origin is https; another project
  // keeps its own path, a fork whose path ends with origin's too, and so does an SSH origin's project under a path of its host.
  assert.deepEqual(gitlabMergeAddress("https://gitlab.com/a/b/-/merge_requests/7", "git@gitlab.com:a/b.git"), { project: ":id", iid: "7" });
  assert.deepEqual(gitlabMergeAddress("https://corp.com/gitlab/a/b/-/merge_requests/7", "https://corp.com/gitlab/a/b.git"), { project: ":id", iid: "7" });
  assert.deepEqual(gitlabMergeAddress("https://corp.com/gitlab/a/b/-/merge_requests/7", "ssh://git@corp.com:2222/a/b.git"), { project: "gitlab%2Fa%2Fb", iid: "7" });
  assert.deepEqual(gitlabMergeAddress("https://gitlab.com/forks/a/b/-/merge_requests/7", "git@gitlab.com:a/b.git"), { project: "forks%2Fa%2Fb", iid: "7" });
  assert.deepEqual(gitlabMergeAddress("https://gitlab.com/other/b/-/merge_requests/7", "https://gitlab.com/a/b.git"), { project: "other%2Fb", iid: "7" });
  assert.deepEqual([originPath("https://gitlab.com/a/b.git/"), originPath("git@gitlab.com:a/b"), originPath("/srv/git/b.git"), originPath("")], ["a/b", "a/b", "", ""]);
});

test("when a pull request is not asked about: another forge, another host than an https origin, and an SSH or unknown origin only where the address names the forge", () => {
  assert.equal(addressRefusal("https://gitlab.com/a/b/-/merge_requests/7", "github", "https://github.com/a/b.git"), "the pull request is on gitlab, not on this clone's forge github");
  // A self-hosted forge: the hosts agree.
  assert.equal(addressRefusal(PR, "github", "https://code.corp.com/example/example.git"), null);
  assert.equal(addressRefusal(PR, "github", "https://git.corp.com/example/example.git"), elsewhere("code.corp.com", "git.corp.com"));
  assert.equal(addressRefusal("https://github.com/a/b/pull/7", "github", "https://code.corp.com/a/b.git"), elsewhere("github.com", "code.corp.com"));
  // SSH: the host is equal, or an alias reaches it, or the address alone says which forge it is.
  assert.equal(addressRefusal(PR, "github", "git@code.corp.com:example/example.git"), null);
  assert.equal(addressRefusal(PR, "github", "git@work:example/example.git", "Code.Corp.com"), null);
  assert.equal(addressRefusal(PR, "github", "git@work:example/example.git"), elsewhere("code.corp.com", "work"));
  assert.equal(addressRefusal("https://gitlab.corp.com/a/b/-/merge_requests/7", "gitlab", "git@ssh.corp.com:a/b.git"), null);
  // No origin, or one that names no host.
  assert.equal(addressRefusal("https://github.com/a/b/pull/7", "github", ""), null);
  assert.equal(addressRefusal(PR, "github", ""), "the pull request is on none, not on this clone's forge github");
});

test("gh api is sent to the pull request's host when it is not github.com, and stays a read", () => {
  assert.deepEqual(ghApi("github.com", "repos/a/b/pulls/7"), ["api", "repos/a/b/pulls/7"]);
  assert.deepEqual(ghApi("code.corp.com", "repos/a/b/pulls/7"), ["api", "--hostname", "code.corp.com", "repos/a/b/pulls/7"]);
  assert.ok(forgeRead("gh", ghApi("code.corp.com", "repos/a/b/pulls/7")));
});
