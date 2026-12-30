#!/usr/bin/env bash
set -uo pipefail

PROJECT="chrome-persistent"
ENVIRONMENT="${ENVIRONMENT:-UAT}"
LIST_ONLY=0
HEADED=0
ALLOW_RELEASE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --list-only) LIST_ONLY=1 ;;
    --headed) HEADED=1 ;;
    --allow-release) ALLOW_RELEASE=1 ;;
    *)
      echo "Usage: ENVIRONMENT=DEV|UAT bash scripts/run-e2e-payout-smoke.sh [--list-only] [--headed] [--allow-release]" >&2
      exit 2
      ;;
  esac
  shift
done

case "$ENVIRONMENT" in
  DEV|UAT) ;;
  *)
    echo "Unsupported ENVIRONMENT '$ENVIRONMENT'; choose DEV or UAT." >&2
    exit 2
    ;;
esac

RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$-$RANDOM"
REPORT_ROOT="reports/e2e-payout-${ENVIRONMENT,,}/$RUN_ID"
SPEC="tests/General/EndToEndPayoutFlow.spec.ts"
AUTH_SPEC="tests/LoginPage/GenerateRoleAuth.spec.ts"

if [[ "$LIST_ONLY" -eq 1 ]]; then
  output="$(
    ENVIRONMENT="$ENVIRONMENT" npx playwright test "$SPEC" \
      --list --reporter=list --project="$PROJECT" --workers=1 \
      --output="$REPORT_ROOT/artifacts/discovery" 2>&1
  )" || {
    echo "$output"
    exit 1
  }
  echo "$output"
  count="$(printf '%s\n' "$output" | sed -nE 's/^Total: ([0-9]+) tests?.*/\1/p' | tail -n 1)"
  if [[ "$count" != "1" ]]; then
    echo "Expected exactly one E2E smoke test; discovered ${count:-unknown}." >&2
    exit 1
  fi
  echo "Discovery only; no authentication or application test bodies were executed."
  exit 0
fi

mkdir -p "$REPORT_ROOT"/{html,json,excel,artifacts,logs}

run_suite() {
  local label="$1"
  local spec="$2"
  local grep_pattern="$3"
  local headed="$4"
  local allow_release="$5"
  local args=(--project="$PROJECT" --workers=1 --retries=0 --output="$REPORT_ROOT/artifacts/$label")
  local code

  if [[ -n "$grep_pattern" ]]; then
    args+=(--grep "$grep_pattern")
  fi
  if [[ "$headed" -eq 1 ]]; then
    args+=(--headed)
  fi

  ENVIRONMENT="$ENVIRONMENT" \
  E2E_ALLOW_BATCH_RELEASE="$allow_release" \
  PLAYWRIGHT_HTML_OUTPUT_DIR="$REPORT_ROOT/html/$label" \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$REPORT_ROOT/json/$label.json" \
  PLAYWRIGHT_EXCEL_OUTPUT_DIR="$REPORT_ROOT/excel/$label" \
    npx playwright test "$spec" "${args[@]}" 2>&1 | tee "$REPORT_ROOT/logs/$label.log"
  code=${PIPESTATUS[0]}
  return "$code"
}

if ! run_suite config-preflight "$AUTH_SPEC" 'Validate four-role E2E payout configuration' 0 0; then
  echo "Configuration preflight failed. Authentication and business scenarios were not started."
  exit 1
fi

role_pattern='Generate (admin|approver|approver 2|Budget Holder) auth snapshot independently'
if ! run_suite four-role-auth "$AUTH_SPEC" "$role_pattern" 0 0; then
  echo "At least one role authentication failed. The payout smoke flow was not started."
  exit 1
fi

release_value=0
if [[ "$ALLOW_RELEASE" -eq 1 ]]; then
  release_value=1
fi
if ! run_suite payout-smoke "$SPEC" '' "$HEADED" "$release_value"; then
  echo "E2E payout smoke failed. See reports at $REPORT_ROOT."
  exit 1
fi

echo "E2E payout smoke completed for $ENVIRONMENT."
echo "Release opt-in: $([[ "$ALLOW_RELEASE" -eq 1 ]] && echo enabled || echo disabled)"
echo "HTML: $REPORT_ROOT/html"
echo "Excel: $REPORT_ROOT/excel"
echo "JSON: $REPORT_ROOT/json"
echo "Playwright artifacts: $REPORT_ROOT/artifacts"
