import { MamoriService } from '../../api';
import { io_utils, io_role, io_datasource } from '../../api';
import {
    setPassthroughPermissions,
    dbEnv,
    dbtest,
    createPostgresDatasource,
    addDsCredential,
    removeDsCredential,
    deleteDatasource,
    waitForDatasourceReady,
} from '../../__utility__/ds';
import {
    adminLogin,
    createGranteeUser,
    deleteGranteeUser,
    host,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';
import { DBHelper } from '../../__utility__/test-helper';
import '../../__utility__/jest/error_matcher';

const { username: dbUsername } = dbEnv();

describe("grantee datasource credential access", () => {

    let api: MamoriService;
    let grantee = "test_apiuser_ds_cred_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let dsName = "test_ds_cred_access_pg" + testbatch;
    let ds: io_datasource.Datasource;
    let cluster_nodes: any[] = [];

    beforeAll(async () => {
        api = await adminLogin();
        await createGranteeUser(api, grantee, granteepw);

        let resp: any = await api.select("call cluster_nodes()");
        cluster_nodes = Array.isArray(resp) ? resp : [];

        ds = await createPostgresDatasource(api, dsName);

        let ready = await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes });
        expect(ready).not.toBeFalsy();

        // SELECT + MASKED PASSTHROUGH are granted to the user so each test
        // isolates credential inheritance as the variable under test.
        await setPassthroughPermissions(api, grantee, dsName);
    });

    afterAll(async () => {
        await deleteGranteeUser(api, grantee);
        await deleteDatasource(api, dsName);
        await api.logout();
    });

    async function hasGrantedDsAccess(user: string): Promise<boolean> {
        let dsAccess: any = await api.select(
            "select systemname from mamori.mamorisys.security.granted_ds_access('" + user + "') x");
        if (!Array.isArray(dsAccess)) {
            return false;
        }
        return dsAccess.some((row: any) => row.systemname === dsName);
    }

    async function assertCanConnectAndSelect() {
        expect(await hasGrantedDsAccess(grantee)).toBe(true);
        // Use a websocket passthrough session so SELECT runs on the DB connection
        // (passthrough + SELECT permission + credential).
        let sess = await io_utils.noThrow(DBHelper.preparePassthroughSession(host, grantee, granteepw, dsName));
        expect(sess.errors).toBeUndefined();
        try {
            let rows = await io_utils.noThrow(sess.queryRows("select current_user as username"));
            expect(rows).toSucceed();
            expect(rows.length).toBeGreaterThan(0);
            let connectedUser = String(rows[0].username || rows[0].USERNAME || rows[0].current_user || '');
            expect(connectedUser.toLowerCase()).toBe(dbUsername.toLowerCase());
        } finally {
            if (sess && typeof sess.disconnect === 'function') {
                sess.disconnect();
            }
        }
    }

    async function assertCannotConnect() {
        expect(await hasGrantedDsAccess(grantee)).toBe(false);
        let sess = await io_utils.noThrow(DBHelper.preparePassthroughSession(host, grantee, granteepw, dsName));
        if (sess && typeof sess.disconnect === 'function') {
            sess.disconnect();
        }
        expect(sess.errors).toBe(true);
    }

    async function dropRole(roleid: string) {
        await io_utils.ignoreError(api.select('drop role "' + roleid + '" cascade'));
        await io_utils.ignoreError(new io_role.Role(roleid).delete(api));
    }

    dbtest('grantee 01 - direct credential access', async () => {
        await removeDsCredential(api, ds, grantee);

        try {
            await assertCannotConnect();

            await addDsCredential(api, ds, grantee);

            await assertCanConnectAndSelect();

            let revoked = await removeDsCredential(api, ds, grantee);
            expect(revoked).toSucceed();

            await assertCannotConnect();
        } finally {
            await removeDsCredential(api, ds, grantee);
        }
    });

    dbtest('grantee 02 - credential access via role', async () => {
        let roleName = "test_ds_cred_role1_" + testbatch;
        let role = new io_role.Role(roleName);
        await dropRole(roleName);

        try {
            let created = await io_utils.noThrow(role.create(api));
            expect(created).toSucceed();

            await addDsCredential(api, ds, role.roleid);

            await assertCannotConnect();

            let granted = await io_utils.noThrow(role.grantTo(api, grantee, false));
            expect(granted).toSucceed();

            await assertCanConnectAndSelect();

            let revoked = await io_utils.noThrow(role.revokeFrom(api, grantee));
            expect(revoked).toSucceed();

            await assertCannotConnect();
        } finally {
            await io_utils.ignoreError(role.revokeFrom(api, grantee));
            await removeDsCredential(api, ds, role.roleid);
            await dropRole(roleName);
        }
    });

    dbtest('grantee 03 - credential access via nested role', async () => {
        let role1Name = "test_ds_cred_nrole1_" + testbatch;
        let role2Name = "test_ds_cred_nrole2_" + testbatch;
        let role1 = new io_role.Role(role1Name);
        let role2 = new io_role.Role(role2Name);
        await dropRole(role1Name);
        await dropRole(role2Name);

        try {
            expect(await io_utils.noThrow(role1.create(api))).toSucceed();
            expect(await io_utils.noThrow(role2.create(api))).toSucceed();

            // Role1 holds the credential; role1 -> role2 -> user
            await addDsCredential(api, ds, role1.roleid);
            expect(await io_utils.noThrow(role1.grantTo(api, role2.roleid, false))).toSucceed();

            await assertCannotConnect();

            expect(await io_utils.noThrow(role2.grantTo(api, grantee, false))).toSucceed();
            await assertCanConnectAndSelect();

            // Revoking the outer role from the user drops nested credential access
            expect(await io_utils.noThrow(role2.revokeFrom(api, grantee))).toSucceed();
            await assertCannotConnect();

            // Restore the outer grant, then revoke the inner role from the outer role
            expect(await io_utils.noThrow(role2.grantTo(api, grantee, false))).toSucceed();
            await assertCanConnectAndSelect();

            expect(await io_utils.noThrow(role1.revokeFrom(api, role2.roleid))).toSucceed();
            await assertCannotConnect();
        } finally {
            await io_utils.ignoreError(role2.revokeFrom(api, grantee));
            await io_utils.ignoreError(role1.revokeFrom(api, role2.roleid));
            await removeDsCredential(api, ds, role1.roleid);
            await dropRole(role2Name);
            await dropRole(role1Name);
        }
    });

});
