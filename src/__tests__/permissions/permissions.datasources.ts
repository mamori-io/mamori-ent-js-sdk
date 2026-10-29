import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
// Jest copies .local_env.json over the process environment, so a local server is selected with MAMORI_LOCAL_*.
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function datasourceNamesOf(rows: any): string[] {
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row) => String(row.systemname || row.SYSTEMNAME || row.name || row.NAME || '').toLowerCase());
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
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let fixture = "test_ds_fix_" + testbatch;
    let created = "test_ds_new_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.select("drop datasource " + fixture));
        await io_utils.ignoreError(api.select("drop datasource " + created));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.create_user({
            username: grantee,
            password: granteepw,
            fullname: grantee,
            identified_by: "password",
            email: "test@test.test"
        }).catch(e => {
            throw new Error(io_utils.handleAPIException(e));
        });
        await expectDatasourceCreated(api, fixture);
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("drop datasource " + fixture));
        await io_utils.ignoreError(api.select("drop datasource " + created));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted datasource permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not a datasource permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access datasources' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access datasources' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access datasources to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access datasources from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage datasources' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage datasources' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage datasources to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage datasources from " + grantee));
    });

    test('access datasources sees other datasources and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access datasources' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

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

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        await expectDatasourceCreated(granteeApi, created);
        expect(await io_utils.noThrow(granteeApi.select("drop datasource " + created))).toSucceed();

        let granted = await io_utils.noThrow(granteeApi.select(
            "grant credential usage on " + fixture + " to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage datasources' from " + grantee));
    });

});
