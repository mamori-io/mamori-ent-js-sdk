/**
 * Verifies that applicant user tags are snapshotted onto mamorisys.requests
 * at request creation time and exposed/sortable via SYS.ALL_REQUESTS and SYS.APPROVALS.
 */
import {
  MamoriService,
  io_https,
  io_utils,
  io_ondemandpolicies,
  io_role,
  io_tag,
} from "../../api";
import { User } from "../../user";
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

describe("request applicant_tags snapshot", () => {
  let api: MamoriService;
  let applicantApi: MamoriService;
  const uid = uniqueSuffix();
  const applicantUser = ("test_req_tag_user_" + uid).toLowerCase();
  const applicantPass = "J{J'vpKs!$nW6(6A,4!98712_vdQ'}D";
  const endorseRole = ("test_req_tag_end_" + uid).toLowerCase();
  const policyName = ("test_req_tag_pol_" + uid).toLowerCase();
  const tagA = ("test_req_tag_a_" + uid).toLowerCase();
  const tagB = ("test_req_tag_b_" + uid).toLowerCase();

  beforeAll(async () => {
    api = new MamoriService(host, INSECURE);
    await api.login(username, password);
    await cleanup();
  });

  afterAll(async () => {
    if (applicantApi) {
      await io_utils.ignoreError(applicantApi.logout());
    }
    await cleanup();
    if (api) {
      await api.logout();
    }
  });

  async function cleanup() {
    await io_utils.ignoreError(new io_ondemandpolicies.OnDemandPolicy(policyName).delete(api));
    await io_utils.ignoreError(new io_role.Role(endorseRole).delete(api));
    await io_utils.ignoreError(api.delete_user(applicantUser));
    for (const name of [tagA, tagB]) {
      const existing = await io_utils.ignoreError(io_tag.Tag.getByName(api, name));
      if (existing && existing.id) {
        await io_utils.ignoreError(existing.delete(api));
      }
      await io_utils.ignoreError(api.call("DELETE_TAG_BY_NAME", name));
    }
  }

  test("snapshots sorted applicant_tags on request creation and supports ORDER BY applicant_tags", async () => {
    // 1. Create applicant user and two tags (assigned in reverse alphabetical order)
    const user = new User(applicantUser).withFullName("Tag Test Applicant");
    expect(await io_utils.noThrow(user.create(api, applicantPass))).toSucceed();

    const tB = new io_tag.Tag(tagB);
    const tA = new io_tag.Tag(tagA);
    expect(await io_utils.noThrow(tB.create(api))).toSucceed();
    expect(await io_utils.noThrow(tA.create(api))).toSucceed();
    expect(await io_utils.noThrow(tB.assign(api, "user", applicantUser))).toSucceed();
    expect(await io_utils.noThrow(tA.assign(api, "user", applicantUser))).toSucceed();

    // 2. Create endorsement role, grant to admin, and create on-demand policy
    const role = new io_role.Role(endorseRole);
    expect(await io_utils.noThrow(role.create(api))).toSucceed();
    expect(await io_utils.noThrow(api.grant_to(username, [endorseRole]))).toSucceed();

    const policy = new io_ondemandpolicies.OnDemandPolicy(policyName);
    policy.description = "applicant_tags snapshot test " + uid;
    policy.requires = endorseRole;
    policy.request_role = "public";
    policy.addParameter("note", "Note", "hello", "string");
    policy.withScript(["GRANT SELECT ON * TO :APPLICANT VALID FOR 15 minutes"]);
    expect(await io_utils.noThrow(policy.create(api))).toSucceed();
    expect(
      await io_utils.noThrow(
        api.select(`GRANT REQUEST ON * TO "${applicantUser}"`)
      )
    ).toSucceed();

    // 3. Submit request as applicant user
    applicantApi = new MamoriService(host, INSECURE);
    await applicantApi.login(applicantUser, applicantPass);
    const reqRes: any = await io_utils.noThrow(
      applicantApi.callAPI("POST", "/v1/policies/request_execute", {
        procedure_name: policyName,
        parameters: [{ name: "note", value: "hello", type: "string" }],
        message: "applicant_tags test",
      })
    );
    if (reqRes && reqRes.errors) {
      throw new Error("request_execute failed: " + JSON.stringify(reqRes));
    }
    expect(reqRes).toBeTruthy();

    // 4. Query SYS.ALL_REQUESTS and SYS.APPROVALS with ORDER BY applicant_tags
    const expectedTags = `${tagA},${tagB}`;

    const allRows = await selectQuery(
      api,
      `SELECT id, applicant, applicant_tags FROM SYS.ALL_REQUESTS WHERE lower(procedure_name) = lower(${sqlQuote(
        policyName
      )}) ORDER BY applicant_tags ASC`
    );
    expect(allRows.errors).not.toBe(true);
    expect(allRows.length).toBeGreaterThan(0);
    expect(String(col(allRows[0], "applicant_tags") || "")).toBe(expectedTags);

    const approvalRows = await selectQuery(
      api,
      `SELECT id, applicant, applicant_tags FROM SYS.APPROVALS WHERE lower(procedure_name) = lower(${sqlQuote(
        policyName
      )}) ORDER BY applicant_tags ASC`
    );
    expect(approvalRows.errors).not.toBe(true);
    expect(approvalRows.length).toBeGreaterThan(0);
    expect(String(col(approvalRows[0], "applicant_tags") || "")).toBe(expectedTags);
  });
});
