import { MamoriService, io_utils } from '../../api';
import {
    adminLogin,
    createGranteeUser,
    grantRevokeAccessManage,
    rowField,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';

const ABSENT = [
    "WEB SQL EDITOR",
    "WEB EXPORT DATA",
    "WEB AUTO COMMIT",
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

async function expectGrantDoesNotImply(api: MamoriService, grantee: string, granted: string) {
    let types = await permissionTypes(api, grantee);
    expect(types).toContain(granted);
    for (let name of ABSENT) {
        expect(types).not.toContain(name);
    }
}

describe("web sql access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_websql_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;

    beforeAll(async () => {
        api = await adminLogin();
        await createGranteeUser(api, grantee, granteepw);
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("revoke access web sql from " + grantee));
        await io_utils.ignoreError(api.select("revoke manage web sql from " + grantee));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted web sql permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeAccessManage(api, "web sql", grantee, {
            bogusLabel: "not a web sql permission",
            afterAccessGrant: async () => {
                await expectGrantDoesNotImply(api, grantee, "ACCESS WEB SQL");
            },
            afterManageGrant: async () => {
                await expectGrantDoesNotImply(api, grantee, "MANAGE WEB SQL");
            },
        });
    });

});
