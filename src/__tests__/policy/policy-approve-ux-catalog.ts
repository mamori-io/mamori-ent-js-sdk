/**
 * Approve UX catalog SQL as the approver (single- and multi-step endorsement).
 *
 * Documents where web approve UI data comes from:
 * - List: SYS.APPROVALS (endorsable=true)
 * - Master-detail param values: SYS.REQUEST_PARAMETERS
 * - Possible approvers: CALL GET_REQUEST_APPROVERS(id)
 * - Dialog chrome: SYS.PROCEDURES (execute_on_endorse) + SYS.PROCEDURE_OPTIONS
 *   (approval_message_required, endorse_default_message)
 * - Mobile-style list join: SYS.APPROVALS JOIN SYS.PROCEDURES
 *
 * Procedure definition rows (SYS.PROCEDURE_PARAMETERS) share procedure_visibility
 * with PROCEDURES/OPTIONS (requires tokens split on [,;]).
 */
import {
  MamoriService,
  io_https,
  io_utils,
  io_ondemandpolicies,
  io_permission,
  io_role,
  io_eventhandler,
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
const ENDORSE_DEFAULT_MESSAGE = "Please confirm this access request";
const NOTE_VALUE = "approve-ux-note";
const QTY_VALUE = "12";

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

function isTrue(value: any): boolean {
  return value === true || value === "true";
}

function optionMap(rows: any[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = String(col(row, "name") || "").toLowerCase();
    if (name) {
      out[name] = String(col(row, "value") ?? "");
    }
  }
  return out;
}

function paramValueMap(rows: any[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    const name = String(col(row, "name") || "").toLowerCase();
    if (name) {
      out[name] = String(col(row, "value") ?? "");
    }
  }
  return out;
}

async function approverNames(api: MamoriService, requestId: any): Promise<string[]> {
  const rows = await selectQuery(
    api,
    "CALL GET_REQUEST_APPROVERS(" + Number(requestId) + ")"
  );
  expect(rows.errors).not.toBe(true);
  return (Array.isArray(rows) ? rows : [])
    .map((row: any) => {
      const g =
        col(row, "grantee") ??
        col(row, "username") ??
        col(row, "USERNAME") ??
        "";
      return String(g).trim().toLowerCase();
    })
    .filter((name: string) => name.length > 0)
    .sort();
}

/**
 * Assert catalogs the approve UX needs, logged in as the open-step approver.
 * procedure_id is taken from SYS.APPROVALS (not from SYS.PROCEDURES).
 */
async function assertApproverCatalog(
  approverApi: MamoriService,
  args: {
    policyName: string;
    requestKey: string;
    expectedApprovers: string[];
    noteHandlerName: string;
  }
): Promise<{ requestId: number; procedureId: number }> {
  const { policyName, requestKey, expectedApprovers, noteHandlerName } = args;

  // 1) List (web PolicyEndorse grid): SYS.APPROVALS only
  const approvals = await selectQuery(
    approverApi,
    `SELECT * FROM SYS.APPROVALS
     WHERE endorsable = true
       AND lower(procedure_name) = lower(${sqlQuote(policyName)})`
  );
  expect(approvals.errors).not.toBe(true);
  expect(approvals.length).toBeGreaterThan(0);
  const approval = approvals[0];
  expect(isTrue(col(approval, "endorsable"))).toBe(true);
  expect(String(col(approval, "request_key") || "")).toBe(requestKey);
  expect(String(col(approval, "endorse_default_message") || "")).toBe(
    ENDORSE_DEFAULT_MESSAGE
  );
  const requestId = Number(col(approval, "id"));
  const procedureId = Number(col(approval, "procedure_id"));
  expect(requestId).toBeGreaterThan(0);
  expect(procedureId).toBeGreaterThan(0);

  // 2) Master-detail param values (web RequestSummaryPane): SYS.REQUEST_PARAMETERS
  const requestParams = await selectQuery(
    approverApi,
    `SELECT * FROM SYS.REQUEST_PARAMETERS WHERE request_id = ${requestId}`
  );
  expect(requestParams.errors).not.toBe(true);
  const values = paramValueMap(requestParams);
  expect(values.note).toBe(NOTE_VALUE);
  expect(values.qty).toBe(QTY_VALUE);

  // REST mirror used by Vue for request parameters
  const restRequestParams: any = await io_utils.noThrow(
    approverApi.policies_get_request_parameters(requestKey)
  );
  expect(restRequestParams && restRequestParams.errors).not.toBe(true);
  const restValues = paramValueMap(
    Array.isArray(restRequestParams) ? restRequestParams : restRequestParams?.data || []
  );
  expect(restValues.note).toBe(NOTE_VALUE);

  // 3) Possible approvers for open step
  expect(await approverNames(approverApi, requestId)).toEqual(
    expectedApprovers.map((n) => n.toLowerCase()).sort()
  );

  // 4) Dialog OPTIONS (web PolicyEndorseEdit via get_procedure_options)
  const options = await selectQuery(
    approverApi,
    `SELECT name, value FROM SYS.PROCEDURE_OPTIONS WHERE procedure_id = ${procedureId}`
  );
  expect(options.errors).not.toBe(true);
  expect(options.length).toBeGreaterThan(0);
  const opts = optionMap(options);
  expect(String(opts.approval_message_required || "").toLowerCase()).toBe("true");
  expect(opts.endorse_default_message).toBe(ENDORSE_DEFAULT_MESSAGE);

  const restOptions: any = await io_utils.noThrow(
    approverApi.policies_get_procedure_options(policyName)
  );
  expect(restOptions && restOptions.errors).not.toBe(true);
  const restOpts = optionMap(
    Array.isArray(restOptions) ? restOptions : restOptions?.data || []
  );
  expect(String(restOpts.approval_message_required || "").toLowerCase()).toBe("true");

  // 5) Dialog PROCEDURES (execute_on_endorse note)
  const procedures = await selectQuery(
    approverApi,
    `SELECT id, name, execute_on_endorse FROM SYS.PROCEDURES
     WHERE lower(name) = lower(${sqlQuote(policyName)})`
  );
  expect(procedures.errors).not.toBe(true);
  expect(procedures.length).toBeGreaterThan(0);
  expect(Number(col(procedures[0], "id"))).toBe(procedureId);
  expect(String(col(procedures[0], "execute_on_endorse") || "").toLowerCase()).toBe(
    "false"
  );

  // 6) Procedure parameter definitions (share procedure_visibility with OPTIONS)
  const procParams = await selectQuery(
    approverApi,
    `SELECT * FROM SYS.PROCEDURE_PARAMETERS WHERE procedure_id = ${procedureId}`
  );
  expect(procParams.errors).not.toBe(true);
  expect(procParams.length).toBeGreaterThan(0);
  const byName: Record<string, any> = {};
  for (const row of procParams) {
    byName[String(col(row, "name") || "").toLowerCase()] = row;
  }
  expect(byName.note).toBeTruthy();
  expect(byName.qty).toBeTruthy();
  const noteOptionsRaw = col(byName.note, "options");
  const noteOptions =
    typeof noteOptionsRaw === "string"
      ? JSON.parse(noteOptionsRaw || "{}")
      : noteOptionsRaw || {};
  expect(String(noteOptions.validation_handler || "")).toBe(noteHandlerName);
  const qtyOptionsRaw = col(byName.qty, "options");
  const qtyOptions =
    typeof qtyOptionsRaw === "string"
      ? JSON.parse(qtyOptionsRaw || "{}")
      : qtyOptionsRaw || {};
  expect(String(qtyOptions.min_value || "")).toBe("1");
  expect(String(qtyOptions.max_value || "")).toBe("30");

  // 7) Mobile-style join (must not drop endorsable rows)
  const joined = await selectQuery(
    approverApi,
    `SELECT a.id, a.request_key, a.procedure_id, a.endorsable
     FROM SYS.APPROVALS a
     JOIN SYS.PROCEDURES p ON p.id = a.procedure_id
     WHERE a.endorsable = true
       AND lower(a.procedure_name) = lower(${sqlQuote(policyName)})`
  );
  expect(joined.errors).not.toBe(true);
  expect(joined.length).toBeGreaterThan(0);
  expect(Number(col(joined[0], "id"))).toBe(requestId);

  return { requestId, procedureId };
}

describe("policy approve UX catalogs", () => {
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

  describe("single approver", () => {
    const uid = uniqueSuffix();
    const requestRole = ("test_" + uid + "_request").toLowerCase();
    const approveRole = ("test_" + uid + "_approve").toLowerCase();
    const requestor = ("test_user_" + uid + "_requestor").toLowerCase();
    const approver = ("test_user_" + uid + "_approver").toLowerCase();
    const policyName = ("test_" + uid + "_policy").toLowerCase();
    const noteHandlerName = ("test_pd_note_" + uid).toLowerCase();

    let requestorApi: MamoriService;
    let approverApi: MamoriService;
    let requestKey = "";

    afterAll(async () => {
      if (requestorApi && requestKey) {
        await io_utils.ignoreError(
          requestorApi.policies_request_action("cancel", requestKey, "cleanup")
        );
      }
      if (approverApi) {
        await io_utils.ignoreError(approverApi.logout());
      }
      if (requestorApi) {
        await io_utils.ignoreError(requestorApi.logout());
      }
      await io_utils.ignoreError(new io_ondemandpolicies.OnDemandPolicy(policyName).delete(api));
      for (const name of [requestor, approver]) {
        await io_utils.ignoreError(api.delete_user(name));
      }
      for (const name of [requestRole, approveRole]) {
        await io_utils.ignoreError(new io_role.Role(name).delete(api));
      }
      const existing = await io_utils.ignoreError(
        io_eventhandler.EventHandler.getByName(
          api,
          noteHandlerName,
          io_eventhandler.EVENT_HANDLER_TYPE.POLICY_DATA
        )
      );
      if (existing && existing.id) {
        await io_utils.ignoreError(existing.delete(api));
      }
    });

    test("approver can load all approve UX catalogs", async () => {
      expect(await io_utils.noThrow(new io_role.Role(requestRole).create(api))).toSucceed();
      expect(await io_utils.noThrow(new io_role.Role(approveRole).create(api))).toSucceed();

      expect(
        await io_utils.noThrow(
          new io_permission.MamoriPermission([io_permission.MAMORI_PERMISSION.REQUEST])
            .grantee(requestRole)
            .grant(api)
        )
      ).toSucceed();
      expect(
        await io_utils.noThrow(
          new io_permission.MamoriPermission([io_permission.MAMORI_PERMISSION.APPROVE])
            .grantee(approveRole)
            .grant(api)
        )
      ).toSucceed();

      const noteHandler = new io_eventhandler.EventHandler(
        noteHandlerName,
        io_eventhandler.EVENT_HANDLER_TYPE.POLICY_DATA,
        [
          'if (String(context.getParameter("note") || "") === "bad") {',
          '  return { valid: false, message: "Invalid note" };',
          "}",
          'return { valid: true, message: "ok" };',
        ].join("\n")
      );
      expect(await io_utils.noThrow(noteHandler.create(api))).toSucceed();

      const policy = new io_ondemandpolicies.OnDemandPolicy(policyName);
      policy.description = "approve ux catalog single " + uid;
      policy.request_role = requestRole;
      policy.requires = approveRole;
      policy.approval_message_required = "true";
      policy.endorse_default_message = ENDORSE_DEFAULT_MESSAGE;
      policy.execute_on_endorse = "false";
      policy.endorse_agent_count = "1";
      policy.addParameter("note", "Note", "", "string", {
        validation_handler: noteHandlerName,
      });
      policy.addParameter("qty", "Quantity", "7", "number", {
        min_value: "1",
        max_value: "30",
      });
      policy.withScript(["GRANT SELECT ON * TO :APPLICANT VALID FOR 15 minutes"]);
      expect(await io_utils.noThrow(policy.create(api))).toSucceed();

      expect(
        await io_utils.noThrow(
          new User(requestor).withFullName("Approve UX Requestor").create(api, USER_PASSWORD)
        )
      ).toSucceed();
      expect(
        await io_utils.noThrow(
          new User(approver).withFullName("Approve UX Approver").create(api, USER_PASSWORD)
        )
      ).toSucceed();
      expect(
        await io_utils.noThrow(new io_role.Role(requestRole).grantTo(api, requestor, false))
      ).toSucceed();
      expect(
        await io_utils.noThrow(new io_role.Role(approveRole).grantTo(api, approver, false))
      ).toSucceed();

      requestorApi = new MamoriService(host, INSECURE);
      await requestorApi.login(requestor, USER_PASSWORD);
      const reqRes: any = await io_utils.noThrow(
        requestorApi.callAPI("POST", "/v1/policies/request_execute", {
          procedure_name: policyName,
          parameters: [
            { name: "note", value: NOTE_VALUE, type: "string" },
            { name: "qty", value: QTY_VALUE, type: "number" },
          ],
          message: "single approver ux catalog",
        })
      );
      if (reqRes && reqRes.errors) {
        throw new Error("request_execute failed: " + JSON.stringify(reqRes));
      }

      const pending = await selectQuery(
        requestorApi,
        `SELECT id, request_key, status FROM SYS.REQUESTS
         WHERE lower(procedure_name) = lower(${sqlQuote(policyName)})`
      );
      expect(pending.errors).not.toBe(true);
      expect(pending.length).toBeGreaterThan(0);
      requestKey = String(col(pending[0], "request_key") || "");
      expect(requestKey).not.toBe("");
      expect(String(col(pending[0], "status") || "").toUpperCase()).toBe("PENDING");

      approverApi = new MamoriService(host, INSECURE);
      await approverApi.login(approver, USER_PASSWORD);
      await assertApproverCatalog(approverApi, {
        policyName,
        requestKey,
        expectedApprovers: [approver],
        noteHandlerName,
      });
    });
  });

  describe("multi-step approvers", () => {
    const uid = uniqueSuffix();
    const requestRole = ("test_" + uid + "_request").toLowerCase();
    const approve1 = ("test_" + uid + "_approve1").toLowerCase();
    const approve2 = ("test_" + uid + "_approve2").toLowerCase();
    const requestor = ("test_user_" + uid + "_requestor").toLowerCase();
    const approver1 = ("test_user_" + uid + "_approver1").toLowerCase();
    const approver2 = ("test_user_" + uid + "_approver2").toLowerCase();
    const policyName = ("test_" + uid + "_policy").toLowerCase();
    const noteHandlerName = ("test_pd_note_" + uid).toLowerCase();

    let requestorApi: MamoriService;
    let approver1Api: MamoriService;
    let approver2Api: MamoriService;
    let requestKey = "";

    afterAll(async () => {
      if (requestorApi && requestKey) {
        await io_utils.ignoreError(
          requestorApi.policies_request_action("cancel", requestKey, "cleanup")
        );
      }
      for (const client of [approver1Api, approver2Api, requestorApi]) {
        if (client) {
          await io_utils.ignoreError(client.logout());
        }
      }
      await io_utils.ignoreError(new io_ondemandpolicies.OnDemandPolicy(policyName).delete(api));
      for (const name of [requestor, approver1, approver2]) {
        await io_utils.ignoreError(api.delete_user(name));
      }
      for (const name of [requestRole, approve1, approve2]) {
        await io_utils.ignoreError(new io_role.Role(name).delete(api));
      }
      const existing = await io_utils.ignoreError(
        io_eventhandler.EventHandler.getByName(
          api,
          noteHandlerName,
          io_eventhandler.EVENT_HANDLER_TYPE.POLICY_DATA
        )
      );
      if (existing && existing.id) {
        await io_utils.ignoreError(existing.delete(api));
      }
    });

    test("each open-step approver can load approve UX catalogs", async () => {
      expect(await io_utils.noThrow(new io_role.Role(requestRole).create(api))).toSucceed();
      expect(await io_utils.noThrow(new io_role.Role(approve1).create(api))).toSucceed();
      expect(await io_utils.noThrow(new io_role.Role(approve2).create(api))).toSucceed();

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

      const noteHandler = new io_eventhandler.EventHandler(
        noteHandlerName,
        io_eventhandler.EVENT_HANDLER_TYPE.POLICY_DATA,
        [
          'if (String(context.getParameter("note") || "") === "bad") {',
          '  return { valid: false, message: "Invalid note" };',
          "}",
          'return { valid: true, message: "ok" };',
        ].join("\n")
      );
      expect(await io_utils.noThrow(noteHandler.create(api))).toSucceed();

      const policy = new io_ondemandpolicies.OnDemandPolicy(policyName);
      policy.description = "approve ux catalog multi " + uid;
      policy.request_role = requestRole;
      // REQUIRES quoted list — same shape as UI / policy-request-approvers
      policy.requires = "'" + approve1 + "," + approve2 + "'";
      policy.endorse_agent_count = "1,1";
      policy.approval_message_required = "true";
      policy.endorse_default_message = ENDORSE_DEFAULT_MESSAGE;
      policy.execute_on_endorse = "false";
      policy.addParameter("note", "Note", "", "string", {
        validation_handler: noteHandlerName,
      });
      policy.addParameter("qty", "Quantity", "7", "number", {
        min_value: "1",
        max_value: "30",
      });
      policy.withScript(["GRANT SELECT ON * TO :APPLICANT VALID FOR 15 minutes"]);
      expect(await io_utils.noThrow(policy.create(api))).toSucceed();

      expect(
        await io_utils.noThrow(
          new User(requestor).withFullName("Approve UX Multi Requestor").create(api, USER_PASSWORD)
        )
      ).toSucceed();
      expect(
        await io_utils.noThrow(
          new User(approver1).withFullName("Approve UX Approver 1").create(api, USER_PASSWORD)
        )
      ).toSucceed();
      expect(
        await io_utils.noThrow(
          new User(approver2).withFullName("Approve UX Approver 2").create(api, USER_PASSWORD)
        )
      ).toSucceed();
      expect(
        await io_utils.noThrow(new io_role.Role(requestRole).grantTo(api, requestor, false))
      ).toSucceed();
      expect(
        await io_utils.noThrow(new io_role.Role(approve1).grantTo(api, approver1, false))
      ).toSucceed();
      expect(
        await io_utils.noThrow(new io_role.Role(approve2).grantTo(api, approver2, false))
      ).toSucceed();

      requestorApi = new MamoriService(host, INSECURE);
      await requestorApi.login(requestor, USER_PASSWORD);
      const reqRes: any = await io_utils.noThrow(
        requestorApi.callAPI("POST", "/v1/policies/request_execute", {
          procedure_name: policyName,
          parameters: [
            { name: "note", value: NOTE_VALUE, type: "string" },
            { name: "qty", value: QTY_VALUE, type: "number" },
          ],
          message: "multi approver ux catalog",
        })
      );
      if (reqRes && reqRes.errors) {
        throw new Error("request_execute failed: " + JSON.stringify(reqRes));
      }

      const pending = await selectQuery(
        requestorApi,
        `SELECT id, request_key, status FROM SYS.REQUESTS
         WHERE lower(procedure_name) = lower(${sqlQuote(policyName)})`
      );
      expect(pending.errors).not.toBe(true);
      expect(pending.length).toBeGreaterThan(0);
      requestKey = String(col(pending[0], "request_key") || "");
      expect(requestKey).not.toBe("");

      // Step 1: approver1 must see full approve UX catalogs (desired contract)
      approver1Api = new MamoriService(host, INSECURE);
      await approver1Api.login(approver1, USER_PASSWORD);
      await assertApproverCatalog(approver1Api, {
        policyName,
        requestKey,
        expectedApprovers: [approver1],
        noteHandlerName,
      });

      const endorseRes: any = await io_utils.noThrow(
        approver1Api.policies_request_action("endorse", requestKey, "step1 ok")
      );
      if (endorseRes && endorseRes.errors) {
        throw new Error("endorse failed: " + JSON.stringify(endorseRes));
      }

      // Step 2: approver2 is now open; same catalog contract
      approver2Api = new MamoriService(host, INSECURE);
      await approver2Api.login(approver2, USER_PASSWORD);
      await assertApproverCatalog(approver2Api, {
        policyName,
        requestKey,
        expectedApprovers: [approver2],
        noteHandlerName,
      });
    });
  });
});
