import { MamoriService, io_utils } from '../../api';
import {
    adminLogin,
    assertAdminPermissionGrant,
    createGranteeUser,
    deleteGranteeUser,
    grantListManageOn,
    grantRevokeListManage,
    loginAs,
    namesOf,
    revokeListManageOn,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';

function datasourceNamesOf(rows: any): string[] {
    return namesOf(rows, 'systemname', 'SYSTEMNAME', 'name', 'NAME');
}

function createDatasourceSql(name: string): string {
    return "create datasource " + name + " of type postgresql using host '127.0.0.1' options (user 'x', password 'x', driver 'org.postgresql.Driver') ignore error";
}

async function datasourceExists(api: MamoriService, name: string): Promise<boolean> {
    let rows = await io_utils.noThrow(api.select(
        "select systemname from SYS.DATASOURCES where lower(systemname) = lower('" + name + "')"));
    return datasourceNamesOf(rows).includes(name.toLowerCase());
}

async function expectDatasourceCreated(api: MamoriService, name: string) {
    let made = await io_utils.noThrow(api.select(createDatasourceSql(name)));
    let clean = Array.isArray(made) || (made && (made.error === false || made.errors === false));
    if (!clean && !(await datasourceExists(api, name))) {
        throw new Error("datasource create failed: " + JSON.stringify(made));
    }
}

describe("datasource list and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_ds_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_ds_fix_" + testbatch;
    let created = "test_ds_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select("drop datasource " + fixture));
        await io_utils.ignoreError(api.select("drop datasource " + created));
        await createGranteeUser(api, grantee, granteepw);
        await expectDatasourceCreated(api, fixture);
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("drop datasource " + fixture));
        await io_utils.ignoreError(api.select("drop datasource " + created));
        await deleteGranteeUser(api, grantee);
        await api.logout();
    });

    test('quoted and unquoted datasource permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeListManage(api, "datasources", grantee, {
            bogusLabel: "not a datasource permission",
        });
    });

    test('list datasources sees other datasources and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'list datasources' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select("select systemname from SYS.DATASOURCES"));
        expect(rows).toSucceed();
        expect(datasourceNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(createDatasourceSql(created)));
        expect(createdResult).not.toSucceed();
        expect(await datasourceExists(api, created)).toBe(false);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'list datasources' from " + grantee));
    });

    test('manage datasources can create and drop a datasource but cannot grant credential usage', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage datasources' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        await expectDatasourceCreated(granteeApi, created);
        expect(await io_utils.noThrow(granteeApi.select("drop datasource " + created))).toSucceed();

        let granted = await io_utils.noThrow(granteeApi.select(
            "grant credential usage on " + fixture + " to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage datasources' from " + grantee));
    });

    test('list and manage datasources accept ON * and ON named object with ADMIN scope', async () => {
        expect(await grantListManageOn(api, "list", "datasources", "*", grantee)).toSucceed();
        await assertAdminPermissionGrant(api, grantee, "LIST DATASOURCES", "*");
        expect(await revokeListManageOn(api, "list", "datasources", "*", grantee)).toSucceed();

        expect(await grantListManageOn(api, "list", "datasources", fixture, grantee)).toSucceed();
        await assertAdminPermissionGrant(api, grantee, "LIST DATASOURCES", fixture);

        let granteeApi = await loginAs(grantee, granteepw);
        let rows = await io_utils.noThrow(granteeApi.select("select systemname from SYS.DATASOURCES"));
        expect(rows).toSucceed();
        expect(datasourceNamesOf(rows)).toContain(fixture.toLowerCase());

        // Systems grid joins DATASOURCE_STATUS; must not SOE on ON-named LIST.
        let grid: any = await io_utils.noThrow(
            granteeApi.callAPI("PUT", "/v1/search/datasources", {
                usersystems: "true",
                skip: 0,
                take: 50,
            }),
        );
        expect(grid && grid.errors).not.toBe(true);
        expect(Array.isArray(grid.data)).toBe(true);

        let createdResult = await io_utils.noThrow(granteeApi.select(createDatasourceSql(created)));
        expect(createdResult).not.toSucceed();
        await io_utils.ignoreError(granteeApi.logout());
        expect(await revokeListManageOn(api, "list", "datasources", fixture, grantee)).toSucceed();

        expect(await grantListManageOn(api, "manage", "datasources", fixture, grantee)).toSucceed();
        await assertAdminPermissionGrant(api, grantee, "MANAGE DATASOURCES", fixture);
        expect(await revokeListManageOn(api, "manage", "datasources", fixture, grantee)).toSucceed();

        expect(await grantListManageOn(api, "manage", "datasources", "*", grantee)).toSucceed();
        await assertAdminPermissionGrant(api, grantee, "MANAGE DATASOURCES", "*");
        expect(await revokeListManageOn(api, "manage", "datasources", "*", grantee)).toSucceed();
    });

    test('global-only manage web sql rejects a named ON object', async () => {
        expect(await grantListManageOn(api, "manage", "web sql", fixture, grantee)).not.toSucceed();
        expect(await grantListManageOn(api, "list", "connection policies", fixture, grantee)).not.toSucceed();
    });

});
