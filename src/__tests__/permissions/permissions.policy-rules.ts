import { MamoriService, io_utils } from '../../api';
import {
    adminLogin,
    createGranteeUser,
    failureText,
    grantRevokeAccessManage,
    loginAs,
    rowField,
    testbatch,
    DEFAULT_GRANTEE_PASSWORD,
} from '../../__utility__/access-manage-test-helper';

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

    const CONNECTION_POSITION = 881001;
    const EXECUTE_POSITION = 881002;
    const CREATED_POSITION = 881003;
    const OTHER_POSITION = 881004;
    const REVEAL_POSITION = 881009;

    let api: MamoriService;
    let grantee = "test_conn_pol_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_conn_pol_fix_" + testbatch;
    let other = "test_conn_pol_exec_" + testbatch;
    let created = "test_conn_pol_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CONNECTION_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", EXECUTE_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CREATED_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", OTHER_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("reveal secret", REVEAL_POSITION)));
        await createGranteeUser(api, grantee, granteepw);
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
        await grantRevokeAccessManage(api, "connection policies", grantee, {
            bogusLabel: "not a connection policy permission",
        });
    });

    test('access connection policies sees connection rules only and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access connection policies' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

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

        let granteeApi = await loginAs(grantee, granteepw);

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

describe("statement policy access and manage permissions", () => {

    const EXECUTE_POSITION = 882001;
    const CONNECTION_POSITION = 882002;
    const CREATED_POSITION = 882003;
    const OTHER_POSITION = 882004;
    const REVEAL_POSITION = 882009;

    let api: MamoriService;
    let grantee = "test_stmt_pol_" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let fixture = "test_stmt_pol_fix_" + testbatch;
    let other = "test_stmt_pol_conn_" + testbatch;
    let created = "test_stmt_pol_new_" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();
        await io_utils.ignoreError(api.select(dropRuleSql("execute", EXECUTE_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CONNECTION_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", CREATED_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("connection", OTHER_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("reveal secret", REVEAL_POSITION)));
        await createGranteeUser(api, grantee, granteepw);
        let made = await io_utils.noThrow(api.select(createRuleSql("execute", EXECUTE_POSITION, fixture)));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("statement policy fixture create failed: " + JSON.stringify(made));
        }
        let otherMade = await io_utils.noThrow(api.select(createRuleSql("connection", CONNECTION_POSITION, other)));
        if (!(Array.isArray(otherMade) || (otherMade && (otherMade.error === false || otherMade.errors === false)))) {
            throw new Error("connection policy fixture create failed: " + JSON.stringify(otherMade));
        }
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select(dropRuleSql("execute", EXECUTE_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("connection", CONNECTION_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("execute", CREATED_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("connection", OTHER_POSITION)));
        await io_utils.ignoreError(api.select(dropRuleSql("reveal secret", REVEAL_POSITION)));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted statement policy permissions grant and other quoted names stay role grants', async () => {
        await grantRevokeAccessManage(api, "statement policies", grantee, {
            bogusLabel: "not a statement policy permission",
        });
    });

    test('access statement policies sees execute rules only and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access statement policies' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        let rows = await io_utils.noThrow(granteeApi.select("select rule_type, description from SYS.RULES"));
        expect(rows).toSucceed();
        let descriptions = (Array.isArray(rows) ? rows : []).map((row) => String(rowField(row, "description")));
        expect(descriptions).toContain(fixture);
        expect(descriptions).not.toContain(other);

        let createdResult = await io_utils.noThrow(granteeApi.select(createRuleSql("execute", CREATED_POSITION, created)));
        expect(createdResult).not.toSucceed();
        expect(failureText(createdResult)).toContain("RULE");
        expect(await rulesByDescription(api, created)).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access statement policies' from " + grantee));
    });

    test('manage statement policies can change execute rules but not connection or reveal-secret rules', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage statement policies' to " + grantee))).toSucceed();

        let granteeApi = await loginAs(grantee, granteepw);

        expect(await io_utils.noThrow(granteeApi.select(createRuleSql("execute", CREATED_POSITION, created)))).toSucceed();
        expect((await rulesByDescription(api, created)).length).toBe(1);

        expect(await io_utils.noThrow(granteeApi.select(
            "alter before execute rule at position " + CREATED_POSITION + " set description 'updated'"))).toSucceed();
        expect((await rulesByDescription(api, "updated")).length).toBe(1);

        expect(await io_utils.noThrow(granteeApi.select(dropRuleSql("execute", CREATED_POSITION)))).toSucceed();
        expect(await rulesByDescription(api, "updated")).toEqual([]);

        let otherCreate = await io_utils.noThrow(granteeApi.select(createRuleSql("connection", OTHER_POSITION, created + "_conn")));
        expect(otherCreate).not.toSucceed();
        expect(failureText(otherCreate)).toContain("RULE");
        expect(await rulesByDescription(api, created + "_conn")).toEqual([]);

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
        await io_utils.noThrow(api.select("revoke 'manage statement policies' from " + grantee));
    });

});
