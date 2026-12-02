/**
 * Verifies that SYS.SYSACTIVELICENSELIMITS exposes 60-day and 30-day active user counts
 * (usage_value_60d, usage_value_30d) for security.users.number and null for non-user rows.
 */
import { MamoriService, io_https, io_utils } from "../../api";
import { selectQuery } from "../../__utility__/test-helper";
import "../../__utility__/jest/error_matcher";

const host = process.env.MAMORI_FORCE_SERVER || process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_FORCE_USERNAME || process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_FORCE_PASSWORD || process.env.MAMORI_PASSWORD || "";
const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function col(row: any, name: string): any {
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
  const lower = name.toLowerCase();
  if (row[lower] !== undefined) {
    return row[lower];
  }
  return undefined;
}

describe("active license limits 60d and 30d user counts", () => {
  let api: MamoriService;

  beforeAll(async () => {
    api = new MamoriService(host, INSECURE);
    await api.login(username, password);
  });

  afterAll(async () => {
    if (api) {
      await api.logout();
    }
  });

  test("SYS.SYSACTIVELICENSELIMITS returns usage_value_60d and usage_value_30d for users only", async () => {
    expect(await io_utils.noThrow(api.call("REFRESH_LICENSE_LIMITS"))).toSucceed();

    const rows = await selectQuery(
      api,
      "SELECT name, usage_value, usage_value_60d, usage_value_30d FROM SYS.SYSACTIVELICENSELIMITS"
    );
    expect(rows.errors).not.toBe(true);
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);

    const usersRow = rows.find(
      (r: any) => String(col(r, "name") || "").toLowerCase() === "security.users.number"
    );
    expect(usersRow).toBeDefined();

    const usage90 = Number(col(usersRow, "usage_value"));
    const usage60 = col(usersRow, "usage_value_60d");
    const usage30 = col(usersRow, "usage_value_30d");

    expect(usage60).not.toBeNull();
    expect(usage60).toBeDefined();
    expect(usage30).not.toBeNull();
    expect(usage30).toBeDefined();

    const n60 = Number(usage60);
    const n30 = Number(usage30);
    expect(Number.isNaN(n60)).toBe(false);
    expect(Number.isNaN(n30)).toBe(false);
    expect(n30).toBeGreaterThanOrEqual(0);
    expect(n30).toBeLessThanOrEqual(n60);
    expect(n60).toBeLessThanOrEqual(usage90);

    const nonUserRows = rows.filter(
      (r: any) => String(col(r, "name") || "").toLowerCase() !== "security.users.number"
    );
    expect(nonUserRows.length).toBeGreaterThan(0);
    for (const r of nonUserRows) {
      expect(col(r, "usage_value_60d")).toBeNull();
      expect(col(r, "usage_value_30d")).toBeNull();
    }
  });
});
