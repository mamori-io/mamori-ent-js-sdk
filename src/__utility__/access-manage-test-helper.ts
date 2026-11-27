import { MamoriService, io_https, io_utils } from "../api";
import "./jest/error_matcher";

/** Shared env / agent wiring for ACCESS/MANAGE permission suites. */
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

export type GrantRevokeAccessManageOptions = {
  /** Label used in the deliberate bogus quoted grant that must fail. */
  bogusLabel: string;
  /** When false, only quoted access/manage grants are exercised (users suite). */
  includeUnquoted?: boolean;
  /** Called after a successful access grant (before revoke). */
  afterAccessGrant?: (api: MamoriService, style: "quoted" | "unquoted") => Promise<void>;
  /** Called after a successful manage grant (before revoke). */
  afterManageGrant?: (api: MamoriService, style: "quoted" | "unquoted") => Promise<void>;
};

/**
 * Exercise quoted (and optionally unquoted) grant/revoke of
 * `access <noun>` / `manage <noun>`, plus a bogus quoted name that must fail.
 */
export async function grantRevokeAccessManage(
  api: MamoriService,
  noun: string,
  grantee: string,
  options: GrantRevokeAccessManageOptions,
): Promise<void> {
  const includeUnquoted = options.includeUnquoted !== false;

  const bogusResult = await io_utils.noThrow(
    api.select("grant '" + options.bogusLabel + "' to " + grantee),
  );
  expect(bogusResult).not.toSucceed();

  expect(
    await io_utils.noThrow(
      api.select("grant 'access " + noun + "' to " + grantee),
    ),
  ).toSucceed();
  if (options.afterAccessGrant) {
    await options.afterAccessGrant(api, "quoted");
  }
  expect(
    await io_utils.noThrow(
      api.select("revoke 'access " + noun + "' from " + grantee),
    ),
  ).toSucceed();

  if (includeUnquoted) {
    expect(
      await io_utils.noThrow(
        api.select("grant access " + noun + " to " + grantee),
      ),
    ).toSucceed();
    if (options.afterAccessGrant) {
      await options.afterAccessGrant(api, "unquoted");
    }
    expect(
      await io_utils.noThrow(
        api.select("revoke access " + noun + " from " + grantee),
      ),
    ).toSucceed();
  }

  expect(
    await io_utils.noThrow(
      api.select("grant 'manage " + noun + "' to " + grantee),
    ),
  ).toSucceed();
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
    if (options.afterManageGrant) {
      await options.afterManageGrant(api, "unquoted");
    }
    await io_utils.noThrow(
      api.select("revoke manage " + noun + " from " + grantee),
    );
  }
}
