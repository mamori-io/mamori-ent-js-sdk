import { MamoriService, io_https, io_utils, io_role } from "../api";
import "./jest/error_matcher";

/**
 * Shared fixture helpers for SDK tests (admin session, grantee users, roles).
 * Prefer these over inlining create_user / Role delete+create in suite beforeAll.
 */
export const testbatch = process.env.MAMORI_TEST_BATCH || "";
export const host =
  process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || "";
export const username =
  process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || "";
export const password =
  process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || "";

export const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

export const DEFAULT_GRANTEE_PASSWORD = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";

export function failureText(response: any): string {
  if (!response) {
    return "";
  }
  if (
    response.response &&
    response.response.data &&
    response.response.data.message
  ) {
    return String(response.response.data.message);
  }
  if (Array.isArray(response.result)) {
    return String(response.result[0] || "");
  }
  return String(response.message || JSON.stringify(response));
}

export function rowField(row: any, name: string): any {
  if (!row) {
    return undefined;
  }
  if (row[name] !== undefined) {
    return row[name];
  }
  return row[name.toUpperCase()];
}

/** Collect lowercased name-like fields from query rows. */
export function namesOf(rows: any, ...keys: string[]): string[] {
  const list = Array.isArray(rows) ? rows : [];
  const fields = keys.length ? keys : ["name", "NAME"];
  return list.map((row) => {
    for (const key of fields) {
      if (row[key] !== undefined && row[key] !== null && row[key] !== "") {
        return String(row[key]).toLowerCase();
      }
    }
    return "";
  });
}

export function newClient(): MamoriService {
  return new MamoriService(host, INSECURE);
}

export async function adminLogin(): Promise<MamoriService> {
  const api = newClient();
  await api.login(username, password);
  return api;
}

export async function createGranteeUser(
  api: MamoriService,
  grantee: string,
  granteepw: string = DEFAULT_GRANTEE_PASSWORD,
): Promise<void> {
  await io_utils.ignoreError(api.delete_user(grantee));
  await api
    .create_user({
      username: grantee,
      password: granteepw,
      fullname: grantee,
      identified_by: "password",
      email: "test@test.test",
    })
    .catch((e) => {
      throw new Error(io_utils.handleAPIException(e));
    });
}

export async function loginAs(
  user: string,
  userPassword: string = DEFAULT_GRANTEE_PASSWORD,
): Promise<MamoriService> {
  const client = newClient();
  const login = await io_utils.noThrow(client.login(user, userPassword));
  expect(login.username).toBe(user);
  return client;
}

export async function deleteGranteeUser(
  api: MamoriService,
  grantee: string,
): Promise<void> {
  await io_utils.ignoreError(api.delete_user(grantee));
}

/**
 * Delete (ignore) then create a role fixture. Returns the Role instance.
 */
export async function createTestRole(
  api: MamoriService,
  roleName: string,
  opts?: { cascade?: boolean },
): Promise<io_role.Role> {
  const role = new io_role.Role(roleName);
  await io_utils.ignoreError(role.delete(api, !!(opts && opts.cascade)));
  const created = await io_utils.noThrow(role.create(api));
  expect(created).toSucceed();
  return role;
}

export async function deleteTestRole(
  api: MamoriService,
  roleName: string,
  cascade: boolean = false,
): Promise<void> {
  await io_utils.ignoreError(new io_role.Role(roleName).delete(api, cascade));
}

/** Quote an ADMIN ON object name (* stays unquoted; other names are double-quoted). */
export function quoteAdminObjectName(name: string): string {
  const n = (name === undefined || name === null ? "" : String(name)).trim();
  if (n === "" || n === "*") {
    return "*";
  }
  return '"' + n.replace(/"/g, '""') + '"';
}

/**
 * Assert a LIST/MANAGE grant is stored with ADMIN scope (and optional key_name).
 * @param expectedKeyName omit to skip key_name; use null/"" for global (* / no ON)
 */
export async function assertAdminPermissionGrant(
  api: MamoriService,
  grantee: string,
  permissionType: string,
  expectedKeyName?: string | null,
): Promise<void> {
  const rows = await io_utils.noThrow(
    api.select(
      "select permissiontype, scope, key_name from SYS.PERMISSIONS" +
        " where lower(grantee) = lower('" +
        grantee +
        "') and upper(permissiontype) = upper('" +
        permissionType.replace(/'/g, "''") +
        "')",
    ),
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(
      "expected stored grant " +
        permissionType +
        " for " +
        grantee +
        ": " +
        JSON.stringify(rows),
    );
  }
  const row = rows[0];
  expect(String(rowField(row, "permissiontype")).toUpperCase()).toBe(
    permissionType.toUpperCase(),
  );
  expect(String(rowField(row, "scope") || "").toUpperCase()).toBe("ADMIN");
  if (expectedKeyName !== undefined) {
    const key = rowField(row, "key_name");
    const actual =
      key === undefined || key === null ? "" : String(key).trim();
    // Global grants may store null/empty or literal *.
    if (expectedKeyName === null || expectedKeyName === "*") {
      const normalized = actual.toLowerCase();
      expect(normalized === "" || normalized === "*").toBe(true);
    } else {
      expect(actual.toLowerCase()).toBe(String(expectedKeyName).toLowerCase());
    }
  }
}

export type GrantRevokeListManageOptions = {
  /** Label used in the deliberate bogus quoted grant that must fail. */
  bogusLabel: string;
  /** When false, only quoted list/manage grants are exercised (users suite). */
  includeUnquoted?: boolean;
  /** When false, skip LIST grants (MANAGE WEB SQL only). Default true. */
  includeList?: boolean;
  /** Called after a successful list grant (before revoke). */
  afterListGrant?: (
    api: MamoriService,
    style: "quoted" | "unquoted",
  ) => Promise<void>;
  /** Called after a successful manage grant (before revoke). */
  afterManageGrant?: (
    api: MamoriService,
    style: "quoted" | "unquoted",
  ) => Promise<void>;
};

/**
 * Exercise quoted (and optionally unquoted) grant/revoke of
 * `list <noun>` / `manage <noun>`, plus a bogus quoted name that must fail.
 * Successful LIST/MANAGE grants are asserted as ADMIN scope.
 */
export async function grantRevokeListManage(
  api: MamoriService,
  noun: string,
  grantee: string,
  options: GrantRevokeListManageOptions,
): Promise<void> {
  const includeUnquoted = options.includeUnquoted !== false;
  const includeList = options.includeList !== false;
  const listType = ("LIST " + noun).toUpperCase();
  const manageType = ("MANAGE " + noun).toUpperCase();

  const bogusResult = await io_utils.noThrow(
    api.select("grant '" + options.bogusLabel + "' to " + grantee),
  );
  expect(bogusResult).not.toSucceed();

  if (includeList) {
    expect(
      await io_utils.noThrow(
        api.select("grant 'list " + noun + "' to " + grantee),
      ),
    ).toSucceed();
    await assertAdminPermissionGrant(api, grantee, listType);
    if (options.afterListGrant) {
      await options.afterListGrant(api, "quoted");
    }
    expect(
      await io_utils.noThrow(
        api.select("revoke 'list " + noun + "' from " + grantee),
      ),
    ).toSucceed();

    if (includeUnquoted) {
      expect(
        await io_utils.noThrow(
          api.select("grant list " + noun + " to " + grantee),
        ),
      ).toSucceed();
      await assertAdminPermissionGrant(api, grantee, listType);
      if (options.afterListGrant) {
        await options.afterListGrant(api, "unquoted");
      }
      expect(
        await io_utils.noThrow(
          api.select("revoke list " + noun + " from " + grantee),
        ),
      ).toSucceed();
    }
  }

  expect(
    await io_utils.noThrow(
      api.select("grant 'manage " + noun + "' to " + grantee),
    ),
  ).toSucceed();
  await assertAdminPermissionGrant(api, grantee, manageType);
  if (options.afterManageGrant) {
    await options.afterManageGrant(api, "quoted");
  }
  expect(
    await io_utils.noThrow(
      api.select("revoke 'manage " + noun + "' from " + grantee),
    ),
  ).toSucceed();

  if (includeUnquoted) {
    expect(
      await io_utils.noThrow(
        api.select("grant manage " + noun + " to " + grantee),
      ),
    ).toSucceed();
    await assertAdminPermissionGrant(api, grantee, manageType);
    if (options.afterManageGrant) {
      await options.afterManageGrant(api, "unquoted");
    }
    await io_utils.noThrow(
      api.select("revoke manage " + noun + " from " + grantee),
    );
  }
}

/**
 * Grant/revoke LIST or MANAGE with an ON clause (named object or *).
 */
export async function grantListManageOn(
  api: MamoriService,
  verb: "list" | "manage",
  noun: string,
  objectName: string,
  grantee: string,
): Promise<any> {
  const on = quoteAdminObjectName(objectName);
  return io_utils.noThrow(
    api.select(
      "grant '" +
        verb +
        " " +
        noun +
        "' on " +
        on +
        " to " +
        grantee,
    ),
  );
}

export async function revokeListManageOn(
  api: MamoriService,
  verb: "list" | "manage",
  noun: string,
  objectName: string,
  grantee: string,
): Promise<any> {
  const on = quoteAdminObjectName(objectName);
  return io_utils.noThrow(
    api.select(
      "revoke '" +
        verb +
        " " +
        noun +
        "' on " +
        on +
        " from " +
        grantee,
    ),
  );
}
