import { MamoriService } from '../../api';
import { io_utils, io_datasource, io_permission } from '../../api';
import {
    dbEnv,
    dbtest,
    createPostgresDatasource,
    addDsCredential,
    removeDsCredential,
    deleteDatasource,
    waitForDatasourceReady,
    setPassthroughPermissions,
} from '../../__utility__/ds';
import {
    adminLogin,
    createGranteeUser,
    deleteGranteeUser,
    loginAs,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
    failureText,
} from '../../__utility__/access-manage-test-helper';
import '../../__utility__/jest/error_matcher';

/**
 * UX parity: non-admin with CREDENTIAL USAGE + SELECT + MASKED PASSTHROUGH
 * on a local Postgres datasource must be able to load the Systems grid
 * (PUT /v1/search/datasources with usersystems=true).
 */
describe('systems grid for credential grantee', () => {
    let api: MamoriService;
    const grantee = ('test_sysgrid_cred_' + testbatch).toLowerCase();
    const granteepw = DEFAULT_GRANTEE_PASSWORD;
    const dsName = ('test_sysgrid_pg_' + testbatch).toLowerCase();
    let ds: io_datasource.Datasource;
    const dbUsername = dbEnv().username;

    beforeAll(async () => {
        api = await adminLogin();
        await createGranteeUser(api, grantee, granteepw);

        const cluster: any = await api.select('call cluster_nodes()');
        const clusterNodes = Array.isArray(cluster) ? cluster : [];

        ds = await createPostgresDatasource(api, dsName);
        const ready = await waitForDatasourceReady(api, dsName, { clusterNodes });
        expect(ready).not.toBeFalsy();

        // CREDENTIAL USAGE must be an explicit permission grant (ADD AUTHORIZATION
        // alone does not populate granted_ds_access_v2).
        const usageGrant = new io_permission.CredentialPermission()
            .withDatasource(dsName)
            .withLoginName(dbUsername)
            .grantee(grantee);
        expect(await io_utils.noThrow(usageGrant.grant(api))).toSucceed();

        await setPassthroughPermissions(api, grantee, dsName);
        await addDsCredential(api, ds, grantee);

        const access: any = await api.select(
            "select systemname, has_required_permissions from SYS.GRANTED_DATASOURCE_ACCESS('" +
                grantee +
                "')",
        );
        expect(Array.isArray(access)).toBe(true);
        expect(
            access.some(
                (row: any) =>
                    String(row.systemname || '').toLowerCase() === dsName,
            ),
        ).toBe(true);
    }, 180000);

    afterAll(async () => {
        if (api) {
            if (ds) {
                await removeDsCredential(api, ds, grantee);
            }
            await deleteGranteeUser(api, grantee);
            await deleteDatasource(api, dsName);
            await api.logout();
        }
    });

    dbtest(
        'grantee can load systems grid via PUT /v1/search/datasources',
        async () => {
            expect(dbEnv().password).toBeTruthy();

            const granteeApi = await loginAs(grantee, granteepw);
            try {
                const dsRows: any = await io_utils.noThrow(
                    granteeApi.select(
                        'select systemid, systemname from SYS.DATASOURCES',
                    ),
                );
                if (dsRows && dsRows.errors) {
                    // eslint-disable-next-line no-console
                    console.error('SYS.DATASOURCES failed', failureText(dsRows));
                }
                expect(dsRows).toSucceed();
                expect(
                    (dsRows || []).some(
                        (row: any) =>
                            String(row.systemname || '').toLowerCase() ===
                            dsName,
                    ),
                ).toBe(true);

                const result: any = await io_utils.noThrow(
                    granteeApi.callAPI('PUT', '/v1/search/datasources', {
                        usersystems: 'true',
                        skip: 0,
                        take: 50,
                    }),
                );

                if (result && result.errors) {
                    // eslint-disable-next-line no-console
                    console.error(
                        'systems grid search failed:',
                        failureText(result),
                    );
                }

                // search/datasources returns { data, totalCount } without errors:false
                expect(result && result.errors).not.toBe(true);
                expect(Array.isArray(result.data)).toBe(true);
                expect(Number(result.totalCount)).toBeGreaterThan(0);

                const names = (result.data || []).map((row: any) =>
                    String(row.name || row.NAME || '').toLowerCase(),
                );
                expect(names).toContain(dsName.toLowerCase());
            } finally {
                await io_utils.ignoreError(granteeApi.logout());
            }
        },
        120000,
    );
});
