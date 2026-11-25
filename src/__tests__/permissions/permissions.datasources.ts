import { MamoriService, io_utils } from '../../api';
import {
    adminLogin,
    createGranteeUser,
    grantRevokeAccessManage,
    loginAs,
    namesOf,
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

describe("datasource access and manage permissions", () => {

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
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted datasource permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeAccessManage(api, "datasources", grantee, {
            bogusLabel: "not a datasource permission",
        });
    });

    test('access datasources sees other datasources and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access datasources' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select("select systemname from SYS.DATASOURCES"));
        expect(rows).toSucceed();
        expect(datasourceNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(createDatasourceSql(created)));
        expect(createdResult).not.toSucceed();
        expect(await datasourceExists(api, created)).toBe(false);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access datasources' from " + grantee));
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

});
