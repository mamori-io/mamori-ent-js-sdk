import { MamoriService } from '../../api';
import { io_https, io_utils } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_LOCAL_SERVER || process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_LOCAL_USERNAME || process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_LOCAL_PASSWORD || process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

const ABSENT = [
    "WEB SQL EDITOR",
    "WEB EXPORT DATA",
    "WEB AUTO COMMIT",
    "ACCESS DATASOURCES",
    "MANAGE DATASOURCES",
];

function rowField(row: any, name: string): any {
    if (!row) {
        return undefined;
    }
    if (row[name] !== undefined) {
        return row[name];
    }
    return row[name.toUpperCase()];
}

async function permissionTypes(api: MamoriService, grantee: string): Promise<string[]> {
    let rows = await io_utils.noThrow(api.select(
        "select permissiontype from SYS.PERMISSIONS where lower(grantee) = lower('" + grantee + "')"));
    if (!Array.isArray(rows)) {
        throw new Error("permission lookup failed: " + JSON.stringify(rows));
    }
    return rows.map((row) => String(rowField(row, "permissiontype")).toUpperCase());
}

async function expectGrantDoesNotImply(api: MamoriService, grantee: string, granted: string) {
    let types = await permissionTypes(api, grantee);
    expect(types).toContain(granted);
    for (let name of ABSENT) {
        expect(types).not.toContain(name);
    }
}

describe("web sql access and manage permissions", () => {

    let api: MamoriService;
    let grantee = "test_websql_perm_" + testbatch;
    let granteepw = "J{J'vpKsn\/a@C+W6(6A,4_vdQ'}D";

    beforeAll(async () => {
        api = new MamoriService(host, INSECURE);
        await api.login(username, password);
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
    });

    afterAll(async () => {
        await io_utils.ignoreError(api.select("revoke access web sql from " + grantee));
        await io_utils.ignoreError(api.select("revoke manage web sql from " + grantee));
        await io_utils.ignoreError(api.delete_user(grantee));
        await api.logout();
    });

    test('quoted and unquoted web sql permissions grant and other quoted names stay role grants', async () => {
        let bogus = await io_utils.noThrow(api.select("grant 'not a web sql permission' to " + grantee));
        expect(bogus).not.toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'access web sql' to " + grantee))).toSucceed();
        await expectGrantDoesNotImply(api, grantee, "ACCESS WEB SQL");
        expect(await io_utils.noThrow(api.select("revoke 'access web sql' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant access web sql to " + grantee))).toSucceed();
        await expectGrantDoesNotImply(api, grantee, "ACCESS WEB SQL");
        expect(await io_utils.noThrow(api.select("revoke access web sql from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant 'manage web sql' to " + grantee))).toSucceed();
        await expectGrantDoesNotImply(api, grantee, "MANAGE WEB SQL");
        expect(await io_utils.noThrow(api.select("revoke 'manage web sql' from " + grantee))).toSucceed();

        expect(await io_utils.noThrow(api.select("grant manage web sql to " + grantee))).toSucceed();
        await expectGrantDoesNotImply(api, grantee, "MANAGE WEB SQL");
        await io_utils.noThrow(api.select("revoke manage web sql from " + grantee));
    });

});
