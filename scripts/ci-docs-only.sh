#!/usr/bin/env bash
# Classify a PR's changed files for the Jenkins docs-only fast path.
#
# Usage: ci-docs-only.sh <file-with-one-path-per-line>
# Prints "docs" when every changed path is a planning/docs file; otherwise
# prints "full". An empty or missing list is "full" (fail closed).
set -euo pipefail

list="${1:?usage: ci-docs-only.sh <changed-files>}"
[ -f "$list" ] || { echo full; exit 0; }

docs=true
saw=false
while IFS= read -r path; do
  [ -z "$path" ] && continue
  saw=true
  case "$path" in
    # Docs asserted by existing unit tests must run the full pipeline so those
    # tests still execute. Keep this list in sync with the doc-contract tests.
    README.md|planning/DONE/fg-35-github-app-credentials/05_RUNBOOK.md|planning/DONE/bp-135-ci-docker-resource-cleanup/05_RUNBOOK.md)
      docs=false; break ;;
    # Planning suites and their metadata (any nested .md).
    planning/*.md) ;;
    # Top-level project/planning documents.
    PENDING.txt|FUTURE_IDEAS.txt|DREAM.md|DREAM_PENDING.md|AGENTS.md|AUDIT_REPORT.md|FRONTEND_BACKEND_DISCREPANCIES.md) ;;
    # Architecture and AI instruction documents.
    architecture/*.md|ai/*.md) ;;
    *) docs=false; break ;;
  esac
done < "$list"

if [ "$docs" = true ] && [ "$saw" = true ]; then
  echo docs
else
  echo full
fi
