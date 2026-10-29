import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
// Jest copies .local_env.json over the process environment, so a local server is selected with MAMORI_LOCAL_*.
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function roleNamesOf(rows: any): string[] {
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row) => String(row.roleid || row.ROLEID || '').toLowerCase());
}

describe("role access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_role_perm_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let created = "test_role_new_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.select("drop role " + created));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.create_user({
            username: grantee,
            password: granteepw,
            fullname: grantee,
            identified_by: "password",
            email: "test@test.test"
        }).catch(e => {
            fail(io_utils.handleAPIException(e));
        });
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("drop role " + created));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted role permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not a role permission' to " + grantee));
        expect(bogus).not.toSucceed();

        let access = await io_utils.noThrow(api.select("grant 'access roles' to " + grantee));
        expect(access).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access roles' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access roles to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access roles from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage roles' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage roles' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage roles to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage roles from " + grantee));
    });

    test('access roles sees other roles and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access roles' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

        let rows = await io_utils.noThrow(granteeApi.select(
            "select roleid from SYS.SYSROLES where lower(isdef) = 'y'"));
        expect(rows).toSucceed();
        let names = roleNamesOf(rows);
        expect(names).toContain("mamori_admin");

        let createdResult = await io_utils.noThrow(granteeApi.select("create role " + created));
        expect(createdResult).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access roles' from " + grantee));
    });

    test('manage roles can create and drop a role but cannot grant one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage roles' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        expect(await io_utils.noThrow(granteeApi.select("create role " + created))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select("drop role " + created))).toSucceed();

        let granted = await io_utils.noThrow(granteeApi.select("grant mamori_admin to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage roles' from " + grantee));
    });

});
