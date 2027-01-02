// The usage texts a command prints and `core/help.ts` answers `--help` with. They live in the core, not beside their
// parsers in cli/, so that a test of the core can read them. `jig knowledge`, `jig pr`, `jig writes` and `jig refresh` keep
// theirs in their own core modules.

// What `jig help` prints: the usage of Jig, as the bash dispatcher of 0.51.2 (`jig_usage`) printed it, headed by
// the version the framework declares (JIG_VERSION, not the checkout's `+<sha>` form `jig --version` prints).
export const USAGE_BODY = `
Usage: jig <command> [args]

  init [--from <dir>] [--link] [--session-hook] [--unreleased]
                                 bootstrap .ai/ in the current repository; a copy
                                 takes a released source only, unless --unreleased
  init --hooks [--session-hook] [--quiet]
                                 connect, in this copy of the project, the hooks of settings
                                 files its .gitignore hides; changes nothing else
  upgrade [--from <dir>] [--dry-run] [--unreleased] [--json]
                                 update framework-owned files (manifest-aware); a copy
                                 takes a released source only, unless --unreleased; --json
                                 reports what it did as data (schemas/json.md)
  upgrade --accept-commits <sha> [--from <dir>] [--unreleased] [--json]
                                 carry an upgrade branch on with the commits you added
                                 to it; <sha> is its tip, as the refusal prints it
  upgrade --land [--json]        once an upgrade's pull request is merged: the base branch
                                 fast-forwarded (checked out from the base or the upgrade
                                 branch; on any other branch only its ref moves), the
                                 upgrade branch let go
  upgrade --branches [--by human]
                                 merge the base into each open branch left on an older
                                 Jig, skipping and naming the ones it must not touch
  status [--html | --open | --json]
                                 active tasks, housekeeping flags, drift;
                                 --html writes the status page to .ai/runtime/status.html,
                                 --open writes it and opens it in the browser; once it
                                 exists, task, spec and housekeeping commands keep it current;
                                 --json prints what needs you as data (schemas/json.md)
  task show <id>                 a task's state (its state file)
  task list|current|route        the tasks; the one this branch is for; a task's stages
  task red <id>                  which risk tests jig verify has seen red, then green
  task new|start|set|abandon ... task workspace and state (new files it, start begins it;
                                 abandon [--reason <text>] [--moved-to <repo>#<id>] says why)
  task changes <id> --base <ref> inventory all change layers; --files and --format paths
  task artifacts <id> [...]      fixed-route inputs; --provided names conversation outputs;
                                 --json lists every artifact kind as data (schemas/json.md)
  task artifact write|append|read <id> <kind>
                                 write a task document, or read one (read --json: as data)
  task finding add|set <id> ...  record a review finding and update its status
  task findings <id> [--blocking]  list findings; --blocking exits 1 while any block completion
  task findings --since <day> | --deferred
                                 across tasks: the serious findings whose status changed last on
                                 the day or later, in full, or every finding left for later
  task ship <id> --message-file <f> [...]
                                 commit/push/open a pull request, up to agent.git's level
                                 (--reviewer <login|name>, repeated: request those reviews
                                 on the pull request it opens)
  task park <id>                 a task taken back from staging for a fix waits there again,
                                 its fix having landed by hand, not by task ship
  task promote <id> [--commit <sha>]
                                 prepare for prod: a task tested on the staging branch
                                 gets its pull request into the base branch
  task receipt <id> --stage review|architecture-review
                                 pin what was reviewed; --check reports drift, exit 1 if stale;
                                 --since-review prints what changed since, for a re-review
  task autopilot <id> start|stage|repair|stop|resume|end|report
                                 run a task's route without stopping between stages;
                                 repair caps out at 2 and stops the run (exit 3)
  task gate <id> approved|answered
                                 record the human's approval of a T3/T4 design, or their
                                 answer (--answer <text>) to its gate questions
  context [...]                  relevant knowledge for a task
  context resolve [...]          required documents; --stage, --no-task, --catalog
  context pending|guard [...]    knowledge required but not yet acknowledged
  context acknowledge [...]      record documents as read, or --revoke
  verify                         run active profiles' checks (or preview with --explain)
  knowledge check                validate .ai/knowledge
  knowledge new <type> <slug>    create a knowledge document (jig knowledge for types)
  knowledge paths [...]          report or maintain documents' paths coverage
  knowledge exemplars add|remove <id> <path>  maintain the files a document names as examples
  knowledge summary <id> <text>  set the one-line catalog summary
  knowledge stages add|remove <id> <stage>  maintain additive stage relevance
  knowledge proposed [--json]    list documents awaiting accept or reject; --json as data
  knowledge accept <id>... [--revision <n>] [--json]
                                 promote proposed document(s) to active; with either
                                 flag, committed in Jig's own tree, not the working tree
  knowledge reject <id>... [--revision <n>] [--json]
                                 mark proposed document(s) as rejected, likewise
  knowledge inventory [...]      deterministic facts about the repository's shape
  knowledge changed --base <ref>  knowledge documents created/modified since <ref>
  knowledge stale [--strict]     documents that drifted away from the code
  knowledge reviewed <id>... [--revision <n>] [--json]
                                 stamp document(s) as reconciled with the code, likewise
  knowledge sources [--diff <id>] [--json]
                                 linked sources and what changed since approval; --json as data
  knowledge read <id> --json     one document's text, and a stub's linked file as it is now
  spec new <id>                  create .ai/specs/<id>/ from the specification templates
  spec list                      specifications under .ai/specs/ and their roadmap progress
  spec read <id> spec|roadmap [--json]
                                 one document of a spec as written; --json as data
  spec done <task-id>            check the roadmap items that name a spec-linked task
  spec drop <task-id>            close the roadmap items of an abandoned or moved task, with why
  spec link <spec-id> <task-id>  link a filed, not-started task to the spec phase naming it
  spec item add <id> --phase <n> --text <t> [--after <item> | --top | --bottom]
  spec item move <id> <item> [--phase <n>] [--after <item> | --top | --bottom]
  spec item file <id> <item> --task <task-id> | --new <task-id> [--goal <text>]
                                 change a roadmap on a branch of its own, in Jig's own
                                 tree; each takes [--revision <n>] [--json]. <item>: its
                                 task id, its name (the text before " — ") or its handle
  spec stop <id> --phase <n> --reason <text>
                                 record a phase run's stop: the reason goes to your Telegram
  spec close <id> [--leftovers-handled]
                                 remove a spec whose roadmap is done (no epic)
  spec epic <id> [--finish [--leftovers-handled] | --reopen]
                                 cut, finish or reopen a spec's epic branch
  spec remove <id> [--dry-run] [--abandon-unstarted]
                                 unlink a spec's open tasks and move the spec to trash
  queue [list] [--json]          priority, order and dependencies of tasks and epics
  queue next [--json]            which queued task to take next, and what holds the others
  queue set|move|depend|undepend|remove <ref> [...] [--revision <n>] [--json]
                                 change one item; refused (stale-revision) when the
                                 clone changed since revision <n>
  queue request|cancel <ref> pause [--reason <text>] [--revision <n>] [--json]
                                 ask a task to pause at its next stage boundary,
                                 or take the request back
  pr reviewers [--base <branch>] [--json]
                                 who may review a pull request into <branch> (the staging
                                 branch, else the base): recent reviewers, most frequent
                                 first, else everyone the repository may ask; asks the forge
  pr fetch <url>                 a GitHub pull request or GitLab merge request into
                                 refs/jig/pr/<n>/ and a detached worktree beside the
                                 repository, for jig-pr-review
  pr draft <n|url> [--from <f>]  check and keep the review draft; print it as it is shown
  pr comments check <n|url>      place the draft on the forge's diff; print the review as it
                                 would be posted, and its hash
  pr comments post <n|url> --shown <hash>
                                 post that review, refused unless it is the version shown;
                                 read back what landed, post only what is missing
  pr list | pr cleanup <n|url>   fetched pull requests; take one's worktree, refs and draft back
  writes [list] [--json]         edits Jig committed in its own tree that have not landed
  writes ship <target> [--json]  carry one as far as agent.git allows; at merge, merge it
                                 once CI passed (<target> is spec:<id> or knowledge)
  refresh [--forge] [--json]     fetch origin and fast-forward the base branch, never
                                 moving your checkout or touching your changes;
                                 --forge: read the pull requests' state, checks and
                                 review from the forge into the forge cache; fetches
                                 nothing, moves nothing
  checkout base [--from <branch>] [--json]
                                 this checkout stands on a finished task's branch: go back
                                 to the base branch, never over changes or while work is
                                 going on here; --from refuses unless it is that branch
  checkout task <id>             put this checkout back on a started task's branch, after a
                                 pause for one; never over changed or untracked files,
                                 while another task or jig verify is going on here, or
                                 out of another task's worktree
  staging ack [--dry-run] [--expect <n>]
                                 on the staging flow, mark your own commits on the staging
                                 branch that no task holds as known, so jig status names
                                 only new ones; --dry-run lists them, --expect refuses
                                 unless they are <n>
  housekeeping [--dry-run] [--verbose]  reconcile workspaces with remote state
  config set <key> <value> [...] --local [--dry-run | --revision <n>] [--json]
                                 write your own settings to .ai/config.local.yaml;
                                 local keys only, values checked, never .ai/config.yaml;
                                 --json answers with each key's new state
  config unset <key> [...] --local [--dry-run | --revision <n>] [--json]
                                 remove keys from .ai/config.local.yaml, including
                                 ones no reader answers from
  config show --local            print .ai/config.local.yaml and the keys in it
                                 that no reader answers from
  config get <key>               the value in force for one key, and whether it is
                                 the default, the project's or your own; a secret
                                 is masked
  config keys [--json]           every key jig reads: its value in force, where that
                                 comes from, which file may answer for it, and what
                                 .ai/config.yaml omits; --json adds each key's kind
                                 and description, and never a secret's value
  gh <args>...                   run gh as this clone's GitHub account: github.account, else
                                 the one account that may push here; gh's active account is
                                 never switched
  notify setup                   in your own terminal: ask for the Telegram bot token
                                 (hidden) and chat id, write them, send a test message
  notify test                    send one Telegram test message now, as autopilot would
  monitor [<task-id>] [--steps <n>] [--view panels|track|columns]
                                 a live screen of what Jig and the agent it
                                 started are doing now; it only reads. Keys
                                 1, 2, 3 change the view, q closes it. Not at
                                 a terminal: prints it once
  measure                        knowledge quality, process weight, change size
  metrics [--task <id>] [--since <day>] [--json]
                                 what tasks cost: stage time, waiting for a person, tokens and
                                 their price estimate, review rounds, findings; from the extract
                                 journal and live workspaces, nothing written
  doctor                         check the local environment jig runs in
  self-update                    move the global framework checkout to the newest release
  version [--json]               print version (--json: with the newest release)
`;

export const CTX_USAGE = `usage: jig context [--task <id>] [--files <list>|-] [--domains a,b] [--all] [--format list|paths]
       jig context resolve   [selectors] [--catalog]
       jig context pending   [selectors]
       jig context guard     [selectors]
       jig context acknowledge --task <id> [--stage <stage> | --revoke] --files <list>|-

selectors: --task <id>|--no-task --stage <stage> --files <list>|- --domains a,b --topics a,b --ids a,b --all`;

export const SPEC_USAGE =
  "usage: jig spec new <id> | jig spec resume <id> | jig spec list [--json] | jig spec read <id> spec|roadmap [--json] | jig spec draft write <id> --from <file>|- | jig spec draft rename <id> <new-id> | jig spec draft list | jig spec draft drop <id> | jig spec plan <id> --phase <n> [--format text|tsv] | jig spec stop <id> --phase <n> --reason <text> | jig spec done <task-id> | jig spec drop <task-id> [--revision <n>] [--json] | jig spec link <spec-id> <task-id> | jig spec item add <id> --phase <n> --text <t> [--after <item> | --top | --bottom] | jig spec item move <id> <item> [--phase <n>] [--after <item> | --top | --bottom] | jig spec item check <id> <item> | --merged | jig spec item file <id> <item> --task <task-id> | --new <task-id> [--goal <text>] (each [--revision <n>] [--json]; <item>: its task id, its name before the dash, its whole text or its handle i-…) | jig spec close <id> [--leftovers-handled] | jig spec remove <id> [--dry-run] [--abandon-unstarted] | jig spec epic <id> [--release patch|minor|major | --finish [--leftovers-handled] | --reopen] | jig spec ship <id> [--message-file <file>] [--title <t>] [--body-file <file>]";

export const QUEUE_USAGE =
  "usage: jig queue [list] [--json] | jig queue next [--json] | jig queue set <ref> --priority <0-5|none> | jig queue move <ref> (--before <ref> | --after <ref> | --top | --bottom) | jig queue depend <ref> --on <ref> --reason <text> | jig queue undepend <ref> --on <ref> | jig queue remove <ref> | jig queue request <ref> pause [--reason <text>] | jig queue cancel <ref> pause | jig queue prune [--dry-run]; every write takes [--revision <n>] [--json]; <ref> is task:<id>, epic:<spec-id> or <id>";

export const CHECKOUT_USAGE = "usage: jig checkout base [--from <branch>] [--json]\n       jig checkout task <id>";

export const NOTIFY_USAGE =
  "usage: jig notify setup    ask for the Telegram bot token (hidden) and chat id in your\n" +
  "                           own terminal, write them to .ai/config.local.yaml, send a test\n" +
  "       jig notify test     send one test message now, the way autopilot sends its own\n";

export const VERIFY_USAGE = `usage: jig verify [--changed] [--base <ref>] [--profile <name>[,<name>]] [--rerun] [--explain | --list]
       jig verify --full [--profile <name>[,<name>]] [--rerun] [--explain | --list]
       jig verify --files <list>|- [--profile <name>[,<name>]] [--rerun] [--explain | --list]

--files takes paths separated by commas or spaces; - reads them from standard input.
--changed checks what changed, --base <ref> what changed since <ref>, --full everything.
`;

/** The words a usage text shows right after `jig <command>`: the command's subcommands, `a|b` and `[a]` read as such. */
export function subcommands(text: string, command: string): string[] {
  const forms = text.matchAll(new RegExp(`jig ${command} +\\[?([a-z][a-z|-]*)`, "g"));
  return [...new Set([...forms].flatMap((m) => (m[1] as string).split("|")))];
}
