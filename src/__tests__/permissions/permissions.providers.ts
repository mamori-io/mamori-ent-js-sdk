import { MamoriService, io_utils } from '../../api';
import {
    adminLogin,
    assertAdminPermissionGrant,
    createGranteeUser,
    deleteGranteeUser,
    failureText,
    grantListManageOn,
    grantRevokeListManage,
    loginAs,
    namesOf,
    revokeListManageOn,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';

function providerNamesOf(rows: any): string[] {
    return namesOf(rows, 'provider_name', 'PROVIDER_NAME');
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

describe("provider list and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_provider_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_provider_fix_" + testbatch;
    let created = "test_provider_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select(dropProviderSql(fixture)));
        await io_utils.ignoreError(api.select(dropProviderSql(created)));
        await createGranteeUser(api, grantee, granteepw);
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
        await deleteGranteeUser(api, grantee);
        await api.logout();
    });

    test('quoted and unquoted provider permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeListManage(api, "providers", grantee, {
            bogusLabel: "not a provider permission",
        });
    });

    test('list providers sees other providers and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'list providers' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select("select provider_name from SYS.AUTHENTICATION_PROVIDERS"));
        expect(rows).toSucceed();
        expect(providerNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(createProviderSql(created)));
        expect(createdResult).not.toSucceed();
        expect(failureText(createdResult)).toContain("SET SYSTEM PROPERTY");
        expect(await providerRows(api, created)).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'list providers' from " + grantee));
    });

    test('list providers ON named uses provider_visibility without SOE', async () => {
        expect(await grantListManageOn(api, "list", "providers", fixture, grantee)).toSucceed();
        await assertAdminPermissionGrant(api, grantee, "LIST PROVIDERS", fixture);

        let granteeApi = await loginAs(grantee, granteepw);
        try {
            let rows = await io_utils.noThrow(
                granteeApi.select("select provider_name from SYS.AUTHENTICATION_PROVIDERS"),
            );
            expect(rows).toSucceed();
            expect(providerNamesOf(rows)).toContain(fixture.toLowerCase());
            // Named LIST must not expose every provider.
            expect(providerNamesOf(rows).indexOf("password")).toBe(-1);
        } finally {
            await io_utils.ignoreError(granteeApi.logout());
            expect(await revokeListManageOn(api, "list", "providers", fixture, grantee)).toSucceed();
        }
    });

    test('manage providers can create, alter, and drop a provider but cannot set the default', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage providers' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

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
