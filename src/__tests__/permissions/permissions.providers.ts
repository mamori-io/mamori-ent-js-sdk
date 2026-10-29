import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
// Jest copies .local_env.json over the process environment, so a local server is selected with MAMORI_LOCAL_*.
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function providerNamesOf(rows: any): string[] {
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row) => String(row.provider_name || row.PROVIDER_NAME || '').toLowerCase());
}

function failureText(response: any): string {
    if (!response) {
        return '';
    }
    if (response.response && response.response.data && response.response.data.message) {
        return String(response.response.data.message);
    }
    if (Array.isArray(response.result)) {
        return String(response.result[0] || '');
    }
    return String(response.message || JSON.stringify(response));
}

function createProviderSql(name: string): string {
    return "add authentication provider '" + name + "' of type service options (allowed_ip '10.0.0.1')";
}

function alterProviderSql(name: string): string {
    return "alter authentication provider '" + name + "' options (allowed_ip '127.0.0.1')";
}

function dropProviderSql(name: string): string {
    return "drop authentication provider '" + name + "'";
}

async function providerRows(api: MamoriService, name: string): Promise<any[]> {
    let rows = await io_utils.noThrow(api.select(
        "select provider_name from SYS.AUTHENTICATION_PROVIDERS where lower(provider_name) = lower('" + name + "')"));
    return Array.isArray(rows) ? rows : [];
}

describe("provider access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_provider_perm_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let fixture = "test_provider_fix_" + testbatch;
    let created = "test_provider_new_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.select(dropProviderSql(fixture)));
        await io_utils.ignoreError(api.select(dropProviderSql(created)));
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
        let made = await io_utils.noThrow(api.select(createProviderSql(fixture)));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("provider fixture create failed: " + JSON.stringify(made));
        }
        let rows = await providerRows(api, fixture);
        if (rows.length !== 1) {
            throw new Error("provider fixture was not visible in SYS.AUTHENTICATION_PROVIDERS: " + JSON.stringify(rows));
        }
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select(dropProviderSql(fixture)));
        await io_utils.ignoreError(api.select(dropProviderSql(created)));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted provider permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not a provider permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access providers' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access providers' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access providers to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access providers from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage providers' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage providers' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage providers to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage providers from " + grantee));
    });

    test('access providers sees other providers and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access providers' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

        let rows = await io_utils.noThrow(granteeApi.select("select provider_name from SYS.AUTHENTICATION_PROVIDERS"));
        expect(rows).toSucceed();
        expect(providerNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(createProviderSql(created)));
        expect(createdResult).not.toSucceed();
        expect(failureText(createdResult)).toContain("SET SYSTEM PROPERTY");
        expect(await providerRows(api, created)).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access providers' from " + grantee));
    });

    test('manage providers can create, alter, and drop a provider but cannot set the default', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage providers' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        expect(await io_utils.noThrow(granteeApi.select(createProviderSql(created)))).toSucceed();
        expect((await providerRows(api, created)).length).toBe(1);

        expect(await io_utils.noThrow(granteeApi.select(alterProviderSql(created)))).toSucceed();
        expect((await providerRows(api, created)).length).toBe(1);

        expect(await io_utils.noThrow(granteeApi.select(dropProviderSql(created)))).toSucceed();
        expect(await providerRows(api, created)).toEqual([]);

        let defaulted = await io_utils.noThrow(granteeApi.select("set default authentication provider none"));
        expect(defaulted).not.toSucceed();
        expect(failureText(defaulted)).toContain("SET DEFAULT AUTHENTICATION PROVIDER");

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage providers' from " + grantee));
    });

});
