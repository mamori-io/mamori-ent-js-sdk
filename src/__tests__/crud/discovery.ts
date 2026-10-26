import { MamoriService, io_https, io_utils, io_integration, io_discovery } from '../../api';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_PASSWORD || '';
const analyzerUrl = process.env.MAMORI_PRESIDIO_ANALYZER_URL || '';
const anonymizerUrl = process.env.MAMORI_PRESIDIO_ANONYMIZER_URL || '';
const pgDatasource = process.env.MAMORI_PG_DATASOURCE || '';
const oracleDatasource = process.env.MAMORI_ORACLE_DATASOURCE || '';
const sqlserverDatasource = process.env.MAMORI_SQLSERVER_DATASOURCE || '';

const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

function scanTarget(): { dbType: string; datasource: string } | null {
  if (pgDatasource) {
    return { dbType: 'POSTGRESQL', datasource: pgDatasource };
  }
  if (oracleDatasource) {
    return { dbType: 'ORACLE', datasource: oracleDatasource };
  }
  if (sqlserverDatasource) {
    return { dbType: 'SQLSERVER', datasource: sqlserverDatasource };
  }
  return null;
}

const target = scanTarget();
const dummyAnalyzer = analyzerUrl || 'http://127.0.0.1:5002';
const dummyAnonymizer = anonymizerUrl || 'http://127.0.0.1:5001';
const runScanTest = analyzerUrl && anonymizerUrl && target ? test : test.skip;

describe('discovery profile, scan definition, and scan', () => {
  let api: MamoriService;
  const integrationName = 'test_disc_integ_' + testbatch;
  const defName = 'test_disc_scan_' + testbatch;
  let integration: InstanceType<typeof io_integration.Integration>;

  beforeAll(async () => {
    api = new MamoriService(host, INSECURE);
    await api.login(username, password);
    await cleanup();
    integration = new io_integration.Integration(integrationName)
      .withPresidioUrls(dummyAnalyzer, dummyAnonymizer);
    const created = await io_utils.noThrow(integration.create(api));
    expect(created).toSucceed();
    expect(integration.id).toBeTruthy();
  });

  afterAll(async () => {
    await cleanup();
    await api.logout();
  });

  async function cleanup() {
    const existing = await io_utils.ignoreError(
      io_integration.Integration.getByName(api, integrationName),
    );
    if (existing && existing.id) {
      const scans = await io_utils.ignoreError(io_discovery.DiscoveryScan.list(api, existing.id));
      if (scans && !scans.errors) {
        for (const scan of scans) {
          if (scan && scan.id) {
            await io_utils.ignoreError(scan.delete(api));
          }
        }
      }
      const defs = await io_utils.ignoreError(io_discovery.ScanDefinition.list(api, existing.id));
      if (defs && !defs.errors) {
        for (const def of defs) {
          if (def && def.id) {
            await io_utils.ignoreError(def.delete(api));
          }
        }
      }
      await io_utils.ignoreError(existing.delete(api));
    }
  }

  test('save discovery profile and re-read SYS views', async () => {
    const profile = new io_discovery.DiscoveryProfile(integration.id as number)
      .withScoreThreshold('0.6')
      .withSampleSize(50)
      .withWalkJson(false)
      .withLanguages(['en'])
      .withRunAsRole('mamori_admin');

    const saved = await io_utils.noThrow(profile.save(api));
    expect(saved).toSucceed();
    expect(profile.id).toBeTruthy();

    const stored = await io_utils.noThrow(
      io_discovery.DiscoveryProfile.get(api, integration.id as number),
    );
    expect(stored).toBeTruthy();
    expect(stored!.errors).not.toBe(true);
    expect(Number(stored!.integration_id)).toBe(integration.id);
    expect(Number(stored!.score_threshold)).toBeCloseTo(0.6);
    expect(stored!.languages).toContain('en');
    expect(String(stored!.run_as_role).toLowerCase()).toBe('mamori_admin');
  });

  test('save and delete scan definition', async () => {
    const dbType = target ? target.dbType : 'POSTGRESQL';
    const datasources = target ? [target.datasource] : [];
    const def = new io_discovery.ScanDefinition(integration.id as number, defName, dbType)
      .withDatasources(datasources)
      .withSettings({
        sampling_method: 'SUBSET',
        subset_mode: 'FIXED',
        subset_value: 10,
        exclude_datetime: true,
        thread_count: 1,
      });

    const saved = await io_utils.noThrow(def.save(api));
    expect(saved).toSucceed();
    expect(def.id).toBeTruthy();

    const listed = await io_utils.noThrow(
      io_discovery.ScanDefinition.list(api, integration.id as number),
    );
    expect(listed.errors).not.toBe(true);
    expect(listed.filter((r: any) => r.id === def.id).length).toBe(1);

    const stored = await io_utils.noThrow(
      io_discovery.ScanDefinition.getByName(api, integration.id as number, defName),
    );
    expect(stored).toBeTruthy();
    expect(String(stored!.db_type).toUpperCase()).toBe(dbType);
    expect(String(stored!.sampling_method).toUpperCase()).toBe('SUBSET');
    expect(Number(stored!.subset_value)).toBe(10);

    def.withSettings({ subset_value: 5 });
    expect(await io_utils.noThrow(def.save(api))).toSucceed();
    const updated = await io_utils.noThrow(
      io_discovery.ScanDefinition.getById(api, def.id as number),
    );
    expect(Number(updated!.subset_value)).toBe(5);

    const deleted = await io_utils.noThrow(def.delete(api));
    expect(deleted).toSucceed();
    const after = await io_utils.ignoreError(
      io_discovery.ScanDefinition.getByName(api, integration.id as number, defName),
    );
    expect(after).toBeFalsy();
  });

  runScanTest('run map-only scan, poll, and read job logs', async () => {
    const def = new io_discovery.ScanDefinition(
      integration.id as number,
      defName,
      target!.dbType,
    )
      .withDatasources([target!.datasource])
      .withSettings({
        sampling_method: 'SUBSET',
        subset_mode: 'FIXED',
        subset_value: 10,
        thread_count: 1,
      });
    expect(await io_utils.noThrow(def.save(api))).toSucceed();

    const run = await io_utils.noThrow(def.run(api, true));
    expect(run.errors).not.toBe(true);
    expect(run.job_run_id).toBeTruthy();

    const scan = await io_discovery.DiscoveryScan.pollUntilDone(api, String(run.job_run_id), {
      intervalMs: 2000,
      timeoutMs: 120000,
    });
    expect(scan).toBeTruthy();
    expect(['MAPPED', 'COMPLETED', 'FAILED', 'CANCELED']).toContain(
      String(scan.status || '').toUpperCase(),
    );

    const logs = await io_utils.noThrow(
      io_discovery.DiscoveryScan.logs(api, String(run.job_run_id)),
    );
    expect(logs.errors).not.toBe(true);
    expect(logs.length).toBeGreaterThan(0);

    if (scan.id) {
      await io_utils.ignoreError(scan.delete(api));
    }
    await io_utils.ignoreError(def.delete(api));
  }, 130000);
});
