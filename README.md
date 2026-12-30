# Benepay Automation

Playwright end-to-end tests for the Benepay payouts application. Tests use the
environment and test accounts configured locally; they are not intended for
production.

## Prerequisites

- Git
- Node.js 22 LTS (22.12.0 or newer within 22.x) and npm
- Access to an approved DEV or UAT environment
- Admin and approver test accounts with the required application permissions
- The accounts' TOTP MFA secrets, supplied through your approved secret-sharing
  process

## Get the project

To use the updated regression and reporting framework, clone the feature branch:

```powershell
git clone --branch automation/regression-reporting https://github.com/viturv/Benepay-Automation.git
Set-Location Benepay-Automation
npm ci
npx playwright install chrome
```

## Configure the environment

Create a local `.env` file from the safe template:

```powershell
Copy-Item .env.example .env
```

Fill in the URLs and credentials using values provided through your team's
approved secret manager. Do not copy another person's `.env` or authentication
files, and do not commit either.

| Variable | Purpose |
|---|---|
| `ENVIRONMENT` | `DEV` or `UAT`; defaults to `UAT` if omitted. |
| `DEV_URL`, `UAT_URL` | Frontend URL for each environment. |
| `DEV_ADMIN_USERNAME`, `DEV_ADMIN_PASSWORD` | DEV admin test account. |
| `UAT_ADMIN_USERNAME`, `UAT_ADMIN_PASSWORD` | UAT admin test account. |
| `DEV_APPROVER_USERNAME`, `DEV_APPROVER_PASSWORD` | DEV approver test account. |
| `UAT_APPROVER_USERNAME`, `UAT_APPROVER_PASSWORD` | UAT approver test account. |
| `ADMIN_MFA_SECRET`, `APPROVER_MFA_SECRET` | Backward-compatible TOTP secrets for Admin and Approver 1. |
| `DEV_APPROVER2_USERNAME`, `DEV_APPROVER2_PASSWORD` | Optional second DEV approver, if a test requires it. |
| `UAT_APPROVER2_USERNAME`, `UAT_APPROVER2_PASSWORD` | Optional second UAT approver, if a test requires it. |
| `DEV_BUDGET_HOLDER_USERNAME`, `DEV_BUDGET_HOLDER_PASSWORD` | DEV Budget Holder account for the E2E payout smoke. |
| `UAT_BUDGET_HOLDER_USERNAME`, `UAT_BUDGET_HOLDER_PASSWORD` | UAT Budget Holder account for the E2E payout smoke. |
| `DEV_*_MFA_SECRET`, `UAT_*_MFA_SECRET` | Independent role/environment MFA secrets. Approver 2 and Budget Holder have no fallback to another role's secret. |
| `DEV_E2E_CLIENT_NAME`, `DEV_E2E_SUPPLIER_NAME` | Explicitly approved DEV test data for the E2E payout smoke. |
| `UAT_E2E_CLIENT_NAME`, `UAT_E2E_SUPPLIER_NAME` | Explicitly approved UAT test data for the E2E payout smoke. |
| `CLIENT_NAME`, `SUPPLIER_NAME` | Optional preferred data values; tests may fall back to available records. |

Use test accounts that have the permissions required by the tests. A valid
login alone does not grant access to every page or action.

## Daily regression runner

The Git Bash runner is self-contained: it calls `npx playwright test` directly
and does not require the optional `run_pw` shell function. It uses `UAT` by
default if `ENVIRONMENT` is not set in the shell; the `.env` value alone does
not select the runner environment. Select the target by setting `ENVIRONMENT`
on the command. The chosen environment must have its URL, credentials, and MFA
secrets configured in `.env`. Authentication snapshots are prepared
automatically before regression modules run.

List the full UAT suite without executing tests:

```bash
ENVIRONMENT=UAT bash scripts/run-daily-regression.sh --list-only
```

List without Payments (40 regression tests plus 2 authentication-preparation
tests):

```bash
bash scripts/run-daily-regression.sh --list-only --skip-payments
```

Execute the full UAT suite (53 regression tests plus 2 authentication-preparation
tests):

```bash
ENVIRONMENT=UAT bash scripts/run-daily-regression.sh
```

Execute without Payments:

```bash
ENVIRONMENT=UAT bash scripts/run-daily-regression.sh --skip-payments
```

The DEV variants are:

```bash
ENVIRONMENT=DEV bash scripts/run-daily-regression.sh
ENVIRONMENT=DEV bash scripts/run-daily-regression.sh --skip-payments
```

Every run creates unique HTML, JSON, Excel, Playwright artifact, and summary
paths under `reports/daily-<environment>/`.

## Prepare authentication snapshots

Snapshots are environment- and role-specific under `.auth/`; generation creates
the directory automatically. `SuccessFullLogin.spec.ts` is a fresh-login smoke
and does not save snapshots. Generate required sessions explicitly:

```bash
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
ENVIRONMENT=UAT PLAYWRIGHT_HTML_OUTPUT_DIR="reports/auth-uat/$RUN_ID/html" PLAYWRIGHT_JSON_OUTPUT_FILE="reports/auth-uat/$RUN_ID/results.json" PLAYWRIGHT_EXCEL_OUTPUT_DIR="reports/auth-uat/$RUN_ID/excel" npx playwright test tests/LoginPage/GenerateRoleAuth.spec.ts --grep 'Generate (admin|approver|approver 2|Budget Holder) auth snapshot independently' --project=chrome-persistent --workers=1 --retries=0 --output="reports/auth-uat/$RUN_ID/artifacts"
```

This signs in separately as all four roles and saves role-specific snapshots.
These files contain secrets, are ignored by Git, and must not be shared. The
daily runner refreshes Admin and Approver 1 snapshots automatically; the E2E
runner validates configuration and prepares all four roles automatically.

## E2E payout smoke

The E2E smoke requires environment-specific approved client and supplier names,
four distinct role accounts, and each role's MFA configuration. It fails before
business activity if configuration or snapshot validation fails; it never
falls back to arbitrary client/supplier records.

Discover the single E2E test without running test bodies:

```bash
ENVIRONMENT=UAT bash scripts/run-e2e-payout-smoke.sh --list-only
```

Run headed and stop before release (the default safety setting):

```bash
ENVIRONMENT=UAT bash scripts/run-e2e-payout-smoke.sh --headed
```

Only with explicit authorization for the real UAT release action:

```bash
ENVIRONMENT=UAT bash scripts/run-e2e-payout-smoke.sh --headed --allow-release
```

Without `--allow-release`, the execution reports batch release as **Not run**
and its scope as pre-release. Even when release is enabled, provider settlement
is not independently verified. DEV commands use `ENVIRONMENT=DEV`.

## Run tests

List discovered tests without running them:

```powershell
npx playwright test --project=chrome-persistent --list
```

Run the configured suite (one worker):

```powershell
npx playwright test --project=chrome-persistent --workers=1
```

Run one file:

```powershell
npx playwright test tests/PaymentsPage/BulkPayments/International/InternationalFileFormats.spec.ts --project=chrome-persistent
```

Run with a visible browser:

```powershell
npx playwright test --project=chrome-persistent --workers=1 --headed
```

## Reports

The daily and E2E runners retain each run under unique directories in
`reports/daily-<environment>/` and `reports/e2e-payout-<environment>/`. Each
module/stage has HTML, JSON, Excel, logs, and Playwright artifact paths. The
configured Excel reporter remains enabled.

Open the latest UAT E2E HTML report and locate its generated evidence:

```bash
LATEST_E2E="$(ls -1dt reports/e2e-payout-uat/* | head -n 1)"
npx playwright show-report "$LATEST_E2E/html/payout-smoke"
find "$LATEST_E2E" -type f \( -name '*.xlsx' -o -name '*.json' -o -name '*.zip' \) -print
```

For daily regression reports:

```bash
LATEST_DAILY="$(ls -1dt reports/daily-uat/* | head -n 1)"
npx playwright show-report "$LATEST_DAILY/html/clients"
find "$LATEST_DAILY" -type f \( -name '*.xlsx' -o -name '*.json' -o -name '*.zip' -o -name 'summary.csv' \) -print
```

## Suite scope and troubleshooting

- The state-changing E2E payout smoke is not part of the daily regression
  selection. Integration Logs and database-dump specs are excluded from normal
  discovery by the Playwright configuration.
- Some tests create test records. Run them only against an approved test
  environment and account.
- If tests stop at the sign-in page, refresh the local session snapshots using
  the login command above. If a page or action is missing after login, verify
  that the selected account has the required permission.
- Bulk upload currently supports International CSV and International XLSX.

## Current validation status

- Daily regression execution has been validated in DEV with payments excluded.
- Local reporting, MFA handling and invoice PDF utility tests have passed.
- The Excel reporter generates seven worksheets for execution analysis.
- Four-role E2E authentication has been validated in DEV.
- E2E business execution is pending confirmation of eligible client and
  supplier configuration, including approval workflow and auto-payment settings.
- Payment release is disabled by default in the E2E runner. This does not
  guarantee that approval cannot trigger automatic payment execution.
- Run business scenarios only with approved test data in an isolated,
  authorized test environment.
- Generated reports and authentication snapshots must remain local.
