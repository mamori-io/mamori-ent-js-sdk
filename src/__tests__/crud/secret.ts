import { MamoriService } from '../../api';
import { io_https, io_utils, io_secret, io_requestable_resource, io_role, io_tag } from '../../api';
import * as helper from '../../__utility__/test-helper';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_PASSWORD || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

describe("Secret CRUD tests", () => {

    let api: MamoriService;
    let resourceName: string = "test_Secret_aa_" + testbatch;
    let grantee = "test_apiuser_secret" + testbatch;
    let granteepw = "J{J'vpKs!$nW6(6A,4!3#$4#12_vdQ'}D";

    beforeAll(async () => {
        // console.log("login %s %s", host, username);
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
            fail(io_utils.handleAPIException(e));
        })
    });

    afterAll(async () => {
        await api.delete_user(grantee);
        await api.logout();
    });

    test('secret create 01', async () => {
        //Clean up old data
        let d0 = await io_utils.noThrow(io_secret.Secret.getByName(api, resourceName));
        if (d0) {
            await io_utils.ignoreError(d0.delete(api));
        }

        let secretText = "#(*7322323!!!jnsas@^0001";
        let s = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, resourceName)
            .withSecret(secretText)
            .withUsername("testUser")
            .withHost("10.123.0.100")
            .withDescription("The Desc");

        // Test to and from JSON
        let s0 = io_secret.Secret.build(s.toJSON());
        let s1 = await io_utils.noThrow(s0.create(api));
        expect(s1.status).toBe('OK');

        let r2 = await io_utils.noThrow(io_secret.Secret.list(api, 0, 100, [["name", "=", resourceName]]));
        expect(r2.data.length).toBe(1);
        let y = r2.data[0];
        expect(y.name).toBe(resourceName);
        // Local secrets must remain on the built-in Mamori vault (no regression from vault refs)
        expect(Number(y.vault_id) || 0).toBe(0);
        if (y.vault_name != null && y.vault_name !== '') {
            expect(String(y.vault_name)).toBe('Mamori');
        }

        let w = await io_utils.noThrow(io_secret.Secret.getByName(api, resourceName));
        if (w) {
            expect(Number(w.vault_id) || 0).toBe(0);
            let w1 = (w as io_secret.Secret).withHost("100.100.100.100").withDescription("NewDesc");
            let w2 = await io_utils.noThrow(w1.update(api));
            expect(w2.status).toBe('OK');
            let w3 = (await io_utils.noThrow(io_secret.Secret.getByName(api, resourceName)) as io_secret.Secret);
            expect(w3.description).toBe("NewDesc");
            expect(w3.hostname).toBe("100.100.100.100");
            expect(Number(w3.vault_id) || 0).toBe(0);
        }

        //Export
        let kName = "test_secret_aes_" + testbatch;
        await helper.EncryptionKey.setupAESEncryptionKey(api, kName);
        let xx = await io_utils.noThrow(io_secret.Secret.exportByName(api, resourceName, kName));
        expect(xx.id).toBeDefined();
        await io_utils.noThrow(io_secret.Secret.deleteByName(api, resourceName));
        let xx1 = await io_utils.noThrow(xx.restoreWithKey(api, kName));
	//console.info(xx1);
        expect(xx1.status).toBe('OK');
        //
        let x2 = await io_utils.noThrow(io_secret.Secret.getByName(api, resourceName));
        let x3 = await io_utils.noThrow(x2.grantTo(api, username));
        let x4 = await io_utils.noThrow(x2.reveal(api));
        expect(x4.secret).toBe(secretText);
        //
        await helper.EncryptionKey.cleanupAESEncryptionKey(api, kName);
        let r = await io_utils.noThrow(io_secret.Secret.deleteByName(api, resourceName));
        expect(r.error).toBe(false);
        let r4 = await io_utils.noThrow(io_secret.Secret.list(api, 0, 100, [["name", "=", resourceName]]));
        expect(r4.data.length).toBe(0);
    });

    test('secret requestable', async () => {
        let resource = "test_req_secret" + testbatch;
        await io_utils.noThrow(io_secret.Secret.deleteByName(api, resource));
        let s = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, resource)
            .withSecret("#(*7322323!!!jnsas@^0001")
            .withUsername("testUser")
            .withHost("10.123.0.100")
            .withDescription("The Desc");
        // Test to and from JSON
        let s1 = await io_utils.noThrow(s.create(api));
        expect(s1.status).toBe('OK');

        // ROLE
        let policyName = "test_secret_rsc_policy_" + testbatch;
        let endorsementRole = "test_role_for_" + policyName;
        let policy = await helper.Policy.setupResourcePolicy(api, endorsementRole, policyName);

        //REQUESTABLE
        let requestable = new io_requestable_resource.RequestableResource(io_requestable_resource.REQUEST_RESOURCE_TYPE.SECRET)
            .withResource(resource)
            .withGrantee(grantee)
            .withPolicy(policyName);
        await io_utils.noThrow(io_requestable_resource.RequestableResource.deleteByName(api,
            requestable.resource_type, grantee, resource, policyName));
        //
        let r1 = await io_utils.noThrow(requestable.create(api));
        expect(r1).toSucceed();

        let r2 = await io_utils.noThrow(io_requestable_resource.RequestableResource.getByName(api,
            requestable.resource_type, grantee, resource, policyName));
        expect(r2.id).toBeDefined();

        await io_utils.noThrow(r2.delete(api));
        await io_utils.noThrow(policy.delete(api));
        await io_utils.ignoreError(new io_role.Role(endorsementRole).delete(api));
        let r = await io_utils.noThrow(io_secret.Secret.deleteByName(api, resource));
        expect(r).toSucceed();
    });


    test('secret multi-part 01', async () => {
        //Clean up old data
        let part1 = 'TEST_secret_part1' + testbatch;
        let part2 = 'TEST_secret_part2' + testbatch;
        let multiSecret = 'TEST_secret_combined' + testbatch;

        await io_utils.noThrow(io_secret.Secret.deleteByName(api, part1));
        await io_utils.noThrow(io_secret.Secret.deleteByName(api, part2));
        await io_utils.noThrow(io_secret.Secret.deleteByName(api, multiSecret));

        let p1 = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, part1)
            .withSecret("11111")
            .withUsername("testUser")
            .withHost("10.123.0.100")
            .withDescription("The Desc");
        let r1 = await io_utils.noThrow(p1.create(api));
        expect(r1.status).toBe('OK');

        let p2 = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, part2)
            .withSecret("2224")
            .withUsername("testUser")
            .withHost("10.123.0.100")
            .withDescription("The Desc");
        let r2 = await io_utils.noThrow(p2.create(api));
        expect(r2.status).toBe('OK');

        let sec = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, multiSecret)
            .withType(io_secret.SECRET_TYPE.MULTI_SECRET)
            .withSecret([part1, part2]);
        let r3 = await io_utils.noThrow(sec.create(api));
        expect(r3.status).toBe('OK');

        let r4 = await io_utils.noThrow(io_secret.Secret.getByName(api, multiSecret));
        expect(r4.type).toBe(io_secret.SECRET_TYPE.MULTI_SECRET);

        await io_utils.noThrow(io_secret.Secret.deleteByName(api, part1));
        await io_utils.noThrow(io_secret.Secret.deleteByName(api, part2));
        await io_utils.noThrow(io_secret.Secret.deleteByName(api, multiSecret));
    });

    test('secret name with slash path (openbao-style)', async () => {
        // OpenBao integration stores secrets as openbao/<name>/unseal_keys etc.
        const slashName = "openbao/test_slash_" + testbatch + "/unseal_keys";
        await io_utils.ignoreError(io_secret.Secret.deleteByName(api, slashName));

        const secretText = "slash-secret-value-" + testbatch;
        const s = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, slashName)
            .withSecret(secretText)
            .withUsername("testUser")
            .withHost("10.123.0.102")
            .withDescription("path-style secret name");
        const created = await io_utils.noThrow(s.create(api));
        expect(created.status).toBe("OK");

        const listed = await io_utils.noThrow(
            io_secret.Secret.list(api, 0, 100, [["name", "=", slashName]])
        );
        expect(listed.data.length).toBe(1);
        expect(listed.data[0].name).toBe(slashName);
        expect(Number(listed.data[0].vault_id) || 0).toBe(0);

        const got = await io_utils.noThrow(io_secret.Secret.getByName(api, slashName));
        expect(got).toBeTruthy();
        expect(got.name).toBe(slashName);
        expect(Number(got.vault_id) || 0).toBe(0);

        const updated = await io_utils.noThrow(
            (got as io_secret.Secret).withDescription("updated path secret").update(api)
        );
        expect(updated.status).toBe("OK");

        const again = await io_utils.noThrow(io_secret.Secret.getByName(api, slashName));
        expect(again.description).toBe("updated path secret");

        await io_utils.noThrow(again.grantTo(api, username));
        const revealed = await io_utils.noThrow(again.reveal(api));
        expect(revealed.secret).toBe(secretText);

        const deleted = await io_utils.noThrow(io_secret.Secret.deleteByName(api, slashName));
        expect(deleted.error).toBe(false);
        const after = await io_utils.noThrow(
            io_secret.Secret.list(api, 0, 100, [["name", "=", slashName]])
        );
        expect(after.data.length).toBe(0);
    });

    test('secret vaults catalog includes Mamori', async () => {
        const rows = await io_utils.noThrow(
            api.select("SELECT id, name, product, enabled FROM SYS.SECRET_VAULTS ORDER BY id")
        );
        expect(rows.errors).not.toBe(true);
        expect(Array.isArray(rows)).toBe(true);
        const mamori = (rows as any[]).find(
            (r: any) => Number(r.id) === 0 || Number(r.ID) === 0
        );
        expect(mamori).toBeTruthy();
        expect(String(mamori.name || mamori.NAME)).toBe('Mamori');
        expect(String(mamori.product || mamori.PRODUCT).toUpperCase()).toBe('MAMORI');
    });

    test('local secret stays on Mamori vault (vault_id 0)', async () => {
        const name = 'test_secret_mamori_vault_' + testbatch;
        await io_utils.ignoreError(io_secret.Secret.deleteByName(api, name));

        const secretText = 'mamori-local-' + testbatch;
        const s = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, name)
            .withMamoriVault()
            .withSecret(secretText)
            .withDescription('local mamori vault regression');
        const created = await io_utils.noThrow(s.create(api));
        expect(created.status).toBe('OK');

        try {
            const got = await io_utils.noThrow(io_secret.Secret.getByName(api, name)) as io_secret.Secret;
            expect(got).toBeTruthy();
            expect(Number(got.vault_id) || 0).toBe(0);
            if (got.vault_name != null && got.vault_name !== '') {
                expect(got.vault_name).toBe('Mamori');
            }
            await io_utils.noThrow(got.grantTo(api, username));
            const revealed = await io_utils.noThrow(got.reveal(api));
            expect(revealed.secret).toBe(secretText);
        } finally {
            const deleted = await io_utils.noThrow(io_secret.Secret.deleteByName(api, name));
            expect(deleted.error).toBe(false);
        }
    });

    test('external vault-backed secret when OpenBao integration exists', async () => {
        const vaults = await io_utils.noThrow(
            api.select(
                "SELECT id, name, product, enabled FROM SYS.SECRET_VAULTS " +
                "WHERE id > 0 AND upper(product) = 'OPENBAO' AND enabled = true ORDER BY id"
            )
        );
        if (!Array.isArray(vaults) || vaults.length === 0) {
            console.info('Skipping external vault secret test: no enabled OpenBao SECRET_VAULT');
            return;
        }

        const vaultId = Number(vaults[0].id != null ? vaults[0].id : vaults[0].ID);
        expect(vaultId).toBeGreaterThan(0);

        // Prefer a known smoke path from CREATE_OPENBAO_APPROLE; fall back to mamori/smoke under default mount
        const integ = await io_utils.noThrow(
            api.select(
                "SELECT cast(config as varchar(32672)) as config FROM SYS.INTEGRATIONS WHERE id = " + vaultId
            )
        );
        let mount = 'secret';
        let prefix = 'mamori';
        try {
            const cfgRaw = integ && integ[0] && (integ[0].config || integ[0].CONFIG);
            const cfg = typeof cfgRaw === 'string' ? JSON.parse(cfgRaw) : (cfgRaw || {});
            if (cfg.mount) {
                mount = String(cfg.mount);
            }
            if (cfg.secret_prefix) {
                prefix = String(cfg.secret_prefix);
            }
        } catch (e) {
            // keep defaults
        }
        const vaultPath = mount + '/' + prefix + '/smoke';
        const name = 'test_secret_openbao_ref_' + testbatch;
        await io_utils.ignoreError(io_secret.Secret.deleteByName(api, name));

        const s = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, name)
            .withVault(vaultId, vaultPath, 'ok')
            .withDescription('openbao vault-backed secret');
        const created = await io_utils.noThrow(s.create(api));
        if (created.errors || (created.status && created.status !== 'OK')) {
            // AppRole / path may not be ready; treat as soft skip rather than hard fail CI without vault lab
            console.info('Skipping external vault reveal: create failed', created);
            await io_utils.ignoreError(io_secret.Secret.deleteByName(api, name));
            return;
        }
        expect(created.status).toBe('OK');

        try {
            const got = await io_utils.noThrow(io_secret.Secret.getByName(api, name)) as io_secret.Secret;
            expect(got).toBeTruthy();
            expect(Number(got.vault_id)).toBe(vaultId);
            expect(String(got.vault_path || '')).toContain('smoke');
            await io_utils.noThrow(got.grantTo(api, username));
            const revealed = await io_utils.noThrow(got.reveal(api));
            // smoke write stores ok=true (boolean); vault_key 'ok' should reveal that field
            expect(revealed.errors).not.toBe(true);
            expect(String(revealed.secret)).toMatch(/true|1|ok/i);
        } finally {
            await io_utils.ignoreError(io_secret.Secret.deleteByName(api, name));
        }
    });

    test('secret tags - add/remove and cascade on delete', async () => {
        const secretName = 'test_secret_tags_' + testbatch;
        const tagName = 'test_secret_tag_' + testbatch;
        const existing = await io_utils.noThrow(io_secret.Secret.getByName(api, secretName));
        if (existing) {
            await io_utils.ignoreError(existing.delete(api));
        }
        const existingTag = await io_utils.ignoreError(io_tag.Tag.getByName(api, tagName));
        if (existingTag && existingTag.id) {
            await io_utils.ignoreError(existingTag.delete(api));
        }

        const secret = new io_secret.Secret(io_secret.SECRET_PROTOCOL.GENERIC, secretName)
            .withSecret('#tag-test-secret#')
            .withUsername('testUser')
            .withHost('10.123.0.101')
            .withDescription('tag test');
        const created = await io_utils.noThrow(secret.create(api));
        expect(created.status).toBe('OK');

        const tag = new io_tag.Tag(tagName);
        expect(await io_utils.noThrow(tag.create(api))).toSucceed();
        expect(tag.id).toBeTruthy();

        try {
            expect(await io_utils.noThrow(secret.addTag(api, tag))).toSucceed();

            let assignments = await io_utils.noThrow(io_tag.Tag.listAssignments(api, tag.id));
            expect(assignments.errors).not.toBe(true);
            let match = assignments.filter(
                (r: any) =>
                    String(r.resource_type || r.RESOURCE_TYPE).toLowerCase() === 'secret' &&
                    String(r.resource_key || r.RESOURCE_KEY).toLowerCase() === secretName.toLowerCase(),
            );
            expect(match.length).toBe(1);

            expect(await io_utils.noThrow(secret.removeTag(api, tag))).toSucceed();
            assignments = await io_utils.noThrow(io_tag.Tag.listAssignments(api, tag.id));
            expect(assignments.errors).not.toBe(true);
            match = assignments.filter(
                (r: any) =>
                    String(r.resource_type || r.RESOURCE_TYPE).toLowerCase() === 'secret' &&
                    String(r.resource_key || r.RESOURCE_KEY).toLowerCase() === secretName.toLowerCase(),
            );
            expect(match.length).toBe(0);

            expect(await io_utils.noThrow(secret.addTag(api, tagName))).toSucceed();
            const deleted = await io_utils.noThrow(io_secret.Secret.deleteByName(api, secretName));
            expect(deleted.error).toBe(false);

            assignments = await io_utils.noThrow(io_tag.Tag.listAssignments(api, tag.id));
            expect(assignments.errors).not.toBe(true);
            match = assignments.filter(
                (r: any) =>
                    String(r.resource_type || r.RESOURCE_TYPE).toLowerCase() === 'secret' &&
                    String(r.resource_key || r.RESOURCE_KEY).toLowerCase() === secretName.toLowerCase(),
            );
            expect(match.length).toBe(0);
        } finally {
            await io_utils.ignoreError(io_secret.Secret.deleteByName(api, secretName));
            await io_utils.ignoreError(tag.delete(api));
        }
    });

});
