import { MamoriService, io_utils } from '../../api';
import { MamoriPermission, MAMORI_PERMISSION } from '../../permission';
import {
    adminLogin,
    createGranteeUser,
    loginAs,
    rowField,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';
import * as fs from 'fs';

// #region agent log
const DEBUG_LOG = '/vagrant/dm/.cursor/debug-a9b705.log';
function agentLog(hypothesisId: string, location: string, message: string, data: any) {
    const payload = {
        sessionId: 'a9b705',
        runId: process.env.DEBUG_RUN_ID || 'post-fix',
        hypothesisId,
        location,
        message,
        data,
        timestamp: Date.now(),
    };
    try {
        fs.appendFileSync(DEBUG_LOG, JSON.stringify(payload) + '\n');
    } catch (_e) { /* ignore */ }
    fetch('http://localhost:7717/ingest/d9613878-9a76-46e3-9c79-0350bdc432a9', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': 'a9b705' },
        body: JSON.stringify(payload),
    }).catch(() => {});
}
// #endregion

/**
 * MAMORI SECURITY CATALOG: read-only view of users, roles, grants, authentication,
 * security policies, server properties and audit.
 * MAMORI CATALOG: read-only view of resources and the things that govern requests for them.
 * The two must not overlap.
 */

/** Views that belong to MAMORI CATALOG (resources and request governance). */
const RESOURCE_VIEWS = [
    "SYSREMOTESYSTEMS",
    "ALL_RESOURCE_GRANTS",
    "RESOURCE_GROUPS",
    "SECRETS",
    "SCRIPTS",
    "SCRIPT_FLOWS",
    "IP_RESOURCES",
    "DATASOURCES",
    "SSH_LOGINS",
    "REMOTE_DESKTOPS",
    "HTTP_RESOURCES",
    "CREDENTIALS",
];

/** Views that belong to MAMORI SECURITY CATALOG (identity, security, audit). */
const SECURITY_VIEWS = ["USERS", "ALL_USERS"];

async function viewCount(client: MamoriService, view: string): Promise<number> {
    let rows = await io_utils.noThrow(client.select("select count(*) as c from SYS." + view));
    if (!Array.isArray(rows)) {
        throw new Error("count of SYS." + view + " failed: " + JSON.stringify(rows));
    }
    return Number(rowField(rows[0], "c"));
}

async function counts(client: MamoriService, views: string[]): Promise<{ [view: string]: number }> {
    let result: { [view: string]: number } = {};
    for (const view of views) {
        result[view] = await viewCount(client, view);
    }
    return result;
}

describe("catalog permission split", () => {
    let api: MamoriService;
    let securityOnly = "test_sec_cat_" + testbatch;
    let catalogOnly = "test_res_cat_" + testbatch;
    let both = "test_both_cat_" + testbatch;
    let pw = DEFAULT_GRANTEE_PASSWORD;

    let adminResource: { [view: string]: number };
    let adminSecurity: { [view: string]: number };

    async function grant(user: string, permission: MAMORI_PERMISSION) {
        let result = await io_utils.noThrow(new MamoriPermission().permission(permission).grantee(user).grant(api));
        expect(result.errors).toBe(false);
    }

    beforeAll(async () => {
        api = await adminLogin();
        for (const user of [securityOnly, catalogOnly, both]) {
            await createGranteeUser(api, user, pw);
        }
        await grant(securityOnly, MAMORI_PERMISSION.MAMORI_SECURITY_CATALOG);
        await grant(catalogOnly, MAMORI_PERMISSION.MAMORI_CATALOG);
        await grant(both, MAMORI_PERMISSION.MAMORI_SECURITY_CATALOG);
        await grant(both, MAMORI_PERMISSION.MAMORI_CATALOG);

        adminResource = await counts(api, RESOURCE_VIEWS);
        adminSecurity = await counts(api, SECURITY_VIEWS);
    });

    afterAll(async () => {
        for (const user of [securityOnly, catalogOnly, both]) {
            await io_utils.ignoreError(api.select("revoke mamori catalog from " + user));
            await io_utils.ignoreError(api.select("revoke mamori security catalog from " + user));
            await io_utils.ignoreError(api.delete_user(user));
        }
        await api.logout();
    });

    test('the two permissions are independent', async () => {
        let client = await loginAs(catalogOnly, pw);
        let privs = JSON.stringify(await client.select("CALL SYSCS_UTIL.USER_PRIVILEGES(current_user)")).toUpperCase();
        await io_utils.ignoreError(client.logout());
        expect(privs).toContain("MAMORI CATALOG");
        expect(privs).not.toContain("MAMORI SECURITY CATALOG");
    });

    test('MAMORI CATALOG reads every resource view and no identity view', async () => {
        let client = await loginAs(catalogOnly, pw);
        try {
            let resource = await counts(client, RESOURCE_VIEWS);
            for (const view of RESOURCE_VIEWS) {
                expect(resource[view]).toBe(adminResource[view]);
            }

            // #region agent log
            let security: { [view: string]: number } = {};
            for (const view of SECURITY_VIEWS) {
                try {
                    security[view] = await viewCount(client, view);
                    agentLog('H7', 'permissions.catalog-split.ts:catalog-identity-ok', 'catalogOnly identity view ok', {
                        view,
                        count: security[view],
                        adminCount: adminSecurity[view],
                    });
                } catch (err: any) {
                    agentLog('H7', 'permissions.catalog-split.ts:catalog-identity-fail', 'catalogOnly identity view failed', {
                        view,
                        adminCount: adminSecurity[view],
                        error: String(err && err.message ? err.message : err).slice(0, 500),
                    });
                    throw err;
                }
            }
            agentLog('H7', 'permissions.catalog-split.ts:catalog-identity', 'catalogOnly vs admin identity counts', {
                adminSecurity,
                catalogSecurity: security,
                usersEqual: security['USERS'] === adminSecurity['USERS'],
                allUsersEqual: security['ALL_USERS'] === adminSecurity['ALL_USERS'],
                catalogUser: catalogOnly,
            });
            // #endregion
            // admin and the three test users exist, a user without the security catalog sees only itself
            expect(adminSecurity["USERS"]).toBeGreaterThan(1);
            for (const view of SECURITY_VIEWS) {
                expect(security[view]).toBeLessThan(adminSecurity[view]);
            }
        } finally {
            await io_utils.ignoreError(client.logout());
        }
    });

    test('MAMORI SECURITY CATALOG reads identity views and no resource view', async () => {
        let client = await loginAs(securityOnly, pw);
        try {
            let security = await counts(client, SECURITY_VIEWS);
            for (const view of SECURITY_VIEWS) {
                expect(security[view]).toBe(adminSecurity[view]);
            }

            // #region agent log
            let privRows = await io_utils.noThrow(client.select(
                "select permissiontype, key_name from SYS.PERMISSIONS where lower(grantee)=lower('" + securityOnly + "')"));
            agentLog('H4', 'permissions.catalog-split.ts:security-privs', 'securityOnly stored permissions', {
                types: Array.isArray(privRows)
                    ? privRows.map((r: any) => ({
                        type: String(rowField(r, 'permissiontype') || '').toUpperCase(),
                        key: rowField(r, 'key_name'),
                    }))
                    : privRows,
            });
            let resource: { [view: string]: number } = {};
            for (const view of RESOURCE_VIEWS) {
                try {
                    resource[view] = await viewCount(client, view);
                    agentLog('H3', 'permissions.catalog-split.ts:security-resource', 'securityOnly resource view ok', {
                        view,
                        count: resource[view],
                        adminCount: adminResource[view],
                    });
                } catch (err: any) {
                    agentLog('H3', 'permissions.catalog-split.ts:security-resource-fail', 'securityOnly resource view failed', {
                        view,
                        adminCount: adminResource[view],
                        error: String(err && err.message ? err.message : err).slice(0, 500),
                    });
                    throw err;
                }
            }
            // #endregion
            for (const view of RESOURCE_VIEWS) {
                // a user with no grants of its own sees nothing in these views
                if (adminResource[view] > 0 && !(resource[view] < adminResource[view])) {
                    throw new Error("SYS." + view + ": securityOnly count " + resource[view]
                        + " should be < admin " + adminResource[view]);
                }
            }
            // datasource definitions are never visible without the resource catalog
            expect(resource["SYSREMOTESYSTEMS"]).toBe(0);
        } finally {
            await io_utils.ignoreError(client.logout());
        }
    });

    async function scalar(client: MamoriService, sql: string): Promise<number> {
        let rows = await io_utils.noThrow(client.select(sql));
        if (!Array.isArray(rows)) {
            throw new Error(sql + " failed: " + JSON.stringify(rows));
        }
        return Number(rowField(rows[0], "c"));
    }

    test('MAMORI CATALOG reads tags on resources but not tags on users, roles or db objects', async () => {
        const resourceTypes = "resource_type not in ('user', 'role', 'db_object')";
        let adminTags = await scalar(api, "select count(*) as c from SYS.TAGS");
        let adminResourceAssignments = await scalar(api, "select count(*) as c from SYS.TAG_ASSIGNMENTS where " + resourceTypes);

        let client = await loginAs(catalogOnly, pw);
        try {
            expect(await scalar(client, "select count(*) as c from SYS.TAGS")).toBe(adminTags);
            expect(await scalar(client, "select count(*) as c from SYS.TAG_ASSIGNMENTS where " + resourceTypes)).toBe(adminResourceAssignments);
            expect(await scalar(client, "select count(*) as c from SYS.TAG_ASSIGNMENTS where resource_type in ('user', 'role', 'db_object')")).toBe(0);
        } finally {
            await io_utils.ignoreError(client.logout());
        }

        // MAMORI SECURITY CATALOG keeps reading tags on every object type
        client = await loginAs(securityOnly, pw);
        try {
            let adminAll = await scalar(api, "select count(*) as c from SYS.TAG_ASSIGNMENTS");
            expect(await scalar(client, "select count(*) as c from SYS.TAG_ASSIGNMENTS")).toBe(adminAll);
        } finally {
            await io_utils.ignoreError(client.logout());
        }
    });

    test('MAMORI CATALOG reads datasource option values but never confidential ones', async () => {
        let adminOptions = await scalar(api, "select count(*) as c from SYS.OPTIONSVALUES where commandcategory = 'SYSTEM'");

        let client = await loginAs(catalogOnly, pw);
        try {
            expect(await scalar(client, "select count(*) as c from SYS.OPTIONSVALUES where commandcategory = 'SYSTEM'")).toBe(adminOptions);
            expect(await scalar(client,
                "select count(*) as c from SYS.OPTIONSVALUES where lower(optionnameddl) like '%password%' and currentvalue is not null")).toBe(0);
        } finally {
            await io_utils.ignoreError(client.logout());
        }
    });

    test('both permissions give the union', async () => {
        let client = await loginAs(both, pw);
        try {
            let resource = await counts(client, RESOURCE_VIEWS);
            for (const view of RESOURCE_VIEWS) {
                expect(resource[view]).toBe(adminResource[view]);
            }
            let security = await counts(client, SECURITY_VIEWS);
            for (const view of SECURITY_VIEWS) {
                expect(security[view]).toBe(adminSecurity[view]);
            }
        } finally {
            await io_utils.ignoreError(client.logout());
        }
    });
});
