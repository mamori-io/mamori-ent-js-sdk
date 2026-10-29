import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
// Jest copies .local_env.json over the process environment, so a local server is selected with MAMORI_LOCAL_*.
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function secretNamesOf(rows: any): string[] {
    const list = Array.isArray(rows) ? rows : [];
    return list.map((row) => String(row.name || row.NAME || '').toLowerCase());
}

function rowField(row: any, name: string): any {
    if (!row) {
        return undefined;
    }
    if (row[name] !== undefined) {
        return row[name];
    }
    return row[name.toUpperCase()];
}

function failureText(response: any): string {
    if (!response) {
        return '';
    }
    if (response.response && response.response.data && response.response.data.message) {
        return String(response.response.data.message);
    }
    if (Array.isArray(response.result)) {
        return String(response.result[0] || '');
    }
    return String(response.message || JSON.stringify(response));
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
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let fixture = "test_secret_fix_" + testbatch;
    let created = "test_secret_new_" + testbatch;
    let keyName = "test_secret_key_" + testbatch;
    let fixtureId: number | string;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await deleteSecretByName(api, fixture);
        await deleteSecretByName(api, created);
        await io_utils.ignoreError(api.select("drop encryption key " + keyName));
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
        let bogus = await io_utils.noThrow(api.select("grant 'not a secret permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access secrets' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access secrets' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access secrets to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access secrets from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage secrets' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage secrets' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage secrets to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage secrets from " + grantee));
    });

    test('access secrets sees other secrets and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access secrets' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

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

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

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
