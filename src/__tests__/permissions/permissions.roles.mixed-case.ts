import { MamoriService } from '../../api';
import { io_utils, io_db_credential, io_permission } from '../../api';
import { ignoreError } from '../../utils';
import {
    adminLogin,
    createGranteeUser,
    deleteGranteeUser,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';
import { dbEnv, dbtest, createPostgresDatasource, deleteDatasource } from '../../__utility__/ds';
import '../../__utility__/jest/error_matcher';

const { username: dbUsername, password: dbPassword } = dbEnv();

describe("mixed-case role credential grant #9306", () => {

    let api: MamoriService;
    let grantee = "test_apiuser_roles_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let dsName = "test_role_perm_local_pg" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await createGranteeUser(api, grantee, granteepw);

        // create the ds we need for this test (replaces any existing one)
        await createPostgresDatasource(api, dsName);
    });

    afterAll(async () => {
        await deleteDatasource(api, dsName);
        await deleteGranteeUser(api, grantee);
        await api.logout();
    });

    dbtest('grant mixed case role grant - #9306', async () => {
        let xx = await io_utils.noThrow(io_db_credential.DBCredential.deleteByName(api, dsName, dbUsername, "@"));
        let c = new io_db_credential.DBCredential().withDatasource(dsName).withUsername(dbUsername);
        let cred = io_db_credential.DBCredential.build(c.toJSON());
        let r = await io_utils.noThrow(cred.create(api, dbPassword));
        expect(r).toSucceed();

        let name = "admin-api-test_role" + testbatch;

        await ignoreError(api.select('drop role "' + name + '" cascade'));
        expect(await api.select('create role "' + name + '"')).toSucceed();

        await api.select('grant MASKED PASSTHROUGH to "' + name + '"');

        let name2 = "admin-api-test_role2" + testbatch;
        await ignoreError(api.select('drop role "' + name2 + '" cascade'));
        expect(await api.select('create role "' + name2 + '"')).toSucceed();

        await api.select('grant "' + name + '" to "' + name2.toUpperCase() + '"');
        await api.select('grant "' + name2.toUpperCase() + '"  to ' + grantee);

        // TODO: look into why api.select does return a QueryResponse. At the moment it appears not to in this case
        let rows: any = await api.select("call check_permission('" + grantee + "', 'masked passthrough', null, null, null, null)");
        expect(rows.length).toBe(1);
        let row: any = rows[0];
        expect(row["has_permission"]).toBe('yes');
        expect(row["has_exact_permission"]).toBe('yes');

        let credPermission = new io_permission.CredentialPermission();
        credPermission.withDatasource(dsName).withLoginName(dbUsername).grantee(name);
        let rx2 = await io_utils.noThrow(credPermission.grant(api));
        expect(rx2).toSucceed();

        let dsAccess: any = await api.select("select systemname from mamori.mamorisys.security.granted_ds_access('" + grantee + "') x");

        expect(dsAccess.length).toBeGreaterThanOrEqual(1);

        let systemFound = false;
        for (let row of dsAccess) {
            if (row["systemname"] == dsName) {
                systemFound = true;
                break;
            }
        }
        expect(systemFound).toBeTruthy();
    });

});
