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

function sshNamesOf(rows: any): string[] {
    return namesOf(rows, 'name', 'NAME');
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
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_ssh_fix_" + testbatch;
    let created = "test_ssh_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select("call delete_ssh_login('" + fixture + "')"));
        await io_utils.ignoreError(api.select("call delete_ssh_login('" + created + "')"));
        await createGranteeUser(api, grantee, granteepw);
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
        await grantRevokeAccessManage(api, "ssh logins", grantee, {
            bogusLabel: "not an ssh login permission",
        });
    });

    test('access ssh logins sees other logins and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access ssh logins' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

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

        let granteeApi = await loginAs(grantee, granteepw);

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
