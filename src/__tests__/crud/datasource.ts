import { MamoriService } from '../../api';
import { io_datasource, io_utils, io_db_credential, io_tag } from '../../api';
import {
    setPassthroughPermissions,
    createPGDatabaseUser,
    dropPGDatabaseUser,
    createPostgresDatasource,
    deleteDatasource,
    addDsCredential,
    waitForDatasourceReady,
} from '../../__utility__/ds';
import {
    DEFAULT_GRANTEE_PASSWORD,
    adminLogin,
    createGranteeUser,
    createTestRole,
    deleteGranteeUser,
    host,
    testbatch,
} from '../../__utility__/access-manage-test-helper';
import '../../__utility__/jest/error_matcher';
import * as helper from '../../__utility__/test-helper';


const dbUsername = process.env.MAMORI_DB_USERNAME || 'postgres';
const dbPassword = process.env.MAMORI_DB_PASSWORD || '';
const dbHost = process.env.MAMORI_DB_HOST || 'localhost';
const dbPort = process.env.MAMORI_DB_PORT || '54321';
const oracleDS = process.env.MAMORI_ORACLE_DS;

let dbtest = dbPassword ? test : test.skip;
let oracleDSTest = oracleDS ? test : test.skip;

describe("datasource tests", () => {

    let api: MamoriService;
    let grantee = "test_apiuser._datasource" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let cluster_nodes: any[] = [];

    beforeAll(async () => {
        api = await adminLogin();
        await createGranteeUser(api, grantee, granteepw);

        let resp: any = await api.select("call cluster_nodes()");
        //  console.info(resp);
        cluster_nodes = resp;
        //console.info("cluster_nodes: %o", cluster_nodes);
    });

    afterAll(async () => {
        await deleteGranteeUser(api, grantee);
        await api.logout();
    });

    dbtest('datasource 001', async () => {
        let dsName = "test_local_pg" + testbatch;
        let ds = new io_datasource.Datasource(dsName);
        await io_utils.ignoreError(ds.delete(api));

        ds.ofType("POSTGRESQL", 'postgres')
            .at(dbHost, Number(dbPort))
            .withCredentials(dbUsername, dbPassword)
            .withDatabase('mamorisys')
            .withConnectionProperties('allowEncodingChanges=true;defaultNchar=true')
            .withWebSqlAutoCommitDefault(true);
        let res = await io_utils.noThrow(ds.create(api));
        expect(res).toSucceed()
        try {
            //
            let results = await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes });
            expect(results).not.toBeFalsy();
            expect(results.available).toBe("true");
            expect(results.status).toBeNull();

            let cfg = await io_utils.noThrow(ds.get(api));
            let websqlOpt = (cfg.options || []).filter((x: any) => x.optionnameddl == 'WEBSQLAUTOCOMMITDEFAULT');
            expect(websqlOpt.length).toBe(1);
            expect(String(websqlOpt[0].currentvalue).toLowerCase()).toBe('true');

            //Grant a credential to a user
            let ccred = await io_utils.noThrow(ds.addCredential(api, grantee, dbUsername, dbPassword));
            expect(ccred).toSucceed();
            //Delete a credential to a user
            let dcred = await io_utils.noThrow(ds.removeCredential(api, grantee));
            expect(dcred).toSucceed();
        } finally {
            //Delete the data source
            let resDel = await io_utils.noThrow(ds.delete(api));
            expect(resDel).toSucceed();
        }

    });

    dbtest('datasource tags - add/remove and cascade on delete', async () => {
        const dsName = 'test_ds_tags_' + testbatch;
        const tagName = 'test_ds_tag_' + testbatch;
        await deleteDatasource(api, dsName);
        const existingTag = await io_utils.ignoreError(io_tag.Tag.getByName(api, tagName));
        if (existingTag && existingTag.id) {
            await io_utils.ignoreError(existingTag.delete(api));
        }

        const ds = await createPostgresDatasource(api, dsName);

        const tag = new io_tag.Tag(tagName);
        expect(await io_utils.noThrow(tag.create(api))).toSucceed();
        expect(tag.id).toBeTruthy();

        try {
            expect(await io_utils.noThrow(ds.addTag(api, tag))).toSucceed();

            let assignments = await io_utils.noThrow(io_tag.Tag.listAssignments(api, tag.id));
            expect(assignments.errors).not.toBe(true);
            let match = assignments.filter(
                (r: any) =>
                    String(r.resource_type || r.RESOURCE_TYPE).toLowerCase() === 'datasource' &&
                    String(r.resource_key || r.RESOURCE_KEY).toLowerCase() === dsName.toLowerCase(),
            );
            expect(match.length).toBe(1);

            expect(await io_utils.noThrow(ds.removeTag(api, tag))).toSucceed();
            assignments = await io_utils.noThrow(io_tag.Tag.listAssignments(api, tag.id));
            expect(assignments.errors).not.toBe(true);
            match = assignments.filter(
                (r: any) =>
                    String(r.resource_type || r.RESOURCE_TYPE).toLowerCase() === 'datasource' &&
                    String(r.resource_key || r.RESOURCE_KEY).toLowerCase() === dsName.toLowerCase(),
            );
            expect(match.length).toBe(0);

            // Re-assign then delete resource — tag assignments must cascade away.
            expect(await io_utils.noThrow(ds.addTag(api, tagName))).toSucceed();
            expect(await io_utils.noThrow(ds.delete(api))).toSucceed();

            assignments = await io_utils.noThrow(io_tag.Tag.listAssignments(api, tag.id));
            expect(assignments.errors).not.toBe(true);
            match = assignments.filter(
                (r: any) =>
                    String(r.resource_type || r.RESOURCE_TYPE).toLowerCase() === 'datasource' &&
                    String(r.resource_key || r.RESOURCE_KEY).toLowerCase() === dsName.toLowerCase(),
            );
            expect(match.length).toBe(0);
        } finally {
            await io_utils.ignoreError(ds.delete(api));
            await io_utils.ignoreError(tag.delete(api));
        }
    });

    dbtest('datasource 002 - postgres password policy', async () => {
        //Create DS
        let dsHost = dbHost;
        let dsport = dbPort;
        let dsUser = dbUsername;
        let dsDBPW = dbPassword;
        let dsDB = "mamorisys";

        let uName = 'T002' + grantee;

        let dsName = "test_002_local_pg" + testbatch;
        let ds = await createPostgresDatasource(api, dsName, { host: dsHost, port: dsport, username: dsUser, password: dsDBPW, database: dsDB });
        try {
            expect(await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();

            //CREATE THE USER
            await createGranteeUser(api, uName, granteepw);

            await api.select("grant create user on " + dsName + " to " + uName);
            await api.select("grant drop user on " + dsName + " to " + uName);
            //ADD CREDENTIAL
            await addDsCredential(api, ds, uName, { username: dsUser, password: dsDBPW });
            //SET PERMISSIONS
            await setPassthroughPermissions(api, uName, dsName);
            let apiU = await helper.DBHelper.preparePassthroughSession(host, uName, granteepw, dsName);
            try {

                //MAKE NEW DB LOGIN USER 2
                let pw = "!testPW";
                let loginU1 = ("testu1002" + testbatch).toLowerCase();
                let loginU2 = ("testu2002" + testbatch).toLowerCase();
                await createPGDatabaseUser(apiU, loginU1, pw, dsDB);
                await createPGDatabaseUser(apiU, loginU2, pw, dsDB);
                //CHECK U1 Password no longer works with credential validate
                let r7 = await io_utils.noThrow(ds.validateCredential(api, grantee, loginU1, pw));
                expect(r7).toBe("Authorization valid");
                //CHECK U1 Password no longer works with credential validate
                let r8 = await io_utils.noThrow(ds.validateCredential(api, grantee, loginU2, pw));
                expect(r8).toBe("Authorization valid");

                //MAKE NEW ROLE & GRANT TO GRANTEE
                let rName = dsName + "_002_role" + testbatch;
                let dsRole = await createTestRole(api, rName);
                let r5 = await io_utils.noThrow(dsRole.grantTo(api, uName, false));
                expect(r5).toSucceed();
                //MAKE NEW DATA SOURCE using USER1
                let ds2 = new io_datasource.Datasource("A" + dsName);
                await io_utils.ignoreError(ds2.delete(api));
                ds2.ofType("POSTGRESQL", 'postgres')
                    .at(dsHost, dsport)
                    .withCredentials(loginU1, pw)
                    .withDatabase(dsDB)
                    .withPasswordPolicy("30", rName);
                let r6 = await io_utils.noThrow(ds2.create(api));
                expect(r6).toSucceed();
                try {
                    expect(await waitForDatasourceReady(api, "A" + dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();
                    let r9 = await io_utils.noThrow(ds2.validateCredential(api, grantee, loginU1, pw));
                    //console.log(r9);
                    expect(r9).not.toSucceed();
                    let r10 = await io_utils.noThrow(ds2.addCredentialWithManagedPassword(api, grantee, loginU2, pw, "15"));
                    expect(r10).toSucceed();
                    let r11 = await io_utils.noThrow(ds2.validateCredential(api, grantee, loginU2, pw));
                    expect(r11).not.toSucceed();
                } finally {
                    await io_utils.ignoreError(dsRole.delete(api));
                    await io_utils.ignoreError(ds2.delete(api));
                    await dropPGDatabaseUser(apiU, loginU1, dsDB);
                    await dropPGDatabaseUser(apiU, loginU2, dsDB);
                }
            } finally {
                apiU.disconnect();
            }
        } finally {
            //CLEAN UP
            await deleteDatasource(api, dsName);
            await deleteGranteeUser(api, uName);
        }
    });

    dbtest('datasource 003 - delete cred on disabled ds', async () => {
        //Create DS
        let dsHost = dbHost;
        let dsport = dbPort;
        let dsUser = dbUsername;
        let dsDBPW = dbPassword;
        let dsDB = "mamorisys";
        let uName = 'T003' + grantee;

        let dsName = "test_003_local_pg" + testbatch;
        let ds = await createPostgresDatasource(api, dsName, { host: dsHost, port: dsport, username: dsUser, password: dsDBPW, database: dsDB });
        try {
            expect(await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();
            //CREATE THE USER
            await createGranteeUser(api, uName, granteepw);
            //ADD CREDENTIAL
            await addDsCredential(api, ds, uName, { username: dsUser, password: dsDBPW });
            //DISABLE DS
            let r = await io_utils.noThrow(ds.update(api, { enabled: false }));
            expect(r).toSucceed();
            let r2 = await io_utils.noThrow(ds.removeCredential(api, uName));
            expect(r2).toSucceed();
        } finally {
            //CLEAN UP
            await deleteDatasource(api, dsName);
            await deleteGranteeUser(api, uName);
        }
    });

    dbtest('datasource 004 - managed pw without role', async () => {
        //Create DS
        let dsHost = dbHost;
        let dsport = dbPort;
        let dsUser = dbUsername;
        let dsDBPW = dbPassword;
        let dsDB = "mamorisys";
        let uName = 'T004' + grantee;
        let dsName = "test_004_local_pg" + testbatch;

        let ds = await createPostgresDatasource(api, dsName, { host: dsHost, port: dsport, username: dsUser, password: dsDBPW, database: dsDB });
        try {
            expect(await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();
            //CREATE THE USER
            await createGranteeUser(api, uName, granteepw);
            //ADD CREDENTIAL
            await addDsCredential(api, ds, uName, { username: dsUser, password: dsDBPW });

            //SET PERMISSIONS
            await api.select("grant create user on " + dsName + " to " + uName);
            await api.select("grant drop user on " + dsName + " to " + uName);

            await setPassthroughPermissions(api, uName, dsName);
            let apiU = await helper.DBHelper.preparePassthroughSession(host, uName, granteepw, dsName);
            try {
                //MAKE NEW DB LOGIN USER 2
                let pw = "!testPW";
                let loginU1 = ("testu1004" + testbatch).toLowerCase();
                let loginU2 = ("testu2004" + testbatch).toLowerCase();
                await createPGDatabaseUser(apiU, loginU1, pw, dsDB);
                await createPGDatabaseUser(apiU, loginU2, pw, dsDB);
                //CHECK U1 Password no longer works with credential validate
                let r7 = await io_utils.noThrow(ds.validateCredential(api, grantee, loginU1, pw));
                expect(r7).toBe("Authorization valid");
                //CHECK U1 Password no longer works with credential validate
                let r8 = await io_utils.noThrow(ds.validateCredential(api, grantee, loginU2, pw));
                expect(r8).toBe("Authorization valid");

                //MAKE NEW DATA SOURCE using USER1
                let ds2 = new io_datasource.Datasource("A" + dsName);
                await io_utils.ignoreError(ds2.delete(api));
                ds2.ofType("POSTGRESQL", 'postgres')
                    .at(dsHost, dsport)
                    .withCredentials(loginU1, pw)
                    .withDatabase(dsDB)
                    .withPasswordPolicy("30", "");
                let r6 = await io_utils.noThrow(ds2.create(api));
                expect(r6).toSucceed();
                expect(await waitForDatasourceReady(api, "A" + dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();
                let r9 = await io_utils.noThrow(ds2.validateCredential(api, grantee, loginU1, pw));
                //console.log(r9);
                expect(r9).not.toSucceed();
                let r10 = await io_utils.noThrow(ds2.addCredentialWithManagedPassword(api, grantee, loginU2, pw, "15"));
                expect(r10).toSucceed();
                let r11 = await io_utils.noThrow(ds2.validateCredential(api, grantee, loginU2, pw));
                expect(r11).not.toSucceed();

                await io_utils.ignoreError(ds2.delete(api));
                await dropPGDatabaseUser(apiU, loginU1, dsDB);
                await dropPGDatabaseUser(apiU, loginU2, dsDB);
            } finally {
                apiU.disconnect();
            }
        } finally {
            //CLEAN UP
            await deleteDatasource(api, dsName);
            await deleteGranteeUser(api, uName);
        }
    });

    oracleDSTest('datasource 005 - ORA create DS alter 01', async () => {

        //
        let dsDef = JSON.parse(oracleDS!);

        let dsName = "test_005_ORA_" + testbatch;
        let ds = new io_datasource.Datasource(dsName);
        await io_utils.ignoreError(ds.delete(api));
        ds.ofType("ORACLE", dsDef.driver)
            .at(dsDef.host, dsDef.port)
            .withCredentials(dsDef.uname, dsDef.pw)
            .withDatabase(dsDef.sid)
            .withWebSqlAutoCommitDefault(false);

        await io_utils.ignoreError(ds.delete(api))

        let res = await io_utils.noThrow(ds.create(api));
        expect(res).toSucceed();
        try {
            expect(await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();
            //
            let r2 = await io_utils.noThrow(io_db_credential.DBCredential.getByName(api, ds.name, dsDef.uname, "@"));
            expect(r2.auth_id).toBeDefined();
            //
            let cs = "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(PROTOCOL =TCP)(HOST=:HOST)(PORT=:PORT))(CONNECT_DATA=(SERVICE_NAME=:SID)))"
                .replace(":HOST", dsDef.host)
                .replace(":PORT", dsDef.port)
                .replace(":SID", dsDef.sid);
            let opt = { connection_string: cs, host: '', port: '', webSqlAutoCommitDefault: true };
            let r = await io_utils.noThrow(ds.update(api, opt));
            if (r.errors) {
                throw r.response.data.message;
            }
            expect(r).toSucceed();

            let r5 = await io_utils.noThrow(ds.get(api));
            expect(r5).not.toSucceed();
            let o = r5.options.filter((x: any) => x.optionnameddl == 'CONNECTION_STRING');
            expect(o[0].currentvalue).toBe(cs);
            let websqlOpt = r5.options.filter((x: any) => x.optionnameddl == 'WEBSQLAUTOCOMMITDEFAULT');
            expect(websqlOpt.length).toBe(1);
            expect(String(websqlOpt[0].currentvalue).toLowerCase()).toBe('true');
        } finally {
            await io_utils.ignoreError(ds.delete(api));
        }
    });

    oracleDSTest('datasource 006- ORA create DS alter 02', async () => {

        //
        let dsDef = JSON.parse(oracleDS!);
        let dsName = "test_006_ORA_" + testbatch;
        let ds = new io_datasource.Datasource(dsName);
        await io_utils.ignoreError(ds.delete(api));
        //
        let cs = "jdbc:oracle:thin:@(DESCRIPTION=(ADDRESS=(PROTOCOL =TCP)(HOST=:HOST)(PORT=:PORT))(CONNECT_DATA=(SERVICE_NAME=:SID)))"
            .replace(":HOST", dsDef.host)
            .replace(":PORT", dsDef.port)
            .replace(":SID", dsDef.sid);

        //
        ds.ofType("ORACLE", dsDef.driver)
            .withConnectionString(cs)
            .withCredentials(dsDef.uname, dsDef.pw);

        await io_utils.ignoreError(ds.delete(api))
        let res = await io_utils.noThrow(ds.create(api));
        expect(res).toSucceed();
        try {
            expect(await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();
            let opt = { host: dsDef.host, port: dsDef.port, database: dsDef.sid, driver: dsDef.driver };
            //ds.at(dsDef.host, dsDef.port)
            //this.host = dsDef.host;
            let r = await io_utils.noThrow(ds.update(api, opt));
            expect(r).toSucceed();
            //["DRIVER 'oracle11204'", "HOST 'sandbox.mamori.io'", "PORT '1521'", "DEFAULTDATABASE 'oracle193'", "TEMPDATABASE 'oracle193'"]
        } finally {
            await io_utils.ignoreError(ds.delete(api))
        }
    });

    oracleDSTest('datasource 007 - ORA create DS alter 03', async () => {
        //
        let dsDef = JSON.parse(oracleDS!);

        let dsName = "test_007_ORA_" + testbatch;
        let ds = new io_datasource.Datasource(dsName);
        await io_utils.ignoreError(ds.delete(api));
        ds.ofType("ORACLE", dsDef.driver)
            .at(dsDef.host, dsDef.port)
            .withCredentials(dsDef.uname.toLowerCase(), dsDef.pw)
            .withDatabase(dsDef.sid);

        await io_utils.ignoreError(ds.delete(api))

        let res = await io_utils.noThrow(ds.create(api));
        expect(res).toSucceed();
        try {
            expect(await waitForDatasourceReady(api, dsName, { clusterNodes: cluster_nodes })).not.toBeFalsy();
            let r2 = await io_utils.noThrow(io_db_credential.DBCredential.getByName(api, ds.name, dsDef.uname.toLowerCase(), "@"));
            expect(r2.auth_id).toBeDefined();

            let opt = { user: dsDef.uname.toUpperCase(), password: dsDef.password };
            let r = await io_utils.noThrow(ds.update(api, opt));
            expect(r).toSucceed();
            let r3 = await io_utils.noThrow(io_db_credential.DBCredential.listFor(api, 0, 100, dsName, dsDef.uname, "@"));
            expect(r3.length).toBe(1);
            //
        } finally {
            await io_utils.ignoreError(ds.delete(api));
        }
    });



});
