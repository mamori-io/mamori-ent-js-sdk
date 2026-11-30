/**
 * Shared helpers for OAuth directory authentication providers (Azure / Google / AWS IDC).
 */
import { MamoriService } from "../api";
import { DirectoryUser, MFA_PROVIDER } from "../user";
import { noThrow, ignoreError } from "../utils";
import {
  assertOperationOk,
  assertProviderOption,
  col,
  directoryUserRows,
  isApiError,
  rowsOf,
} from "./auth-test-harness";
import { selectQuery, sleep } from "./test-helper";

/** Ephemeral Google provider name for MFA suite (does not touch googleworkspace). */
export const GOOGLE_MFA_TEST_PROVIDER = "sdk_google_mfa_test";

const PROVIDER_RELOAD_MS = 1500;

export type OAuthDirectoryProviderKind = "azure" | "google" | "awsidc";

export type DirectoryProviderInfo = {
  name: string;
  type: string;
  properties: any;
  row: any;
};

export type GoogleCredentials = {
  providerName: string;
  clientId: string;
  clientSecret: string;
  authUri: string;
  tokenUri: string;
  redirectUri: string;
  domain: string;
  customerId: string;
  adminEmail: string;
  serviceAccountJson: string;
  message: string;
};

/** Hub default Graph resource GUID (AzureADAuthProvider.DEFAULT_RESOURCE). */
export const AZURE_DEFAULT_GRAPH_RESOURCE =
  "00000003-0000-0000-c000-000000000000";

export type AzureCredentials = {
  providerName: string;
  appId: string;
  secret: string;
  tenantId: string;
  authority: string;
  token: string;
  resource: string;
  userEmail: string;
  userUpn: string;
  userPassword: string;
};

function envTrim(name: string, fallback: string = ""): string {
  const v = process.env[name];
  if (v == null) {
    return fallback;
  }
  return String(v).trim();
}

/** True when provider row type matches the OAuth directory kind. */
export function isDirectoryProviderType(
  row: any,
  kind: OAuthDirectoryProviderKind,
): boolean {
  const type = String(
    col(row, "provider_type") || col(row, "type") || "",
  ).toLowerCase();
  return type === kind;
}

/**
 * Pick a directory auth provider from GET /v1/providers.
 * Optional preferredName wins when present; otherwise first matching type.
 */
export async function findDirectoryProvider(
  api: MamoriService,
  kind: OAuthDirectoryProviderKind,
  preferredName?: string,
): Promise<DirectoryProviderInfo> {
  const listed = await noThrow(api.providers());
  if (isApiError(listed)) {
    throw new Error("providers() failed: " + JSON.stringify(listed));
  }
  const kindRows = rowsOf(listed).filter((r) =>
    isDirectoryProviderType(r, kind),
  );
  if (kindRows.length === 0) {
    throw new Error(
      "No " + kind + " directory authentication provider found via providers()",
    );
  }
  const prefer = (preferredName || "").trim().toLowerCase();
  const match =
    (prefer
      ? kindRows.find(
          (r) =>
            String(col(r, "provider_name") || col(r, "name") || "")
              .toLowerCase() === prefer,
        )
      : undefined) || kindRows[0];
  const name = String(
    col(match, "provider_name") || col(match, "name") || "",
  ).trim();
  if (!name) {
    throw new Error(
      kind + " provider row missing provider_name: " + JSON.stringify(match),
    );
  }
  const got = await noThrow(api.get_provider(name));
  if (isApiError(got)) {
    throw new Error("get_provider(" + name + ") failed: " + JSON.stringify(got));
  }
  return {
    name,
    type: String((got as any).provider_type || (got as any).type || kind),
    properties: (got as any).properties || {},
    row: got,
  };
}

/** Read Google Workspace credentials from MAMORI_GOOGLE_* env. */
export function googleCredentialsFromEnv(): GoogleCredentials {
  const testbatch = envTrim("MAMORI_TEST_BATCH");
  const named = envTrim("MAMORI_GOOGLE_PROVIDER");
  return {
    providerName: named || "test_google_" + testbatch,
    clientId: envTrim("MAMORI_GOOGLE_CLIENT_ID") || "test-google-client-id",
    clientSecret:
      envTrim("MAMORI_GOOGLE_CLIENT_SECRET") || "test-google-client-secret",
    authUri:
      envTrim("MAMORI_GOOGLE_AUTH_URI") ||
      "https://accounts.google.com/o/oauth2/auth",
    tokenUri:
      envTrim("MAMORI_GOOGLE_TOKEN_URI") ||
      "https://oauth2.googleapis.com/token",
    redirectUri: envTrim("MAMORI_GOOGLE_REDIRECT_URI"),
    domain: envTrim("MAMORI_GOOGLE_DOMAIN"),
    customerId: envTrim("MAMORI_GOOGLE_CUSTOMER_ID"),
    adminEmail: envTrim("MAMORI_GOOGLE_ADMIN_EMAIL"),
    serviceAccountJson: envTrim("MAMORI_GOOGLE_SERVICE_ACCOUNT_JSON"),
    message: envTrim("MAMORI_GOOGLE_MESSAGE", "Sign in with Google"),
  };
}

/**
 * True when Hub validate_auth_provider can exercise Directory API
 * (service account + admin email + domain).
 */
export function googleValidateReady(): boolean {
  const c = googleCredentialsFromEnv();
  return !!(c.serviceAccountJson && c.adminEmail && c.domain);
}

/** Directory subject for Google MFA / directory-user tests. */
export function googleUserFromEnv(): string {
  return envTrim("MAMORI_GOOGLE_USER", "omasri@mamori.io");
}

/** Pull tenant GUID/name from login.microsoftonline.com/{tenant}/... URLs. */
function tenantIdFromAzureUrl(url: string): string {
  const m = String(url || "").match(
    /login\.microsoftonline\.com\/([^/]+)\//i,
  );
  if (!m || !m[1]) {
    return "";
  }
  const id = m[1].trim();
  if (!id || id.toLowerCase() === "common" || id.toLowerCase() === "organizations") {
    return "";
  }
  return id;
}

/**
 * Read Azure AD credentials from MAMORI_AZURE_* env.
 * Accepts typo alias MAMORI_AZUER_USER_EMAIL for user email.
 * Tenant synthesizes authority/token when those URLs are unset; also sent as tenant_id on create.
 */
export function azureCredentialsFromEnv(): AzureCredentials {
  const testbatch = envTrim("MAMORI_TEST_BATCH");
  const named = envTrim("MAMORI_AZURE_PROVIDER");
  let tenantId = envTrim("MAMORI_AZURE_TENANT_ID");
  let authority = envTrim("MAMORI_AZURE_AUTHORITY_URL");
  let token = envTrim("MAMORI_AZURE_TOKEN_ENDPOINT");
  if (tenantId) {
    if (!authority) {
      authority =
        "https://login.microsoftonline.com/" +
        tenantId +
        "/oauth2/v2.0/authorize";
    }
    if (!token) {
      token =
        "https://login.microsoftonline.com/" +
        tenantId +
        "/oauth2/v2.0/token";
    }
  } else {
    tenantId =
      tenantIdFromAzureUrl(authority) || tenantIdFromAzureUrl(token);
  }
  return {
    providerName: named || "test_azure_" + testbatch,
    appId: envTrim("MAMORI_AZURE_APP_ID"),
    secret: envTrim("MAMORI_AZURE_SECRET"),
    tenantId,
    authority,
    token,
    resource: envTrim(
      "MAMORI_AZURE_RESOURCE",
      AZURE_DEFAULT_GRAPH_RESOURCE,
    ),
    userEmail:
      envTrim("MAMORI_AZURE_USER_EMAIL") ||
      envTrim("MAMORI_AZUER_USER_EMAIL"),
    userUpn: envTrim("MAMORI_AZURE_USER_UPN"),
    userPassword: envTrim("MAMORI_AZURE_USER_PASSWORD"),
  };
}

/** True when env has enough Azure app credentials to create + validate a provider. */
export function azureValidateReady(): boolean {
  const c = azureCredentialsFromEnv();
  return !!(c.appId && c.secret && c.authority && c.token);
}

/** Directory subject UPN/email helpers for later Azure login tests. */
export function azureUserUpnFromEnv(): string {
  return azureCredentialsFromEnv().userUpn;
}

export function azureUserEmailFromEnv(): string {
  return azureCredentialsFromEnv().userEmail;
}

/**
 * Toggle Google portal/resource PushTOTP MFA options (Google has no replace-device gate).
 * enabled=true sets PushTOTP on mfa_provider + portal + resource; false clears them.
 */
export async function updateGoogleDirectoryMfa(
  api: MamoriService,
  providerName: string,
  enabled: boolean,
): Promise<void> {
  const body: Record<string, string> = {
    name: providerName,
    type: MFA_PROVIDER.GOOGLE,
  };
  if (enabled) {
    body.mfa_provider = MFA_PROVIDER.PUSHTOTP;
    body.portal_local_auth_mfa = MFA_PROVIDER.PUSHTOTP;
    body.resource_access_mfa = MFA_PROVIDER.PUSHTOTP;
  } else {
    body.mfa_provider = "";
    body.portal_local_auth_mfa = "";
    body.resource_access_mfa = "";
  }
  const r = await noThrow(api.update_provider(providerName, body));
  assertOperationOk("update_provider MFA(" + providerName + ")", r);
  await sleep(PROVIDER_RELOAD_MS);
}

export async function dropDirectoryUserIgnore(
  api: MamoriService,
  providerName: string,
  username: string,
): Promise<void> {
  await ignoreError(new DirectoryUser(providerName, username).delete(api));
  if (username && username.trim()) {
    const escaped = username.replace(/'/g, "''");
    await ignoreError(
      api.select("CALL DELETE_DIRECTORY_USER('', '" + escaped + "')"),
    );
  }
}

/**
 * Drop directory users that may exist under either identifier mode
 * (email shortname and/or UPN shortname).
 */
export async function dropAzureDirectoryUserCandidates(
  api: MamoriService,
  providerName: string,
  ...usernames: string[]
): Promise<void> {
  const names = Array.from(
    new Set(
      usernames
        .map((n) => String(n || "").trim())
        .filter((n) => n !== ""),
    ),
  );
  for (const name of names) {
    await dropDirectoryUserIgnore(api, providerName, name);
  }
}

export type AzureDirectoryUserIdentifier = "email" | "userPrincipalName";

/**
 * Update one Azure provider option and wait for reload.
 * {@code property} is the update_provider body key (e.g. replace_device_token_workflow).
 */
export async function updateAzureProviderOption(
  api: MamoriService,
  providerName: string,
  property: string,
  value: string | boolean,
): Promise<void> {
  const normalized =
    typeof value === "boolean" ? (value ? "true" : "false") : String(value);
  const body: Record<string, string> = {
    name: providerName,
    type: MFA_PROVIDER.AZURE,
  };
  body[property] = normalized;
  const r = await noThrow(api.update_provider(providerName, body));
  assertOperationOk(
    "update_provider " + property + "=" + normalized,
    r,
  );
  await assertProviderOption(api, providerName, property, normalized);
  await sleep(PROVIDER_RELOAD_MS);
}

/** Set AZURE_AD_DIRECTORY_USER_IDENTIFIER and wait for provider reload. */
export async function updateAzureDirectoryUserIdentifier(
  api: MamoriService,
  providerName: string,
  identifier: AzureDirectoryUserIdentifier,
): Promise<void> {
  await updateAzureProviderOption(
    api,
    providerName,
    "directory_user_identifier",
    identifier,
  );
}

/** Toggle replace_device_token_workflow and wait for provider reload. */
export async function updateAzureReplaceDeviceToken(
  api: MamoriService,
  providerName: string,
  enabled: boolean,
): Promise<void> {
  await updateAzureProviderOption(
    api,
    providerName,
    "replace_device_token_workflow",
    enabled,
  );
}

/**
 * Toggle Azure directory MFA enrollment plan (replace-device gate + PushTOTP options).
 * enabled=true: replace_device_token_workflow=true and PushTOTP on mfa/portal/resource.
 * enabled=false: replace_device_token_workflow=false (Azure plan is NONE when replace is off).
 */
export async function updateAzureDirectoryMfa(
  api: MamoriService,
  providerName: string,
  enabled: boolean,
): Promise<void> {
  const body: Record<string, string> = {
    name: providerName,
    type: MFA_PROVIDER.AZURE,
    replace_device_token_workflow: enabled ? "true" : "false",
  };
  if (enabled) {
    body.mfa_provider = MFA_PROVIDER.PUSHTOTP;
    body.portal_local_auth_mfa = MFA_PROVIDER.PUSHTOTP;
    body.resource_access_mfa = MFA_PROVIDER.PUSHTOTP;
  }
  const r = await noThrow(api.update_provider(providerName, body));
  assertOperationOk(
    "update_provider Azure MFA(" + providerName + ", enabled=" + enabled + ")",
    r,
  );
  await assertProviderOption(
    api,
    providerName,
    "replace_device_token_workflow",
    enabled ? "true" : "false",
  );
  await sleep(PROVIDER_RELOAD_MS);
}

function alreadyExistsDirectoryUsername(createResult: unknown): string {
  const msg =
    createResult && typeof createResult === "object"
      ? String(
          (createResult as any).response?.data?.message ||
            (createResult as any).message ||
            JSON.stringify(createResult),
        )
      : String(createResult || "");
  const m = msg.match(/Directory user\s+(.+?)\s+already exists/i);
  return m && m[1] ? m[1].trim() : "";
}

/**
 * ADD_DIRECTORY_USER via CALL+select so Hub returns shortname rows.
 * Cleans up "already exists" under a different identifier, then retries.
 * @returns canonical shortname stored in SYS.DIRECTORY_USERS
 */
export async function addAzureDirectoryUserBySearch(
  api: MamoriService,
  providerName: string,
  searchUsername: string,
): Promise<string> {
  const escapedProvider = providerName.replace(/'/g, "''");
  const escapedUser = searchUsername.replace(/'/g, "''");
  const callSql =
    "CALL ADD_DIRECTORY_USER('" +
    escapedProvider +
    "', '" +
    escapedUser +
    "')";

  const createOnce = () => noThrow(api.select(callSql));
  let createResult = await createOnce();
  const existsAs = alreadyExistsDirectoryUsername(createResult);
  if (existsAs) {
    await dropDirectoryUserIgnore(api, providerName, existsAs);
    createResult = await createOnce();
  }
  if (isApiError(createResult)) {
    throw new Error(
      "ADD_DIRECTORY_USER(" +
        providerName +
        ", " +
        searchUsername +
        ") failed: " +
        JSON.stringify(createResult),
    );
  }
  assertOperationOk(
    "ADD_DIRECTORY_USER(" + searchUsername + ")",
    createResult,
  );
  const created = rowsOf(createResult);
  let shortname = "";
  if (created.length > 0) {
    shortname = String(col(created[0], "shortname") || "").trim();
  }
  if (!shortname) {
    // Fall back: row may already exist under the search key or resolved id
    const rows = await directoryUserRows(api, searchUsername);
    if (rows.length > 0) {
      shortname = String(
        col(rows[0], "username") || col(rows[0], "USERNAME") || "",
      ).trim();
    }
  }
  if (!shortname) {
    throw new Error(
      "ADD_DIRECTORY_USER returned no shortname for search=" + searchUsername,
    );
  }
  const rows = await directoryUserRows(api, shortname);
  if (rows.length === 0) {
    throw new Error(
      "directory user create: no SYS.DIRECTORY_USERS row for " + shortname,
    );
  }
  return shortname;
}

export async function addDirectoryUserAsserted(
  api: MamoriService,
  providerName: string,
  username: string,
): Promise<void> {
  const dirUser = new DirectoryUser(providerName, username);
  await ignoreError(dirUser.delete(api));
  const createResult = await noThrow(dirUser.create(api));
  assertOperationOk(
    "directory user create(" + username + ")",
    createResult,
  );
  const rows = await directoryUserRows(api, username);
  if (rows.length === 0) {
    throw new Error(
      "directory user create: no SYS.DIRECTORY_USERS row for " + username,
    );
  }
}

/** Body for POST /v1/providers (type=google). */
export function googleProviderCreateBody(
  name?: string,
): Record<string, string> {
  const c = googleCredentialsFromEnv();
  const body: Record<string, string> = {
    name: name || c.providerName,
    type: MFA_PROVIDER.GOOGLE,
    client_id: c.clientId,
    client_secret: c.clientSecret,
    auth_uri: c.authUri,
    token_uri: c.tokenUri,
    message: c.message || "Sign in with Google",
  };
  if (c.domain) {
    body.domain = c.domain;
  }
  if (c.customerId) {
    body.customer_id = c.customerId;
  }
  if (c.adminEmail) {
    body.admin_email = c.adminEmail;
  }
  if (c.serviceAccountJson) {
    body.service_account_json = c.serviceAccountJson;
  }
  if (c.redirectUri) {
    body.redirect_uri = c.redirectUri;
  }
  return body;
}

/** Body for POST /v1/providers (type=azure). */
export function azureProviderCreateBody(
  name?: string,
): Record<string, string> {
  const c = azureCredentialsFromEnv();
  const body: Record<string, string> = {
    name: name || c.providerName,
    type: MFA_PROVIDER.AZURE,
    client_id: c.appId,
    secret: c.secret,
    authority: c.authority,
    token: c.token,
    resource: c.resource || AZURE_DEFAULT_GRAPH_RESOURCE,
  };
  if (c.tenantId) {
    body.tenant_id = c.tenantId;
  }
  return body;
}

export async function createProviderAsserted(
  api: MamoriService,
  body: Record<string, any>,
): Promise<any> {
  const r = await noThrow(api.add_provider(body));
  assertOperationOk("add_provider(" + body.name + ")", r);
  return r;
}

export async function getProviderAsserted(
  api: MamoriService,
  name: string,
): Promise<any> {
  const r = await noThrow(api.get_provider(name));
  assertOperationOk("get_provider(" + name + ")", r);
  return r;
}

/**
 * VALIDATE_AUTHENTICATION_PROVIDER returns rows: status, provider_name, message.
 * assertOperationOk treats any array as OK — must require status SUCCESS.
 */
export async function validateProviderAsserted(
  api: MamoriService,
  name: string,
): Promise<any> {
  const r = await noThrow(api.validate_auth_provider(name));
  if (isApiError(r)) {
    throw new Error(
      "validate_auth_provider(" + name + ") failed: " + JSON.stringify(r),
    );
  }
  const rows = rowsOf(r);
  if (rows.length === 0) {
    throw new Error(
      "validate_auth_provider(" +
        name +
        ") returned no rows: " +
        JSON.stringify(r),
    );
  }
  for (const row of rows) {
    const status = String(
      col(row, "status") ?? (Array.isArray(row) ? row[0] : ""),
    ).toUpperCase();
    if (status !== "SUCCESS") {
      throw new Error(
        "validate_auth_provider(" +
          name +
          ") status=" +
          status +
          ": " +
          JSON.stringify(row),
      );
    }
  }
  return r;
}

export async function dropProviderIgnore(
  api: MamoriService,
  name: string,
): Promise<void> {
  await ignoreError(api.drop_provider(name));
}

/**
 * Ordered default authentication chain from GET /v1/providers
 * (rows with is_default != "-1", sorted by is_default index).
 */
export async function getDefaultProviderChain(
  api: MamoriService,
): Promise<string[]> {
  const listed = await noThrow(api.providers());
  if (isApiError(listed)) {
    throw new Error("providers() failed: " + JSON.stringify(listed));
  }
  const withIndex = rowsOf(listed)
    .map((r) => {
      const name = String(
        col(r, "provider_name") || col(r, "name") || "",
      ).trim();
      const raw = col(r, "is_default");
      const idx =
        raw == null || String(raw).trim() === "" || String(raw) === "-1"
          ? -1
          : Number(raw);
      return { name, idx };
    })
    .filter((x) => x.name && x.idx >= 0);
  withIndex.sort((a, b) => a.idx - b.idx);
  return withIndex.map((x) => x.name);
}

/** POST /v1/defaults/provider — empty array clears the chain (NONE). */
export async function setDefaultProviderChain(
  api: MamoriService,
  names: string[],
): Promise<any> {
  const r = await noThrow(
    api.set_default_provider_chain({ provider_names: names }),
  );
  assertOperationOk(
    "set_default_provider_chain(" + JSON.stringify(names) + ")",
    r,
  );
  return r;
}

/** Count pushtotp rows for a user in SYS.USER_AUTHENTICATION_PROVIDERS. */
export async function countPushTotpRows(
  api: MamoriService,
  username: string,
): Promise<number> {
  const escaped = username.replace(/'/g, "''");
  const rows = await selectQuery(
    api,
    "SELECT * FROM SYS.USER_AUTHENTICATION_PROVIDERS" +
      " WHERE lower(user_name) = lower('" +
      escaped +
      "')" +
      " AND lower(provider_name) = 'pushtotp'",
  );
  if (rows && rows.errors) {
    throw new Error(
      "SYS.USER_AUTHENTICATION_PROVIDERS query failed: " + JSON.stringify(rows),
    );
  }
  return Array.isArray(rows) ? rows.length : 0;
}

/** Call ENROLL_DIRECTORY_MFA_IF_NEEDED(username, directoryProviderName). */
export async function enrollDirectoryMfaIfNeeded(
  api: MamoriService,
  username: string,
  directoryProviderName: string,
): Promise<any> {
  const r = await noThrow(
    api.call("ENROLL_DIRECTORY_MFA_IF_NEEDED", username, directoryProviderName),
  );
  if (isApiError(r)) {
    throw new Error(
      "ENROLL_DIRECTORY_MFA_IF_NEEDED failed: " + JSON.stringify(r),
    );
  }
  return r;
}
