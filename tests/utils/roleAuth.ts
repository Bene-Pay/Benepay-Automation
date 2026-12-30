import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  ADMIN_ACTIVE_CREDENTIALS,
  APPROVER_ACTIVE_CREDENTIALS,
  APPROVER2_ACTIVE_CREDENTIALS,
  AUTH_FILES,
  BASE_URL,
  BUDGET_HOLDER_ACTIVE_CREDENTIALS,
  ENVIRONMENT,
  E2E_CLIENT_NAME,
  E2E_SUPPLIER_NAME,
  MFA,
} from './config.js';
import { errors, type Response } from '@playwright/test';
import { generateOTP } from './otp.js';

export type AuthRole = 'admin' | 'approver' | 'approver2' | 'budgetHolder';

const roleLabels: Record<AuthRole, string> = {
  admin: 'Admin',
  approver: 'Approver 1',
  approver2: 'Approver 2',
  budgetHolder: 'Budget Holder',
};

function credentialsForRole(role: AuthRole) {
  switch (role) {
    case 'admin': return ADMIN_ACTIVE_CREDENTIALS;
    case 'approver': return APPROVER_ACTIVE_CREDENTIALS;
    case 'approver2': return APPROVER2_ACTIVE_CREDENTIALS;
    case 'budgetHolder': return BUDGET_HOLDER_ACTIVE_CREDENTIALS;
  }
}

function mfaSecretForRole(role: AuthRole): string {
  switch (role) {
    case 'admin': return MFA.admin;
    case 'approver': return MFA.APPROVER;
    case 'approver2': return MFA.approver2;
    case 'budgetHolder': return MFA.budgetHolder;
  }
}

export function validateRoleConfiguration(roles: AuthRole[]): void {
  const missing: string[] = [];
  if (!BASE_URL) missing.push(`${ENVIRONMENT} application URL`);
  for (const role of roles) {
    const credentials = credentialsForRole(role);
    if (!credentials?.username) missing.push(`${roleLabels[role]} username`);
    if (!credentials?.password) missing.push(`${roleLabels[role]} password`);
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required ${ENVIRONMENT} E2E configuration: ${missing.join(', ')}.`
    );
  }
}

export function validateE2EPayoutConfiguration(): void {
  validateRoleConfiguration(['admin', 'approver', 'approver2', 'budgetHolder']);
  const missingData: string[] = [];
  if (!E2E_CLIENT_NAME.trim()) missingData.push(`${ENVIRONMENT}_E2E_CLIENT_NAME`);
  if (!E2E_SUPPLIER_NAME.trim()) missingData.push(`${ENVIRONMENT}_E2E_SUPPLIER_NAME`);
  if (missingData.length > 0) {
    throw new Error(
      `Missing approved E2E test data configuration: ${missingData.join(', ')}.`
    );
  }
}

export type AuthSetupFailureCategory =
  | 'missing-auth-snapshot'
  | 'invalid-auth-snapshot'
  | 'environment-mismatch'
  | 'role-mismatch'
  | 'invalid-or-expired-session'
  | 'permission-denied'
  | 'application-navigation-failure';

export class AuthSetupError extends Error {
  constructor(
    readonly category: AuthSetupFailureCategory,
    message: string
  ) {
    super(`[${category}] ${message}`);
    this.name = 'AuthSetupError';
  }
}

interface AuthSnapshotMetadata {
  environment: string;
  role: AuthRole;
  generatedAt: string;
}

interface AuthSnapshot {
  metadata: AuthSnapshotMetadata;
  sessionStorage: Record<string, string>;
  localStorage?: Record<string, string>;
  cookies?: unknown[];
  origins?: unknown[];
}

export async function loginAsRole(page: Page, role: AuthRole): Promise<void> {
  validateRoleConfiguration([role]);
  const credentials = credentialsForRole(role);
  const username = credentials.username;
  const password = credentials.password;

  if (!username || !password) {
    throw new Error(`Missing ${role} credentials for ${BASE_URL}.`);
  }

  await page.goto(BASE_URL);
  await page.getByPlaceholder('Username').fill(username);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await completeMfaIfRequired(page, role);

  const destination = await Promise.race([
    page.waitForURL(/\/(client-debtors|user-profile|approvals|budget-holder-approvals|insights)/, { timeout: 30_000 })
      .then(() => 'dashboard' as const),
    page.getByRole('heading', { name: 'Change Password' })
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => 'password-change' as const),
  ]);
  if (destination === 'password-change') {
    throw new Error(
      `${role} account requires a password change; automation will not change account passwords.`
    );
  }

  await page.waitForFunction(() => {
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (key && (key.includes('accessToken') || key === 'clientJwt')) return true;
    }
    return false;
  }, undefined, { timeout: 20_000 });
  await validateRoleSession(page, role);
}

export async function saveRoleAuth(page: Page, role: AuthRole): Promise<void> {
  const sessionStorage = await page.evaluate(() => {
    const data: Record<string, string> = {};
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key) data[key] = window.sessionStorage.getItem(key) || '';
    }
    return data;
  });
  if (!hasSessionToken(sessionStorage)) {
    throw new AuthSetupError(
      'invalid-auth-snapshot',
      `Cannot save ${role} authentication: no recognized session token was found.`
    );
  }

  const localStorage = await page.evaluate(() => {
    const data: Record<string, string> = {};
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key) data[key] = window.localStorage.getItem(key) || '';
    }
    return data;
  });
  const storageState = await page.context().storageState();
  const snapshot: AuthSnapshot = {
    metadata: {
      environment: ENVIRONMENT,
      role,
      generatedAt: new Date().toISOString(),
    },
    sessionStorage,
    localStorage,
    cookies: storageState.cookies,
    origins: storageState.origins,
  };
  const authFile = AUTH_FILES[role];
  fs.mkdirSync(path.dirname(authFile), { recursive: true });
  fs.writeFileSync(authFile, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
}

export function readRoleAuth(role: AuthRole): AuthSnapshot {
  const authFile = AUTH_FILES[role];
  if (!fs.existsSync(authFile)) {
    throw new AuthSetupError(
      'missing-auth-snapshot',
      `The ${role} authentication snapshot is missing. Generate it with the matching test in tests/LoginPage/GenerateRoleAuth.spec.ts.`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(authFile, 'utf8'));
  } catch {
    throw new AuthSetupError(
      'invalid-auth-snapshot',
      `The ${role} authentication snapshot is not valid JSON; regenerate it explicitly.`
    );
  }

  if (!isRecord(parsed) || !isRecord(parsed.metadata)) {
    throw new AuthSetupError(
      'invalid-auth-snapshot',
      `The ${role} authentication snapshot has no environment and role metadata; regenerate it explicitly.`
    );
  }

  const { metadata } = parsed;
  if (typeof metadata.environment !== 'string') {
    throw new AuthSetupError(
      'invalid-auth-snapshot',
      `The ${role} authentication snapshot has invalid environment metadata.`
    );
  }
  if (metadata.environment !== ENVIRONMENT) {
    throw new AuthSetupError(
      'environment-mismatch',
      `The ${role} authentication snapshot was generated for a different environment.`
    );
  }
  if (!isAuthRole(metadata.role)) {
    throw new AuthSetupError(
      'invalid-auth-snapshot',
      `The ${role} authentication snapshot has invalid role metadata.`
    );
  }
  if (metadata.role !== role) {
    throw new AuthSetupError(
      'role-mismatch',
      `The authentication snapshot does not match the required ${role} role.`
    );
  }
  if (typeof metadata.generatedAt !== 'string' || !Number.isFinite(Date.parse(metadata.generatedAt))) {
    throw new AuthSetupError(
      'invalid-auth-snapshot',
      `The ${role} authentication snapshot has invalid generation metadata.`
    );
  }

  if (!isStringRecord(parsed.sessionStorage) || !hasSessionToken(parsed.sessionStorage)) {
    throw new AuthSetupError(
      'invalid-auth-snapshot',
      `The ${role} authentication snapshot has no recognized session token; regenerate it explicitly.`
    );
  }

  return {
    metadata: {
      environment: metadata.environment,
      role,
      generatedAt: metadata.generatedAt,
    },
    sessionStorage: parsed.sessionStorage,
    ...(isStringRecord(parsed.localStorage) ? { localStorage: parsed.localStorage } : {}),
    ...(Array.isArray(parsed.cookies) ? { cookies: parsed.cookies } : {}),
    ...(Array.isArray(parsed.origins) ? { origins: parsed.origins } : {}),
  };
}

export async function injectRoleAuth(page: Page, role: AuthRole): Promise<void> {
  const snapshot = readRoleAuth(role);
  await page.goto(BASE_URL);
  await page.evaluate((data) => {
    for (const [key, value] of Object.entries(data)) {
      window.sessionStorage.setItem(key, value);
    }
  }, snapshot.sessionStorage);
  await validateRoleSession(page, role);
}

async function validateRoleSession(page: Page, role: AuthRole): Promise<void> {
  const route = role === 'admin'
    ? 'client-debtors'
    : role === 'budgetHolder'
      ? 'budget-holder-approvals'
      : 'approvals';
  const heading = role === 'admin'
    ? 'Clients'
    : role === 'budgetHolder'
      ? undefined
      : 'Approval Management';
  let response: Response | null;
  try {
    response = await page.goto(`${BASE_URL}/${route}`);
  } catch (error) {
    const detail = error instanceof Error ? ` ${error.message}` : '';
    throw new AuthSetupError(
      'application-navigation-failure',
      `Could not navigate to the protected ${role} page.${detail}`
    );
  }

  if (response?.status() === 401 || await isLoginPage(page)) {
    throw new AuthSetupError(
      'invalid-or-expired-session',
      `The ${role} authentication session was rejected or has expired. Generate a fresh snapshot explicitly.`
    );
  }

  if (response?.status() === 403 || await hasPermissionError(page)) {
    throw new AuthSetupError(
      'permission-denied',
      `The authenticated ${role} account cannot access its expected protected page.`
    );
  }

  if (response?.status() === 404 || await hasNotFoundPage(page)) {
    throw new AuthSetupError(
      'application-navigation-failure',
      `The expected protected ${role} page was not found in the application.`
    );
  }

  try {
    if (heading) {
      await page.getByRole('heading', { name: heading, exact: true })
        .waitFor({ state: 'visible', timeout: 15_000 });
    } else {
      await page.locator('main').waitFor({ state: 'visible', timeout: 15_000 });
    }
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;

    if (await isLoginPage(page)) {
      throw new AuthSetupError(
        'invalid-or-expired-session',
        `The ${role} authentication session was rejected or has expired. Generate a fresh snapshot explicitly.`
      );
    }
    if (await hasPermissionError(page)) {
      throw new AuthSetupError(
        'permission-denied',
        `The authenticated ${role} account cannot access its expected protected page.`
      );
    }
    throw new AuthSetupError(
      'application-navigation-failure',
      `The protected ${role} page did not render its expected heading.`
    );
  }
}

async function isLoginPage(page: Page): Promise<boolean> {
  const path = new URL(page.url()).pathname;
  return /\/(?:login|sign[-_]?in)(?:\/|$)/i.test(path)
    || await page.getByPlaceholder('Username').isVisible();
}

async function hasPermissionError(page: Page): Promise<boolean> {
  return (await page.getByText(
    /access denied|permission denied|not authorized|unauthorized|forbidden/i
  ).count()) > 0;
}

async function hasNotFoundPage(page: Page): Promise<boolean> {
  return (await page.getByRole('heading', { name: '404', exact: true }).count()) > 0
    || (await page.getByText(/Oops! Page not found/i).count()) > 0;
}

function hasSessionToken(sessionStorage: Record<string, string>): boolean {
  return Object.entries(sessionStorage).some(([key, value]) => {
    const normalizedKey = key.toLowerCase();
    return value.length > 0
      && (normalizedKey.includes('accesstoken') || normalizedKey === 'clientjwt');
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAuthRole(value: unknown): value is AuthRole {
  return value === 'admin'
    || value === 'approver'
    || value === 'approver2'
    || value === 'budgetHolder';
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'string');
}

export async function completeMfaIfRequired(
  page: Page,
  role: AuthRole,
  secret = mfaSecretForRole(role)
): Promise<void> {
  const codeInput = page.getByRole('textbox', { name: /code/i }).first();
  try {
    await codeInput.waitFor({ state: 'visible', timeout: 3_000 });
  } catch (error) {
    if (error instanceof errors.TimeoutError) return;
    throw error;
  }

  if (!secret) {
    throw new Error(
      `${roleLabels[role]} MFA challenge is active, but the matching ${ENVIRONMENT} MFA secret is not configured.`
    );
  }
  await codeInput.fill(generateOTP(secret));
  await page.getByRole('button', { name: /confirm|verify/i }).click();
}
