# The framework's own knowledge base passes `jig knowledge check`: the self-check CI's knowledge job runs alone
# (.github/workflows/ci.yml) and every selection of tests includes (.github/scripts/ci-scope.sh). It stayed when
# tests/knowledge.t.sh left the checkout with the port of `jig knowledge` (task port-owntree-users).
# shellcheck shell=bash

test_real_repository_knowledge_passes_with_no_failures() {
  fixture_repo
  mkdir -p .ai
  cp -R "$JIG_HOME/.ai/knowledge" .ai/knowledge
  cp "$JIG_HOME/templates/config.yaml" .ai/config.yaml
  for d in skills scripts adapters templates tests schemas docs; do
    [ -d "$JIG_HOME/$d" ] && cp -R "$JIG_HOME/$d" "./$d"
  done
  # A document's `exemplars:` name files of the port's tests; the rest of next/ (node_modules above all) is not copied.
  mkdir -p next/ts
  cp -R "$JIG_HOME/next/ts/test" next/ts/test
  run jig knowledge check
  assert_eq 0 "$RC"
  assert_not_contains "$OUT" "FAIL "
}
