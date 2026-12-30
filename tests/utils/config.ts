import 'dotenv/config';

// ENVIRONMENT
export const ENVIRONMENT =
  process.env.ENVIRONMENT || 'UAT';

  // CLIENT
export const CLIENT =
  process.env.CLIENT_NAME || 'GreenLife Hospitals';

    // CLIENT
export const SUPPLIER =
  process.env.SUPPLIER_NAME || 'HealthEquip Solutions Ltd';

export const DEV_INVOICE_VOLUME_CLIENT_NAME =
  process.env.DEV_INVOICE_VOLUME_CLIENT_NAME || '';
export const DEV_INVOICE_VOLUME_SUPPLIER_NAME =
  process.env.DEV_INVOICE_VOLUME_SUPPLIER_NAME || '';
export const DEV_INVOICE_VOLUME_GL_LABEL =
  process.env.DEV_INVOICE_VOLUME_GL_LABEL || '';
export const DEV_INVOICE_VOLUME_TAX_TYPE =
  process.env.DEV_INVOICE_VOLUME_TAX_TYPE || '';
export const DEV_INVOICE_VOLUME_CURRENCY =
  process.env.DEV_INVOICE_VOLUME_CURRENCY || 'GBP';
export const UAT_INVOICE_VOLUME_CLIENT_NAME =
  process.env.UAT_INVOICE_VOLUME_CLIENT_NAME || '';
export const UAT_INVOICE_VOLUME_SUPPLIER_NAME =
  process.env.UAT_INVOICE_VOLUME_SUPPLIER_NAME || '';
export const UAT_INVOICE_VOLUME_GL_LABEL =
  process.env.UAT_INVOICE_VOLUME_GL_LABEL || '';
export const UAT_INVOICE_VOLUME_TAX_TYPE =
  process.env.UAT_INVOICE_VOLUME_TAX_TYPE || '';
export const UAT_INVOICE_VOLUME_CURRENCY =
  process.env.UAT_INVOICE_VOLUME_CURRENCY || 'GBP';

export const INVOICE_VOLUME_CLIENT_NAME =
  ENVIRONMENT === 'DEV'
    ? DEV_INVOICE_VOLUME_CLIENT_NAME
    : ENVIRONMENT === 'UAT'
      ? UAT_INVOICE_VOLUME_CLIENT_NAME
      : '';
export const INVOICE_VOLUME_SUPPLIER_NAME =
  ENVIRONMENT === 'DEV'
    ? DEV_INVOICE_VOLUME_SUPPLIER_NAME
    : ENVIRONMENT === 'UAT'
      ? UAT_INVOICE_VOLUME_SUPPLIER_NAME
      : '';
export const INVOICE_VOLUME_GL_LABEL =
  ENVIRONMENT === 'DEV'
    ? DEV_INVOICE_VOLUME_GL_LABEL
    : ENVIRONMENT === 'UAT'
      ? UAT_INVOICE_VOLUME_GL_LABEL
      : '';
export const INVOICE_VOLUME_TAX_TYPE =
  ENVIRONMENT === 'DEV'
    ? DEV_INVOICE_VOLUME_TAX_TYPE
    : ENVIRONMENT === 'UAT'
      ? UAT_INVOICE_VOLUME_TAX_TYPE
      : '';
export const INVOICE_VOLUME_CURRENCY =
  ENVIRONMENT === 'DEV'
    ? DEV_INVOICE_VOLUME_CURRENCY
    : ENVIRONMENT === 'UAT'
      ? UAT_INVOICE_VOLUME_CURRENCY
      : '';

// BASE URLS
export const BASE_URLS = {
  DEV: process.env.DEV_URL!,
  UAT: process.env.UAT_URL!,
};

// ACTIVE BASE URL
export const BASE_URL =
  BASE_URLS[
    ENVIRONMENT as keyof typeof BASE_URLS
  ].replace(/\/+$/, '');

const authEnvironment = ENVIRONMENT.toLowerCase();
export const AUTH_FILES = {
  admin: `.auth/${authEnvironment}-admin-auth.json`,
  approver: `.auth/${authEnvironment}-approver-auth.json`,
  approver2: `.auth/${authEnvironment}-approver2-auth.json`,
  budgetHolder: `.auth/${authEnvironment}-budget-holder-auth.json`,
};
export const ADMIN_AUTH_FILE = AUTH_FILES.admin;
export const APPROVER_AUTH_FILE = AUTH_FILES.approver;

// ADMIN CREDENTIALS
export const ADMIN_CREDENTIALS = {
  DEV: {
    username: process.env.DEV_ADMIN_USERNAME!,
    password: process.env.DEV_ADMIN_PASSWORD!,
  },

  UAT: {
    username: process.env.UAT_ADMIN_USERNAME!,
    password: process.env.UAT_ADMIN_PASSWORD!,
  },
};

// APPROVER CREDENTIALS
export const APPROVER_CREDENTIALS = {
  DEV: {
    username:
      process.env.DEV_APPROVER_USERNAME!,

    password:
      process.env.DEV_APPROVER_PASSWORD!,
  },

  UAT: {
    username:
      process.env.UAT_APPROVER_USERNAME!,

    password:
      process.env.UAT_APPROVER_PASSWORD!,
  },
};

// ACTIVE ADMIN
export const ADMIN_ACTIVE_CREDENTIALS =
  ADMIN_CREDENTIALS[
    ENVIRONMENT as keyof typeof ADMIN_CREDENTIALS
  ];

// ACTIVE APPROVER
export const APPROVER_ACTIVE_CREDENTIALS =
  APPROVER_CREDENTIALS[
    ENVIRONMENT as keyof typeof APPROVER_CREDENTIALS
  ];

// APPROVER 2 CREDENTIALS
export const APPROVER2_CREDENTIALS = {
  DEV: {
    username: process.env.DEV_APPROVER2_USERNAME || '',
    password: process.env.DEV_APPROVER2_PASSWORD || '',
  },

  UAT: {
    username: process.env.UAT_APPROVER2_USERNAME || '',
    password: process.env.UAT_APPROVER2_PASSWORD || '',
  },
};

// ACTIVE APPROVER 2
export const APPROVER2_ACTIVE_CREDENTIALS =
  APPROVER2_CREDENTIALS[
    ENVIRONMENT as keyof typeof APPROVER2_CREDENTIALS
  ];

// BUDGET HOLDER CREDENTIALS
export const BUDGET_HOLDER_CREDENTIALS = {
  DEV: {
    username: process.env.DEV_BUDGET_HOLDER_USERNAME || '',
    password: process.env.DEV_BUDGET_HOLDER_PASSWORD || '',
  },

  UAT: {
    username: process.env.UAT_BUDGET_HOLDER_USERNAME || '',
    password: process.env.UAT_BUDGET_HOLDER_PASSWORD || '',
  },
};

// ACTIVE BUDGET HOLDER
export const BUDGET_HOLDER_ACTIVE_CREDENTIALS =
  BUDGET_HOLDER_CREDENTIALS[
    ENVIRONMENT as keyof typeof BUDGET_HOLDER_CREDENTIALS
  ];

export const E2E_CLIENT_NAME =
  ENVIRONMENT === 'DEV'
    ? process.env.DEV_E2E_CLIENT_NAME || ''
    : ENVIRONMENT === 'UAT'
      ? process.env.UAT_E2E_CLIENT_NAME || ''
      : '';
export const E2E_SUPPLIER_NAME =
  ENVIRONMENT === 'DEV'
    ? process.env.DEV_E2E_SUPPLIER_NAME || ''
    : ENVIRONMENT === 'UAT'
      ? process.env.UAT_E2E_SUPPLIER_NAME || ''
      : '';

// MFA
const environmentMfa = (role: string, legacyName?: string): string =>
  process.env[`${ENVIRONMENT}_${role}_MFA_SECRET`]
  || (legacyName ? process.env[legacyName] : '')
  || '';

export const MFA = {
  admin: environmentMfa('ADMIN', 'ADMIN_MFA_SECRET'),
  APPROVER: environmentMfa('APPROVER', 'APPROVER_MFA_SECRET'),
  approver2: environmentMfa('APPROVER2'),
  budgetHolder: environmentMfa('BUDGET_HOLDER'),
};