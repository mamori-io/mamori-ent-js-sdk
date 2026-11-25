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

function roleNamesOf(rows: any): string[] {
    return namesOf(rows, 'roleid', 'ROLEID');
}

describe("role access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_role_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let created = "test_role_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select("drop role " + created));
        await createGranteeUser(api, grantee, granteepw);
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("drop role " + created));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted role permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeAccessManage(api, "roles", grantee, {
            bogusLabel: "not a role permission",
        });
    });

    test('access roles sees other roles and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access roles' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select(
            "select roleid from SYS.SYSROLES where lower(isdef) = 'y'"));
        expect(rows).toSucceed();
        let names = roleNamesOf(rows);
        expect(names).toContain("mamori_admin");

        let createdResult = await io_utils.noThrow(granteeApi.select("create role " + created));
        expect(createdResult).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access roles' from " + grantee));
    });

    test('manage roles can create and drop a role but cannot grant one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage roles' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        expect(await io_utils.noThrow(granteeApi.select("create role " + created))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select("drop role " + created))).toSucceed();

        let granted = await io_utils.noThrow(granteeApi.select("grant mamori_admin to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage roles' from " + grantee));
    });

});
