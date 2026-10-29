import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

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

function createProcedureSql(name: string, description: string): string {
    return "create procedure " + name + " options (type 'policy', description '" + description + "') requires 'mamori_admin' as { select 1 }";
}

function dropProcedureSql(name: string): string {
    return "drop procedure " + name;
}

async function procedureRows(api: MamoriService, name: string): Promise<any[]> {
    let rows = await io_utils.noThrow(api.select(
        "select id, name, description from SYS.PROCEDURES where lower(name) = lower('" + name + "')"));
    return Array.isArray(rows) ? rows : [];
}

describe("on-demand policy access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_od_pol_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";
    let fixture = "test_od_fix_" + testbatch;
    let created = "test_od_new_" + testbatch;
    let masking = "test_od_mask_" + testbatch;

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
        await io_utils.ignoreError(api.select(dropProcedureSql(fixture)));
        await io_utils.ignoreError(api.select(dropProcedureSql(created)));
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
        let made = await io_utils.noThrow(api.select(createProcedureSql(fixture, "fixture")));
        if (!(Array.isArray(made) || (made && (made.error === false || made.errors === false)))) {
            throw new Error("on-demand policy fixture create failed: " + JSON.stringify(made));
        }
        let rows = await procedureRows(api, fixture);
        if (rows.length !== 1) {
            throw new Error("on-demand policy fixture was not visible in SYS.PROCEDURES: " + JSON.stringify(rows));
        }
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select(dropProcedureSql(fixture)));
        await io_utils.ignoreError(api.select(dropProcedureSql(created)));
        await io_utils.ignoreError(api.select("call drop_policy('" + masking + "')"));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted on-demand policy permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not an on-demand policy permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access on-demand policies' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'access on-demand policies' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access on-demand policies to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke access on-demand policies from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage on-demand policies' to " + grantee))).toSucceed();
        expect(await io_utils.noThrow(api.select("revoke 'manage on-demand policies' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage on-demand policies to " + grantee))).toSucceed();
        await io_utils.noThrow(api.select("revoke manage on-demand policies from " + grantee));
    });

    test('access on-demand policies sees procedures and cannot create one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'access on-demand policies' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        let login = await io_utils.noThrow(granteeApi.login(grantee, granteepw));
        expect(login.username).toBe(grantee);

        let rows = await io_utils.noThrow(granteeApi.select("select name from SYS.PROCEDURES"));
        expect(rows).toSucceed();
        let names = (Array.isArray(rows) ? rows : []).map((row) => String(rowField(row, "name")).toLowerCase());
        expect(names).toContain(fixture.toLowerCase());

        let createdResult = await io_utils.noThrow(granteeApi.select(createProcedureSql(created, "created")));
        expect(createdResult).not.toSucceed();
        expect(failureText(createdResult)).toContain("CREATE PROCEDURE");
        expect(await procedureRows(api, created)).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'access on-demand policies' from " + grantee));
    });

    test('manage on-demand policies can change procedures but cannot create a data policy or execute one', async () => {
        expect(await io_utils.noThrow(api.select("grant 'manage on-demand policies' to " + grantee))).toSucceed();

        let granteeApi = new MamoriService(host, INSECURE);
        expect((await io_utils.noThrow(granteeApi.login(grantee, granteepw))).username).toBe(grantee);

        expect(await io_utils.noThrow(granteeApi.select(createProcedureSql(created, "created")))).toSucceed();
        let createdRows = await procedureRows(api, created);
        expect(createdRows.length).toBe(1);
        let createdId = rowField(createdRows[0], "id");

        expect(await io_utils.noThrow(granteeApi.select(
            "call update_procedure_options(" + createdId + ", '{\"description\":\"updated\"}')"))).toSucceed();
        let updated = await procedureRows(api, created);
        expect(String(rowField(updated[0], "description"))).toBe("updated");

        let executed = await io_utils.noThrow(granteeApi.select("execute procedure " + created));
        expect(executed).not.toSucceed();
        expect(failureText(executed)).toContain("EXECUTE PROCEDURE");

        expect(await io_utils.noThrow(granteeApi.select(dropProcedureSql(created)))).toSucceed();
        expect(await procedureRows(api, created)).toEqual([]);

        let masked = await io_utils.noThrow(granteeApi.select("call create_policy('" + masking + "', 999001)"));
        expect(masked).not.toSucceed();
        let policies = await io_utils.noThrow(api.select(
            "select name from SYS.DATA_POLICIES where lower(name) = lower('" + masking + "')"));
        expect(Array.isArray(policies) ? policies : []).toEqual([]);

        await io_utils.ignoreError(granteeApi.logout());
        await io_utils.noThrow(api.select("revoke 'manage on-demand policies' from " + grantee));
    });

});