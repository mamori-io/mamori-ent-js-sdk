import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
// Jest copies .local_env.json over the process environment, so a local server is selected with MAMORI_LOCAL_*.
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function namesOf(rows: any): string[] {
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row) => String(row.username || row.USERNAME || '').toLowerCase());
}

describe("user access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_user_perm_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let created = "test_user_perm_new_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.delete_user(created));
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
        await io_utils.ignoreError(api.delete_user(created));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted user permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not a user permission' to " + grantee));
        expect(bogus).not.toSucceed();

        let access = await io_utils.noThrow(api.select("grant 'access users' to " + grantee));
        expect(access).toSucceed();

        let revoked = await io_utils.noThrow(api.select("revoke 'access users' from " + grantee));
        expect(revoked).toSucceed();

        let manage = await io_utils.noThrow(api.select("grant 'manage users' to " + grantee));
        expect(manage).toSucceed();

        await io_utils.noThrow(api.select("revoke 'manage users' from " + grantee));
    });

    test('access users sees other users and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access users' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

        let rows = await io_utils.noThrow(granteeApi.select("select username from SYS.USERS"));
        expect(rows).toSucceed();
        let names = namesOf(rows);
        expect(names).toContain(grantee.toLowerCase());
        expect(names.some((name) => name && name !== grantee.toLowerCase())).toBe(true);

        let createdResult = await io_utils.noThrow(granteeApi.select(
            "create user " + created + " identified by 'T3st!234567890'"));
        expect(createdResult).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access users' from " + grantee));
    });

    test('manage users can create and drop another user', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage users' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        expect(await io_utils.noThrow(granteeApi.select(
            "create user " + created + " identified by 'T3st!234567890'"))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select("drop user " + created))).toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage users' from " + grantee));
    });

});
