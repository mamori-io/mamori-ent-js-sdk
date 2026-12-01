/**
 * Verifies that on-demand policies support resource tags via ASSIGN_TAG / CLEAR_TAG
 * with resource type 'policy', and that SYS.PROCEDURES exposes a sortable `tags` column.
 */
import {
  MamoriService,
  io_https,
  io_utils,
  io_ondemandpolicies,
  io_tag,
} from "../../api";
import { selectQuery } from "../../__utility__/test-helper";
import "../../__utility__/jest/error_matcher";

const testbatch = process.env.MAMORI_TEST_BATCH || "";
const host = process.env.MAMORI_FORCE_SERVER || process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_FORCE_USERNAME || process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_FORCE_PASSWORD || process.env.MAMORI_PASSWORD || "";
const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function uniqueSuffix(): string {
  return (
    String(testbatch) +
    "_" +
    Date.now() +
    "_" +
    Math.random().toString(36).slice(2, 8)
  ).replace(/[^a-zA-Z0-9_]/g, "_");
}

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

function sqlQuote(value: string): string {
  return "'" + io_utils.sqlEscape(value) + "'";
}

describe("policy tags and sorting", () => {
  let api: MamoriService;
  const uid = uniqueSuffix();
  const policyName = ("test_pol_tags_" + uid).toLowerCase();
  const tagAlpha = ("test_pol_tag_a_" + uid).toLowerCase();
  const tagBeta = ("test_pol_tag_b_" + uid).toLowerCase();

  beforeAll(async () => {
    api = new MamoriService(host, INSECURE);
    await api.login(username, password);
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    if (api) {
      await api.logout();
    }
  });

  async function cleanup() {
    await io_utils.ignoreError(new io_ondemandpolicies.OnDemandPolicy(policyName).delete(api));
    for (const name of [tagAlpha, tagBeta]) {
      const existing = await io_utils.ignoreError(io_tag.Tag.getByName(api, name));
      if (existing && existing.id) {
        await io_utils.ignoreError(existing.delete(api));
      }
    }
  }

  test("assigning tags to a policy populates and allows sorting SYS.PROCEDURES.tags", async () => {
    const tA = new io_tag.Tag(tagAlpha).withColor("#42A5F5");
    await tA.create(api);
    const tB = new io_tag.Tag(tagBeta).withColor("#66BB6A");
    await tB.create(api);

    const policy = new io_ondemandpolicies.OnDemandPolicy(policyName);
    policy.withScript(["SELECT 1"]);
    policy.requires = "public";
    policy.request_role = "public";
    await policy.create(api);

    const assignA = await tA.assign(api, "policy" as any, policyName);
    expect(assignA.errors).not.toBe(true);
    const assignB = await tB.assign(api, "policy" as any, policyName);
    expect(assignB.errors).not.toBe(true);

    const res: any = await selectQuery(
      api,
      "SELECT name, tags FROM SYS.PROCEDURES WHERE lower(name) = lower(" +
        sqlQuote(policyName) +
        ") ORDER BY tags ASC"
    );
    expect(res.errors).not.toBe(true);
    expect(Array.isArray(res)).toBe(true);
    expect(res.length).toBe(1);
    expect(col(res[0], "tags")).toBe(`${tagAlpha},${tagBeta}`);

    const clearA = await tA.clear(api, "policy" as any, policyName, tA.id!);
    expect(clearA.errors).not.toBe(true);

    const afterClear: any = await selectQuery(
      api,
      "SELECT name, tags FROM SYS.PROCEDURES WHERE lower(name) = lower(" +
        sqlQuote(policyName) +
        ") ORDER BY tags DESC"
    );
    expect(afterClear.errors).not.toBe(true);
    expect(Array.isArray(afterClear)).toBe(true);
    expect(afterClear.length).toBe(1);
    expect(col(afterClear[0], "tags")).toBe(tagBeta);
  }, 60000);
});
