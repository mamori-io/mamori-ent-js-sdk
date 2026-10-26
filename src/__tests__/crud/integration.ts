import { MamoriService, io_https, io_utils, io_integration } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_PASSWORD || '';
const analyzerUrl = process.env.MAMORI_PRESIDIO_ANALYZER_URL || '';
const anonymizerUrl = process.env.MAMORI_PRESIDIO_ANONYMIZER_URL || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });
const presidioTest = analyzerUrl && anonymizerUrl ? test : test.skip;

describe('integration CRUD', () => {
  let api: MamoriService;
  const name = 'test_integ_presidio_' + testbatch;
  const renamed = 'test_integ_presidio_renamed_' + testbatch;
  const dummyAnalyzer = analyzerUrl || 'http://127.0.0.1:5002';
  const dummyAnonymizer = anonymizerUrl || 'http://127.0.0.1:5001';

  beforeAll(async () => {
    api = new MamoriService(host, INSECURE);
    await api.login(username, password);
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await api.logout();
  });

  async function cleanup() {
    for (const n of [name, renamed]) {
      const existing = await io_utils.ignoreError(io_integration.Integration.getByName(api, n));
      if (existing && existing.id) {
        await io_utils.ignoreError(existing.delete(api));
      }
    }
  }

  test('create, list, update, delete Presidio integration', async () => {
    const integration = new io_integration.Integration(name)
      .withType('DATA_DISCOVERY')
      .withProduct('PRESIDIO')
      .withEnabled(true)
      .withPresidioUrls(dummyAnalyzer, dummyAnonymizer);

    const created = await io_utils.noThrow(integration.create(api));
    expect(created).toSucceed();
    expect(integration.id).toBeTruthy();

    const stored = await io_utils.noThrow(io_integration.Integration.getByName(api, name));
    expect(stored).toBeTruthy();
    expect(stored!.id).toBe(integration.id);
    expect(String(stored!.integration_type).toUpperCase()).toBe('DATA_DISCOVERY');
    expect(String(stored!.product).toUpperCase()).toBe('PRESIDIO');
    expect(stored!.enabled).toBe(true);
    expect(stored!.config.analyzer_url).toBe(dummyAnalyzer);
    expect(stored!.config.anonymizer_url).toBe(dummyAnonymizer);

    const byId = await io_utils.noThrow(io_integration.Integration.getById(api, integration.id as number));
    expect(byId).toBeTruthy();
    expect(byId!.name).toBe(name);

    const listed = await io_utils.noThrow(io_integration.Integration.list(api));
    expect(listed.errors).not.toBe(true);
    expect(listed.filter((r: any) => r.id === integration.id).length).toBe(1);

    integration.name = renamed;
    integration.withPresidioUrls(dummyAnalyzer + '/v1', dummyAnonymizer + '/v1');
    const updated = await io_utils.noThrow(integration.update(api));
    expect(updated).toSucceed();

    const afterUpdate = await io_utils.noThrow(io_integration.Integration.getByName(api, renamed));
    expect(afterUpdate).toBeTruthy();
    expect(afterUpdate!.config.analyzer_url).toBe(dummyAnalyzer + '/v1');

    const deleted = await io_utils.noThrow(integration.delete(api));
    expect(deleted).toSucceed();

    const after = await io_utils.ignoreError(io_integration.Integration.getByName(api, renamed));
    expect(after).toBeFalsy();
  });

  presidioTest('TEST_PRESIDIO reports analyzer and anonymizer health', async () => {
    const integration = new io_integration.Integration(name)
      .withPresidioUrls(analyzerUrl, anonymizerUrl);
    expect(await io_utils.noThrow(integration.create(api))).toSucceed();

    const probe = await io_utils.noThrow(integration.testPresidio(api));
    expect(probe.errors).not.toBe(true);
    expect(String(probe.analyzer_health || '')).toBeTruthy();
    expect(String(probe.anonymizer_health || '')).toBeTruthy();

    expect(await io_utils.noThrow(integration.delete(api))).toSucceed();
  });
});
