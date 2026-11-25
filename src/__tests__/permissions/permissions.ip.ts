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

function ipNamesOf(rows: any): string[] {
    return namesOf(rows, 'name', 'NAME');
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
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_ip_fix_" + testbatch;
    let created = "test_ip_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select("drop ip resource \"" + fixture + "\""));
        await io_utils.ignoreError(api.select("drop ip resource \"" + created + "\""));
        await createGranteeUser(api, grantee, granteepw);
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
        await grantRevokeAccessManage(api, "ip resources", grantee, {
            bogusLabel: "not an ip resource permission",
        });
    });

    test('access ip resources sees other resources and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access ip resources' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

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

        let granteeApi = await loginAs(grantee, granteepw);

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
