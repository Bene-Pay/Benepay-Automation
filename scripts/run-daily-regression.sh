#!/usr/bin/env bash
set -uo pipefail

PROJECT="chrome-persistent"
ENVIRONMENT="${ENVIRONMENT:-UAT}"
SKIP_PAYMENTS=0
LIST_ONLY=0
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$-$RANDOM"

usage() {
  echo "Usage: ENVIRONMENT=DEV|UAT bash scripts/run-daily-regression.sh [--list-only] [--skip-payments]" >&2
}

case "$ENVIRONMENT" in
  DEV|UAT) ;;
  *)
    echo "Unsupported ENVIRONMENT '$ENVIRONMENT'; choose DEV or UAT." >&2
    usage
    exit 2
    ;;
esac

while [[ $# -gt 0 ]]; do
  case "$1" in
    --list-only) LIST_ONLY=1 ;;
    --skip-payments) SKIP_PAYMENTS=1 ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
  shift
done

if [[ "$SKIP_PAYMENTS" -eq 1 ]]; then
  EXPECTED_BUSINESS_TESTS=40
else
  EXPECTED_BUSINESS_TESTS=53
fi
REPORT_ROOT="reports/daily-${ENVIRONMENT,,}/$RUN_ID"

selected_business_tests=0

preflight_suite() {
  local label="$1"
  local expected="$2"
  local grep_pattern="$3"
  local grep_invert="$4"
  shift 4
  local args=(--list --reporter=list --project="$PROJECT" --workers=1)
  local output
  local actual

  if [[ -n "$grep_pattern" ]]; then
    args+=(--grep "$grep_pattern")
  fi
  if [[ -n "$grep_invert" ]]; then
    args+=(--grep-invert "$grep_invert")
  fi

  if ! output="$(
    ENVIRONMENT="$ENVIRONMENT" npx playwright test "${args[@]}" \
      --output="$REPORT_ROOT/artifacts/preflight-$label" "$@" 2>&1
  )"; then
    echo "Preflight failed for $label:"
    echo "$output"
    return 1
  fi

  actual="$(printf '%s\n' "$output" | sed -nE 's/^Total: ([0-9]+) tests?.*/\1/p' | tail -n 1)"
  if [[ "$actual" != "$expected" ]]; then
    echo "Preflight count mismatch for $label: expected $expected, discovered ${actual:-unknown}."
    echo "$output" | grep -E '^\s*\[|^Total:' || true
    return 1
  fi

  printf 'Preflight %-18s %s tests\n' "$label" "$actual"
  if [[ "$label" != auth-admin && "$label" != auth-approver ]]; then
    selected_business_tests=$((selected_business_tests + actual))
  fi
}

preflight_suite auth-admin 1 'Generate admin auth snapshot independently' '' \
  tests/LoginPage/GenerateRoleAuth.spec.ts || exit 1
preflight_suite auth-approver 1 'Generate approver auth snapshot independently' '' \
  tests/LoginPage/GenerateRoleAuth.spec.ts || exit 1

preflight_suite login 4 'SuccesfullLogin|TC_LOGIN_004:|TC_LOGIN_005:|TC_LOGIN_012:' '' \
  tests/LoginPage/SuccessFullLogin.spec.ts tests/LoginPage/LoginRegression.spec.ts || exit 1

preflight_suite clients 15 '' 'TC-077 - TC-109' \
  tests/ClientPage/ClientNoBankDetails.spec.ts \
  tests/ClientPage/ClientNoLegalName.spec.ts \
  tests/ClientPage/ClientsListingRegression.spec.ts \
  tests/ClientPage/EditClientDetails.spec.ts \
  tests/ClientPage/ResetClientDetails.spec.ts \
  tests/ClientPage/ClientGroupsRegression.spec.ts || exit 1

preflight_suite suppliers 3 '' '' \
  tests/SupplierPage/SuppliersListingRegression.spec.ts || exit 1
preflight_suite recipients 7 '' '' \
  tests/RecipientsPage/AddRecipientRegression.spec.ts \
  tests/RecipientsPage/RecipientsListingRegression.spec.ts || exit 1
preflight_suite reports 2 '' '' \
  tests/ReportsPage/ReportsRegression.spec.ts || exit 1
preflight_suite settings 2 '' '' \
  tests/SettingsPage/SettingsRegression.spec.ts || exit 1

preflight_suite invoices 5 \
  'REG-INV-|INV-CI-001 - INV-CI-007|INV-CI-018 - INV-CI-026' '' \
  tests/InvoicesPage/AllInvoicesRegression.spec.ts \
  tests/InvoicesPage/CreateInvoice/CreateInvoiceRegression.spec.ts || exit 1

if [[ "$SKIP_PAYMENTS" -eq 0 ]]; then
  preflight_suite payments 13 '' '' \
    tests/PaymentsPage/AllPaymentsRegression.spec.ts \
    tests/PaymentsPage/BulkPayments/BulkPaymentsRegression.spec.ts \
    tests/PaymentsPage/BulkPayments/International/InternationalFileFormats.spec.ts \
    tests/PaymentsPage/BulkPayments/International/InternationalXlsxFile.spec.ts \
    tests/PaymentsPage/BulkPayments/International/UnsupportedBulkFormat.spec.ts \
    tests/PaymentsPage/PaymentsBatches/PaymentBatchesRegression.spec.ts \
    tests/PaymentsPage/SinglePayments/SinglePaymentsRegression.spec.ts \
    tests/PaymentsPage/Transfers/TransfersRegression.spec.ts || exit 1
else
  echo "Preflight payments         skipped by --skip-payments"
fi

preflight_suite approvals 2 '' '' \
  tests/ApprovalsPage/ApprovalsRegression.spec.ts || exit 1

if [[ "$selected_business_tests" -ne "$EXPECTED_BUSINESS_TESTS" ]]; then
  echo "Safety check failed: expected $EXPECTED_BUSINESS_TESTS category B tests, selected $selected_business_tests." >&2
  exit 1
fi
echo "Preflight total: $selected_business_tests category B tests; two explicit auth-preparation tests."

if [[ "$LIST_ONLY" -eq 1 ]]; then
  echo "List-only mode: no authentication or application test bodies were executed."
  exit 0
fi

mkdir -p "$REPORT_ROOT"/{html,json,excel,artifacts,logs}
SUMMARY_CSV="$REPORT_ROOT/summary.csv"
printf 'suite,expected_tests,status,exit_code,html_report,json_report,excel_report,playwright_output\n' > "$SUMMARY_CSV"
overall_status=0

run_suite() {
  local label="$1"
  local expected="$2"
  local grep_pattern="$3"
  local grep_invert="$4"
  shift 4
  local html_path="$REPORT_ROOT/html/$label"
  local json_path="$REPORT_ROOT/json/$label.json"
  local excel_path="$REPORT_ROOT/excel/$label"
  local output_path="$REPORT_ROOT/artifacts/$label"
  local args=(--project="$PROJECT" --workers=1 --retries=0 --output="$output_path")
  local exit_code

  if [[ -n "$grep_pattern" ]]; then
    args+=(--grep "$grep_pattern")
  fi
  if [[ -n "$grep_invert" ]]; then
    args+=(--grep-invert "$grep_invert")
  fi

  ENVIRONMENT="$ENVIRONMENT" \
  PLAYWRIGHT_HTML_OUTPUT_DIR="$html_path" \
  PLAYWRIGHT_JSON_OUTPUT_FILE="$json_path" \
  PLAYWRIGHT_EXCEL_OUTPUT_DIR="$excel_path" \
    npx playwright test "${args[@]}" "$@" 2>&1 | tee "$REPORT_ROOT/logs/$label.log"
  exit_code=${PIPESTATUS[0]}

  local status="passed"
  if [[ "$exit_code" -ne 0 ]]; then
    status="failed"
    overall_status=1
  fi
  printf '%s,%s,%s,%s,%s,%s,%s,%s\n' \
    "$label" "$expected" "$status" "$exit_code" \
    "$html_path/index.html" "$json_path" "$excel_path" "$output_path" >> "$SUMMARY_CSV"
  printf 'Suite %-18s %s (exit %s)\n' "$label" "$status" "$exit_code"
  return "$exit_code"
}

run_suite auth-admin 1 'Generate admin auth snapshot independently' '' \
  tests/LoginPage/GenerateRoleAuth.spec.ts
auth_admin_status=$?
if [[ "$auth_admin_status" -ne 0 ]]; then
  echo "Admin authentication preparation failed; dependent regression suites were not started."
  echo "Run summary: $SUMMARY_CSV"
  exit 1
fi

run_suite auth-approver 1 'Generate approver auth snapshot independently' '' \
  tests/LoginPage/GenerateRoleAuth.spec.ts
auth_approver_status=$?
if [[ "$auth_approver_status" -ne 0 ]]; then
  echo "Approver authentication preparation failed; dependent regression suites were not started."
  echo "Run summary: $SUMMARY_CSV"
  exit 1
fi

run_suite login 4 'SuccesfullLogin|TC_LOGIN_004:|TC_LOGIN_005:|TC_LOGIN_012:' '' \
  tests/LoginPage/SuccessFullLogin.spec.ts tests/LoginPage/LoginRegression.spec.ts
run_suite clients 15 '' 'TC-077 - TC-109' \
  tests/ClientPage/ClientNoBankDetails.spec.ts \
  tests/ClientPage/ClientNoLegalName.spec.ts \
  tests/ClientPage/ClientsListingRegression.spec.ts \
  tests/ClientPage/EditClientDetails.spec.ts \
  tests/ClientPage/ResetClientDetails.spec.ts \
  tests/ClientPage/ClientGroupsRegression.spec.ts
run_suite suppliers 3 '' '' tests/SupplierPage/SuppliersListingRegression.spec.ts
run_suite recipients 7 '' '' \
  tests/RecipientsPage/AddRecipientRegression.spec.ts \
  tests/RecipientsPage/RecipientsListingRegression.spec.ts
run_suite reports 2 '' '' tests/ReportsPage/ReportsRegression.spec.ts
run_suite settings 2 '' '' tests/SettingsPage/SettingsRegression.spec.ts
run_suite invoices 5 \
  'REG-INV-|INV-CI-001 - INV-CI-007|INV-CI-018 - INV-CI-026' '' \
  tests/InvoicesPage/AllInvoicesRegression.spec.ts \
  tests/InvoicesPage/CreateInvoice/CreateInvoiceRegression.spec.ts
if [[ "$SKIP_PAYMENTS" -eq 0 ]]; then
  run_suite payments 13 '' '' \
    tests/PaymentsPage/AllPaymentsRegression.spec.ts \
    tests/PaymentsPage/BulkPayments/BulkPaymentsRegression.spec.ts \
    tests/PaymentsPage/BulkPayments/International/InternationalFileFormats.spec.ts \
    tests/PaymentsPage/BulkPayments/International/InternationalXlsxFile.spec.ts \
    tests/PaymentsPage/BulkPayments/International/UnsupportedBulkFormat.spec.ts \
    tests/PaymentsPage/PaymentsBatches/PaymentBatchesRegression.spec.ts \
    tests/PaymentsPage/SinglePayments/SinglePaymentsRegression.spec.ts \
    tests/PaymentsPage/Transfers/TransfersRegression.spec.ts
fi
run_suite approvals 2 '' '' tests/ApprovalsPage/ApprovalsRegression.spec.ts

echo
echo "Daily $ENVIRONMENT regression run $RUN_ID"
echo "Category B suites: $selected_business_tests tests"
if [[ "$SKIP_PAYMENTS" -eq 1 ]]; then
  echo "Payments: skipped"
fi
echo "Run summary: $SUMMARY_CSV"
if [[ "$overall_status" -ne 0 ]]; then
  echo "Overall result: FAILED; independent modules were still executed."
  exit 1
fi
echo "Overall result: PASSED"
