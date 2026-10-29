import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
// Jest copies .local_env.json over the process environment, so a local server is selected with MAMORI_LOCAL_*.
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function sshNamesOf(rows: any): string[] {
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row) => String(row.name || row.NAME || '').toLowerCase());
}

function addSshLoginSql(name: string): string {
    return "call add_ssh_login('" + name + "', 'ssh://user@127.0.0.1', null, '', '', '30')";
}

async function sshLoginRows(api: MamoriService, name: string): Promise<any[]> {
    let rows = await io_utils.noThrow(api.select(
        "select id, name from SYS.SSH_LOGINS where lower(name) = lower('" + name + "')"));
    return Array.isArray(rows) ? rows : [];
}

async function sshLoginExists(api: MamoriService, name: string): Promise<boolean> {
    return sshNamesOf(await sshLoginRows(api, name)).includes(name.toLowerCase());
}

async function sshLoginId(api: MamoriService, name: string): Promise<number> {
    let rows = await sshLoginRows(api, name);
    let row = rows.find((item) => String(item.name || item.NAME || '').toLowerCase() === name.toLowerCase());
    let id = row && (row.id || row.ID);
    if (id === undefined || id === null) {
        throw new Error("ssh login id missing for " + name);
    }
    return Number(id);
}

describe("ssh login access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_ssh_perm_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let fixture = "test_ssh_fix_" + testbatch;
    let created = "test_ssh_new_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.select("call delete_ssh_login('" + fixture + "')"));
        await io_utils.ignoreError(api.select("call delete_ssh_login('" + created + "')"));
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
        let made = await io_utils.noThrow(api.select(addSshLoginSql(fixture)));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("ssh login fixture create failed: " + JSON.stringify(made));
        }
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("call delete_ssh_login('" + fixture + "')"));
        await io_utils.ignoreError(api.select("call delete_ssh_login('" + created + "')"));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted ssh login permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not an ssh login permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access ssh logins' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access ssh logins' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access ssh logins to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access ssh logins from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage ssh logins' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage ssh logins' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage ssh logins to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage ssh logins from " + grantee));
    });

    test('access ssh logins sees other logins and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access ssh logins' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

        let rows = await io_utils.noThrow(granteeApi.select("select name from SYS.SSH_LOGINS"));
        expect(rows).toSucceed();
        expect(sshNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(addSshLoginSql(created)));
        expect(createdResult).not.toSucceed();
        expect(await sshLoginExists(api, created)).toBe(false);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access ssh logins' from " + grantee));
    });

    test('manage ssh logins can add, update, and delete a login but cannot grant ssh', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage ssh logins' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        let made = await io_utils.noThrow(granteeApi.select(addSshLoginSql(created)));
        expect(made).toSucceed();
        let id = await sshLoginId(granteeApi, created);
        expect(await io_utils.noThrow(granteeApi.select(
            "call update_ssh_login(" + id + ", '" + created + "', 'ssh://user@127.0.0.1:2222', null, '', '', '30')"))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select("call delete_ssh_login('" + created + "')"))).toSucceed();

        let granted = await io_utils.noThrow(granteeApi.select(
            "grant ssh on " + fixture + " to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage ssh logins' from " + grantee));
    });

});
