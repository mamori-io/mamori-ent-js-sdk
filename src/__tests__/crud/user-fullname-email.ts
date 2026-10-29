/**
 * GET_USER_FULLNAME_AND_EMAIL returns one row of username, full_name, and email.
 */
import { MamoriService } from "../../api";
import * as https from "https";
import { User } from "../../user";
import { ignoreError, noThrow } from "../../utils";
import "../../__utility__/jest/error_matcher";

const testbatch = process.env.MAMORI_TEST_BATCH || "";
const host = process.env.MAMORI_FORCE_SERVER || process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_FORCE_USERNAME || process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_FORCE_PASSWORD || process.env.MAMORI_PASSWORD || "";
const INSECURE = new https.Agent({ rejectUnauthorized: false });

function field(row: any, name: string): any {
  if (!row) {
    return undefined;
  }
  if (row[name] !== undefined) {
    return row[name];
  }
  const upper = name.toUpperCase();
  if (row[upper] !== undefined) {
    return row[upper];
  }
  return null;
}

describe("user full name and email", () => {
  let api: MamoriService;
  const passwordForUser = "J{J'vpKs!$nW6(6A,4!98712_vdQ'}D";
  const namedUser = ("test_ident_named_" + testbatch).toLowerCase();
  const blankNameUser = ("test_ident_blank_" + testbatch).toLowerCase();

  beforeAll(async () => {
    api = new MamoriService(host, INSECURE);
    await api.login(username, password);
  });

  afterAll(async () => {
    await ignoreError(api.delete_user(namedUser));
    await ignoreError(api.delete_user(blankNameUser));
    await api.logout();
  });

  test("returns full name and email, username when the name is blank, and nulls for an unknown user", async () => {
    await ignoreError(api.delete_user(namedUser));
    const named = new User(namedUser)
      .withFullName("Named Identity")
      .withEmail("named.identity@example.com");
    expect(await noThrow(named.create(api, passwordForUser))).toSucceed();

    await ignoreError(api.delete_user(blankNameUser));
    const blank = new User(blankNameUser).withEmail("blank.identity@example.com");
    expect(await noThrow(blank.create(api, passwordForUser))).toSucceed();

    const namedRows = await api.call("GET_USER_FULLNAME_AND_EMAIL", namedUser);
    expect(Array.isArray(namedRows)).toBe(true);
    expect(namedRows.length).toBe(1);
    expect(String(field(namedRows[0], "username")).toLowerCase()).toBe(namedUser);
    expect(field(namedRows[0], "full_name")).toBe("Named Identity");
    expect(field(namedRows[0], "email")).toBe("named.identity@example.com");

    const blankRows = await api.call("GET_USER_FULLNAME_AND_EMAIL", blankNameUser);
    expect(blankRows.length).toBe(1);
    expect(field(blankRows[0], "full_name")).toBe(blankNameUser);
    expect(field(blankRows[0], "email")).toBe("blank.identity@example.com");

    const missing = "test_ident_missing_" + Date.now();
    const missingRows = await api.call("GET_USER_FULLNAME_AND_EMAIL", missing);
    expect(missingRows.length).toBe(1);
    expect(field(missingRows[0], "full_name")).toBeNull();
    expect(field(missingRows[0], "email")).toBeNull();
  });
});
