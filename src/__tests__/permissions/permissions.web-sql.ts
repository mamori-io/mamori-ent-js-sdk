import { MamoriService, io_utils } from '../../api';
import {
    adminLogin,
    createGranteeUser,
    deleteGranteeUser,
    grantRevokeListManage,
    rowField,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';

/** Permissions that must not be implied by MANAGE WEB SQL. */
const ABSENT = [
    "WEB SQL EDITOR",
    "WEB EXPORT DATA",
    "WEB AUTO COMMIT",
    "LIST WEB SQL",
    "ACCESS WEB SQL",
    "LIST DATASOURCES",
    "ACCESS DATASOURCES",
    "MANAGE DATASOURCES",
];

async function permissionTypes(api: MamoriService, grantee: string): Promise<string[]> {
    let rows = await io_utils.noThrow(api.select(
        "select permissiontype from SYS.PERMISSIONS where lower(grantee) = lower('" + grantee + "')"));
    if (!Array.isArray(rows)) {
        throw new Error("permission lookup failed: " + JSON.stringify(rows));
    }
    return rows.map((row) => String(rowField(row, "permissiontype")).toUpperCase());
}

async function expectManageWebSqlOnly(api: MamoriService, grantee: string) {
    let types = await permissionTypes(api, grantee);
    expect(types).toContain("MANAGE WEB SQL");
    for (let name of ABSENT) {
        expect(types).not.toContain(name);
    }
}

describe("web sql manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_websql_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;

    beforeAll(async () => {
        api = await adminLogin();
        await createGranteeUser(api, grantee, granteepw);
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("revoke manage web sql from " + grantee));
        await deleteGranteeUser(api, grantee);
        await api.logout();
    });

    test('list web sql is not a valid grant; manage web sql grants and does not imply other privileges', async () => {
        expect(await io_utils.noThrow(
            api.select("grant 'list web sql' to " + grantee))).not.toSucceed();
        expect(await io_utils.noThrow(
            api.select("grant list web sql to " + grantee))).not.toSucceed();

        await grantRevokeListManage(api, "web sql", grantee, {
            bogusLabel: "not a web sql permission",
            includeList: false,
            afterManageGrant: async () => {
                await expectManageWebSqlOnly(api, grantee);
            },
        });
    });

});
