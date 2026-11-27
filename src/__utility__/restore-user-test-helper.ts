/**
 * Shared fixture + grant asserts for restore-user drop/restore tests.
 */
import * as crypto from "crypto";
import { MamoriService } from "../api";
import {
  io_datasource,
  io_http_resource,
  io_ipresource,
  io_key,
  io_permission,
  io_remotedesktop,
  io_role,
  io_script,
  io_script_flow,
  io_secret,
  io_ssh,
} from "../api";
import { DirectoryUser, MFA_PROVIDER, MFA_SCOPES, User } from "../user";
import { ignoreError, noThrow, sqlEscape } from "../utils";
import {
  assertOperationOk,
  authProviderRows,
  col,
  isApiError,
  rowsOf,
} from "./auth-test-harness";
import { selectQuery } from "./test-helper";
import "./jest/error_matcher";

export type RestoreUserKind = "mamori" | "directory";
export type RestoreMfaType = "none" | "service" | "pushtotp" | "pushmobile";

export interface RestorePermissionExpect {
  type: string;
  key?: string;
}

export interface RestoreUserFixture {
  roleName: string;
  role: io_role.Role;
  dsName?: string;
  sshName: string;
  sshKeyName: string;
  rdpName: string;
  httpName: string;
  ipName: string;
  secretName: string;
  scriptName: string;
  flowScriptName: string;
  flowName: string;
  expectedPermissions: RestorePermissionExpect[];
}

export interface MfaSnapshotRow {
  provider: string;
  apply: string;
}

/** Known 32-char base32 TOTP secret used by existing PushTOTP user tests. */
export const KNOWN_TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

/** RFC 5737 is the mock IP in service-account tests; restore tests use loopback. */
export const SERVICE_ALLOWED_IP = "127.0.0.1";

export const MAMORI_CREATE_PASSWORD = "Test1234!";
/** Different from create password so IDENTIFIED BY clears the first-login restricted flag. */
export const MAMORI_LOGIN_PASSWORD = "Test5678X!";

export function sqlLit(value: string): string {
  return "'" + sqlEscape(String(value)) + "'";
}

export function sqlIdent(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

export function generateTOTP(secret: string): string {
  const base32Chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const outputBytes: number[] = [];
  for (let i = 0; i < secret.length; i++) {
    const index = base32Chars.indexOf(secret[i].toUpperCase());
    if (index === -1) {
      continue;
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      outputBytes.push((value >> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const key = Buffer.from(outputBytes);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(0, 0);
  counterBuffer.writeUInt32BE(counter, 4);
  const hash = crypto.createHmac("sha1", key).update(counterBuffer).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  const binary =
    ((hash[offset] & 0x7f) << 24) |
    ((hash[offset + 1] & 0xff) << 16) |
    ((hash[offset + 2] & 0xff) << 8) |
    (hash[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, "0");
}

function createdOk(r: any): boolean {
  if (r == null) {
    return false;
  }
  if (typeof r === "string" && r.length > 0) {
    return true;
  }
  if (Array.isArray(r) || r.error === false || r.errors === false) {
    return true;
  }
  const status = String(r.status || "").toLowerCase();
  return status === "ok" || status === "success";
}

function expectCreated(label: string, r: any): void {
  if (!createdOk(r)) {
    throw new Error(label + " failed: " + JSON.stringify(r));
  }
}

function assertCallOk(label: string, r: unknown): void {
  if (r == null || typeof r !== "object") {
    throw new Error(`${label}: unexpected response: ` + JSON.stringify(r));
  }
  const o = r as Record<string, unknown>;
  if (o.errors === true) {
    throw new Error(`${label} failed: ` + JSON.stringify(r));
  }
}

function rowText(row: any, name: string): string {
  const v = col(row, name);
  return v == null ? "" : String(v);
}

export async function createRestoreUserFixture(
  api: MamoriService,
  testbatch: string,
): Promise<RestoreUserFixture> {
  const suffix = (testbatch || String(Date.now())).replace(/[^a-zA-Z0-9_]/g, "_");
  const roleName = "ru_role_" + suffix;
  const sshKeyName = "ru_sshkey_" + suffix;
  const sshName = "ru_ssh_" + suffix;
  const rdpName = "ru_rdp_" + suffix;
  const httpName = "ru_http_" + suffix;
  const ipName = "ru_ip_" + suffix;
  const secretName = "ru_secret_" + suffix;
  const scriptName = "ru_script_" + suffix;
  const flowScriptName = "ru_flow_s_" + suffix;
  const flowName = "ru_flow_" + suffix;
  const dsName = process.env.MAMORI_DB_PASSWORD ? "ru_ds_" + suffix : undefined;

  const fixture: RestoreUserFixture = {
    roleName,
    role: new io_role.Role(roleName),
    dsName,
    sshName,
    sshKeyName,
    rdpName,
    httpName,
    ipName,
    secretName,
    scriptName,
    flowScriptName,
    flowName,
    expectedPermissions: [],
  };

  await cleanupRestoreUserFixture(api, fixture);

  const roleCreate = await noThrow(fixture.role.create(api));
  expect(roleCreate).toSucceed();

  const key = await noThrow(
    new io_key.Key(sshKeyName)
      .ofType(io_key.KEY_TYPE.SSH)
      .withAlgorithm(io_key.SSH_ALGORITHM.RSA)
      .ofSize(1024)
      .create(api),
  );
  expectCreated("ssh key create", key);

  const ssh = new io_ssh.SshLogin(sshName);
  ssh.at("localhost", "22");
  ssh.withKeyCredentials("root", sshKeyName);
  expectCreated("ssh login create", await noThrow(ssh.create(api)));
  expect(await noThrow(ssh.grantTo(api, roleName))).toSucceed();
  fixture.expectedPermissions.push({ type: "SSH", key: sshName });

  const rdp = new io_remotedesktop.RemoteDesktopLogin(
    rdpName,
    io_remotedesktop.REMOTE_DESKTOP_PROTOCOL.RDP,
  );
  rdp.at("host", "port").withLoginMode(io_remotedesktop.LOGIN_PROMPT_MODE.MAMORI_PROMPT);
  expect(await noThrow(rdp.create(api))).toSucceed();
  expect(await noThrow(rdp.grantTo(api, roleName))).toSucceed();
  fixture.expectedPermissions.push({ type: "RDP", key: rdpName });

  const http = new io_http_resource.HTTPResource(httpName)
    .withURL("https://localhost/restore-user")
    .withDescription("restore-user test")
    .withExcludeFromPAC(false);
  expectCreated("http resource create", await noThrow(http.create(api)));
  expect(await noThrow(http.grantTo(api, roleName))).toSucceed();
  fixture.expectedPermissions.push({ type: "HTTP ACCESS", key: httpName });

  const ip = new io_ipresource.IpResource(ipName).withCIDR("10.0.210.0/24").withPorts("443,80");
  expect(await noThrow(ip.create(api))).toSucceed();
  const ipGrant = await noThrow(
    new io_permission.IPResourcePermission().resource(ipName).grantee(roleName).grant(api),
  );
  expect(ipGrant.errors).toBe(false);
  fixture.expectedPermissions.push({ type: "IP USAGE", key: ipName });

  const secret = new io_secret.Secret(io_secret.SECRET_PROTOCOL.RDP, secretName)
    .withSecret("secret")
    .withUsername("uname")
    .withHost("10.100.100.100")
    .withDescription("restore-user secret");
  expectCreated("secret create", await noThrow(secret.create(api)));
  expect(await noThrow(secret.grantTo(api, roleName))).toSucceed();
  fixture.expectedPermissions.push({ type: "REVEAL SECRET", key: secretName });

  const script = new io_script.Script(scriptName, "MAMORI", "")
    .withBody('parameters.out.set("ok", "yes");')
    .withParameters([{ name: "ok", direction: "out", type: "string" }]);
  expect(await noThrow(script.create(api))).toSucceed();
  const scriptGrant = await noThrow(
    new io_permission.ScriptPermission().resource(scriptName).grantee(roleName).grant(api),
  );
  expect(scriptGrant.errors).toBe(false);
  fixture.expectedPermissions.push({ type: "EXECUTE SCRIPT", key: scriptName });

  const flowScript = new io_script.Script(flowScriptName, "MAMORI", "")
    .withBody('parameters.out.set("ok", "flow");')
    .withParameters([{ name: "ok", direction: "out", type: "string" }]);
  expect(await noThrow(flowScript.create(api))).toSucceed();
  const flow = new io_script_flow.ScriptFlow(flowName, [
    { id: "ru_flow_b1_" + suffix, script: flowScriptName, mappings: {} },
  ]);
  expect(await noThrow(flow.create(api))).toSucceed();
  const flowGrant = await noThrow(
    new io_permission.ScriptFlowPermission().resource(flowName).grantee(roleName).grant(api),
  );
  expect(flowGrant.errors).toBe(false);
  fixture.expectedPermissions.push({ type: "EXECUTE SCRIPT FLOW", key: flowName });

  if (dsName) {
    const dbHost = process.env.MAMORI_DB_HOST || "localhost";
    const dbPort = process.env.MAMORI_DB_PORT || "54321";
    const dbUsername = process.env.MAMORI_DB_USERNAME || "postgres";
    const dbPassword = process.env.MAMORI_DB_PASSWORD || "";
    const ds = new io_datasource.Datasource(dsName);
    ds.ofType("POSTGRESQL", "postgres")
      .at(dbHost, Number(dbPort))
      .withCredentials(dbUsername, dbPassword)
      .withDatabase("mamorisys")
      .withConnectionProperties("allowEncodingChanges=true;defaultNchar=true");
    expect(await noThrow(ds.create(api))).toSucceed();
    const dsGrant = await noThrow(
      new io_permission.DatasourcePermission()
        .on(dsName, "*", "*", "*")
        .permission(io_permission.DB_PERMISSION.SELECT)
        .grantee(roleName)
        .grant(api),
    );
    expect(dsGrant.errors).toBe(false);
    fixture.expectedPermissions.push({ type: "SELECT", key: dsName });
  }

  return fixture;
}

export async function cleanupRestoreUserFixture(
  api: MamoriService,
  fixture: RestoreUserFixture,
): Promise<void> {
  const flow = await ignoreError(io_script_flow.ScriptFlow.getByName(api, fixture.flowName));
  if (flow && flow.id) {
    await ignoreError(flow.delete(api));
  }
  for (const name of [fixture.scriptName, fixture.flowScriptName]) {
    const s = await ignoreError(io_script.Script.getByName(api, name));
    if (s && s.id) {
      await ignoreError(s.delete(api));
    }
  }
  await ignoreError(io_secret.Secret.deleteByName(api, fixture.secretName));
  const http = await ignoreError(io_http_resource.HTTPResource.getByName(api, fixture.httpName));
  if (http && typeof http.delete === "function") {
    await ignoreError(http.delete(api));
  }
  await ignoreError(new io_ipresource.IpResource(fixture.ipName).delete(api));
  await ignoreError(
    new io_remotedesktop.RemoteDesktopLogin(
      fixture.rdpName,
      io_remotedesktop.REMOTE_DESKTOP_PROTOCOL.RDP,
    ).delete(api),
  );
  await ignoreError(new io_ssh.SshLogin(fixture.sshName).delete(api));
  if (fixture.dsName) {
    await ignoreError(new io_datasource.Datasource(fixture.dsName).delete(api));
  }
  await ignoreError(new io_key.Key(fixture.sshKeyName).delete(api));
  await ignoreError(new io_role.Role(fixture.roleName).delete(api, true));
}

export async function grantRoleToUser(
  api: MamoriService,
  fixture: RestoreUserFixture,
  username: string,
): Promise<void> {
  const granted = await noThrow(fixture.role.grantTo(api, username, false));
  expect(granted).toSucceed();
}

function permissionMatches(row: any, expected: RestorePermissionExpect): boolean {
  const type = rowText(row, "permissiontype").toLowerCase();
  if (type !== expected.type.toLowerCase()) {
    return false;
  }
  if (!expected.key) {
    return true;
  }
  const key = expected.key.toLowerCase();
  const names = [
    rowText(row, "key_name"),
    rowText(row, "onsystem"),
    rowText(row, "onsystemid"),
    rowText(row, "ontable"),
  ].map((n) => n.toLowerCase());
  return names.some((n) => n === key || n.indexOf(key) >= 0);
}

export async function assertUserGrants(
  api: MamoriService,
  username: string,
  expected: { role: string; permissions: RestorePermissionExpect[] },
): Promise<void> {
  const roles = await selectQuery(
    api,
    "SELECT role_name FROM SYS.USER_ROLES WHERE lower(username)=lower(" +
      sqlLit(username) +
      ")",
  );
  assertCallOk("SYS.USER_ROLES", roles);
  const roleNames = rowsOf(roles).map((r) => rowText(r, "role_name").toLowerCase());
  expect(roleNames).toContain(expected.role.toLowerCase());

  const perms = await selectQuery(
    api,
    "SELECT permissiontype, key_name, onsystem, onsystemid, ontable FROM SYS.USER_PERMISSIONS WHERE lower(username)=lower(" +
      sqlLit(username) +
      ")",
  );
  assertCallOk("SYS.USER_PERMISSIONS", perms);
  const permRows = rowsOf(perms);
  for (const expectedPerm of expected.permissions) {
    const found = permRows.find((r) => permissionMatches(r, expectedPerm));
    expect(found).toBeTruthy();
  }

  for (const expectedPerm of expected.permissions) {
    const system = expectedPerm.key ? sqlLit(expectedPerm.key) : "null";
    const db =
      expectedPerm.type.toUpperCase() === "SELECT" ? sqlLit("*") : "null";
    const schema =
      expectedPerm.type.toUpperCase() === "SELECT" ? sqlLit("*") : "null";
    const object =
      expectedPerm.type.toUpperCase() === "SELECT" ? sqlLit("*") : "null";
    const check = await selectQuery(
      api,
      "CALL check_permission(" +
        sqlLit(username) +
        ", " +
        sqlLit(expectedPerm.type) +
        ", " +
        system +
        ", " +
        db +
        ", " +
        schema +
        ", " +
        object +
        ")",
    );
    assertCallOk("check_permission " + expectedPerm.type, check);
    const row = rowsOf(check)[0];
    expect(rowText(row, "has_permission").toLowerCase()).toBe("yes");
  }
}

export interface DroppedUserRow {
  userId: number;
  username: string;
  userKind: string;
}

function droppedFromRow(row: any): DroppedUserRow {
  return {
    userId: Number(col(row, "user_id")),
    username: rowText(row, "username"),
    userKind: rowText(row, "user_kind"),
  };
}

export async function listDroppedForUser(
  api: MamoriService,
  username: string,
  userKind: RestoreUserKind,
): Promise<DroppedUserRow[]> {
  const rows = await selectQuery(
    api,
    "SELECT user_kind, user_id, username FROM SYS.DROPPED_USERS WHERE lower(username)=lower(" +
      sqlLit(username) +
      ") AND lower(user_kind)=lower(" +
      sqlLit(userKind) +
      ") ORDER BY deleted_at DESC, user_id DESC",
  );
  if (rows && rows.errors) {
    throw new Error("SYS.DROPPED_USERS query failed: " + JSON.stringify(rows));
  }
  return rowsOf(rows).map(droppedFromRow);
}

export async function findDroppedUser(
  api: MamoriService,
  username: string,
  userKind: RestoreUserKind,
): Promise<DroppedUserRow | null> {
  const list = await listDroppedForUser(api, username, userKind);
  return list.length === 0 ? null : list[0];
}

export async function findDroppedUserById(
  api: MamoriService,
  userKind: RestoreUserKind,
  userId: number,
): Promise<DroppedUserRow | null> {
  const rows = await selectQuery(
    api,
    "SELECT user_kind, user_id, username FROM SYS.DROPPED_USERS WHERE lower(user_kind)=lower(" +
      sqlLit(userKind) +
      ") AND user_id=" +
      Number(userId),
  );
  if (rows && rows.errors) {
    throw new Error("SYS.DROPPED_USERS query failed: " + JSON.stringify(rows));
  }
  const list = rowsOf(rows);
  return list.length === 0 ? null : droppedFromRow(list[0]);
}

export function isLoggedInAs(result: any, name: string): boolean {
  if (isApiError(result) || result == null || typeof result !== "object") {
    return false;
  }
  const uname = String(result.username || result.name || "").toLowerCase();
  if (uname !== name.toLowerCase()) {
    return false;
  }
  if (result.restricted === true) {
    return false;
  }
  // Directory logins return login_token / auth_token rather than session_id.
  return !!(result.session_id || result.login_token || result.auth_token);
}

export async function assertUserGone(
  api: MamoriService,
  username: string,
  userKind: RestoreUserKind,
): Promise<DroppedUserRow> {
  if (userKind === "mamori") {
    const users = await selectQuery(
      api,
      "SELECT username FROM SYS.USERS WHERE lower(username)=lower(" + sqlLit(username) + ")",
    );
    assertCallOk("SYS.USERS after drop", users);
    expect(rowsOf(users).length).toBe(0);
  } else {
    const users = await selectQuery(
      api,
      "SELECT username FROM SYS.DIRECTORY_USERS WHERE lower(username)=lower(" +
        sqlLit(username) +
        ") AND deleted_at IS NULL",
    );
    assertCallOk("SYS.DIRECTORY_USERS after drop", users);
    expect(rowsOf(users).length).toBe(0);
  }

  const roles = await selectQuery(
    api,
    "SELECT role_name FROM SYS.USER_ROLES WHERE lower(username)=lower(" +
      sqlLit(username) +
      ")",
  );
  assertCallOk("SYS.USER_ROLES after drop", roles);
  expect(rowsOf(roles).length).toBe(0);

  const perms = await selectQuery(
    api,
    "SELECT permissiontype FROM SYS.USER_PERMISSIONS WHERE lower(username)=lower(" +
      sqlLit(username) +
      ")",
  );
  assertCallOk("SYS.USER_PERMISSIONS after drop", perms);
  expect(rowsOf(perms).length).toBe(0);

  const dropped = await findDroppedUser(api, username, userKind);
  expect(dropped).toBeTruthy();
  expect(Number(dropped!.userId)).toBeGreaterThan(0);
  return dropped!;
}

export async function snapshotMfa(api: MamoriService, username: string): Promise<MfaSnapshotRow[]> {
  const rows = await authProviderRows(api, username);
  return rows
    .map((r) => ({
      provider: rowText(r, "provider_name").toLowerCase(),
      apply: rowText(r, "mfa_apply").trim().toLowerCase(),
    }))
    .sort((a, b) => (a.provider + a.apply).localeCompare(b.provider + b.apply));
}

export function assertMfaSnapshot(
  actual: MfaSnapshotRow[],
  expected: MfaSnapshotRow[],
): void {
  expect(actual).toEqual(expected);
}

export async function applyMfa(
  api: MamoriService,
  username: string,
  userKind: RestoreUserKind,
  mfa: RestoreMfaType,
): Promise<void> {
  const target = new User(username);
  await ignoreError(target.deleteScopedMFA(api, MFA_SCOPES));
  if (mfa === "none") {
    return;
  }
  if (mfa === "service") {
    const result = await noThrow(target.setAsServiceAccount(api, SERVICE_ALLOWED_IP));
    expect(result).toSucceed();
    return;
  }
  if (mfa === "pushtotp") {
    if (userKind === "mamori") {
      const sql =
        "ALTER USER " +
        username +
        " AUTHENTICATED BY pushtotp OPTIONS(SECRET " +
        sqlLit(KNOWN_TOTP_SECRET) +
        ")";
      expect(await noThrow(api.select(sql))).toSucceed();
    } else {
      const result = await noThrow(
        target.setScopedMFA(api, MFA_PROVIDER.PUSHTOTP, MFA_SCOPES, {
          SECRET: KNOWN_TOTP_SECRET,
        }),
      );
      expect(result).toSucceed();
    }
    return;
  }
  if (userKind === "mamori") {
    const result = await noThrow(target.setMFAProvider(api, MFA_PROVIDER.PUSHMOBILE));
    expect(result).toSucceed();
  } else {
    const result = await noThrow(
      target.setScopedMFA(api, MFA_PROVIDER.PUSHMOBILE, MFA_SCOPES),
    );
    expect(result).toSucceed();
  }
}

export function expectedMfaProviders(mfa: RestoreMfaType): string[] {
  if (mfa === "none") {
    return [];
  }
  if (mfa === "service") {
    return [MFA_PROVIDER.SERVICE];
  }
  if (mfa === "pushtotp") {
    return [MFA_PROVIDER.PUSHTOTP];
  }
  return [MFA_PROVIDER.PUSHMOBILE];
}

export function assertMfaAssigned(snapshot: MfaSnapshotRow[], mfa: RestoreMfaType): void {
  const providers = expectedMfaProviders(mfa);
  if (providers.length === 0) {
    const extra = snapshot.filter(
      (r) => r.provider !== "password" && r.provider !== "none" && r.provider !== "",
    );
    expect(extra.length).toBe(0);
    return;
  }
  for (const provider of providers) {
    expect(snapshot.some((r) => r.provider === provider.toLowerCase())).toBe(true);
  }
}

/**
 * After DROP, username-keyed auth rows can be recreated (login, scoped MFA,
 * username reuse). RESTORE_USER must replace those leftovers, not 23505.
 */
export async function plantLeftoverScopedMfa(
  api: MamoriService,
  username: string,
): Promise<void> {
  const result = await noThrow(
    new User(username).setScopedMFA(api, MFA_PROVIDER.PUSHTOTP, MFA_SCOPES, {
      SECRET: KNOWN_TOTP_SECRET,
    }),
  );
  assertCallOk("plant leftover scoped MFA after drop", result);
}

export async function restoreDroppedUser(
  api: MamoriService,
  userKind: RestoreUserKind,
  userId: number,
): Promise<any> {
  const result =
    userKind === "mamori"
      ? await noThrow(User.restore(api, userId))
      : await noThrow(DirectoryUser.restore(api, userId));
  assertCallOk("RESTORE_USER", result);
  return result;
}

export async function dropSubject(
  api: MamoriService,
  username: string,
  userKind: RestoreUserKind,
  directoryProvider?: string,
): Promise<void> {
  if (userKind === "mamori") {
    expect(await noThrow(new User(username).delete(api))).toSucceed();
  } else {
    assertOperationOk(
      "directory delete",
      await noThrow(new DirectoryUser(directoryProvider || "", username).delete(api)),
    );
  }
}

export async function cleanupSubject(
  api: MamoriService,
  username: string,
  userKind: RestoreUserKind,
  directoryProvider?: string,
): Promise<void> {
  const leftover = await listDroppedForUser(api, username, userKind);
  if (leftover.length > 0) {
    await ignoreError(
      userKind === "mamori"
        ? User.restore(api, leftover[0].userId)
        : DirectoryUser.restore(api, leftover[0].userId),
    );
  }
  if (userKind === "mamori") {
    await ignoreError(new User(username).delete(api));
  } else {
    await ignoreError(new DirectoryUser(directoryProvider || "", username).delete(api));
  }
}

export function loginRequired(mfa: RestoreMfaType): boolean {
  return mfa === "none" || mfa === "pushtotp";
}

export function loginAttempted(mfa: RestoreMfaType): boolean {
  return mfa !== "pushmobile";
}

export function otpForLogin(mfa: RestoreMfaType): string | undefined {
  return mfa === "pushtotp" ? generateTOTP(KNOWN_TOTP_SECRET) : undefined;
}

export { isApiError };
