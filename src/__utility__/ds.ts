/**
 * Datasource / DB fixture helpers for SDK tests.
 * Prefer createPostgresDatasource / addDsCredential / waitForDatasourceReady
 * for support fixtures; keep inline Datasource.create only when that create is the SUT.
 */
import { Datasource, MamoriService, MamoriWebsocketClient } from '../api';
import { io_utils, io_permission, io_datasource } from '../api';
import './jest/error_matcher';
import { sleep } from './test-helper';

export type DbEnv = {
    host: string;
    port: string;
    username: string;
    password: string;
    database: string;
};

/** MAMORI_DB_* env with defaults matching existing suites. */
export function dbEnv(): DbEnv {
    return {
        host: process.env.MAMORI_DB_HOST || 'localhost',
        port: process.env.MAMORI_DB_PORT || '54321',
        username: process.env.MAMORI_DB_USERNAME || 'postgres',
        password: process.env.MAMORI_DB_PASSWORD || '',
        database: process.env.MAMORI_DB_NAME || 'mamorisys',
    };
}

/** True when MAMORI_DB_PASSWORD is set (enough for most PG fixture suites). */
export const dbEnvReady: boolean = !!(process.env.MAMORI_DB_PASSWORD || '');

/** Jest test/skip binder for suites that need a live Postgres. */
export const dbtest = dbEnvReady ? test : test.skip;

export type CreatePostgresDatasourceOptions = Partial<DbEnv> & {
    webSqlAutoCommit?: boolean;
    connectionProperties?: string;
};

/**
 * Delete-ignore then create a Postgres Mamori datasource. Asserts create succeeds.
 */
export async function createPostgresDatasource(
    api: MamoriService,
    name: string,
    opts?: CreatePostgresDatasourceOptions,
): Promise<Datasource> {
    const env = dbEnv();
    const host = (opts && opts.host) || env.host;
    const port = Number((opts && opts.port) || env.port);
    const username = (opts && opts.username) || env.username;
    const password = (opts && opts.password) || env.password;
    const database = (opts && opts.database) || env.database;
    const connectionProperties =
        (opts && opts.connectionProperties) ||
        'allowEncodingChanges=true;defaultNchar=true';

    const ds = new Datasource(name);
    await io_utils.ignoreError(ds.delete(api));
    ds.ofType('POSTGRESQL', 'postgres')
        .at(host, port)
        .withCredentials(username, password)
        .withDatabase(database)
        .withConnectionProperties(connectionProperties);
    if (opts && opts.webSqlAutoCommit !== undefined) {
        ds.withWebSqlAutoCommitDefault(opts.webSqlAutoCommit);
    }
    const res = await io_utils.noThrow(ds.create(api));
    expect(res).toSucceed();
    return ds;
}

export async function deleteDatasource(
    api: MamoriService,
    name: string,
): Promise<void> {
    await io_utils.ignoreError(new Datasource(name).delete(api));
}

/**
 * Poll Datasource.read until available (and available_count matches cluster when provided).
 */
export async function waitForDatasourceReady(
    api: MamoriService,
    name: string,
    opts?: { clusterNodes?: any[]; timeoutSec?: number },
): Promise<any> {
    const cluster = (opts && opts.clusterNodes) || [];
    let counter = (opts && opts.timeoutSec) || (cluster.length > 1 ? 20 : 15);
    while (counter > 0) {
        const results = await io_utils.noThrow(io_datasource.Datasource.read(api, name));
        if (results && results.available === 'true') {
            if (cluster.length <= 1 || Number(results.available_count) === cluster.length) {
                return results;
            }
        }
        await sleep(1000);
        counter--;
    }
    return null;
}

function asDatasource(ds: Datasource | string): Datasource {
    return typeof ds === 'string' ? new Datasource(ds) : ds;
}

export async function addDsCredential(
    api: MamoriService,
    ds: Datasource | string,
    grantee: string,
    opts?: { username?: string; password?: string },
): Promise<any> {
    const env = dbEnv();
    const username = (opts && opts.username) || env.username;
    const password = (opts && opts.password) || env.password;
    const res = await io_utils.noThrow(
        asDatasource(ds).addCredential(api, grantee, username, password),
    );
    expect(res).toSucceed();
    return res;
}

export async function removeDsCredential(
    api: MamoriService,
    ds: Datasource | string,
    grantee: string,
): Promise<any> {
    return io_utils.noThrow(asDatasource(ds).removeCredential(api, grantee));
}

export async function setPassthroughPermissions(api: MamoriService, grantee: string, dsName: string) {

    let r2 = await io_utils.noThrow(new io_permission.DatasourcePermission().on(dsName, "", "", "").permission(io_permission.DB_PERMISSION.MASKED).grantee(grantee).grant(api));
    expect(r2.errors).toBe(false);
    let r3 = await io_utils.noThrow(new io_permission.DatasourcePermission().on(dsName, "*", "*", "*").permission(io_permission.DB_PERMISSION.SELECT).grantee(grantee).grant(api));
    expect(r3.errors).toBe(false);
}


export async function createPGDatabaseUser(api: MamoriWebsocketClient, username: string, password: string, database: string) {
    await dropPGDatabaseUser(api, username, database);
    let x1 = await (api.query("CREATE USER " + username + " LOGIN PASSWORD '" + password + "'"));
    //console.log("CREATE USER %s %s %o", username, password, x1);
    expect(x1.errors).toBeUndefined();
    let x2 = await io_utils.noThrow(api.query("GRANT ALL PRIVILEGES ON DATABASE " + database + " TO " + username + ""));
    expect(x2.errors).toBeUndefined();
}

export async function dropPGDatabaseUser(api: MamoriWebsocketClient, username: string, database: string) {
    let x2 = await io_utils.ignoreError(api.query("REVOKE ALL PRIVILEGES ON DATABASE " + database + " FROM " + username + ""));
    //expect(x2.errors).toBeUndefined();
    let x1 = await io_utils.ignoreError(api.query("DROP USER " + username));
    //expect(x1.errors).toBeUndefined();
}

export async function createOracleDatabaseUser(api: MamoriService, username: string, password: string) {
    await dropOracleDatabaseUser(api, username);
    let statements = [];
    statements.push("CREATE USER "+username+" IDENTIFIED BY "+password);
    statements.push("ALTER USER "+username+" quota unlimited on users");
    statements.push("grant dba to "+username);
    for (let sql of statements){
        let x1 = await io_utils.noThrow(api.select(sql));
        expect(x1.errors).toBeUndefined();
    }
}

export async function dropOracleDatabaseUser(api: MamoriService, username: string) {
    let x1 = await io_utils.ignoreError(api.select("DROP USER " + username+" CASCADE" ));
}

/** Stub SSH login via CALL add_ssh_login (local echo target). */
export function addSshLoginSql(name: string): string {
    return (
        "call add_ssh_login('" +
        name +
        "', 'ssh://user@127.0.0.1', null, '', '', '30')"
    );
}

export async function ensureSshLoginStub(
    api: MamoriService,
    name: string,
): Promise<void> {
    await io_utils.ignoreError(api.select("call delete_ssh_login('" + name + "')"));
    const made = await io_utils.noThrow(api.select(addSshLoginSql(name)));
    expect(made.errors).not.toBe(true);
}

export async function deleteSshLoginStub(
    api: MamoriService,
    name: string,
): Promise<void> {
    await io_utils.ignoreError(api.select("call delete_ssh_login('" + name + "')"));
}
