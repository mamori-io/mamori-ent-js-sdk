import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

const CONNECTION_POSITION = 881001;
const EXECUTE_POSITION = 881002;
const CREATED_POSITION = 881003;
const OTHER_POSITION = 881004;
const REVEAL_POSITION = 881009;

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

function rowField(row: any, name: string): any {
    if (!row) {
        return undefined;
    }
    if (row[name] !== undefined) {
        return row[name];
    }
    return row[name.toUpperCase()];
}

function createRuleSql(kind: string, position: number, description: string): string {
    return "create before " + kind + " rule allow always at position " + position + " description '" + description + "'";
}

function dropRuleSql(kind: string, position: number): string {
    return "drop before " + kind + " rule at position " + position;
}

async function rulesByDescription(api: MamoriService, description: string): Promise<any[]> {
    let rows = await io_utils.noThrow(api.select(
        "select id, rule_type, description from SYS.RULES where description = '" + description + "' and deleted_at is null"));
    return Array.isArray(rows) ? rows : [];
}

describe("connection policy access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_conn_pol_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let fixture = "test_conn_pol_fix_" + testbatch;
    let other = "test_conn_pol_exec_" + testbatch;
    let created = "test_conn_pol_new_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CONNECTION_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", EXECUTE_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CREATED_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", OTHER_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("reveal secret", REVEAL_POSITION)));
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
        let made = await io_utils.noThrow(api.select(createRuleSql("connection", CONNECTION_POSITION, fixture)));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("connection policy fixture create failed: " + JSON.stringify(made));
        }
        let otherMade = await io_utils.noThrow(api.select(createRuleSql("execute", EXECUTE_POSITION, other)));
        if (!(Array.isArray(otherMade) || (otherMade && (otherMade.error === false || otherMade.errors === false)))) {
            throw new Error("execute policy fixture create failed: " + JSON.stringify(otherMade));
        }
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CONNECTION_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", EXECUTE_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CREATED_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", OTHER_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("reveal secret", REVEAL_POSITION)));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted connection policy permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not a connection policy permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access connection policies' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access connection policies' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access connection policies to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access connection policies from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage connection policies' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage connection policies' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage connection policies to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage connection policies from " + grantee));
    });

    test('access connection policies sees connection rules only and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access connection policies' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

        let rows = await io_utils.noThrow(granteeApi.select("select rule_type, description from SYS.RULES"));
        expect(rows).toSucceed();
        let descriptions = (Array.isArray(rows) ? rows : []).map((row) => String(rowField(row, "description")));
        expect(descriptions).toContain(fixture);
        expect(descriptions).not.toContain(other);

        let createdResult = await io_utils.noThrow(granteeApi.select(createRuleSql("connection", CREATED_POSITION, created)));
        expect(createdResult).not.toSucceed();
        expect(failureText(createdResult)).toContain("RULE");
        expect(await rulesByDescription(api, created)).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access connection policies' from " + grantee));
    });

    test('manage connection policies can change connection rules but not statement or reveal-secret rules', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage connection policies' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        expect(await io_utils.noThrow(granteeApi.select(createRuleSql("connection", CREATED_POSITION, created)))).toSucceed();
        expect((await rulesByDescription(api, created)).length).toBe(1);

        expect(await io_utils.noThrow(granteeApi.select(
            "alter before connection rule at position " + CREATED_POSITION + " set description 'updated'"))).toSucceed();
        let updated = await rulesByDescription(api, "updated");
        expect(updated.length).toBe(1);

        expect(await io_utils.noThrow(granteeApi.select(dropRuleSql("connection", CREATED_POSITION)))).toSucceed();
        expect(await rulesByDescription(api, "updated")).toEqual([]);

        let otherCreate = await io_utils.noThrow(granteeApi.select(createRuleSql("execute", OTHER_POSITION, created + "_exec")));
        expect(otherCreate).not.toSucceed();
        expect(failureText(otherCreate)).toContain("RULE");
        expect(await rulesByDescription(api, created + "_exec")).toEqual([]);

        let otherRows = await rulesByDescription(api, other);
        expect(otherRows.length).toBe(1);
        let otherId = rowField(otherRows[0], "id");
        let dropped = await io_utils.noThrow(granteeApi.select("drop connection rule with id " + otherId));
        expect(dropped).not.toSucceed();
        expect(failureText(dropped)).toContain("RULE");
        expect((await rulesByDescription(api, other)).length).toBe(1);

        let revealed = await io_utils.noThrow(granteeApi.select(createRuleSql("reveal secret", REVEAL_POSITION, created + "_reveal")));
        expect(revealed).not.toSucceed();
        expect(failureText(revealed)).toContain("RULE");
        expect(await rulesByDescription(api, created + "_reveal")).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage connection policies' from " + grantee));
    });

});
