import { MamoriService, io_https, io_utils, io_script, io_script_flow, io_permission, io_requestable_resource, io_role, io_datasource } from '../../api';
import { TIME_UNIT } from '../../permission';
import * as helper from '../../__utility__/test-helper';
import '../../__utility__/jest/error_matcher';
import * as fs from 'fs';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_PASSWORD || '';
const dbUsername = process.env.MAMORI_DB_USERNAME || 'postgres';
const dbPassword = process.env.MAMORI_DB_PASSWORD || '';
const dbHost = process.env.MAMORI_DB_HOST || 'localhost';
const dbPort = process.env.MAMORI_DB_PORT || '54321';
const dbName = process.env.MAMORI_DB_NAME || 'mamorisys';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });
const sqlCatalogTest = dbPassword ? test : test.skip;

// #region agent log
const DEBUG_LOG = '/vagrant/dm/.cursor/debug-a9b705.log';
function agentLog(hypothesisId: string, location: string, message: string, data: any) {
  const payload = {
    sessionId: 'a9b705',
    runId: process.env.DEBUG_RUN_ID || 'script-fail',
    hypothesisId,
    location,
    message,
    data,
    timestamp: Date.now(),
  };
  try {
    fs.appendFileSync(DEBUG_LOG, JSON.stringify(payload) + '\n');
  } catch (_e) { /* ignore */ }
  fetch('http://localhost:7717/ingest/d9613878-9a76-46e3-9c79-0350bdc432a9', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': 'a9b705' },
    body: JSON.stringify(payload),
  }).catch(() => {});
}
function errInfo(err: any): any {
  return {
    message: String(err && err.message ? err.message : err).slice(0, 300),
    status: err && err.response ? err.response.status : undefined,
    url: err && err.config ? err.config.url : undefined,
    baseURL: err && err.config ? err.config.baseURL : undefined,
  };
}
// #endregion

function addSshLoginSql(name: string): string {
  return (
    "call add_ssh_login('" +
    name +
    "', 'ssh://user@127.0.0.1', null, '', '', '30')"
  );
}

describe('script execute permission tests', () => {
  let api: MamoriService;
  const scriptName = 'test_script_perm_' + testbatch;
  const sqlScriptName = 'test_script_perm_sql_' + testbatch;
  const sshScriptName = 'test_script_perm_ssh_' + testbatch;
  const sshLogin = 'test_script_perm_ssh_login_' + testbatch;
  const flowName = 'test_script_flow_perm_' + testbatch;
  const flowScript = 'test_script_flow_perm_s_' + testbatch;
  const grantee = 'test_script_user_' + testbatch;
  const granteepw = "J{J'vpKsn3213W6(6A,4_vdQ'}D";
  const sqlDsName = 'test_script_perm_ds_' + testbatch;

  beforeAll(async () => {
    // #region agent log
    agentLog('H1', 'permissions.script.ts:beforeAll', 'env probe', {
      hasHost: !!host,
      hostPrefix: String(host).slice(0, 40),
      hasUser: !!username,
      hasPassword: !!password,
      hasDbPassword: !!dbPassword,
      dbHost,
      dbPort,
      testbatch,
      hasLocalEnvFile: fs.existsSync(__dirname + '/../../../.local_env.json'),
    });
    // #endregion
    try {
      api = new MamoriService(host, INSECURE);
      await api.login(username, password);
      // #region agent log
      agentLog('H2', 'permissions.script.ts:beforeAll', 'admin login ok', { hostPrefix: String(host).slice(0, 40) });
      // #endregion
    } catch (err: any) {
      // #region agent log
      agentLog('H2', 'permissions.script.ts:beforeAll', 'admin login failed', errInfo(err));
      // #endregion
      throw err;
    }

    try {
      await cleanup();
      await io_utils.ignoreError(api.delete_user(grantee));
      await api.create_user({
        username: grantee,
        password: granteepw,
        fullname: grantee,
        identified_by: 'password',
        email: 'test@test.test',
      });
      // #region agent log
      agentLog('H3', 'permissions.script.ts:beforeAll', 'grantee user created', { grantee });
      // #endregion
    } catch (err: any) {
      // #region agent log
      agentLog('H3', 'permissions.script.ts:beforeAll', 'user setup failed', errInfo(err));
      // #endregion
      throw err;
    }

    try {
      const script = new io_script.Script(scriptName, 'MAMORI', '')
        .withBody('parameters.out.set("ok", "yes-" + parameters.in.get("x"));')
        .withParameters([
          { name: 'x', direction: 'in', type: 'string', default: 'a' },
          { name: 'ok', direction: 'out', type: 'string' },
        ]);
      expect(await io_utils.noThrow(script.create(api))).toSucceed();

      const s2 = new io_script.Script(flowScript, 'MAMORI', '')
        .withBody('parameters.out.set("ok", "flow");')
        .withParameters([{ name: 'ok', direction: 'out', type: 'string' }]);
      expect(await io_utils.noThrow(s2.create(api))).toSucceed();

      // Hub requireStepId: each step needs a canvas/block id (same shape as CRUD script-flow tests)
      const flowStepId = 'flow_perm_b1_' + testbatch;
      const flow = new io_script_flow.ScriptFlow(flowName, [
        { id: flowStepId, script: flowScript, mappings: {} },
      ]);
      expect(await io_utils.noThrow(flow.create(api))).toSucceed();
      // #region agent log
      agentLog('H3', 'permissions.script.ts:beforeAll', 'script/flow fixtures created', {
        scriptName,
        flowName,
      });
      // #endregion
    } catch (err: any) {
      // #region agent log
      agentLog('H3', 'permissions.script.ts:beforeAll', 'script/flow create failed', errInfo(err));
      // #endregion
      throw err;
    }

    // Self-contained SQL fixture (same pattern as crud/db-credential + datasource.addCredential).
    // Skipped at test registration when MAMORI_DB_PASSWORD is unset — never silently pass.
    if (dbPassword) {
      try {
        const ds = new io_datasource.Datasource(sqlDsName);
        await io_utils.ignoreError(ds.delete(api));
        ds.ofType('POSTGRESQL', 'postgres')
          .at(dbHost, Number(dbPort))
          .withCredentials(dbUsername, dbPassword)
          .withDatabase(dbName)
          .withConnectionProperties('allowEncodingChanges=true;defaultNchar=true');
        expect(await io_utils.noThrow(ds.create(api))).toSucceed();
        expect(
          await io_utils.noThrow(ds.addCredential(api, username, dbUsername, dbPassword)),
        ).toSucceed();

        const sqlScript = new io_script.Script(sqlScriptName, 'SQL', 'select 1 as n')
          .withTarget('SQL', sqlDsName)
          .withRunAs(username)
          .withParameters([{ name: 'n', direction: 'out', type: 'number' }]);
        expect(await io_utils.noThrow(sqlScript.create(api))).toSucceed();
        // #region agent log
        agentLog('H5', 'permissions.script.ts:beforeAll', 'owned SQL DS+script fixture created', {
          sqlDsName,
          sqlScriptName,
        });
        // #endregion
      } catch (err: any) {
        // #region agent log
        agentLog('H5', 'permissions.script.ts:beforeAll', 'owned SQL fixture failed', errInfo(err));
        // #endregion
        throw err;
      }
    }

    try {
      await io_utils.ignoreError(api.select("call delete_ssh_login('" + sshLogin + "')"));
      const made = await io_utils.noThrow(api.select(addSshLoginSql(sshLogin)));
      expect(made.errors).not.toBe(true);
      const sshScript = new io_script.Script(sshScriptName, 'SSH', 'echo ok')
        .withTarget('SSH', sshLogin)
        .withKickoffCmd('/bin/bash -s')
        .withParameters([]);
      expect(await io_utils.noThrow(sshScript.create(api))).toSucceed();
      // #region agent log
      agentLog('H4', 'permissions.script.ts:beforeAll', 'ssh login+script created', { sshLogin });
      // #endregion
    } catch (err: any) {
      // #region agent log
      agentLog('H4', 'permissions.script.ts:beforeAll', 'ssh fixture failed', errInfo(err));
      // #endregion
      throw err;
    }
  });

  afterAll(async () => {
    await cleanup();
    await io_utils.ignoreError(api.delete_user(grantee));
    await api.logout();
  });

  async function cleanup() {
    const flow = await io_utils.ignoreError(io_script_flow.ScriptFlow.getByName(api, flowName));
    if (flow && flow.id) {
      await io_utils.ignoreError(flow.delete(api));
    }
    for (const name of [scriptName, flowScript, sqlScriptName, sshScriptName]) {
      const s = await io_utils.ignoreError(io_script.Script.getByName(api, name));
      if (s && s.id) {
        await io_utils.ignoreError(s.delete(api));
      }
    }
    await io_utils.ignoreError(api.select("call delete_ssh_login('" + sshLogin + "')"));
    await io_utils.ignoreError(new io_datasource.Datasource(sqlDsName).delete(api));
  }

  async function assertGrantListRevoke(resourceName: string): Promise<void> {
    await io_utils.ignoreError(
      new io_permission.ScriptPermission().resource(resourceName).grantee(grantee).revoke(api),
    );

    const perm = new io_permission.ScriptPermission()
      .resource(resourceName)
      .grantee(grantee);
    expect((await io_utils.noThrow(perm.grant(api))).errors).toBe(false);

    const userApi = new MamoriService(host, INSECURE);
    await userApi.login(grantee, granteepw);
    const listed = await io_utils.noThrow(io_script.Script.list(userApi));
    expect(Array.isArray(listed)).toBe(true);
    expect(listed.map((r: any) => r.name)).toContain(resourceName);
    await userApi.logout();

    expect(
      (await io_utils.noThrow(
        new io_permission.ScriptPermission().resource(resourceName).grantee(grantee).revoke(api),
      )).errors,
    ).toBe(false);

    const userApi2 = new MamoriService(host, INSECURE);
    await userApi2.login(grantee, granteepw);
    const listed2 = await io_utils.noThrow(io_script.Script.list(userApi2));
    const names = Array.isArray(listed2) ? listed2.map((r: any) => r.name) : [];
    expect(names).not.toContain(resourceName);
    await userApi2.logout();
  }

  test('grant EXECUTE SCRIPT with VALID FOR and run as grantee', async () => {
    // Clear any prior grant without VALID (VALID FOR on REVOKE matches exact timestamps and can miss)
    await io_utils.ignoreError(
      new io_permission.ScriptPermission().resource(scriptName).grantee(grantee).revoke(api),
    );

    const perm = new io_permission.ScriptPermission()
      .resource(scriptName)
      .grantee(grantee)
      .withValidFor(30, TIME_UNIT.MINUTES);

    const granted = await io_utils.noThrow(perm.grant(api));
    expect(granted.errors).toBe(false);

    const userApi = new MamoriService(host, INSECURE);
    await userApi.login(grantee, granteepw);

    const script = new io_script.Script(scriptName);
    const run = await io_utils.noThrow(script.run(userApi, { x: 'user' }));
    expect(run.success).toBe(true);
    expect(run.result.outs.ok).toBe('yes-user');

    // Non-admin SYS.SCRIPTS should include granted script
    const listed = await io_utils.noThrow(io_script.Script.list(userApi));
    expect(Array.isArray(listed)).toBe(true);
    expect(listed.map((r: any) => r.name)).toContain(scriptName);

    await userApi.logout();

    // Revoke without VALID so Hub removes the grant (cascade) rather than matching a new time window
    const revoked = await io_utils.noThrow(
      new io_permission.ScriptPermission().resource(scriptName).grantee(grantee).revoke(api),
    );
    expect(revoked.errors).toBe(false);

    const userApi2 = new MamoriService(host, INSECURE);
    await userApi2.login(grantee, granteepw);
    const denied = await io_utils.noThrow(script.run(userApi2, { x: 'nope' }));
    const deniedOk =
      denied?.errors === true ||
      denied?.success === false ||
      denied?.response != null ||
      (typeof denied?.message === 'string' && denied.message.length > 0);
    expect(deniedOk).toBe(true);
    await userApi2.logout();
  });

  test('grant EXECUTE SCRIPT FLOW and run as grantee', async () => {
    const perm = new io_permission.ScriptFlowPermission()
      .resource(flowName)
      .grantee(grantee);

    await io_utils.ignoreError(perm.revoke(api));
    expect((await io_utils.noThrow(perm.grant(api))).errors).toBe(false);

    const userApi = new MamoriService(host, INSECURE);
    await userApi.login(grantee, granteepw);

    const flow = new io_script_flow.ScriptFlow(flowName);
    const run = await io_utils.noThrow(flow.run(userApi, {}));
    expect(run.success).toBe(true);

    await userApi.logout();
    expect((await io_utils.noThrow(perm.revoke(api))).errors).toBe(false);
  });

  test('MSQL GRANT EXECUTE SCRIPT ON syntax', async () => {
    const sql =
      "GRANT EXECUTE SCRIPT ON \"" +
      scriptName +
      "\" TO \"" +
      grantee +
      "\" VALID FOR 15 MINUTES";
    const r = await io_utils.noThrow(api.select(sql));
    expect(r.errors).not.toBe(true);

    const revokeSql =
      "REVOKE EXECUTE SCRIPT ON \"" + scriptName + "\" FROM \"" + grantee + "\"";
    const r2 = await io_utils.noThrow(api.select(revokeSql));
    expect(r2.errors).not.toBe(true);
  });

  test('script requestable create/delete', async () => {
    const policyName = 'test_script_rsc_policy_' + testbatch;
    const endorsementRole = 'test_role_for_' + policyName;
    const policy = await helper.Policy.setupResourcePolicy(api, endorsementRole, policyName);

    const requestable = new io_requestable_resource.RequestableResource(
      io_requestable_resource.REQUEST_RESOURCE_TYPE.SCRIPT,
    )
      .withResource(scriptName)
      .withGrantee(grantee)
      .withPolicy(policyName);

    await io_utils.noThrow(
      io_requestable_resource.RequestableResource.deleteByName(
        api,
        requestable.resource_type,
        grantee,
        scriptName,
        policyName,
      ),
    );

    const r1 = await io_utils.noThrow(requestable.create(api));
    expect(r1).toSucceed();

    const r2 = await io_utils.noThrow(
      io_requestable_resource.RequestableResource.getByName(
        api,
        requestable.resource_type,
        grantee,
        scriptName,
        policyName,
      ),
    );
    expect(r2.id).toBeDefined();

    await io_utils.noThrow(r2.delete(api));
    await io_utils.noThrow(policy.delete(api));
    await io_utils.ignoreError(new io_role.Role(endorsementRole).delete(api));
  });

  sqlCatalogTest('grant EXECUTE SCRIPT on SQL script — catalog visibility', async () => {
    await assertGrantListRevoke(sqlScriptName);
  });

  test('grant EXECUTE SCRIPT on SSH script — catalog visibility', async () => {
    await assertGrantListRevoke(sshScriptName);
  });
});
