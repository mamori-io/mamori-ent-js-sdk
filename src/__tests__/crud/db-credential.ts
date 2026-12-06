import { MamoriService } from '../../api';
import {
    DEFAULT_GRANTEE_PASSWORD,
    adminLogin,
    createGranteeUser,
    createTestRole,
    deleteGranteeUser,
    deleteTestRole,
    testbatch,
} from '../../__utility__/access-manage-test-helper';
import { dbEnv, dbtest, createPostgresDatasource, deleteDatasource } from '../../__utility__/ds';
import { io_utils, io_permission, io_requestable_resource, io_db_credential } from '../../api';
import * as helper from '../../__utility__/test-helper';
import '../../__utility__/jest/error_matcher';


const dbPassword = dbEnv().password;

describe("DB Credential CRUD tests", () => {

    let api: MamoriService;
    let grantee = "test_apiuser_credential" + testbatch;
    let granteepw = DEFAULT_GRANTEE_PASSWORD;
    let dsName = "test_ds_cred_local_pg" + testbatch;

    beforeAll(async () => {
        api = await adminLogin();

        await createGranteeUser(api, grantee, granteepw);


        await createPostgresDatasource(api, dsName, { username: 'postgres' });
    });

    afterAll(async () => {
        await deleteGranteeUser(api, grantee);
        await deleteDatasource(api, dsName);
        await api.logout();
    });

    dbtest('credential create 01', async () => {

        await io_utils.noThrow(io_db_credential.DBCredential.deleteByName(api, dsName, "postgres", "@"));
        let c = new io_db_credential.DBCredential().withDatasource(dsName).withUsername("postgres");
        let cred = io_db_credential.DBCredential.build(c.toJSON());
        let r = await io_utils.noThrow(cred.create(api, dbPassword));
        expect(r).toSucceed();

        let r2 = await io_utils.noThrow(io_db_credential.DBCredential.getByName(api, dsName, "postgres", "@"));
        expect(r2.auth_id).toBeDefined();

        //GRANT THE CREDENTIAL TO A ROLE
        let rname = "role_" + dsName;
        let nrole = await createTestRole(api, rname);
        let credPermission = new io_permission.CredentialPermission();
        credPermission.withDatasource(dsName).withLoginName("postgres").grantee(rname);
        let rx2 = await io_utils.noThrow(credPermission.grant(api));
        expect(rx2).toSucceed();
        let rx3 = await io_utils.noThrow(credPermission.revoke(api));
        expect(rx3).toSucceed();
        let res = await credPermission.list(api);
        expect(res.data.length).toBe(0);
        //Clean up role
        await io_utils.ignoreError(nrole.delete(api));

        //EXPORT
        let keyName = "test_cred_aes_key" + testbatch;
        await helper.EncryptionKey.setupAESEncryptionKey(api, keyName);
        let xx = await io_utils.noThrow(io_db_credential.DBCredential.exportByName(api, dsName, "postgres", "@", keyName));
        expect(xx.password).toBeDefined();

        await io_utils.noThrow(io_db_credential.DBCredential.deleteByName(api, dsName, "postgres", "@"))
        let xx1 = await io_utils.noThrow(xx.restore(api, keyName));
        expect(xx1).toSucceed();
        await helper.EncryptionKey.cleanupAESEncryptionKey(api, keyName);
        let x = await io_utils.noThrow(cred.delete(api));
        expect(x).toSucceed();
    });

    dbtest('db cred requestable', async () => {
        await io_utils.noThrow(io_db_credential.DBCredential.deleteByName(api, dsName, "postgres", "@"));
        let cred = new io_db_credential.DBCredential().withDatasource(dsName).withUsername("postgres");
        let r = await io_utils.noThrow(cred.create(api, dbPassword));
        expect(r).toSucceed();
        // ROLE
        let policyName = "test_req_cred_policy_" + testbatch;
        let endorsementRole = "test_role_for_" + policyName;
        let policy = await helper.Policy.setupResourcePolicy(api, endorsementRole, policyName);

        //REQUESTABLE
        let requestable = new io_requestable_resource.RequestableResource(io_requestable_resource.REQUEST_RESOURCE_TYPE.DATASOURCE)
            .withResource(dsName)
            .withLogin("postgress")
            .withGrantee(grantee)
            .withPolicy(policyName);
        //CLEAN UP
        await io_utils.noThrow(io_requestable_resource.RequestableResource.deleteByName(api,
            requestable.resource_type, grantee, dsName, policyName, requestable.resource_login));
        //CREATE
        let r1 = await io_utils.noThrow(requestable.create(api));
        expect(r1).toSucceed();
        //CONFIRM
        let l = await io_utils.noThrow(io_requestable_resource.RequestableResource.getByName(api,
            requestable.resource_type, grantee, dsName, policyName, requestable.resource_login));
        //CLEAN UP
        await io_utils.noThrow(io_requestable_resource.RequestableResource.deleteByName(api,
            requestable.resource_type, grantee, dsName, policyName, requestable.resource_login));

        await io_utils.noThrow(policy.delete(api));
        await deleteTestRole(api, endorsementRole);
        await io_utils.noThrow(io_db_credential.DBCredential.deleteByName(api, dsName, "postgres", "@"));
    });


});
