import * as fs from 'fs';
import { MamoriService } from '../../api';
import { io_https, io_utils, io_role, io_datasource, io_permission, io_db_credential } from '../../api';
import { selectQuery, sleep } from '../../__utility__/test-helper';
import '../../__utility__/jest/error_matcher';

/**
 * One select role holds the Web SQL privileges, global MASKED PASSTHROUGH,
 * and SELECT on * with no WHERE clause. Each datasource role has only
 * CREDENTIAL USAGE for that datasource and is granted the select role.
 *
 * Roles are {test}_db_select and {test}_{datasource}. Every datasource uses
 * the local Mamori Postgres database named postgres.
 *
 * Call granted_ds_access_v2 with a table alias. Derby rejects an unaliased
 * reference to that function.
 */

const DS_COUNT = 20;
const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_PASSWORD || '';
const testName = ('test_wsql' + testbatch).toLowerCase();

/**
 * Local Mamori Postgres from derby.properties. Datasources use the database
 * named postgres on that instance, so the test does not need an external database.
 */
function readLocalMamoriPostgres(): { host: string; port: string; user: string; password: string; database: string } | null {
    const paths = [
        process.env.MAMORI_HOME ? process.env.MAMORI_HOME + '/var/derby.properties' : '',
        '/opt/mamori/var/derby.properties',
    ].filter(path => path);
    for (const path of paths) {
        try {
            const text = fs.readFileSync(path, 'utf8');
            const url = (text.match(/^mamori\.rms\.connectionUrl=(.*)$/m) || [])[1] || '';
            const user = (text.match(/^mamori\.rms\.user=(.*)$/m) || [])[1] || '';
            const dbPasswordValue = (text.match(/^mamori\.rms\.password=(.*)$/m) || [])[1] || '';
            const parsed = url.match(/^jdbc:postgresql:\/\/([^:/]+):(\d+)\/([^/?]+)/);
            if (!parsed || !user || !dbPasswordValue || dbPasswordValue === 'REPLACEME') {
                continue;
            }
            return { host: parsed[1], port: parsed[2], user, password: dbPasswordValue, database: 'postgres' };
        } catch (_e) {
            // Try the next properties file.
        }
    }
    return null;
}

const localPg = readLocalMamoriPostgres();
const dbUsername = localPg ? localPg.user : (process.env.MAMORI_DB_USERNAME || 'postgres');
const dbPassword = localPg ? localPg.password : (process.env.MAMORI_DB_PASSWORD || '');
const dbHost = localPg ? localPg.host : (process.env.MAMORI_DB_HOST || 'localhost');
const dbPort = localPg ? localPg.port : (process.env.MAMORI_DB_PORT || '54321');
const dbName = localPg ? localPg.database : 'postgres';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });
const dbtest = dbPassword ? test : test.skip;

const SELECT_ROLE_PRIVILEGES = [
    'ALTER SESSION',
    'CALL',
    'EXECUTE DYNAMIC SQL',
    'EXECUTE NESTED SQL',
    'EXECUTE SQL BLOCK',
    'MASKED PASSTHROUGH',
    'WEB AUTO COMMIT',
    'WEB EXPORT DATA',
    'WEB SQL EDITOR',
];

describe('websql datasource permission catalog', () => {

    let api: MamoriService;
    const grantee = (testName + '_user').toLowerCase();
    const granteepw = "J{J'vpKs!$nW6(6A,4!3#$4#12_vdQ'}D";
    const selectRoleName = (testName + '_db_select').toLowerCase();

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
    });

    afterAll(async () => {
        await api.logout();
    });

    dbtest('twenty datasource roles expose websql catalogs with required permissions', async () => {
        const datasources: io_datasource.Datasource[] = [];
        const roleNames: string[] = [];
        for (let i = 1; i <= DS_COUNT; i++) {
            const dsName = ('ds' + String(i).padStart(2, '0')).toLowerCase();
            datasources.push(new io_datasource.Datasource((testName + '_' + dsName).toLowerCase()));
            roleNames.push((testName + '_' + dsName).toLowerCase());
        }

        await cleanup(datasources, roleNames);

        try {
            await io_utils.ignoreError(api.delete_user(grantee));
            await api.create_user({
                username: grantee,
                password: granteepw,
                fullname: grantee,
                identified_by: 'password',
                email: 'test@test.test',
            }).catch(e => {
                fail(io_utils.handleAPIException(e));
            });

            const selectRole = new io_role.Role(selectRoleName);
            expect(await io_utils.noThrow(selectRole.create(api))).toSucceed();
            expectGrant(await io_utils.noThrow(selectRole.grant(api, SELECT_ROLE_PRIVILEGES)));
            const selectGrant = new io_permission.DatasourcePermission()
                .on('*', '*', '*', '*')
                .permission(io_permission.DB_PERMISSION.SELECT)
                .grantee(selectRole.roleid);
            expect(await io_utils.noThrow(selectGrant.grant(api))).toSucceed();

            const cluster = await clusterNodes();

            for (let i = 0; i < DS_COUNT; i++) {
                const ds = datasources[i];
                const roleName = roleNames[i];
                ds.ofType('POSTGRESQL', 'postgres')
                    .at(dbHost, Number(dbPort))
                    .withCredentials(dbUsername, dbPassword)
                    .withDatabase(dbName)
                    .withConnectionProperties('allowEncodingChanges=true;defaultNchar=true');
                expect(await io_utils.noThrow(ds.create(api))).toSucceed();

                const ready = await waitForDatasource(ds.name, cluster);
                expect(ready).not.toBeFalsy();

                const role = new io_role.Role(roleName);
                expect(await io_utils.noThrow(role.create(api))).toSucceed();
                const usageGrant = new io_permission.CredentialPermission()
                    .withDatasource(ds.name)
                    .withLoginName(dbUsername)
                    .grantee(role.roleid);
                expect(await io_utils.noThrow(usageGrant.grant(api))).toSucceed();
                expect(await io_utils.noThrow(selectRole.grantTo(api, role.roleid, false))).toSucceed();
                expect(await io_utils.noThrow(role.grantTo(api, grantee, false))).toSucceed();
            }

            const quotedUser = grantee.replace(/'/g, "''");
            const accessSql =
                "select a.systemname, a.has_required_permissions, a.select_permissiontype, a.passthrough_permissiontype " +
                "from mamori.mamorisys.security.granted_ds_access_v2('" + quotedUser + "') a";
            assertRequiredPermissions(await readRows(api, accessSql), 'granted_ds_access_v2', datasources);

            const catalogSql =
                "select systemname, has_required_permissions from SYS.GRANTED_DATASOURCE_ACCESS('" + quotedUser + "')";
            assertRequiredPermissions(await readRows(api, catalogSql), 'SYS.GRANTED_DATASOURCE_ACCESS', datasources);

            const userApi = new MamoriService(host, INSECURE);
            await userApi.login(grantee, granteepw);
            try {
                const websql = await readRows(userApi, 'select systemname from SYS.WEBSQL_DATASOURCES');
                const seen = new Set(websql.map(row => String(field(row, 'systemname') || '').toLowerCase()));
                const missing = datasources.map(ds => ds.name).filter(name => !seen.has(name.toLowerCase()));
                expect(websql.length).toBe(datasources.length);
                expect(missing).toEqual([]);
            } finally {
                await userApi.logout();
            }
        } finally {
            // Left in place so the user, roles, and datasources can be queried after a failure.
            // await cleanup(datasources, roleNames);
            // await io_utils.ignoreError(api.delete_user(grantee));
        }
    }, 600000);

    async function clusterNodes(): Promise<any[]> {
        const resp: any = await io_utils.noThrow(api.select('call cluster_nodes()'));
        return Array.isArray(resp) ? resp : [];
    }

    async function waitForDatasource(name: string, cluster: any[]) {
        let counter = 20;
        while (counter > 0) {
            const results = await io_utils.noThrow(io_datasource.Datasource.read(api, name));
            if (results && results.available === 'true') {
                if (cluster.length <= 1 || Number(results.available_count) === cluster.length) {
                    return results;
                }
            }
            await sleep(1000);
            counter--;
        }
        return null;
    }

    async function readRows(session: MamoriService, sql: string): Promise<any[]> {
        const result = await selectQuery(session, sql);
        if (result && result.errors) {
            throw new Error(result.message || JSON.stringify(result));
        }
        if (!Array.isArray(result)) {
            throw new Error('Expected rows from ' + sql + ' but got ' + JSON.stringify(result).slice(0, 500));
        }
        return result;
    }

    function field(row: any, name: string): any {
        const want = name.toLowerCase();
        for (const key of Object.keys(row || {})) {
            if (key.toLowerCase() === want) {
                return row[key];
            }
        }
        return undefined;
    }

    function expectGrant(result: any) {
        const rows = result && result.result ? result.result : result;
        const bad = Array.isArray(rows)
            ? rows.filter((entry: any) => String(entry).toLowerCase() !== 'ok')
            : [];
        expect(result).toSucceed();
        if (Array.isArray(rows)) {
            expect(bad).toEqual([]);
        }
    }

    function isTrue(value: any): boolean {
        return value === true || value === 1 || ['true', 't', '1'].indexOf(String(value).toLowerCase()) >= 0;
    }

    function assertRequiredPermissions(rows: any[], label: string, datasources: io_datasource.Datasource[]) {
        const byName = new Map<string, any[]>();
        for (const row of rows) {
            const name = String(field(row, 'systemname') || '').toLowerCase();
            if (!byName.has(name)) {
                byName.set(name, []);
            }
            byName.get(name)!.push(row);
        }

        const expectedRows = datasources.length;
        const problems: string[] = [];
        if (rows.length !== expectedRows) {
            problems.push(label + ' returned ' + rows.length + ' rows, expected ' + expectedRows);
        }
        for (const ds of datasources) {
            const matches = byName.get(ds.name.toLowerCase()) || [];
            const denied = matches.filter(row => !isTrue(field(row, 'has_required_permissions')));
            if (matches.length !== 1) {
                problems.push(ds.name + ' returned ' + matches.length + ' rows from ' + label + ', expected 1');
                continue;
            }
            if (denied.length > 0) {
                problems.push(ds.name + ' has_required_permissions is not true in ' + label);
            }
        }
        expect(problems).toEqual([]);
    }

    async function cleanup(datasources: io_datasource.Datasource[], roleNames: string[]) {
        await io_utils.ignoreError(api.delete_user(grantee));
        for (let i = 0; i < roleNames.length; i++) {
            const roleName = roleNames[i];
            const ds = datasources[i];
            await io_utils.ignoreError(ds.removeCredential(api, roleName));
            await io_utils.ignoreError(io_db_credential.DBCredential.deleteByName(api, ds.name, dbUsername, '@'));
            await io_utils.ignoreError(api.select('DROP ROLE "' + roleName.replace(/"/g, '""') + '" CASCADE'));
            await io_utils.ignoreError(new io_role.Role(roleName).delete(api, true));
        }
        await io_utils.ignoreError(api.select('DROP ROLE "' + selectRoleName.replace(/"/g, '""') + '" CASCADE'));
        await io_utils.ignoreError(new io_role.Role(selectRoleName).delete(api, true));
        for (const ds of datasources) {
            await io_utils.ignoreError(ds.delete(api));
        }
    }

});
