# Why review found what the work missed

For when the person asks why. Propose; change nothing until they agree.

1. Run `jig task findings --since <day>`, a month back unless told otherwise (a finding's day is its last status change). A colleague's remark nobody
   recorded is not in it: read the pull requests the person names too.
2. Group by the mistake, not the file. A repeat is one mistake in two tasks or more; one task proves nothing.
3. For each repeat say what should have caught it: no rule; a rule that did not reach the agent (`jig context
   --files <file>` does not list it); a rule not applied; a review skipped, or its finding dropped.
4. Leave out what `jig knowledge proposed`, a filed task or a person's refusal already answers.
5. The project's gap: `jig knowledge new … --proposed`; a rule that did not reach the agent: `jig knowledge paths
   add <id> <glob>`. A rule broken again needs a check, not a second rule.
6. Jig's own gap: a task text with the kind of mistake and what to change, without the client's code, paths
   or names. The person reads it word for word and sends it.
7. Report each repeat with its findings and proposal, and how many findings led to nothing.
