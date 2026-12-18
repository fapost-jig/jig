# Release notes — what the notes task checks, and how the section reads

The notes task writes the project's release pages — changelog, upgrade guide, known issues,
roadmap — for everything between the last release and the default branch's tip: the tasks merged
there, and on a release epic the epic's tasks too. Only the pages the project has: a page it does
not keep — no known issues, no roadmap, no user documentation at all — is not created by the
release. Say in the pull request which ones are missing; whether to start one is the person's
call. List the changes from git, not from memory, against the default branch as origin has it now
— the task's branch may have been cut before the latest merges:

```
git fetch origin <default>
git log --first-parent --merges <last-tag>..origin/<default>
```

On a release epic, add the epic's own merges (`git log --first-parent --merges origin/<default>..HEAD`).

When the notes cover that range, record its end:
`jig task set <id> notes_through $(git rev-parse origin/<default>)`. The release is refused while
the default branch has commits after it; when it moves, fetch, describe what came in, and record
the new tip.

A pull request's title and body are claims; its diff is what happened (`jig gh pr diff <n>` or
`git show`). Every line below is checked against the diff.

- **Claims.** Each changelog line says what a user notices, and the diff shows it. Leave out
  what no user notices (the project's own CI, test fixtures) and say in the pull request that you
  did.
- **Numbers.** Only measured ones, with what was measured. Two measurements are never merged
  into one figure.
- **Proof.** Say how each claim was proven: on the real thing, or on a stand-in. A stand-in is
  named as one.
- **Known issues and roadmap.** An entry the release fixes is removed, even when the pull request
  that fixed it did not remove it. An entry it only narrows is rewritten. A fault the release
  introduced or a diff uncovered is added. The roadmap moves what was done out and says what comes
  next; an item a pull request quietly made obsolete goes too.
- **Every other page.** The changelog is not the release's only page. Walk the rest of the
  project's user documentation against the diffs: a page that describes behaviour the release
  changed is corrected, a capability it added gets a place where a user will look for it, and a
  passage it made pointless is cut. List in the pull request the pages you walked and left alone.
- **Upgrade claims.** Checked on every path a user upgrades by. Where an old copy of the tool runs
  the upgrade and a new one runs afterwards (in Jig: the project's `.ai/scripts/jig`, which still
  runs the old code, and the global `jig` after `self-update`), a claim true on one path can be
  false on the other.
- **Release checklists.** For each part the project releases with a checklist of its own (in Jig:
  the installer — `install.sh`, `install.ps1`, `scripts/jig.cmd` — and
  `.github/WINDOWS_RELEASE_CHECKLIST.md`), `git diff --quiet <last-tag> -- <paths>`. Changed: the
  checklist applies. A checklist only a person can walk is said so in the pull request, not
  skipped silently.
- **The level.** Read the diffs against the project's rule again. A "patch" that changes a
  command, a layout or an installer is not a patch. Do not edit the spec: say in the pull request
  which level the diffs call for and why, and leave the change to the person.

## The form

A release's section reads in blocks, so a user finds what upgrading asks of them first.

- **Blocks, in this order.** `### Upgrade` (what upgrading asks of the user or changes by itself: a
  new requirement, a manual step), `### What's new` (new capabilities), `### Fixed` (bugs and
  annoyances; small fixes go here, there is no trailing block). A block with nothing in it is not
  shown.
- **Items.** A bold lead saying what the user gets — the gain, not the command or the task name —
  then one or two plain sentences with the concrete effect and a number where there is one (see
  **Numbers**).
- **No pull request numbers and no task ids** in the text.
- **Callouts by meaning**, where the docs site renders them (Mintlify's names here); elsewhere the
  same blocks as plain headings and lists. `<Warning>`: what the user must do by hand after
  upgrading, or what will break. `<Steps>`: upgrade steps in order. `<Tip>`: how to get the benefit
  of a new capability. `<Note>` or `<Info>`: an important caveat. `<Check>`: a fix that no longer
  gets in the way. `<Accordion>`: detail not every reader needs. Emphasis, not on every item; the
  model is the 0.16.0 section of `docs/changelog.mdx`.

```mdx
## 1.2.0

### Upgrade

<Warning>
  **An epic open when you upgrade is finished through one review of the whole epic.** A task
  shipped by an older Jig left no record of the commit its route checked, so finishing its epic
  refuses before anything is pushed. Start one task of the spec, class T2 or higher, with
  `jig task start <id> --finish-epic`.
</Warning>

### What's new

- **Less waiting on `jig status`.** It asks git each question once and looks at tasks side by
  side. In two real projects with 20–30 task worktrees, `jig status --json` went from 4.5 s to
  2.4 s and from 10.6 s to 4.0 s.

<Tip>
  **Choose where a set of autopilot tasks runs.** `jig config set autopilot.runner session --local`
  gives each task a session of its own; the default is `subagent`.
</Tip>

### Fixed

- **A shell project's `tests/run.sh` gets the changed files again.** A narrowed `jig verify` starts
  it with `JIG_VERIFY_SCOPE=changed` and `JIG_VERIFY_FILES`, as 0.51.2 did; 1.0 and 1.1 passed
  neither.
```
