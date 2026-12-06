import { MamoriService } from '../../api';
import * as https from 'https';
import { handleAPIException, noThrow, ignoreError } from '../../utils';
import { MamoriPermission, MAMORI_PERMISSION } from '../../permission';
import '../../__utility__/jest/error_matcher'

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_PASSWORD || '';

const INSECURE = new https.Agent({ rejectUnauthorized: false });

/** Key SYS views exercised across SDK suites (permissions, PAM, policy, system). */
const KEY_SYS_VIEWS = [
    'DUAL',
    'USERS',
    'ALL_USERS',
    'PERMISSIONS',
    'CONNECTIONS',
    'QUERIES',
    'DATASOURCES',
    'SYSREMOTESYSTEMS',
    'IP_RESOURCES',
    'SSH_LOGINS',
    'REMOTE_DESKTOPS',
    'HTTP_RESOURCES',
    'SECRETS',
    'CREDENTIALS',
    'SYSROLES',
    'TAGS',
    'PROCEDURES',
];

function quoteIdent(value: string): string {
    return String(value).replace(/'/g, "''");
}

describe("mamori catalog tests", () => {

    let api: MamoriService;
    let apiAsAPIUser: MamoriService;
    let grantee = "t_user_catalog" + testbatch;
    let granteepw = "J{J'vpKs!$nW6(6A,4!@34#12_vdQ'}D" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await ignoreError(api.delete_user(grantee));
        await api.create_user({
            username: grantee,
            password: granteepw,
            fullname: grantee,
            identified_by: "password",
            email: "test@test.test"
        }).catch(e => {
            fail(handleAPIException(e));
        })

        apiAsAPIUser = new MamoriService(host, INSECURE);
        await apiAsAPIUser.login(grantee, granteepw);
    });

    afterAll(async () => {
        await apiAsAPIUser.logout();
        await api.delete_user(grantee);
        await api.logout();
    });

    test('catalog 01', async () => {
        //Select from the connection log
        let sql = "select * from SYS.CONNECTIONS where login_username !='" + grantee + "' limit 10";
        let r = await noThrow(apiAsAPIUser.select(sql));
        expect(r.length).toBe(0);
        //

        let perm = new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee);

        await noThrow(perm.grant(api));

        let r2 = await noThrow(apiAsAPIUser.select(sql));
        expect(r2.length).toBeGreaterThan(0);

        await noThrow(perm.revoke(api));
    });

    test('catalog 02', async () => {
        //Select from the connection log
        let sql = "select * from SYS.QUERIES where userid !='" + grantee + "' limit 10";
        let r = await noThrow(apiAsAPIUser.select(sql));
        expect(r).toSucceed();
        expect(r.length).toBe(0);

        let perm = new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee);

        await noThrow(perm.grant(api));

        let r2 = await noThrow(apiAsAPIUser.select(sql));
        expect(r2.length).toBeGreaterThan(0);

        await noThrow(perm.revoke(api));
    });

    test('catalog 03', async () => {
        //Select from the connection log
        let sql = "select b.* from SYS.QUERIES a join SYS.QUERY_PLANS b on a.ssid = b.ssid and a.query_id = b.query_id and a.userid !='" + grantee + "' limit 10";
        let r = await noThrow(apiAsAPIUser.select(sql));
        expect(r.length).toBe(0);

        let perm = new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee);

        await noThrow(perm.grant(api));

        let r2 = await noThrow(apiAsAPIUser.select(sql));
        expect(r2.length).toBeGreaterThan(0);

        await noThrow(perm.revoke(api));
    });

    test('catalog 04', async () => {
        let sql = "select a.*  from sys.TCP_CONNECTION_LOG a join SYS.CONNECTIONS b on a.connection_id = b.id" +
            " and b.login_username !='" + grantee + "' limit 10";
        let r = await noThrow(apiAsAPIUser.select(sql));
        expect(r.length).toBe(0);

        let perm = new MamoriPermission()
            .permission(MAMORI_PERMISSION.VIEW_ALL_USER_LOGS)
            .grantee(grantee);

        await noThrow(perm.grant(api));
        //RUN AS ADMIN
        let r1 = await noThrow(api.select(sql));
        //RUN AS GRANTEE
        let r2 = await noThrow(apiAsAPIUser.select(sql));
        expect(r2.length).toBe(r1.length);
        await noThrow(perm.revoke(api));
    });

    test('admin can select * from key SYS views', async () => {
        for (const view of KEY_SYS_VIEWS) {
            let r = await noThrow(api.select("select * from SYS." + view + " limit 5"));
            expect(r).toSucceed();
            expect(Array.isArray(r)).toBe(true);
        }
    });

    test('admin sees other principals in identity SYS views', async () => {
        let users = await noThrow(api.select(
            "select username from SYS.USERS where lower(username) <> lower(current_user) limit 10"));
        expect(users).toSucceed();
        expect(users.length).toBeGreaterThan(0);

        let allUsers = await noThrow(api.select(
            "select username from SYS.ALL_USERS where lower(username) <> lower(current_user) limit 10"));
        expect(allUsers).toSucceed();
        expect(allUsers.length).toBeGreaterThan(0);

        let perms = await noThrow(api.select(
            "select grantee from SYS.PERMISSIONS where lower(grantee) <> lower(current_user) limit 10"));
        expect(perms).toSucceed();
        expect(perms.length).toBeGreaterThan(0);

        let connections = await noThrow(api.select(
            "select login_username from SYS.CONNECTIONS where lower(login_username) <> lower(current_user) limit 10"));
        expect(connections).toSucceed();
        // Other sessions may or may not exist; query must not error.
        expect(Array.isArray(connections)).toBe(true);
    });

    test('plain user SYS.USERS is self-only', async () => {
        let selfRows = await noThrow(apiAsAPIUser.select("select username from SYS.USERS"));
        expect(selfRows).toSucceed();
        expect(Array.isArray(selfRows)).toBe(true);
        expect(selfRows.length).toBe(1);
        let selfName = String(selfRows[0].username || selfRows[0].USERNAME || '').toLowerCase();
        expect(selfName).toBe(grantee.toLowerCase());

        let others = await noThrow(apiAsAPIUser.select(
            "select username from SYS.USERS where lower(username) <> lower(current_user)"));
        expect(others).toSucceed();
        expect(others.length).toBe(0);

        let allOthers = await noThrow(apiAsAPIUser.select(
            "select username from SYS.ALL_USERS where lower(username) <> lower(current_user)"));
        expect(allOthers).toSucceed();
        expect(allOthers.length).toBe(0);
    });

    test('MAMORI SECURITY CATALOG elevates SYS.USERS and SYS.ALL_USERS', async () => {
        let before = await noThrow(apiAsAPIUser.select(
            "select username from SYS.USERS where lower(username) <> lower('" + quoteIdent(grantee) + "') limit 10"));
        expect(before).toSucceed();
        expect(before.length).toBe(0);

        let perm = new MamoriPermission()
            .permission(MAMORI_PERMISSION.MAMORI_SECURITY_CATALOG)
            .grantee(grantee);
        await noThrow(perm.grant(api));
        try {
            let after = await noThrow(apiAsAPIUser.select(
                "select username from SYS.USERS where lower(username) <> lower('" + quoteIdent(grantee) + "') limit 10"));
            expect(after).toSucceed();
            expect(after.length).toBeGreaterThan(0);

            let allUsers = await noThrow(apiAsAPIUser.select(
                "select username from SYS.ALL_USERS where lower(username) <> lower('" + quoteIdent(grantee) + "') limit 10"));
            expect(allUsers).toSucceed();
            expect(allUsers.length).toBeGreaterThan(0);
        } finally {
            await noThrow(perm.revoke(api));
        }
    });

    test('MAMORI CATALOG elevates resource SYS views', async () => {
        let beforeRemote = await noThrow(apiAsAPIUser.select("select count(*) as c from SYS.SYSREMOTESYSTEMS"));
        expect(beforeRemote).toSucceed();
        let beforeCount = Number(beforeRemote[0].c ?? beforeRemote[0].C ?? 0);
        expect(beforeCount).toBe(0);

        let adminDs = await noThrow(api.select("select count(*) as c from SYS.DATASOURCES"));
        expect(adminDs).toSucceed();
        let adminDsCount = Number(adminDs[0].c ?? adminDs[0].C ?? 0);

        let perm = new MamoriPermission()
            .permission(MAMORI_PERMISSION.MAMORI_CATALOG)
            .grantee(grantee);
        await noThrow(perm.grant(api));
        try {
            let afterRemote = await noThrow(apiAsAPIUser.select("select count(*) as c from SYS.SYSREMOTESYSTEMS"));
            expect(afterRemote).toSucceed();
            expect(Number(afterRemote[0].c ?? afterRemote[0].C ?? 0)).toBeGreaterThan(0);

            let afterDs = await noThrow(apiAsAPIUser.select("select count(*) as c from SYS.DATASOURCES"));
            expect(afterDs).toSucceed();
            expect(Number(afterDs[0].c ?? afterDs[0].C ?? 0)).toBe(adminDsCount);

            // Catalog must not unlock the full user directory
            let others = await noThrow(apiAsAPIUser.select(
                "select username from SYS.USERS where lower(username) <> lower(current_user)"));
            expect(others).toSucceed();
            expect(others.length).toBe(0);
        } finally {
            await noThrow(perm.revoke(api));
        }
    });

    test('plain user can select key resource SYS views without error', async () => {
        const resourceViews = [
            'DATASOURCES',
            'IP_RESOURCES',
            'SSH_LOGINS',
            'REMOTE_DESKTOPS',
            'HTTP_RESOURCES',
            'SECRETS',
            'CREDENTIALS',
            'SYSREMOTESYSTEMS',
        ];
        for (const view of resourceViews) {
            let r = await noThrow(apiAsAPIUser.select("select * from SYS." + view + " limit 5"));
            if (!Array.isArray(r) || (r as any).errors === true || (r as any).error === true) {
                const msg = (r as any)?.response?.data?.message
                    || (r as any)?.message
                    || JSON.stringify(r);
                throw new Error("SYS." + view + " failed for plain user: " + String(msg).slice(0, 500));
            }
            expect(Array.isArray(r)).toBe(true);
        }
    });
});
