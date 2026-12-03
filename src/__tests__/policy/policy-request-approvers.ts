/**
 * Two-step endorsement: the requester sees the current required role on SYS.REQUESTS,
 * and GET_REQUEST_APPROVERS returns only the users who hold that role.
 * Before any approval that role is approve1; after approver1 endorses it is approve2.
 */
import {
  MamoriService,
  io_https,
  io_utils,
  io_ondemandpolicies,
  io_permission,
  io_role,
} from "../../api";
import { User } from "../../user";
import { selectQuery } from "../../__utility__/test-helper";
import "../../__utility__/jest/error_matcher";

const testbatch = process.env.MAMORI_TEST_BATCH || "";
const host = process.env.MAMORI_FORCE_SERVER || process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_FORCE_USERNAME || process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_FORCE_PASSWORD || process.env.MAMORI_PASSWORD || "";
const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

const USER_PASSWORD = "J{J'vpKs!$nW6(6A,4!98712_vdQ'}D";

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

/** Split on ';' when present, otherwise ',', matching EndorsementState. */
function splitList(value: any): string[] {
  const s = value == null ? "" : String(value).trim();
  if (!s) {
    return [];
  }
  const delim = s.includes(";") ? ";" : ",";
  return s
    .split(delim)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * First endorsement role whose required count is not yet filled.
 * Allocation matches EndorsementState: agent count is consumed left to right.
 */
function openEndorsementRole(endorseRole: any, endorseAgentCount: any, agent: any): string {
  const roles = splitList(endorseRole);
  const counts = splitList(endorseAgentCount);
  let remaining = splitList(agent).length;
  for (let i = 0; i < roles.length; i++) {
    const raw = i < counts.length ? parseInt(counts[i], 10) : 1;
    const need = Number.isFinite(raw) ? raw : 1;
    if (remaining < need) {
      return roles[i];
    }
    remaining -= need;
  }
  return "";
}

describe("policy request approvers", () => {
  let api: MamoriService;
  let requesterApi: MamoriService;
  let approver1Api: MamoriService;

  const uid = uniqueSuffix();
  const requestRole = ("test_" + uid + "_request").toLowerCase();
  const approve1 = ("test_" + uid + "_approve1").toLowerCase();
  const approve2 = ("test_" + uid + "_approve2").toLowerCase();
  const requester = ("test_user_" + uid + "_requester").toLowerCase();
  const approver1 = ("test_user_" + uid + "_approver1").toLowerCase();
  const approver2 = ("test_user_" + uid + "_approver2").toLowerCase();
  const policyName = ("test_" + uid + "_policy").toLowerCase();

  let requestKey = "";

  beforeAll(async () => {
    api = new MamoriService(host, INSECURE);
    await api.login(username, password);
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    if (approver1Api) {
      await io_utils.ignoreError(approver1Api.logout());
    }
    if (requesterApi) {
      await io_utils.ignoreError(requesterApi.logout());
    }
    if (api) {
      await api.logout();
    }
  });

  async function cleanup() {
    if (requesterApi && requestKey) {
      await io_utils.ignoreError(
        requesterApi.policies_request_action("cancel", requestKey, "cleanup")
      );
    }
    if (!api) {
      return;
    }
    await io_utils.ignoreError(new io_ondemandpolicies.OnDemandPolicy(policyName).delete(api));
    for (const name of [requester, approver1, approver2]) {
      await io_utils.ignoreError(api.delete_user(name));
    }
    for (const name of [requestRole, approve1, approve2]) {
      await io_utils.ignoreError(new io_role.Role(name).delete(api));
    }
  }

  async function loadRequesterRequest(): Promise<any> {
    const rows = await selectQuery(
      requesterApi,
      `SELECT id, request_key, status, agent, endorse_role, endorse_agent_count
       FROM SYS.REQUESTS
       WHERE lower(procedure_name) = lower(${sqlQuote(policyName)})`
    );
    expect(rows.errors).not.toBe(true);
    expect(rows.length).toBeGreaterThan(0);
    return rows[0];
  }

  async function approverNames(requestId: any): Promise<string[]> {
    const rows = await selectQuery(
      requesterApi,
      "CALL GET_REQUEST_APPROVERS(" + Number(requestId) + ")"
    );
    expect(rows.errors).not.toBe(true);
    return (Array.isArray(rows) ? rows : [])
      .map((row: any) => String(col(row, "grantee") || "").trim().toLowerCase())
      .filter((name: string) => name.length > 0)
      .sort();
  }

  test("shows the current endorsement role and its users before and after the first approval", async () => {
    expect(await io_utils.noThrow(new io_role.Role(requestRole).create(api))).toSucceed();
    expect(await io_utils.noThrow(new io_role.Role(approve1).create(api))).toSucceed();
    expect(await io_utils.noThrow(new io_role.Role(approve2).create(api))).toSucceed();

    // REQUEST raises (and executes/cancels own) requests; APPROVE endorses or denies them.
    expect(
      await io_utils.noThrow(
        new io_permission.MamoriPermission([io_permission.MAMORI_PERMISSION.REQUEST])
          .grantee(requestRole)
          .grant(api)
      )
    ).toSucceed();
    for (const grantee of [approve1, approve2]) {
      expect(
        await io_utils.noThrow(
          new io_permission.MamoriPermission([io_permission.MAMORI_PERMISSION.APPROVE])
            .grantee(grantee)
            .grant(api)
        )
      ).toSucceed();
    }

    const policy = new io_ondemandpolicies.OnDemandPolicy(policyName);
    policy.description = "request approvers test " + uid;
    policy.request_role = requestRole;
    // REQUIRES is either one identifier or a quoted list. The UI sends "'role1,role2'".
    policy.requires = "'" + approve1 + "," + approve2 + "'";
    policy.endorse_agent_count = "1,1";
    policy.execute_on_endorse = "false";
    policy.addParameter("note", "Note", "hello", "string");
    policy.withScript(["GRANT SELECT ON * TO :APPLICANT VALID FOR 15 minutes"]);
    expect(await io_utils.noThrow(policy.create(api))).toSucceed();

    expect(
      await io_utils.noThrow(
        new User(requester).withFullName("Approver Test Requester").create(api, USER_PASSWORD)
      )
    ).toSucceed();
    expect(
      await io_utils.noThrow(
        new User(approver1).withFullName("Approver Test Approver 1").create(api, USER_PASSWORD)
      )
    ).toSucceed();
    expect(
      await io_utils.noThrow(
        new User(approver2).withFullName("Approver Test Approver 2").create(api, USER_PASSWORD)
      )
    ).toSucceed();

    expect(await io_utils.noThrow(new io_role.Role(requestRole).grantTo(api, requester, false))).toSucceed();
    expect(await io_utils.noThrow(new io_role.Role(approve1).grantTo(api, approver1, false))).toSucceed();
    expect(await io_utils.noThrow(new io_role.Role(approve2).grantTo(api, approver2, false))).toSucceed();

    requesterApi = new MamoriService(host, INSECURE);
    await requesterApi.login(requester, USER_PASSWORD);
    const reqRes: any = await io_utils.noThrow(
      requesterApi.callAPI("POST", "/v1/policies/request_execute", {
        procedure_name: policyName,
        parameters: [{ name: "note", value: "hello", type: "string" }],
        message: "approver list test",
      })
    );
    if (reqRes && reqRes.errors) {
      throw new Error("request_execute failed: " + JSON.stringify(reqRes));
    }
    expect(reqRes).toBeTruthy();

    const pending = await loadRequesterRequest();
    requestKey = String(col(pending, "request_key") || "");
    expect(requestKey).not.toBe("");
    expect(String(col(pending, "status") || "").toUpperCase()).toBe("PENDING");
    expect(splitList(col(pending, "agent"))).toEqual([]);
    expect(String(col(pending, "endorse_role") || "").toLowerCase()).toBe(approve1 + "," + approve2);
    expect(String(col(pending, "endorse_agent_count") || "")).toBe("1,1");
    expect(
      openEndorsementRole(
        col(pending, "endorse_role"),
        col(pending, "endorse_agent_count"),
        col(pending, "agent")
      ).toLowerCase()
    ).toBe(approve1);
    expect(await approverNames(col(pending, "id"))).toEqual([approver1]);

    // The requester holds REQUEST but not APPROVE, so they cannot endorse.
    const selfEndorse: any = await io_utils.noThrow(
      requesterApi.policies_request_action("endorse", requestKey, "self approve")
    );
    expect(selfEndorse && selfEndorse.errors).toBe(true);

    approver1Api = new MamoriService(host, INSECURE);
    await approver1Api.login(approver1, USER_PASSWORD);
    const endorseRes: any = await io_utils.noThrow(
      approver1Api.policies_request_action("endorse", requestKey, "approved by approver1")
    );
    if (endorseRes && endorseRes.errors) {
      throw new Error("endorse failed: " + JSON.stringify(endorseRes));
    }

    const afterFirst = await loadRequesterRequest();
    expect(String(col(afterFirst, "status") || "").toUpperCase()).toBe("PENDING");
    expect(splitList(col(afterFirst, "agent")).map((name) => name.toLowerCase())).toContain(approver1);
    expect(
      openEndorsementRole(
        col(afterFirst, "endorse_role"),
        col(afterFirst, "endorse_agent_count"),
        col(afterFirst, "agent")
      ).toLowerCase()
    ).toBe(approve2);
    expect(await approverNames(col(afterFirst, "id"))).toEqual([approver2]);
  });
});
