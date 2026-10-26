/*
 * Copyright (c) 2026 mamori.io.  All Rights Reserved.
 *
 * This software contains the confidential and proprietary information of mamori.io.
 * Parties accessing this software are required to maintain the confidentiality of all such information.
 * mamori.io reserves all rights to this software and no rights and/or licenses are granted to any party
 * unless a separate, written license is agreed to and signed by mamori.io.
 */
import { MamoriService } from './api';
import { ISerializable } from './i-serializable';
import { sqlEscape } from './utils';

export type SamplingMethod = 'ALL' | 'SUBSET';
export type SubsetMode = 'PERCENT' | 'FIXED';
export type DiscoveryScanStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'MAPPED' | 'CANCELED' | string;

export interface DiscoveryCustomRecognizer {
  name?: string;
  entity_type?: string;
  pattern_regex?: string;
  deny_list?: string;
  score?: number;
  enabled?: boolean;
  [key: string]: any;
}

export interface ScanDefinitionSettings {
  sampling_method?: SamplingMethod;
  subset_mode?: SubsetMode;
  subset_value?: number;
  exclude_datetime?: boolean;
  exclude_small_numbers?: boolean;
  small_number_max_size?: number;
  thread_count?: number;
  entities?: string[];
  allow_list?: string[];
  custom_recognizers?: DiscoveryCustomRecognizer[];
}

export interface DiscoveryScanRunResult {
  scan_id?: number;
  scan_version?: number;
  column_count?: number;
  finding_count?: number;
  new_unmasked_count?: number;
  job_run_id?: string;
}

export interface JobLogRow {
  run_id?: string;
  inserted_at?: string;
  event?: string;
  message?: string;
  [key: string]: any;
}

const TERMINAL_SCAN_STATUSES = new Set(['COMPLETED', 'FAILED', 'MAPPED', 'CANCELED']);

function firstRow(result: any): any {
  if (!result) {
    return null;
  }
  if (Array.isArray(result)) {
    return result[0] ?? null;
  }
  if (Array.isArray(result.data)) {
    return result.data[0] ?? null;
  }
  if (Array.isArray(result.rows)) {
    return result.rows[0] ?? null;
  }
  return result;
}

function col(row: any, name: string): any {
  if (!row) {
    return undefined;
  }
  if (row[name] !== undefined) {
    return row[name];
  }
  const upper = name.toUpperCase();
  if (row[upper] !== undefined) {
    return row[upper];
  }
  const lower = name.toLowerCase();
  if (row[lower] !== undefined) {
    return row[lower];
  }
  return undefined;
}

function extractId(result: any, field: string = 'id'): number | undefined {
  const row = firstRow(result);
  if (row == null) {
    return undefined;
  }
  if (typeof row === 'number') {
    return row;
  }
  if (typeof row === 'object') {
    const v = col(row, field) ?? col(row, 'result') ?? col(row, 'id') ?? Object.values(row)[0];
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  const n = Number(row);
  return Number.isFinite(n) ? n : undefined;
}

function queryRows(res: any): any[] {
  if (!res) {
    return [];
  }
  if (Array.isArray(res)) {
    return res;
  }
  if (Array.isArray(res.rows)) {
    return res.rows;
  }
  if (Array.isArray(res.data)) {
    return res.data;
  }
  return [];
}

function parseJsonList(raw: any): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v));
  }
  if (raw == null || raw === '') {
    return [];
  }
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

function parseJsonArray(raw: any): any[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (raw == null || raw === '') {
    return [];
  }
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isOn(value: any): boolean {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const PROFILE_SQL =
  'SELECT id, integration_id, score_threshold, sample_size, walk_json, run_as_role FROM SYS.DISCOVERY_PROFILES';
const PROFILE_LANG_SQL = 'SELECT profile_id, language FROM SYS.DISCOVERY_PROFILE_LANGUAGES';
const DEF_SQL =
  'SELECT id, integration_id, name, db_type, datasources, databases, schemas, objects, columns, sampling_method, subset_mode, subset_value, exclude_datetime, exclude_small_numbers, small_number_max_size, thread_count, entities, allow_list, custom_recognizers, created_at, updated_at FROM SYS.DISCOVERY_SCAN_DEFINITIONS';
const SCAN_SQL =
  'SELECT id, integration_id, definition_id, definition_name, scan_version, system_name, status, started_by, started_at, finished_at, error_message, column_count, finding_count, new_unmasked_count, job_run_id, path_count, scanned_path_count FROM SYS.DISCOVERY_SCANS';

export class DiscoveryProfile implements ISerializable {
  id?: number;
  integration_id: number;
  score_threshold: string | number | null;
  sample_size: number;
  walk_json: boolean;
  languages: string[];
  run_as_role: string;

  public constructor(integrationId: number) {
    this.integration_id = integrationId;
    this.score_threshold = '0.5';
    this.sample_size = 50;
    this.walk_json = false;
    this.languages = ['en'];
    this.run_as_role = 'mamori_admin';
  }

  public static build(ds: any): DiscoveryProfile {
    const item = new DiscoveryProfile(Number(col(ds, 'integration_id') || 0));
    item.fromJSON(ds);
    return item;
  }

  public static async get(api: MamoriService, integrationId: number): Promise<DiscoveryProfile | null> {
    const res = await api.select(`${PROFILE_SQL} WHERE integration_id = ${Number(integrationId)}`);
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    const profile = DiscoveryProfile.build(rows[0]);
    if (profile.id != null) {
      const langRes = await api.select(`${PROFILE_LANG_SQL} WHERE profile_id = ${Number(profile.id)}`);
      profile.languages = queryRows(langRes)
        .map((r) => String(col(r, 'language') ?? ''))
        .filter((v) => v);
    }
    return profile;
  }

  fromJSON(record: any) {
    const id = col(record, 'id') ?? col(record, 'profile_id');
    if (id != null) {
      this.id = Number(id);
    }
    const integrationId = col(record, 'integration_id');
    if (integrationId != null) {
      this.integration_id = Number(integrationId);
    }
    const score = col(record, 'score_threshold');
    this.score_threshold = score == null || score === '' ? null : score;
    const sampleSize = col(record, 'sample_size');
    if (sampleSize != null) {
      this.sample_size = Number(sampleSize) || 50;
    }
    const walkJson = col(record, 'walk_json');
    if (walkJson !== undefined) {
      this.walk_json = isOn(walkJson);
    }
    const runAs = col(record, 'run_as_role') ?? col(record, 'run_as_grantee');
    if (runAs != null && String(runAs) !== '') {
      this.run_as_role = String(runAs);
    }
    const languages = col(record, 'languages');
    if (languages !== undefined) {
      this.languages = parseJsonList(languages);
    }
    return this;
  }

  toJSON(): any {
    const res: any = {};
    for (const prop in this) {
      res[prop] = (this as any)[prop];
    }
    return res;
  }

  withScoreThreshold(score: string | number | null): DiscoveryProfile {
    this.score_threshold = score;
    return this;
  }

  withSampleSize(sampleSize: number): DiscoveryProfile {
    this.sample_size = sampleSize;
    return this;
  }

  withWalkJson(walkJson: boolean): DiscoveryProfile {
    this.walk_json = !!walkJson;
    return this;
  }

  withLanguages(languages: string[]): DiscoveryProfile {
    this.languages = languages || ['en'];
    return this;
  }

  withRunAsRole(role: string): DiscoveryProfile {
    this.run_as_role = role || 'mamori_admin';
    return this;
  }

  public async save(api: MamoriService): Promise<any> {
    const result = await api.call(
      'SAVE_DISCOVERY_PROFILE',
      Number(this.integration_id),
      this.score_threshold == null || this.score_threshold === '' ? null : String(this.score_threshold),
      Number(this.sample_size) || 50,
      this.walk_json ? 1 : 0,
      JSON.stringify(this.languages && this.languages.length ? this.languages : ['en']),
      JSON.stringify([]),
      JSON.stringify([]),
      JSON.stringify([]),
      JSON.stringify({
        run_as_role: this.run_as_role || 'mamori_admin',
        run_as_grantee: this.run_as_role || 'mamori_admin',
      }),
    );
    const id = extractId(result, 'profile_id');
    if (id != null) {
      this.id = id;
    }
    return result;
  }
}

export class ScanDefinition implements ISerializable {
  id?: number;
  integration_id: number;
  name: string;
  db_type: string;
  datasources: string[];
  databases: string[];
  schemas: string[];
  objects: string[];
  columns: string[];
  sampling_method: SamplingMethod;
  subset_mode: SubsetMode;
  subset_value: number;
  exclude_datetime: boolean;
  exclude_small_numbers: boolean;
  small_number_max_size: number;
  thread_count: number;
  entities: string[];
  allow_list: string[];
  custom_recognizers: DiscoveryCustomRecognizer[];
  created_at?: string;
  updated_at?: string;

  public constructor(integrationId: number, name: string, dbType: string = 'POSTGRESQL') {
    this.integration_id = integrationId;
    this.name = name;
    this.db_type = dbType;
    this.datasources = [];
    this.databases = [];
    this.schemas = [];
    this.objects = [];
    this.columns = [];
    this.sampling_method = 'SUBSET';
    this.subset_mode = 'FIXED';
    this.subset_value = 50;
    this.exclude_datetime = false;
    this.exclude_small_numbers = false;
    this.small_number_max_size = 4;
    this.thread_count = 1;
    this.entities = [];
    this.allow_list = [];
    this.custom_recognizers = [];
  }

  public static build(ds: any): ScanDefinition {
    const item = new ScanDefinition(
      Number(col(ds, 'integration_id') || 0),
      String(col(ds, 'name') ?? ''),
      String(col(ds, 'db_type') || 'POSTGRESQL'),
    );
    item.fromJSON(ds);
    return item;
  }

  public static async list(api: MamoriService, integrationId?: number): Promise<ScanDefinition[]> {
    const sql =
      integrationId == null
        ? DEF_SQL
        : `${DEF_SQL} WHERE integration_id = ${Number(integrationId)}`;
    const res = await api.select(sql);
    return queryRows(res).map((r: any) => ScanDefinition.build(r));
  }

  public static async getByName(
    api: MamoriService,
    integrationId: number,
    name: string,
  ): Promise<ScanDefinition | null> {
    const res = await api.select(
      `${DEF_SQL} WHERE integration_id = ${Number(integrationId)} AND lower(name) = lower('${sqlEscape(name)}')`,
    );
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    return ScanDefinition.build(rows[0]);
  }

  public static async getById(api: MamoriService, id: number): Promise<ScanDefinition | null> {
    const res = await api.select(`${DEF_SQL} WHERE id = ${Number(id)}`);
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    return ScanDefinition.build(rows[0]);
  }

  fromJSON(record: any) {
    const id = col(record, 'id');
    if (id != null) {
      this.id = Number(id);
    }
    const integrationId = col(record, 'integration_id');
    if (integrationId != null) {
      this.integration_id = Number(integrationId);
    }
    const name = col(record, 'name');
    if (name != null) {
      this.name = String(name);
    }
    const dbType = col(record, 'db_type');
    if (dbType != null) {
      this.db_type = String(dbType);
    }
    this.datasources = parseJsonList(col(record, 'datasources'));
    this.databases = parseJsonList(col(record, 'databases'));
    this.schemas = parseJsonList(col(record, 'schemas'));
    this.objects = parseJsonList(col(record, 'objects'));
    this.columns = parseJsonList(col(record, 'columns'));
    const sampling = col(record, 'sampling_method');
    if (sampling != null) {
      this.sampling_method = String(sampling).toUpperCase() === 'ALL' ? 'ALL' : 'SUBSET';
    }
    const subsetMode = col(record, 'subset_mode');
    if (subsetMode != null) {
      this.subset_mode = String(subsetMode).toUpperCase() === 'PERCENT' ? 'PERCENT' : 'FIXED';
    }
    const subsetValue = col(record, 'subset_value');
    if (subsetValue != null) {
      this.subset_value = Number(subsetValue) || 50;
    }
    const excludeDatetime = col(record, 'exclude_datetime');
    if (excludeDatetime !== undefined) {
      this.exclude_datetime = isOn(excludeDatetime);
    }
    const excludeSmall = col(record, 'exclude_small_numbers');
    if (excludeSmall !== undefined) {
      this.exclude_small_numbers = isOn(excludeSmall);
    }
    const smallMax = col(record, 'small_number_max_size');
    if (smallMax != null) {
      this.small_number_max_size = Number(smallMax) || 4;
    }
    const threadCount = col(record, 'thread_count');
    if (threadCount != null) {
      this.thread_count = Number(threadCount) || 1;
    }
    this.entities = parseJsonList(col(record, 'entities'));
    this.allow_list = parseJsonList(col(record, 'allow_list'));
    this.custom_recognizers = parseJsonArray(col(record, 'custom_recognizers'));
    const createdAt = col(record, 'created_at');
    if (createdAt != null) {
      this.created_at = String(createdAt);
    }
    const updatedAt = col(record, 'updated_at');
    if (updatedAt != null) {
      this.updated_at = String(updatedAt);
    }
    return this;
  }

  toJSON(): any {
    const res: any = {};
    for (const prop in this) {
      res[prop] = (this as any)[prop];
    }
    return res;
  }

  withDbType(dbType: string): ScanDefinition {
    this.db_type = dbType;
    return this;
  }

  withDatasources(datasources: string[]): ScanDefinition {
    this.datasources = datasources || [];
    return this;
  }

  withDatabases(databases: string[]): ScanDefinition {
    this.databases = databases || [];
    return this;
  }

  withSchemas(schemas: string[]): ScanDefinition {
    this.schemas = schemas || [];
    return this;
  }

  withObjects(objects: string[]): ScanDefinition {
    this.objects = objects || [];
    return this;
  }

  withColumns(columns: string[]): ScanDefinition {
    this.columns = columns || [];
    return this;
  }

  withSettings(settings: ScanDefinitionSettings): ScanDefinition {
    if (settings.sampling_method != null) {
      this.sampling_method = settings.sampling_method;
    }
    if (settings.subset_mode != null) {
      this.subset_mode = settings.subset_mode;
    }
    if (settings.subset_value != null) {
      this.subset_value = Number(settings.subset_value);
    }
    if (settings.exclude_datetime != null) {
      this.exclude_datetime = !!settings.exclude_datetime;
    }
    if (settings.exclude_small_numbers != null) {
      this.exclude_small_numbers = !!settings.exclude_small_numbers;
    }
    if (settings.small_number_max_size != null) {
      this.small_number_max_size = Number(settings.small_number_max_size);
    }
    if (settings.thread_count != null) {
      this.thread_count = Number(settings.thread_count);
    }
    if (settings.entities != null) {
      this.entities = settings.entities;
    }
    if (settings.allow_list != null) {
      this.allow_list = settings.allow_list;
    }
    if (settings.custom_recognizers != null) {
      this.custom_recognizers = settings.custom_recognizers;
    }
    return this;
  }

  public async save(api: MamoriService): Promise<any> {
    const result = await api.call(
      'SAVE_SCAN_DEFINITION',
      Number(this.id) || 0,
      Number(this.integration_id),
      this.name,
      this.db_type,
      JSON.stringify(this.datasources || []),
      JSON.stringify(this.databases || []),
      JSON.stringify(this.schemas || []),
      JSON.stringify(this.objects || []),
      JSON.stringify(this.columns || []),
      JSON.stringify({
        sampling_method: this.sampling_method,
        subset_mode: this.subset_mode,
        subset_value: this.subset_value,
        exclude_datetime: !!this.exclude_datetime,
        exclude_small_numbers: !!this.exclude_small_numbers,
        small_number_max_size: Number(this.small_number_max_size) || 4,
        thread_count: Number(this.thread_count) || 1,
        entities: this.entities || [],
        allow_list: this.allow_list || [],
        custom_recognizers: this.custom_recognizers || [],
      }),
    );
    const id = extractId(result, 'id');
    if (id != null) {
      this.id = id;
    }
    return result;
  }

  public async delete(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Scan definition id is required for delete');
    }
    return api.call('DELETE_SCAN_DEFINITION', this.id);
  }

  public async run(api: MamoriService, mapOnly: boolean = false): Promise<DiscoveryScanRunResult> {
    if (this.id == null) {
      throw new Error('Scan definition id is required to run');
    }
    const result = await api.call('RUN_DISCOVERY_SCAN', Number(this.id), mapOnly ? 1 : 0);
    const row = firstRow(result);
    return {
      scan_id: row ? Number(col(row, 'scan_id')) : 0,
      scan_version: row ? Number(col(row, 'scan_version')) : undefined,
      column_count: row ? Number(col(row, 'column_count')) : undefined,
      finding_count: row ? Number(col(row, 'finding_count')) : undefined,
      new_unmasked_count: row ? Number(col(row, 'new_unmasked_count')) : undefined,
      job_run_id: row ? String(col(row, 'job_run_id') ?? '') : '',
    };
  }
}

export class DiscoveryScan implements ISerializable {
  id?: number;
  integration_id?: number;
  definition_id?: number;
  definition_name?: string;
  scan_version?: number;
  system_name?: string;
  status?: DiscoveryScanStatus;
  started_by?: string;
  started_at?: string;
  finished_at?: string;
  error_message?: string;
  column_count?: number;
  finding_count?: number;
  new_unmasked_count?: number;
  job_run_id?: string;
  path_count?: number;
  scanned_path_count?: number;

  public constructor() {}

  public static build(ds: any): DiscoveryScan {
    const item = new DiscoveryScan();
    item.fromJSON(ds);
    return item;
  }

  public static async list(api: MamoriService, integrationId?: number): Promise<DiscoveryScan[]> {
    const sql =
      integrationId == null
        ? SCAN_SQL
        : `${SCAN_SQL} WHERE integration_id = ${Number(integrationId)}`;
    const res = await api.select(sql);
    return queryRows(res).map((r: any) => DiscoveryScan.build(r));
  }

  public static async get(api: MamoriService, scanId: number): Promise<DiscoveryScan | null> {
    const res = await api.select(`${SCAN_SQL} WHERE id = ${Number(scanId)}`);
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    return DiscoveryScan.build(rows[0]);
  }

  public static async getByJobRunId(api: MamoriService, jobRunId: string): Promise<DiscoveryScan | null> {
    const res = await api.select(
      `${SCAN_SQL} WHERE job_run_id = '${sqlEscape(String(jobRunId))}'`,
    );
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    return DiscoveryScan.build(rows[0]);
  }

  public static async pollUntilDone(
    api: MamoriService,
    jobRunId: string,
    options?: { intervalMs?: number; timeoutMs?: number },
  ): Promise<DiscoveryScan> {
    const intervalMs = options && options.intervalMs != null ? options.intervalMs : 2000;
    const timeoutMs = options && options.timeoutMs != null ? options.timeoutMs : 120000;
    const started = Date.now();
    let last: DiscoveryScan | null = null;
    while (Date.now() - started < timeoutMs) {
      last = await DiscoveryScan.getByJobRunId(api, jobRunId);
      if (last && TERMINAL_SCAN_STATUSES.has(String(last.status || '').toUpperCase())) {
        return last;
      }
      await sleep(intervalMs);
    }
    const status = last && last.status ? last.status : 'unknown';
    throw new Error(
      `Timed out waiting for discovery scan job_run_id=${jobRunId} (last status=${status})`,
    );
  }

  public static async logs(api: MamoriService, jobRunId: string): Promise<JobLogRow[]> {
    const res = await api.select(
      `SELECT run_id, inserted_at, event, message FROM SYS.JOB_LOG WHERE run_id = '${sqlEscape(
        String(jobRunId),
      )}'`,
    );
    return queryRows(res).map((r) => ({
      run_id: col(r, 'run_id') != null ? String(col(r, 'run_id')) : undefined,
      inserted_at: col(r, 'inserted_at') != null ? String(col(r, 'inserted_at')) : undefined,
      event: col(r, 'event') != null ? String(col(r, 'event')) : undefined,
      message: col(r, 'message') != null ? String(col(r, 'message')) : undefined,
    }));
  }

  fromJSON(record: any) {
    const id = col(record, 'id');
    if (id != null) {
      this.id = Number(id);
    }
    const integrationId = col(record, 'integration_id');
    if (integrationId != null) {
      this.integration_id = Number(integrationId);
    }
    const definitionId = col(record, 'definition_id');
    if (definitionId != null) {
      this.definition_id = Number(definitionId);
    }
    const definitionName = col(record, 'definition_name');
    if (definitionName != null) {
      this.definition_name = String(definitionName);
    }
    const scanVersion = col(record, 'scan_version');
    if (scanVersion != null) {
      this.scan_version = Number(scanVersion);
    }
    const systemName = col(record, 'system_name');
    if (systemName != null) {
      this.system_name = String(systemName);
    }
    const status = col(record, 'status');
    if (status != null) {
      this.status = String(status).toUpperCase();
    }
    const startedBy = col(record, 'started_by');
    if (startedBy != null) {
      this.started_by = String(startedBy);
    }
    const startedAt = col(record, 'started_at');
    if (startedAt != null) {
      this.started_at = String(startedAt);
    }
    const finishedAt = col(record, 'finished_at');
    if (finishedAt != null) {
      this.finished_at = String(finishedAt);
    }
    const errorMessage = col(record, 'error_message');
    if (errorMessage != null) {
      this.error_message = String(errorMessage);
    }
    const columnCount = col(record, 'column_count');
    if (columnCount != null) {
      this.column_count = Number(columnCount);
    }
    const findingCount = col(record, 'finding_count');
    if (findingCount != null) {
      this.finding_count = Number(findingCount);
    }
    const newUnmasked = col(record, 'new_unmasked_count');
    if (newUnmasked != null) {
      this.new_unmasked_count = Number(newUnmasked);
    }
    const jobRunId = col(record, 'job_run_id');
    if (jobRunId != null) {
      this.job_run_id = String(jobRunId);
    }
    const pathCount = col(record, 'path_count');
    if (pathCount != null) {
      this.path_count = Number(pathCount);
    }
    const scannedPathCount = col(record, 'scanned_path_count');
    if (scannedPathCount != null) {
      this.scanned_path_count = Number(scannedPathCount);
    }
    return this;
  }

  toJSON(): any {
    const res: any = {};
    for (const prop in this) {
      res[prop] = (this as any)[prop];
    }
    return res;
  }

  public async cancel(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Scan id is required for cancel');
    }
    return api.call('CANCEL_DISCOVERY_SCAN', this.id);
  }

  public async delete(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Scan id is required for delete');
    }
    return api.call('DELETE_DISCOVERY_SCAN', this.id);
  }
}
