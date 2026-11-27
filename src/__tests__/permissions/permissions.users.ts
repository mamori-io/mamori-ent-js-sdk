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

function userNamesOf(rows: any): string[] {
    return namesOf(rows, 'username', 'USERNAME');
}

describe("user access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_user_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let created = "test_user_perm_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.delete_user(created));
        await createGranteeUser(api, grantee, granteepw);
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.delete_user(created));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted user permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeAccessManage(api, "users", grantee, {
            bogusLabel: "not a user permission",
            includeUnquoted: false,
        });
    });

    test('access users sees other users and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access users' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select("select username from SYS.USERS"));
        expect(rows).toSucceed();
        let names = userNamesOf(rows);
        expect(names).toContain(grantee.toLowerCase());
        expect(names.some((name) => name && name !== grantee.toLowerCase())).toBe(true);

        let createdResult = await io_utils.noThrow(granteeApi.select(
            "create user " + created + " identified by 'T3st!234567890'"));
        expect(createdResult).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access users' from " + grantee));
    });

    test('manage users can create and drop another user', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage users' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        expect(await io_utils.noThrow(granteeApi.select(
            "create user " + created + " identified by 'T3st!234567890'"))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select("drop user " + created))).toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage users' from " + grantee));
    });

});
