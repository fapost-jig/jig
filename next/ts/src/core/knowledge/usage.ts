// The usage text of `jig knowledge` (KM_USAGE in scripts/lib/knowledge.sh), printed by a refusal.

export const KM_USAGE = `usage: jig knowledge check [--quiet]
       jig knowledge new <feature|adr|convention> <slug> [--domains a,b] [--paths g,g] [--proposed]
       jig knowledge new <feature|adr|convention> <slug> --source <path> --proposed [--domains a,b] [--paths g,g]
       jig knowledge new <feature|adr|convention> <slug> --copy <path> [--secrets-reviewed] [--domains a,b] [--paths g,g]
       jig knowledge new <domain|glossary|rule> <domain> [--paths g,g] [--proposed]
       jig knowledge paths [--task <id>] [--files <list>|-]
       jig knowledge paths add|remove <id> <glob>
       jig knowledge exemplars add|remove <id> <path>
       jig knowledge summary <id> <text>
       jig knowledge stages add|remove <id> <stage>
       jig knowledge supersede <old-id> --by <new-id>
       jig knowledge proposed [--json]
       jig knowledge accept <id>... [--revision <n>] [--json]
       jig knowledge reject <id>... [--revision <n>] [--json]
       jig knowledge decide [--accept <id>]... [--reject <id>]... [--reviewed <id>]... [--date YYYY-MM-DD] [--revision <n>] [--json]
       jig knowledge inventory [--scope <dir>]
       jig knowledge stale [--strict]
       jig knowledge reviewed <id>... [--date YYYY-MM-DD] [--revision <n>] [--json]
       jig knowledge sources [--diff <id>] [--json]
       jig knowledge read <id> --json
       jig knowledge adr-convention
       jig knowledge changed --base <ref> | --task <id> [--to-review]`;
