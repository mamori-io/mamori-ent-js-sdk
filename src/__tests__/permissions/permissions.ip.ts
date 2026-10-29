import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
// Jest copies .local_env.json over the process environment, so a local server is selected with MAMORI_LOCAL_*.
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function ipNamesOf(rows: any): string[] {
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row) => String(row.name || row.NAME || '').toLowerCase());
}

function createIpResourceSql(name: string, cidr: string): string {
    return "create ip resource \"" + name + "\" " + cidr;
}

async function ipResourceRows(api: MamoriService, name: string): Promise<any[]> {
    let rows = await io_utils.noThrow(api.select(
        "select name from SYS.IP_RESOURCES where lower(name) = lower('" + name + "')"));
    return Array.isArray(rows) ? rows : [];
}

async function ipResourceExists(api: MamoriService, name: string): Promise<boolean> {
    return ipNamesOf(await ipResourceRows(api, name)).includes(name.toLowerCase());
}

describe("ip resource access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_ip_perm_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let fixture = "test_ip_fix_" + testbatch;
    let created = "test_ip_new_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.select("drop ip resource \"" + fixture + "\""));
        await io_utils.ignoreError(api.select("drop ip resource \"" + created + "\""));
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
        let made = await io_utils.noThrow(api.select(createIpResourceSql(fixture, "127.0.0.1/32")));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("ip resource fixture create failed: " + JSON.stringify(made));
        }
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("drop ip resource \"" + fixture + "\""));
        await io_utils.ignoreError(api.select("drop ip resource \"" + created + "\""));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted ip resource permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not an ip resource permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access ip resources' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access ip resources' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access ip resources to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access ip resources from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage ip resources' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage ip resources' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage ip resources to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage ip resources from " + grantee));
    });

    test('access ip resources sees other resources and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access ip resources' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

        let rows = await io_utils.noThrow(granteeApi.select("select name from SYS.IP_RESOURCES"));
        expect(rows).toSucceed();
        expect(ipNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(createIpResourceSql(created, "127.0.0.1/32")));
        expect(createdResult).not.toSucceed();
        expect(await ipResourceExists(api, created)).toBe(false);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access ip resources' from " + grantee));
    });

    test('manage ip resources can create, alter, and drop a resource but cannot grant ip usage', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage ip resources' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        expect(await io_utils.noThrow(granteeApi.select(createIpResourceSql(created, "127.0.0.1/32")))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select(
            "alter ip resource \"" + created + "\" set 127.0.0.2/32"))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select("drop ip resource \"" + created + "\""))).toSucceed();

        let granted = await io_utils.noThrow(granteeApi.select(
            "grant ip usage on " + fixture + " to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage ip resources' from " + grantee));
    });

});
