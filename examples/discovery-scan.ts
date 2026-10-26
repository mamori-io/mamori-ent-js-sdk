process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';

import { MamoriService, io_https, io_utils, io_integration, io_discovery } from 'mamori-ent-js-sdk';

const mamoriUrl = process.env.MAMORI_SERVER || '';
const mamoriUser = process.env.MAMORI_USERNAME || '';
const mamoriPwd = process.env.MAMORI_PASSWORD || '';
const analyzerUrl = process.env.MAMORI_PRESIDIO_ANALYZER_URL || '';
const anonymizerUrl = process.env.MAMORI_PRESIDIO_ANONYMIZER_URL || '';
const pgDatasource = process.env.MAMORI_PG_DATASOURCE || '';
const oracleDatasource = process.env.MAMORI_ORACLE_DATASOURCE || '';
const INSECURE = new io_https.Agent({ rejectUnauthorized: false });

async function example() {
  const api = new MamoriService(mamoriUrl, INSECURE);
  console.info('Connecting...');
  const login = await api.login(mamoriUser, mamoriPwd);
  console.info('Login successful for: ', login.fullname, ', session: ', login.session_id);

  if (!analyzerUrl || !anonymizerUrl) {
    throw new Error('Set MAMORI_PRESIDIO_ANALYZER_URL and MAMORI_PRESIDIO_ANONYMIZER_URL');
  }
  const datasource = pgDatasource || oracleDatasource;
  const dbType = pgDatasource ? 'POSTGRESQL' : 'ORACLE';
  if (!datasource) {
    throw new Error('Set MAMORI_PG_DATASOURCE or MAMORI_ORACLE_DATASOURCE');
  }

  const resourceName = 'example_discovery_presidio';
  const existing = await io_utils.ignoreError(io_integration.Integration.getByName(api, resourceName));
  if (existing && existing.id) {
    await io_utils.ignoreError(existing.delete(api));
  }

  const integration = new io_integration.Integration(resourceName)
    .withPresidioUrls(analyzerUrl, anonymizerUrl);
  await io_utils.noThrow(integration.create(api));
  console.info('created integration...%s id=%s', resourceName, integration.id);

  const profile = new io_discovery.DiscoveryProfile(integration.id as number)
    .withScoreThreshold('0.5')
    .withLanguages(['en'])
    .withRunAsRole('mamori_admin');
  await io_utils.noThrow(profile.save(api));
  console.info('saved discovery profile...%s', profile.id);

  const def = new io_discovery.ScanDefinition(integration.id as number, 'example_scan', dbType)
    .withDatasources([datasource])
    .withSettings({ sampling_method: 'SUBSET', subset_mode: 'FIXED', subset_value: 10 });
  await io_utils.noThrow(def.save(api));
  console.info('saved scan definition...%s', def.id);

  const run = await io_utils.noThrow(def.run(api, true));
  console.info('started map-only scan...job_run_id=%s', run.job_run_id);

  const scan = await io_discovery.DiscoveryScan.pollUntilDone(api, String(run.job_run_id));
  console.info('scan finished...status=%s id=%s', scan.status, scan.id);

  const logs = await io_utils.noThrow(io_discovery.DiscoveryScan.logs(api, String(run.job_run_id)));
  console.info('job log rows...%s', Array.isArray(logs) ? logs.length : logs);
  if (Array.isArray(logs)) {
    logs.slice(0, 10).forEach((row: any) => {
      console.info('  %s %s %s', row.inserted_at, row.event, row.message);
    });
  }

  if (scan.id) {
    await io_utils.ignoreError(scan.delete(api));
  }
  await io_utils.ignoreError(def.delete(api));
  await io_utils.ignoreError(integration.delete(api));
  console.info('cleaned up example resources');
}

example()
  .catch((e) => console.error('ERROR: ', e))
  .finally(() => process.exit(0));
