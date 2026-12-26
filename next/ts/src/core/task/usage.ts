// `_task_usage [sub]` of scripts/lib/task.sh: the usage of `jig task` as a whole, or of one subcommand; the one source
// for `--help` and the usage refusals.

const TASK = "usage: jig task new|start|bootstrap|set|abandon|archive|unarchive|merge|pause|resume|list|show|current|changes|artifacts|artifact|finding|findings|red|receipt|ship|land|promote|request-review|merge-pr|pr-status|autopilot|gate|waive|route ...\n";

const SUBS: Record<string, string> = {
  new: "usage: jig task new <id> [--class T0..T4] [--domains a,b] [--from <file> | --goal <text>] [--lean | --hotfix] [--json]\n",
  start: "usage: jig task start <id> [--worktree] [--no-bootstrap] [--share <dir>]... [--finish-epic] [--out-of-order --reason <text>]\n",
  bootstrap: "usage: jig task bootstrap <id> [--share <dir>]...\n",
  set:
    "usage: jig task set <id> <key> <value>\n" +
    "       jig task set <id> class <Tn> --reason <text>   (a lower class than the current one)\n" +
    "       jig task set <id> status consolidated [--revision <n>] [--json]\n",
  abandon: "usage: jig task abandon <id> [--reason <text>] [--moved-to <repo>#<task-id>|<repo>#spec/<spec-id>] [--revision <n>] [--json]\n",
  archive: "usage: jig task archive <id> [--revision <n>] [--json]\n",
  unarchive: "usage: jig task unarchive <id> [--revision <n>] [--json]\n",
  merge: "usage: jig task merge <from> --into <to> [--partial]\n",
  pause: "usage: jig task pause <id> [--reason <text>] [--stash] [--revision <n>] [--json]\n       jig task pause <id> --if-requested --stage <name>\n",
  resume: "usage: jig task resume <id> [--revision <n>] [--json]\n",
  list: "usage: jig task list [--all] [--status <status>] [--goals] [--json]\n",
  show: "usage: jig task show <id>\n",
  current: "usage: jig task current\n",
  changes: "usage: jig task changes <id> --base <ref> [--files <list>|-] [--format report|paths]\n",
  artifacts: "usage: jig task artifacts <id> [--provided discovery,design,...] | [--json]\n",
  artifact:
    "usage: jig task artifact write <id> <kind> [--from <file>|-]\n" +
    "       jig task artifact append <id> <kind> [--from <file>|-]\n" +
    "       jig task artifact read <id> <kind> [--json]\n" +
    "       <kind>: task discovery spec alternatives design plan review verification handoff knowledge-map commit-message pr-body\n",
  finding:
    "usage: jig task finding add <id> --severity P0|P1|P2|P3 --where <path[:line]|-> --summary <text> [--found-by review|verify|ci|pull-request|after-merge]\n" +
    "       jig task finding set <id> <F-id> open|fixed|closed|dismissed|deferred [--reason <text>]\n",
  findings: "usage: jig task findings <id> [--blocking]\n       jig task findings --deferred\n",
  red:
    "usage: jig task red <id>\n" +
    "       jig task red <id> --skip <file> --reason <text>   (a risk test that cannot be seen red)\n",
  receipt:
    "usage: jig task receipt <id> --stage review|architecture-review\n" +
    "       jig task receipt <id> --check\n" +
    "       jig task receipt <id> --since-review [--format report|paths]\n" +
    "       jig task receipt <id> --fixes <F-id>[,<F-id>...] --evidence <text>\n" +
    "       jig task receipt <id> --fixes pull-request --evidence <text>   (small fixes a colleague asked for on the pull request)\n" +
    "       jig task receipt <id> --evidence <text>\n",
  ship: "usage: jig task ship <id> --message-file <file> [--title <t>] [--body-file <file>] [--reviewer <login|name>]... [--draft] [--partial]\n",
  land:
    "usage: jig task land <id> [--without-review]\n" +
    "       jig task land <id> --by human [--without-review] [--revision <n>] [--json]\n" +
    "       jig task land <id> --resolved --note-file <file> [--without-review]\n" +
    "       jig task land <id> --abort\n",
  promote:
    "usage: jig task promote <id> [--commit <sha>] [--title <t>] [--body-file <file>]\n" +
    "       jig task promote <id> --by human [--commit <sha>] [--title <t>] [--body-file <file>] [--revision <n>] [--json]\n" +
    "       jig task promote [--commit <sha>] <id> <id>...\n" +
    "       jig task promote --commit <sha> --all\n",
  "request-review": "usage: jig task request-review <id> --reviewer <login|name>... [--by human] [--revision <n>] [--json]\n",
  "merge-pr": "usage: jig task merge-pr <id> [--by human] [--revision <n>] [--json]\n",
  "pr-status": "usage: jig task pr-status <id> --json\n",
  autopilot:
    "usage: jig task autopilot <id> start [--phase <spec-id>/<n>] [--runner subagent|session]\n" +
    "       jig task autopilot <id> stage <name>\n" +
    "       jig task autopilot <id> repair --reason <text>\n" +
    "       jig task autopilot <id> stop --reason <text>\n" +
    "       jig task autopilot <id> approve --reason <text>\n" +
    "       jig task autopilot <id> decide --reason <text>\n" +
    "       jig task autopilot <id> pickup --reason <what the run left undone>\n" +
    "       jig task autopilot <id> answer --answer <the human's answer> [--by human]\n" +
    "       jig task autopilot <id> resume --answer <the human's answer>\n" +
    "       jig task autopilot <id> resume   (after an answer was recorded)\n" +
    "       jig task autopilot <id> handover --by human --answer <the person's words>\n" +
    "       jig task autopilot <id> end [--reason <how it ended>]\n" +
    "       jig task autopilot <id> report\n",
  gate:
    "usage: jig task gate <id> approved [--by human|agent] [--revision <n>] [--json]\n" +
    "       jig task gate <id> answered --answer <the human's answer> [--revision <n>] [--json]\n",
  waive:
    "usage: jig task waive <id> ready|consolidate|ship <path> --reason <text>\n" +
    "       jig task waive <id> ready|consolidate|ship <path> --withdraw\n",
  route: "usage: jig task route <id>\n",
};

/** `_task_usage [sub]`: the text, or undefined for an unknown subcommand. */
export function taskUsage(sub = ""): string | undefined {
  if (sub === "") return TASK;
  return Object.prototype.hasOwnProperty.call(SUBS, sub) ? SUBS[sub] : undefined;
}
