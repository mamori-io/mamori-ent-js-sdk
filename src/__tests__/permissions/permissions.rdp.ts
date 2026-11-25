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

function rdpNamesOf(rows: any): string[] {
    return namesOf(rows, 'name', 'NAME');
}

function rdpDetails(hostname: string): string {
    return "'{\"_protocol\":\"rdp\",\"hostname\":\"" + hostname + "\",\"username\":\"user\"}'";
}

function addRemoteDesktopSql(name: string): string {
    return "call add_remote_desktop('" + name + "', " + rdpDetails("127.0.0.1") + ")";
}

async function remoteDesktopRows(api: MamoriService, name: string): Promise<any[]> {
    let rows = await io_utils.noThrow(api.select(
        "select id, name from SYS.REMOTE_DESKTOPS where lower(name) = lower('" + name + "')"));
    return Array.isArray(rows) ? rows : [];
}

async function remoteDesktopExists(api: MamoriService, name: string): Promise<boolean> {
    return rdpNamesOf(await remoteDesktopRows(api, name)).includes(name.toLowerCase());
}

async function remoteDesktopId(api: MamoriService, name: string): Promise<number> {
    let rows = await remoteDesktopRows(api, name);
    let row = rows.find((item) => String(item.name || item.NAME || '').toLowerCase() === name.toLowerCase());
    let id = row && (row.id || row.ID);
    if (id === undefined || id === null) {
        throw new Error("remote desktop id missing for " + name);
    }
    return Number(id);
}

describe("remote desktop access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_rdp_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_rdp_fix_" + testbatch;
    let created = "test_rdp_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select("call delete_remote_desktop('" + fixture + "')"));
        await io_utils.ignoreError(api.select("call delete_remote_desktop('" + created + "')"));
        await createGranteeUser(api, grantee, granteepw);
        let made = await io_utils.noThrow(api.select(addRemoteDesktopSql(fixture)));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("remote desktop fixture create failed: " + JSON.stringify(made));
        }
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("call delete_remote_desktop('" + fixture + "')"));
        await io_utils.ignoreError(api.select("call delete_remote_desktop('" + created + "')"));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted remote desktop permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeAccessManage(api, "remote desktops", grantee, {
            bogusLabel: "not a remote desktop permission",
        });
    });

    test('access remote desktops sees other desktops and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access remote desktops' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select("select name from SYS.REMOTE_DESKTOPS"));
        expect(rows).toSucceed();
        expect(rdpNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(addRemoteDesktopSql(created)));
        expect(createdResult).not.toSucceed();
        expect(await remoteDesktopExists(api, created)).toBe(false);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access remote desktops' from " + grantee));
    });

    test('manage remote desktops can add, update, and delete a desktop but cannot grant rdp', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage remote desktops' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let made = await io_utils.noThrow(granteeApi.select(addRemoteDesktopSql(created)));
        expect(made).toSucceed();
        let id = await remoteDesktopId(granteeApi, created);
        expect(await io_utils.noThrow(granteeApi.select(
            "call update_remote_desktop(" + id + ", '" + created + "', " + rdpDetails("127.0.0.2") + ")"))).toSucceed();
        expect(await io_utils.noThrow(granteeApi.select("call delete_remote_desktop('" + created + "')"))).toSucceed();

        let granted = await io_utils.noThrow(granteeApi.select(
            "grant rdp on " + fixture + " to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage remote desktops' from " + grantee));
    });

});
