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

export type IntegrationType = 'SECRET_VAULT' | 'DATA_DISCOVERY' | 'SIEM' | 'AI' | string;
export type IntegrationProduct =
  | 'OPENBAO'
  | 'AWS_SECRETS_MANAGER'
  | 'PRESIDIO'
  | 'WAZUH'
  | 'OPENAI'
  | 'AZURE_OPENAI'
  | 'BEDROCK'
  | string;

export interface PresidioConfig {
  analyzer_url?: string;
  anonymizer_url?: string;
  [key: string]: any;
}

export interface OpenBaoConfig {
  address?: string;
  tls_skip_verify?: boolean;
  mount?: string;
  secret_prefix?: string;
  role?: string;
  seal_managed_by_mamori?: boolean;
  /** Inbound only on create/update — stored as SYS.SECRETS, not kept in config */
  unseal_keys?: string | string[];
  seal_token?: string;
  secrets?: {
    unseal_keys?: string;
    seal_token?: string;
    approle?: string;
  };
  [key: string]: any;
}

export interface PresidioTestResult {
  analyzer_health?: string;
  anonymizer_health?: string;
  languages: string[];
  entities: string[];
}

export interface OpenBaoTestResult {
  http_status?: number;
  initialized?: boolean;
  sealed?: boolean;
  address?: string;
  approle?: string;
  has_approle?: boolean;
}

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

function extractId(result: any): number | undefined {
  const row = firstRow(result);
  if (row == null) {
    return undefined;
  }
  if (typeof row === 'number') {
    return row;
  }
  if (typeof row === 'object') {
    const v = col(row, 'result') ?? col(row, 'id') ?? Object.values(row)[0];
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

function parseJsonObject(raw: any): any {
  if (raw == null || raw === '') {
    return {};
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw;
  }
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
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

function isEnabledValue(value: any): boolean {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

function configJson(config: any): string {
  if (config == null) {
    return '{}';
  }
  if (typeof config === 'string') {
    return config;
  }
  return JSON.stringify(config);
}

export class Integration implements ISerializable {
  id?: number;
  name: string;
  integration_type: IntegrationType;
  product: IntegrationProduct;
  enabled: boolean;
  config: PresidioConfig | OpenBaoConfig;
  created_by?: string;
  created_at?: string;
  updated_at?: string;

  public constructor(name: string) {
    this.name = name;
    this.integration_type = 'DATA_DISCOVERY';
    this.product = 'PRESIDIO';
    this.enabled = true;
    this.config = {};
  }

  public static build(ds: any): Integration {
    const item = new Integration(String(col(ds, 'name') ?? ''));
    item.fromJSON(ds);
    return item;
  }

  public static async list(api: MamoriService): Promise<Integration[]> {
    const res = await api.select(
      'SELECT id, name, integration_type, product, enabled, config, created_by, created_at, updated_at FROM SYS.INTEGRATIONS',
    );
    return queryRows(res).map((r: any) => Integration.build(r));
  }

  public static async getByName(api: MamoriService, name: string): Promise<Integration | null> {
    const res = await api.select(
      `SELECT id, name, integration_type, product, enabled, config, created_by, created_at, updated_at FROM SYS.INTEGRATIONS WHERE lower(name) = lower('${sqlEscape(name)}')`,
    );
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    return Integration.build(rows[0]);
  }

  public static async getById(api: MamoriService, id: number): Promise<Integration | null> {
    const res = await api.select(
      `SELECT id, name, integration_type, product, enabled, config, created_by, created_at, updated_at FROM SYS.INTEGRATIONS WHERE id = ${Number(id)}`,
    );
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    return Integration.build(rows[0]);
  }

  fromJSON(record: any) {
    const id = col(record, 'id');
    if (id != null) {
      this.id = Number(id);
    }
    const name = col(record, 'name');
    if (name != null) {
      this.name = String(name);
    }
    const type = col(record, 'integration_type');
    if (type != null) {
      this.integration_type = String(type).toUpperCase();
    }
    const product = col(record, 'product');
    if (product != null) {
      this.product = String(product).toUpperCase();
    }
    const enabled = col(record, 'enabled');
    if (enabled !== undefined) {
      this.enabled = isEnabledValue(enabled);
    }
    const config = col(record, 'config');
    if (config !== undefined) {
      this.config = parseJsonObject(config);
    }
    const createdBy = col(record, 'created_by');
    if (createdBy != null) {
      this.created_by = String(createdBy);
    }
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

  withType(type: IntegrationType): Integration {
    this.integration_type = type;
    return this;
  }

  withProduct(product: IntegrationProduct): Integration {
    this.product = product;
    return this;
  }

  withEnabled(enabled: boolean): Integration {
    this.enabled = !!enabled;
    return this;
  }

  withConfig(config: PresidioConfig | OpenBaoConfig): Integration {
    this.config = config || {};
    return this;
  }

  withPresidioUrls(analyzerUrl: string, anonymizerUrl: string): Integration {
    this.integration_type = 'DATA_DISCOVERY';
    this.product = 'PRESIDIO';
    this.config = Object.assign({}, this.config || {}, {
      analyzer_url: analyzerUrl,
      anonymizer_url: anonymizerUrl,
    });
    return this;
  }

  withOpenBao(address: string, unsealKeys: string | string[], sealToken: string, opts?: Partial<OpenBaoConfig>): Integration {
    this.integration_type = 'SECRET_VAULT';
    this.product = 'OPENBAO';
    this.config = Object.assign(
      {
        address,
        unseal_keys: unsealKeys,
        seal_token: sealToken,
        tls_skip_verify: true,
        mount: 'secret',
        secret_prefix: 'mamori',
        seal_managed_by_mamori: true,
      },
      opts || {},
    );
    return this;
  }

  public async create(api: MamoriService): Promise<any> {
    const result = await api.call(
      'CREATE_INTEGRATION',
      this.name,
      this.integration_type,
      this.product,
      this.enabled ? 1 : 0,
      configJson(this.config),
    );
    const id = extractId(result);
    if (id != null) {
      this.id = id;
    }
    const row = firstRow(result);
    if (row && typeof row === 'object') {
      this.fromJSON(row);
    }
    return result;
  }

  public async update(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Integration id is required for update');
    }
    return api.call(
      'UPDATE_INTEGRATION',
      this.id,
      this.name,
      this.enabled ? 1 : 0,
      configJson(this.config),
    );
  }

  public async delete(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Integration id is required for delete');
    }
    return api.call('DELETE_INTEGRATION', this.id);
  }

  public async testPresidio(api: MamoriService): Promise<PresidioTestResult> {
    if (this.id == null) {
      throw new Error('Integration id is required for TEST_PRESIDIO');
    }
    const result = await api.call('TEST_PRESIDIO', this.id);
    const row = firstRow(result);
    return {
      analyzer_health: row ? String(col(row, 'analyzer_health') ?? '') : '',
      anonymizer_health: row ? String(col(row, 'anonymizer_health') ?? '') : '',
      languages: parseJsonList(row ? col(row, 'languages') : []),
      entities: parseJsonList(row ? col(row, 'entities') : []),
    };
  }

  public async testOpenBao(api: MamoriService): Promise<OpenBaoTestResult> {
    if (this.id == null) {
      throw new Error('Integration id is required for TEST_OPENBAO');
    }
    const result = await api.call('TEST_OPENBAO', this.id);
    const row = firstRow(result);
    return {
      http_status: row ? Number(col(row, 'http_status') ?? 0) : 0,
      initialized: isEnabledValue(row ? col(row, 'initialized') : 0),
      sealed: isEnabledValue(row ? col(row, 'sealed') : 0),
      address: row ? String(col(row, 'address') ?? '') : '',
      approle: row ? String(col(row, 'approle') ?? '') : '',
      has_approle: isEnabledValue(row ? col(row, 'has_approle') : 0),
    };
  }

  public async openBaoStatus(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Integration id is required for OPENBAO_STATUS');
    }
    return api.call('OPENBAO_STATUS', this.id);
  }

  public async unsealOpenBao(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Integration id is required for UNSEAL_OPENBAO');
    }
    return api.call('UNSEAL_OPENBAO', this.id);
  }

  public async sealOpenBao(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Integration id is required for SEAL_OPENBAO');
    }
    return api.call('SEAL_OPENBAO', this.id);
  }

  public async createOpenBaoApprole(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Integration id is required for CREATE_OPENBAO_APPROLE');
    }
    return api.call('CREATE_OPENBAO_APPROLE', this.id);
  }
}
