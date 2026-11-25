import { MamoriService, io_utils } from '../../api';
import {
    adminLogin,
    createGranteeUser,
    failureText,
    grantRevokeAccessManage,
    loginAs,
    namesOf,
    rowField,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';

function secretNamesOf(rows: any): string[] {
    return namesOf(rows, 'name', 'NAME');
}

function createSecretSql(name: string, value: string): string {
    return "call create_secret('" + name + "', '" + value + "', null, null, null, null, false, 'text', null, null, null)";
}

function updateSecretSql(id: number | string, name: string, description: string): string {
    return "call update_secret(" + id + ", '" + name + "', '', '" + description + "', null, null, null, 'text', null, null, null)";
}

async function secretRows(api: MamoriService, name: string): Promise<any[]> {
    let rows = await io_utils.noThrow(api.select(
        "select id, name, description from SYS.SECRETS where lower(name) = lower('" + name + "')"));
    return Array.isArray(rows) ? rows : [];
}

async function deleteSecretByName(api: MamoriService, name: string): Promise<void> {
    let rows = await secretRows(api, name);
    for (const row of rows) {
        let id = rowField(row, 'id');
        if (id !== undefined && id !== null) {
            await io_utils.ignoreError(api.select("call delete_secret(" + id + ")"));
        }
    }
}

describe("secret access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_secret_perm_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_secret_fix_" + testbatch;
    let created = "test_secret_new_" + testbatch;
    let keyName = "test_secret_key_" + testbatch;
    let fixtureId: number | string;

    beforeAll(async () => {
        api = await adminLogin();
        await deleteSecretByName(api, fixture);
        await deleteSecretByName(api, created);
        await io_utils.ignoreError(api.select("drop encryption key " + keyName));
        await createGranteeUser(api, grantee, granteepw);
        let made = await io_utils.noThrow(api.select(createSecretSql(fixture, "fixture-value")));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("secret fixture create failed: " + JSON.stringify(made));
        }
        let rows = await secretRows(api, fixture);
        if (rows.length !== 1) {
            throw new Error("secret fixture was not visible in SYS.SECRETS: " + JSON.stringify(rows));
        }
        fixtureId = rowField(rows[0], 'id');
    });

    afterAll(async () => {
        await deleteSecretByName(api, fixture);
        await deleteSecretByName(api, created);
        await io_utils.ignoreError(api.select("drop encryption key " + keyName));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted secret permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeAccessManage(api, "secrets", grantee, {
            bogusLabel: "not a secret permission",
        });
    });

    test('access secrets sees other secrets and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access secrets' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select("select name from SYS.SECRETS"));
        expect(rows).toSucceed();
        expect(secretNamesOf(rows)).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(createSecretSql(created, "should-not-exist")));
        expect(createdResult).not.toSucceed();
        expect(failureText(createdResult)).toContain("CREATE ENCRYPTION KEY");
        expect(await secretRows(api, created)).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access secrets' from " + grantee));
    });

    test('manage secrets can create, update, and delete a secret but cannot reveal or grant secret usage', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage secrets' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        expect(await io_utils.noThrow(granteeApi.select(createSecretSql(created, "managed-value")))).toSucceed();
        let createdRows = await secretRows(api, created);
        expect(createdRows.length).toBe(1);
        let createdId = rowField(createdRows[0], 'id');

        expect(await io_utils.noThrow(granteeApi.select(updateSecretSql(createdId, created, "updated")))).toSucceed();
        let updated = await secretRows(api, created);
        expect(String(rowField(updated[0], 'description'))).toBe("updated");

        expect(await io_utils.noThrow(granteeApi.select("call delete_secret(" + createdId + ")"))).toSucceed();
        expect(await secretRows(api, created)).toEqual([]);

        let revealed = await io_utils.noThrow(granteeApi.select("call reveal_secret(" + fixtureId + ")"));
        expect(revealed).not.toSucceed();
        expect(failureText(revealed).toLowerCase()).toContain("reveal");

        let keyResult = await io_utils.noThrow(granteeApi.select(
            "create encryption key " + keyName + " with value 'not-a-secret'"));
        expect(keyResult).not.toSucceed();
        expect(failureText(keyResult)).toContain("CREATE ENCRYPTION KEY");
        let keys = await io_utils.noThrow(api.select(
            "select key_name from SYS.PRIVATEKEYS where lower(key_name) = lower('" + keyName + "')"));
        expect(Array.isArray(keys) ? keys : []).toEqual([]);

        let granted = await io_utils.noThrow(granteeApi.select(
            "grant secret usage on " + fixture + " to " + grantee));
        expect(granted).not.toSucceed();

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage secrets' from " + grantee));
    });

});
