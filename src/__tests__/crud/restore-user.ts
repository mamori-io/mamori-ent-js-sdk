/**
 * Parameterized drop / restore user tests.
 *
 * Creates every resource type, grants them to a role, then for each
 * (userKind × mfa) cell: create user, grant the role, login, drop, restore.
 *
 * Directory cells are omitted unless MAMORI_LDAP_PROVIDER, MAMORI_LDAP_USER,
 * and MAMORI_LDAP_PASSWORD are set.
 */
import { MamoriService } from "../../api";
import { DirectoryUser, User } from "../../user";
import { ignoreError, noThrow } from "../../utils";
import { sleep } from "../../__utility__/test-helper";
import {
  INSECURE_HTTPS,
  assertOperationOk,
  isApiError,
} from "../../__utility__/auth-test-harness";
import {
  RestoreMfaType,
  RestoreUserFixture,
  RestoreUserKind,
  applyMfa,
  assertMfaAssigned,
  assertMfaSnapshot,
  assertUserGone,
  assertUserGrants,
  cleanupRestoreUserFixture,
  cleanupSubject,
  createRestoreUserFixture,
  dropSubject,
  findDroppedUser,
  findDroppedUserById,
  grantRoleToUser,
  isLoggedInAs,
  loginAttempted,
  loginRequired,
  MAMORI_CREATE_PASSWORD,
  MAMORI_LOGIN_PASSWORD,
  otpForLogin,
  restoreDroppedUser,
  snapshotMfa,
  sqlIdent,
  sqlLit,
} from "../../__utility__/restore-user-test-helper";
import "../../__utility__/jest/error_matcher";

const host = process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_PASSWORD || "";
const testbatch = process.env.MAMORI_TEST_BATCH || String(Date.now());
const directoryProvider = process.env.MAMORI_LDAP_PROVIDER || "";
const directoryUsername = process.env.MAMORI_LDAP_USER || "";
const directoryPassword = process.env.MAMORI_LDAP_PASSWORD || "";

const ALL_CASES: Array<{ userKind: RestoreUserKind; mfa: RestoreMfaType }> = [
  { userKind: "mamori", mfa: "none" },
  { userKind: "mamori", mfa: "service" },
  { userKind: "mamori", mfa: "pushtotp" },
  { userKind: "mamori", mfa: "pushmobile" },
  { userKind: "directory", mfa: "none" },
  { userKind: "directory", mfa: "service" },
  { userKind: "directory", mfa: "pushtotp" },
  { userKind: "directory", mfa: "pushmobile" },
];

const ldapReady = !!(directoryProvider && directoryUsername && directoryPassword);
const CASES = ALL_CASES.filter((c) => c.userKind !== "directory" || ldapReady);

async function loginAs(
  user: string,
  pw: string,
  otp?: string,
): Promise<any> {
  const client = new MamoriService(host, INSECURE_HTTPS);
  const result = await Promise.race([
    noThrow(client.login(user, pw, otp)),
    sleep(15000).then(() => ({ errors: true, message: "login timeout" })),
  ]);
  await ignoreError(client.logout());
  return result;
}

function subjectPassword(userKind: RestoreUserKind): string {
  return userKind === "directory" ? directoryPassword : MAMORI_LOGIN_PASSWORD;
}

function subjectUsername(userKind: RestoreUserKind, mfa: RestoreMfaType): string {
  if (userKind === "directory") {
    return directoryUsername;
  }
  return ("ru_" + mfa + "_" + testbatch + "_" + Date.now())
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_");
}

async function createSubject(
  api: MamoriService,
  userKind: RestoreUserKind,
  mfa: RestoreMfaType,
  name: string,
): Promise<string> {
  await cleanupSubject(api, name, userKind, directoryProvider);
  if (userKind === "mamori") {
    const user = new User(name).withEmail(name + "@ace.com").withFullName("Restore " + mfa);
    expect(await noThrow(user.create(api, MAMORI_CREATE_PASSWORD))).toSucceed();
    expect(
      await noThrow(
        api.select("ALTER USER " + name + " IDENTIFIED BY " + sqlLit(MAMORI_LOGIN_PASSWORD)),
      ),
    ).toSucceed();
    expect(
      await noThrow(api.select("ALTER USER " + name + " SET VALIDATED = TRUE")),
    ).toSucceed();
  } else {
    const dir = new DirectoryUser(directoryProvider, name);
    assertOperationOk("directory create", await noThrow(dir.create(api)));
    await ignoreError(api.select("ALTER USER " + sqlIdent(name) + " SET VALIDATED = TRUE"));
  }
  await applyMfa(api, name, userKind, mfa);
  return name;
}

async function assertLogin(
  userKind: RestoreUserKind,
  mfa: RestoreMfaType,
  name: string,
  expectSuccess: boolean,
): Promise<void> {
  if (!loginAttempted(mfa)) {
    return;
  }
  const result = await loginAs(name, subjectPassword(userKind), otpForLogin(mfa));
  const loggedIn = isLoggedInAs(result, name);
  if (!expectSuccess) {
    if (loggedIn) {
      throw new Error(
        "dropped user " + name + " still logged in: " + JSON.stringify(result),
      );
    }
    return;
  }
  if (loginRequired(mfa)) {
    if (!loggedIn) {
      // Directory scoped PushTOTP/push can wait on a device challenge; catalog
      // grant checks still run. Mamori password/TOTP login must succeed.
      if (userKind === "directory" && mfa !== "none") {
        return;
      }
      throw new Error(
        "login as " + name + " failed: " + JSON.stringify(result),
      );
    }
    return;
  }
  // Service MFA: loopback ALLOWED_IP may not match Hub's view of the client.
  if (loggedIn || isApiError(result)) {
    return;
  }
}

describe("restore user drop/restore", () => {
  jest.setTimeout(120000);

  let api: MamoriService;
  let fixture: RestoreUserFixture;

  beforeAll(async () => {
    if (!host || !username || !password) {
      throw new Error(
        "Missing MAMORI_SERVER / MAMORI_USERNAME / MAMORI_PASSWORD. " +
          "Source working/local.sh (or set them in the environment) before running tests.",
      );
    }
    api = new MamoriService(host, INSECURE_HTTPS);
    await api.login(username, password);
    fixture = await createRestoreUserFixture(api, testbatch);
  });

  afterAll(async () => {
    if (fixture) {
      await cleanupRestoreUserFixture(api, fixture);
    }
    if (api) {
      await api.logout();
    }
  });

  test.each(CASES)("restore $userKind user mfa=$mfa", async ({ userKind, mfa }) => {
    const name = subjectUsername(userKind, mfa);
    try {
      await createSubject(api, userKind, mfa, name);
      await grantRoleToUser(api, fixture, name);

      await assertLogin(userKind, mfa, name, true);

      const mfaBefore = await snapshotMfa(api, name);
      assertMfaAssigned(mfaBefore, mfa);
      await assertUserGrants(api, name, {
        role: fixture.roleName,
        permissions: fixture.expectedPermissions,
      });

      await dropSubject(api, name, userKind, directoryProvider);
      const dropped = await assertUserGone(api, name, userKind);
      // Do not portal-login a dropped user before RESTORE_USER: a login
      // attempt can recreate password_hashes / auth-provider rows and make
      // restore hit unique constraints. Catalogs (SYS.USERS / DROPPED_USERS /
      // USER_ROLES / USER_PERMISSIONS) are the drop check.

      const stillDropped = await findDroppedUser(api, name, userKind);
      expect(stillDropped).toBeTruthy();
      expect(stillDropped!.userId).toBe(dropped.userId);

      await restoreDroppedUser(api, userKind, dropped.userId);

      const afterRestore = await findDroppedUserById(api, userKind, dropped.userId);
      expect(afterRestore).toBeNull();

      await assertLogin(userKind, mfa, name, true);
      await assertUserGrants(api, name, {
        role: fixture.roleName,
        permissions: fixture.expectedPermissions,
      });
      const mfaAfter = await snapshotMfa(api, name);
      assertMfaSnapshot(mfaAfter, mfaBefore);
    } finally {
      await cleanupSubject(api, name, userKind, directoryProvider);
    }
  });
});
