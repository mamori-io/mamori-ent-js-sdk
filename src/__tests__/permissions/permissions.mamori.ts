import { MamoriService } from '../../api';
import {
    DEFAULT_GRANTEE_PASSWORD,
    adminLogin,
    createGranteeUser,
    createTestRole,
    deleteGranteeUser,
    testbatch,
} from '../../__utility__/access-manage-test-helper';
import { MamoriPermission, MAMORI_PERMISSION, TIME_UNIT } from '../../permission';
import { FILTER_OPERATION, ignoreError, noThrow } from '../../utils';
import { DBHelper } from '../../__utility__/test-helper';


describe("mamori permission tests", () => {

    let api: MamoriService;
    let grantee = "test_apiuser_mp." + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;

    beforeAll(async () => {
        api = await adminLogin();
        //create the user
        await createGranteeUser(api, grantee, granteepw);
    });

    afterAll(async () => {
        await deleteGranteeUser(api, grantee);
        await api.logout();
    });

    test('revoke 01', async () => {

        let resp = await noThrow(new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee)
            .all(true)
            .revoke(api));
        expect(resp.errors).toBe(false);

        let filter = [["permissiontype", FILTER_OPERATION.EQUALS_STRING, MAMORI_PERMISSION.VIEW_ALL_USER_LOGS],
        ["grantee", FILTER_OPERATION.EQUALS_STRING, grantee]];
        let res = await new MamoriPermission().grantee(grantee).list(api, filter);
        expect(res.totalCount).toBe(0);
    });

    test('grant 01', async () => {
        let obj = new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee);

        //make sure no exist
        await ignoreError(obj.revoke(api));

        let filter = [["permissiontype", FILTER_OPERATION.EQUALS_STRING, MAMORI_PERMISSION.VIEW_ALL_USER_LOGS],
        ["grantee", FILTER_OPERATION.EQUALS_STRING, grantee]];
        let res = await new MamoriPermission().grantee(grantee).list(api, filter);
        expect(res.totalCount).toBe(0);

        let resp = await noThrow(obj.grant(api));
        expect(resp.errors).toBe(false);

        res = await new MamoriPermission().grantee(grantee).list(api, filter);
        expect(res.totalCount).toBe(1);

        let resp2 = await ignoreError(obj.grant(api));
        expect(resp2.errors).toBe(true);

        resp = await noThrow(obj.revoke(api));
        expect(resp.errors).toBe(false);

        resp = await noThrow(obj.grant(api));
        expect(resp.errors).toBe(false);

        resp = await noThrow(obj.revoke(api));
        expect(resp.errors).toBe(false);

    });

    test('grant 02', async () => {

        let resp = await noThrow(new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee)
            .withValidFor(60, TIME_UNIT.MINUTES)
            .grant(api));
        expect(resp.errors).toBe(false);

        let filter = [["permissiontype", FILTER_OPERATION.EQUALS_STRING, MAMORI_PERMISSION.VIEW_ALL_USER_LOGS],
        ["grantee", FILTER_OPERATION.EQUALS_STRING, grantee],
        ["time_left", ">", 3500]
        ];
        let res = await new MamoriPermission().grantee(grantee).list(api, filter);
        expect(res.totalCount).toBe(1);
        let id = res.data[0].id;
        let r2 = await noThrow(new MamoriPermission().revokeByID(api, id));
        expect(r2.error).toBe(false);

        res = await new MamoriPermission().grantee(grantee).list(api, filter);
        expect(res.totalCount).toBe(0);

    });

    test('grant 03', async () => {
        let dr = DBHelper.dateRange();

        let obj = await new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee)
            .withValidBetween(dr.fromDtz, dr.toDtz);

        await ignoreError(obj.revoke(api));

        let resp = await noThrow(obj.grant(api));
        expect(resp.errors).toBe(false);

        let filter = [["permissiontype", FILTER_OPERATION.EQUALS_STRING, MAMORI_PERMISSION.VIEW_ALL_USER_LOGS],
        ["grantee", FILTER_OPERATION.EQUALS_STRING, grantee],
        ["valid_from", "=", (new Date(dr.fromD)).toISOString()],
        ["valid_until", "=", (new Date(dr.toD)).toISOString()]
        ];
        let res = await new MamoriPermission().grantee(grantee).list(api, filter);
        expect(res.totalCount).toBe(1);

        let resp2 = await ignoreError(obj.grant(api));
        expect(resp2.errors).toBe(true);

        resp = await noThrow(obj.revoke(api));
        expect(resp.errors).toBe(false);

        let res2 = await new MamoriPermission().grantee(grantee).list(api, filter);
        expect(res2.totalCount).toBe(0);

        resp = await noThrow(obj.grant(api));
        expect(resp.errors).toBe(false);

        resp = await noThrow(obj.revoke(api));
        expect(resp.errors).toBe(false);

    });

    test('test 05 role grant', async () => {
        let roleName = "test_permission_mamori_." + testbatch;
        let role = await createTestRole(api, roleName);
        //
        // GRANT
        //
        let obj = new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(roleName);

        //make sure no exist
        await ignoreError(obj.revoke(api));

        let filter = [["permissiontype", FILTER_OPERATION.EQUALS_STRING, MAMORI_PERMISSION.VIEW_ALL_USER_LOGS],
        ["grantee", FILTER_OPERATION.EQUALS_STRING, roleName]];
        let res = await new MamoriPermission().grantee(roleName).list(api, filter);
        expect(res.totalCount).toBe(0);

        let resp = await noThrow(obj.grant(api));
        expect(resp.errors).toBe(false);

        res = await new MamoriPermission().grantee(roleName).list(api, filter);
        expect(res.totalCount).toBe(1);

        let resp2 = await ignoreError(obj.grant(api));
        expect(resp2.errors).toBe(true);

        resp = await noThrow(obj.revoke(api));
        expect(resp.errors).toBe(false);

        resp = await noThrow(obj.grant(api));
        expect(resp.errors).toBe(false);

        resp = await noThrow(obj.revoke(api));
        expect(resp.errors).toBe(false);

        //Delete role
        let d = await noThrow(role.delete(api));
        expect(d.error).toBe(false);

    });

});
