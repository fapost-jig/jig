---
id: convention-blind-trial
type: convention
status: active
domains: []
paths:
  - "skills/**/*.md"
  - "adapters/*/agents/**"
summary: When and how to try a changed skill text on a few past cases with known answers, using a fresh agent that sees only the text; what such a trial can and cannot show; and why there is no standing set of reference tasks.
reviewed_at: 2027-01-01
---
# Try a changed instruction on past cases before it ships

An instruction that reads clearly to its author may not read so to an agent that has only the text. A blind
trial shows it: a fresh agent follows the new text on a few past cases whose right answers are known. It is
advice: no stage asks for it, and nothing checks that it was done (convention-required-records).

## Practice

**Worth it** when the change alters a judgement an agent makes (what to record, which class, whether to stop)
and past cases with known answers exist. **Not worth it** for wording that changes no decision, for a step that
only names a command, for a skill's description (`tests/routing/` checks those), or for a policy whose cost shows
only over many tasks, such as which findings are fixed at once. No trial shows that; `jig metrics` may, later.

1. **Pick about four cases**, and write the right answer to each before the run. At least one is a case where the
   right answer is to do nothing.
2. **Hide the answers.** Give each case a repository that ends before its answer: `git init` an empty directory,
   then `git fetch <this repository> <full sha>` and check out `FETCH_HEAD`. A worktree will not do: it shows
   every later commit. Leave out a case whose lesson the knowledge at that commit already states.
3. **Give one fresh agent the new text and the cases**, and nothing else: not the reason for the change, not what
   you expect. Ask it for each answer and for every place where the text could be read two ways.
4. **Compare with the answers you wrote.** Mend the text where it misled, and try a mended rule on a case it was
   not mended for. To say the new text is *better*, run the old text on the same cases too.
5. **Keep the table** in the ADR or the commit message: case, commit, right answer, given answer. A task's
   workspace is deleted. From another project, keep only the kind of case: no code, paths or names.

Four right out of four does not prove the text works: one that fails half the time still passes one such trial
in sixteen. A trial finds a misreading; it does not measure an improvement.

## Example

JIG-33 (2027-01-01) told an agent how to find the commit that brought a bug in. One fresh agent got the section
and four past fixes, one of them a case to leave alone. All four answers were right, two of them where
`git blame` alone names the wrong commit, and the agent's questions showed four places to reword. It took 70
seconds and about 130,000 tokens.

## Rationale

- Agents have misread Jig's texts at a real cost. A warning about more than five gate questions was read as a ban,
  and the extra questions were lost (adr-20261119-a-gate-takes-an-answer). "No human reviewer on each item" was
  read as "no review", and an epic went unreviewed (adr-20261216-an-epic-is-finished-only-over-reviewed-work).
- A trial whose cases were not kept cannot be repeated: sixteen days after the trial of 2026-12-14 its ten designs
  and scoring key could not be found (adr-20261230-fresh-reader-decides-unattended-design-gate).
- Running whole reference tasks before and after a change was set aside: *Set aside* in
  `.ai/specs/self-improvement/spec.md` says why and what reopens it.
