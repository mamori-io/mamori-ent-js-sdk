import { MamoriService, io_utils, io_script, io_script_flow, io_permission, io_requestable_resource, io_role } from '../../api';
import { TIME_UNIT } from '../../permission';
import * as helper from '../../__utility__/test-helper';
import {
  adminLogin,
  createGranteeUser,
  deleteGranteeUser,
  loginAs,
  testbatch,
  username,
  DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';
import {
  dbEnvReady,
  createPostgresDatasource,
  addDsCredential,
  deleteDatasource,
  ensureSshLoginStub,
  deleteSshLoginStub,
} from '../../__utility__/ds';
import '../../__utility__/jest/error_matcher';

const sqlCatalogTest = dbEnvReady ? test : test.skip;

describe('script execute permission tests', () => {
  let api: MamoriService;
  const scriptName = 'test_script_perm_' + testbatch;
  const sqlScriptName = 'test_script_perm_sql_' + testbatch;
  const sshScriptName = 'test_script_perm_ssh_' + testbatch;
  const sshLogin = 'test_script_perm_ssh_login_' + testbatch;
  const flowName = 'test_script_flow_perm_' + testbatch;
  const flowScript = 'test_script_flow_perm_s_' + testbatch;
  const grantee = 'test_script_user_' + testbatch;
  const granteepw = DEFAULT_GRANTEE_PASSWORD;
  const sqlDsName = 'test_script_perm_ds_' + testbatch;

  beforeAll(async () => {
    api = await adminLogin();

    await cleanup();
    await createGranteeUser(api, grantee, granteepw);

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

    // Self-contained SQL fixture. Skipped at registration when MAMORI_DB_PASSWORD is unset.
    if (dbEnvReady) {
      await createPostgresDatasource(api, sqlDsName);
      await addDsCredential(api, sqlDsName, username);

      const sqlScript = new io_script.Script(sqlScriptName, 'SQL', 'select 1 as n')
        .withTarget('SQL', sqlDsName)
        .withRunAs(username)
        .withParameters([{ name: 'n', direction: 'out', type: 'number' }]);
      expect(await io_utils.noThrow(sqlScript.create(api))).toSucceed();
    }

    await ensureSshLoginStub(api, sshLogin);
    const sshScript = new io_script.Script(sshScriptName, 'SSH', 'echo ok')
      .withTarget('SSH', sshLogin)
      .withKickoffCmd('/bin/bash -s')
      .withParameters([]);
    expect(await io_utils.noThrow(sshScript.create(api))).toSucceed();
  });

  afterAll(async () => {
    await cleanup();
    await deleteGranteeUser(api, grantee);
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
    await deleteSshLoginStub(api, sshLogin);
    await deleteDatasource(api, sqlDsName);
  }

  async function assertGrantListRevoke(resourceName: string): Promise<void> {
    await io_utils.ignoreError(
      new io_permission.ScriptPermission().resource(resourceName).grantee(grantee).revoke(api),
    );

    const perm = new io_permission.ScriptPermission()
      .resource(resourceName)
      .grantee(grantee);
    expect((await io_utils.noThrow(perm.grant(api))).errors).toBe(false);

    const userApi = await loginAs(grantee, granteepw);
    const listed = await io_utils.noThrow(io_script.Script.list(userApi));
    expect(Array.isArray(listed)).toBe(true);
    expect(listed.map((r: any) => r.name)).toContain(resourceName);
    await userApi.logout();

    expect(
      (await io_utils.noThrow(
        new io_permission.ScriptPermission().resource(resourceName).grantee(grantee).revoke(api),
      )).errors,
    ).toBe(false);

    const userApi2 = await loginAs(grantee, granteepw);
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

    const userApi = await loginAs(grantee, granteepw);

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

    const userApi2 = await loginAs(grantee, granteepw);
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

    const userApi = await loginAs(grantee, granteepw);

    const flow = new io_script_flow.ScriptFlow(flowName);
    const run = await io_utils.noThrow(flow.run(userApi, {}));
    expect(run.success).toBe(true);

    await userApi.logout();

    expect((await io_utils.noThrow(perm.revoke(api))).errors).toBe(false);
  });

  test('MSQL GRANT EXECUTE SCRIPT ON syntax', async () => {
    await io_utils.ignoreError(
      new io_permission.ScriptPermission().resource(scriptName).grantee(grantee).revoke(api),
    );
    // Grammar: GRANT EXECUTE SCRIPT ON <name> TO <grantee> (keywords, not quoted privilege).
    const grantSql =
      'GRANT EXECUTE SCRIPT ON "' + scriptName + '" TO ' + grantee;
    const grantResult = await io_utils.noThrow(api.select(grantSql));
    // #region agent log
    {
      const payload = {
        sessionId: 'a9b705',
        runId: process.env.DEBUG_RUN_ID || 'script-msql',
        hypothesisId: 'H1',
        location: 'permissions.script.ts:MSQL-grant',
        message: 'MSQL EXECUTE SCRIPT grant result',
        data: {
          grantSql,
          errors: grantResult && (grantResult as any).errors,
          message: grantResult && String((grantResult as any).message || '').slice(0, 200),
          isArray: Array.isArray(grantResult),
        },
        timestamp: Date.now(),
      };
      try {
        require('fs').appendFileSync(
          '/vagrant/dm/.cursor/debug-a9b705.log',
          JSON.stringify(payload) + '\n',
        );
      } catch (_e) { /* ignore */ }
      fetch('http://localhost:7717/ingest/d9613878-9a76-46e3-9c79-0350bdc432a9', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': 'a9b705' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    }
    // #endregion
    expect(grantResult).toSucceed();

    const userApi = await loginAs(grantee, granteepw);
    const listed = await io_utils.noThrow(io_script.Script.list(userApi));
    expect(listed.map((r: any) => r.name)).toContain(scriptName);
    await userApi.logout();

    expect(
      await io_utils.noThrow(
        api.select('REVOKE EXECUTE SCRIPT ON "' + scriptName + '" FROM ' + grantee),
      ),
    ).toSucceed();
  });

  test('script requestable create/delete', async () => {
    const policyName = 'test_script_req_pol_' + testbatch;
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
