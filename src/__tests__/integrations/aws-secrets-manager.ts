/**
 * Hybrid TDD suite for AWS Secrets Manager Secret Vault backend.
 *
 * Always-run tests exercise Mamori localhost config sanitization, linked-secret
 * lifecycle, procedure registration, and MANAGE VAULT permission gates.
 *
 * Live AWS / LocalStack round-trips run only when AWS_SECRETS_TEST_REGION (and
 * optionally AWS_SECRETS_TEST_ENDPOINT + credentials) are set.
 */
import { MamoriService, io_https, io_utils, io_integration } from "../../api";
import { selectQuery } from "../../__utility__/test-helper";
import "../../__utility__/jest/error_matcher";

const testbatch = process.env.MAMORI_TEST_BATCH || "";
const host = process.env.MAMORI_FORCE_SERVER || process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_FORCE_USERNAME || process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_FORCE_PASSWORD || process.env.MAMORI_PASSWORD || "";
const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

const liveRegion = process.env.AWS_SECRETS_TEST_REGION || "";
const liveEndpoint = process.env.AWS_SECRETS_TEST_ENDPOINT || "";
const liveAccessKey = process.env.AWS_SECRETS_TEST_ACCESS_KEY_ID || "";
const liveSecretKey = process.env.AWS_SECRETS_TEST_SECRET_ACCESS_KEY || "";
const liveEnabled = !!liveRegion;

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

function queryRows(res: any): any[] {
  if (!res) {
    return [];
  }
  if (Array.isArray(res)) {
    return res;
  }
  if (Array.isArray(res.rows)) {
    return res.rows;
  }
  if (Array.isArray(res.data)) {
    return res.data;
  }
  return [];
}

function parseConfig(raw: any): any {
  if (raw == null || raw === "") {
    return {};
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw;
  }
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sqlQuote(value: string): string {
  return "'" + io_utils.sqlEscape(value) + "'";
}

function firstRow(result: any): any {
  const rows = queryRows(result);
  return rows.length ? rows[0] : null;
}

function extractId(result: any): number | undefined {
  const row = firstRow(result);
  if (row == null) {
    return undefined;
  }
  if (typeof row === "number") {
    return row;
  }
  if (typeof row === "object") {
    const v = col(row, "result") ?? col(row, "id") ?? Object.values(row)[0];
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  const n = Number(row);
  return Number.isFinite(n) ? n : undefined;
}

/** Signature-mismatch / CLOB-bind failures from Derby method matching. */
const SIGNATURE_MISMATCH_RE = /clob|no method|method matching|parameter type/i;

function errorMessage(err: any): string {
  if (err == null) {
    return "";
  }
  if (typeof err === "string") {
    return err;
  }
  return String(
    err.message ||
      err.error ||
      (err.response && err.response.data && err.response.data.message) ||
      err
  );
}

function expectNotSignatureMismatch(err: any) {
  const msg = errorMessage(err);
  expect(msg).toBeTruthy();
  expect(msg).not.toMatch(SIGNATURE_MISMATCH_RE);
}

describe("AWS Secrets Manager backend", () => {
  let api: MamoriService;
  const uid = uniqueSuffix();
  const integrationName = ("test_aws_sm_" + uid).toLowerCase();
  let integrationId: number | undefined;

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
    const existing = await io_utils.ignoreError(
      io_integration.Integration.getByName(api, integrationName)
    );
    if (existing && existing.id) {
      await io_utils.ignoreError(existing.delete(api));
    }
    // Linked Mamori credential secret naming convention from the backend
    const credName = "aws-secrets-manager/" + integrationName + "/aws_credentials";
    await io_utils.ignoreError(
      api.select("DELETE FROM SYS.SECRETS WHERE lower(name)=lower(" + sqlQuote(credName) + ")")
    );
  }

  async function loadIntegrationRow(): Promise<any> {
    const res = await selectQuery(
      api,
      "SELECT id, name, product, enabled, config FROM SYS.INTEGRATIONS WHERE lower(name)=lower(" +
        sqlQuote(integrationName) +
        ")"
    );
    const rows = queryRows(res);
    expect(rows.length).toBe(1);
    return rows[0];
  }

  test("create/update/delete sanitize credentials and register procedures", async () => {
    const createResult = await api.call(
      "CREATE_INTEGRATION",
      integrationName,
      "SECRET_VAULT",
      "AWS_SECRETS_MANAGER",
      1,
      JSON.stringify({
        region: "ap-southeast-2",
        auth_mode: "static",
        access_key_id: "AKIA_TEST_CREATE",
        secret_access_key: "secret_create_value",
        secret_prefix: "mamori/",
        cache_ttl_seconds: 120,
        refresh_interval_seconds: 1800,
      })
    );
    expect((createResult as any).errors).not.toBe(true);
    integrationId = extractId(createResult);
    expect(integrationId).toBeDefined();

    let row = await loadIntegrationRow();
    let cfg = parseConfig(col(row, "config"));
    expect(String(cfg.region)).toBe("ap-southeast-2");
    expect(String(cfg.auth_mode)).toBe("static");
    expect(cfg.access_key_id).toBeUndefined();
    expect(cfg.secret_access_key).toBeUndefined();
    expect(cfg.secrets).toBeDefined();
    expect(String(cfg.secrets.credentials || "")).toContain("aws_credentials");
    expect(Number(cfg.cache_ttl_seconds)).toBe(120);

    const credSecretName = String(cfg.secrets.credentials);
    const secretRows = queryRows(
      await selectQuery(
        api,
        "SELECT name FROM SYS.SECRETS WHERE lower(name)=lower(" + sqlQuote(credSecretName) + ")"
      )
    );
    expect(secretRows.length).toBe(1);

    // Update without credentials should preserve the linked secret ref
    await api.call(
      "UPDATE_INTEGRATION",
      integrationId,
      integrationName,
      1,
      JSON.stringify({
        region: "ap-southeast-2",
        auth_mode: "static",
        secret_prefix: "mamori/",
        cache_ttl_seconds: 300,
        refresh_interval_seconds: 3600,
        secrets: { credentials: credSecretName },
      })
    );
    row = await loadIntegrationRow();
    cfg = parseConfig(col(row, "config"));
    expect(String(cfg.secrets.credentials)).toBe(credSecretName);
    expect(cfg.access_key_id).toBeUndefined();
    expect(Number(cfg.cache_ttl_seconds)).toBe(300);

    // Procedures must exist; admin without MANAGE VAULT must be denied on mutate
    // (privilege/object errors OK — must NOT be CLOB / method-signature mismatch)
    try {
      await api.call(
        "PUT_AWS_SECRET",
        integrationId,
        "mamori/test-secret",
        JSON.stringify({ password: "x" }),
        "desc"
      );
      fail("PUT_AWS_SECRET should have been rejected without MANAGE VAULT");
    } catch (err) {
      expectNotSignatureMismatch(err);
    }
    await expect(
      api.call("DELETE_AWS_SECRET", integrationId, "mamori/test-secret", 30)
    ).rejects.toBeTruthy();
    await expect(
      api.call("DESTROY_AWS_SECRET", integrationId, "mamori/test-secret")
    ).rejects.toBeTruthy();
    await expect(
      api.call("RESTORE_AWS_SECRET", integrationId, "mamori/test-secret")
    ).rejects.toBeTruthy();

    // Browse/list/test procedures must be registered (may fail for AWS connectivity, not "unknown procedure")
    const listAttempt: any = await io_utils.ignoreError(
      api.call("LIST_AWS_SECRETS", integrationId, "mamori/", "")
    );
    const listMsg = String((listAttempt && (listAttempt.message || listAttempt.error || listAttempt)) || "");
    expect(listMsg.toLowerCase()).not.toContain("does not exist");
    expect(listMsg.toLowerCase()).not.toContain("unknown procedure");

    const testAttempt: any = await io_utils.ignoreError(
      api.call("TEST_AWS_SECRETS_MANAGER", integrationId)
    );
    const testMsg = String((testAttempt && (testAttempt.message || testAttempt.error || testAttempt)) || "");
    expect(testMsg.toLowerCase()).not.toContain("does not exist");
    expect(testMsg.toLowerCase()).not.toContain("unknown procedure");

    await api.call("DELETE_INTEGRATION", integrationId);
    integrationId = undefined;

    const afterDelete = queryRows(
      await selectQuery(
        api,
        "SELECT id FROM SYS.INTEGRATIONS WHERE lower(name)=lower(" + sqlQuote(integrationName) + ")"
      )
    );
    expect(afterDelete.length).toBe(0);

    const secretsAfter = queryRows(
      await selectQuery(
        api,
        "SELECT name FROM SYS.SECRETS WHERE lower(name)=lower(" + sqlQuote(credSecretName) + ")"
      )
    );
    expect(secretsAfter.length).toBe(0);
  }, 90000);

  test("PUT_AWS_SECRET rejects without signature/CLOB mismatch", async () => {
    const createResult = await api.call(
      "CREATE_INTEGRATION",
      integrationName + "_put",
      "SECRET_VAULT",
      "AWS_SECRETS_MANAGER",
      1,
      JSON.stringify({
        region: "ap-southeast-2",
        auth_mode: "static",
        access_key_id: "AKIA_TEST_PUT",
        secret_access_key: "secret_put_value",
        secret_prefix: "mamori/",
        cache_ttl_seconds: 120,
        refresh_interval_seconds: 1800,
      })
    );
    expect((createResult as any).errors).not.toBe(true);
    const putIntegrationId = extractId(createResult);
    expect(putIntegrationId).toBeDefined();

    try {
      try {
        await api.call(
          "PUT_AWS_SECRET",
          putIntegrationId,
          "mamori/put-sig-test",
          JSON.stringify({ password: "x" }),
          "desc"
        );
        fail("PUT_AWS_SECRET should have been rejected without MANAGE VAULT");
      } catch (err) {
        expectNotSignatureMismatch(err);
      }
    } finally {
      await io_utils.ignoreError(api.call("DELETE_INTEGRATION", putIntegrationId));
      const credName =
        "aws-secrets-manager/" + integrationName + "_put/aws_credentials";
      await io_utils.ignoreError(
        api.select("DELETE FROM SYS.SECRETS WHERE lower(name)=lower(" + sqlQuote(credName) + ")")
      );
    }
  }, 90000);

  test("root REVEAL_SECRET succeeds without prior GRANT REVEAL SECRET", async () => {
    const secretName = ("tdd_reveal_" + uid).toLowerCase();
    const secretValue = "reveal-plain-value-" + uid;
    let secretId: number | undefined;

    try {
      await io_utils.ignoreError(
        api.select("DELETE FROM SYS.SECRETS WHERE lower(name)=lower(" + sqlQuote(secretName) + ")")
      );

      const created: any = await api.call(
        "CREATE_SECRET",
        secretName,
        secretValue,
        "tdd reveal without grant",
        "",
        "",
        "",
        false,
        "text",
        null,
        null,
        null
      );
      expect(created.errors).not.toBe(true);

      const rows = queryRows(
        await selectQuery(
          api,
          "SELECT id, name FROM SYS.SECRETS WHERE lower(name)=lower(" + sqlQuote(secretName) + ")"
        )
      );
      expect(rows.length).toBe(1);
      secretId = Number(col(rows[0], "id"));
      expect(Number.isFinite(secretId)).toBe(true);

      // Intentionally no GRANT REVEAL SECRET — root/admin should still reveal after product fix
      const revealed: any = await api.call("REVEAL_SECRET", secretId);
      expect(revealed.errors).not.toBe(true);
      const revealRow = firstRow(revealed);
      const plaintext = col(revealRow, "secret") ?? col(revealRow, "SECRET");
      expect(String(plaintext)).toBe(secretValue);
    } finally {
      if (secretId != null) {
        await io_utils.ignoreError(api.call("DELETE_SECRET", secretId));
      }
      await io_utils.ignoreError(
        api.select("DELETE FROM SYS.SECRETS WHERE lower(name)=lower(" + sqlQuote(secretName) + ")")
      );
    }
  }, 90000);

  (liveEnabled ? test : test.skip)(
    "live AWS/LocalStack secret CRUD round-trip",
    async () => {
      const createResult = await api.call(
        "CREATE_INTEGRATION",
        integrationName,
        "SECRET_VAULT",
        "AWS_SECRETS_MANAGER",
        1,
        JSON.stringify({
          region: liveRegion,
          auth_mode: liveAccessKey ? "static" : "default",
          access_key_id: liveAccessKey || undefined,
          secret_access_key: liveSecretKey || undefined,
          endpoint_url: liveEndpoint || undefined,
          secret_prefix: "mamori-test/",
          cache_ttl_seconds: 0,
          refresh_interval_seconds: 0,
        })
      );
      integrationId = extractId(createResult);
      expect(integrationId).toBeDefined();

      // Grant MANAGE VAULT so mutate ops succeed for root in live mode if required by policy;
      // if root still lacks exact MANAGE VAULT, grant via SQL privilege helper.
      await io_utils.ignoreError(
        api.select(
          "GRANT MANAGE VAULT ON " + sqlQuote(integrationName) + " TO " + sqlQuote(username)
        )
      );

      const secretId = "mamori-test/live-" + uid;
      const put1: any = await api.call(
        "PUT_AWS_SECRET",
        integrationId,
        secretId,
        JSON.stringify({ password: "first-pass", user: "alice" }),
        "live test secret"
      );
      expect(put1.errors).not.toBe(true);

      const listed = queryRows(
        await api.call("LIST_AWS_SECRETS", integrationId, "mamori-test/", "live-" + uid)
      );
      expect(listed.length).toBeGreaterThanOrEqual(1);

      const browse = firstRow(await api.call("BROWSE_AWS_SECRET", integrationId, secretId));
      const dataJson = parseConfig(col(browse, "data_json"));
      expect(dataJson.password).toBe("********");
      expect(dataJson.user).toBe("********");

      await api.call(
        "PUT_AWS_SECRET",
        integrationId,
        secretId,
        JSON.stringify({ password: "second-pass", user: "alice" }),
        "live test secret v2"
      );
      const versions = queryRows(
        await api.call("LIST_AWS_SECRET_VERSIONS", integrationId, secretId)
      );
      expect(versions.length).toBeGreaterThanOrEqual(1);

      const testConn = firstRow(await api.call("TEST_AWS_SECRETS_MANAGER", integrationId));
      expect(String(col(testConn, "status") || "").toLowerCase()).toContain("ok");

      await api.call("DELETE_AWS_SECRET", integrationId, secretId, 7);
      await api.call("RESTORE_AWS_SECRET", integrationId, secretId);
      await api.call("DESTROY_AWS_SECRET", integrationId, secretId);

      await api.call("DELETE_INTEGRATION", integrationId);
      integrationId = undefined;
    },
    180000
  );
});
