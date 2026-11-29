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
import { Tag, assignResourceTag, clearResourceTag } from './tag';

export type ScriptTargetType = 'MAMORI' | 'SQL' | 'SSH';

export type ScriptParamType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'datetime'
  | 'json_array'
  | 'password'
  | 'csv_file'
  | 'list'
  | 'msql_list';

export type ScriptParamDirection = 'in' | 'out' | 'inout';

export interface ScriptParameter {
  name: string;
  direction: ScriptParamDirection;
  type: ScriptParamType;
  default?: any;
  /** Static choices for type `list` */
  items?: string[];
  /** MSQL returning Text, Value columns for type `msql_list` */
  sql?: string;
  /** Optional UI hint for `list` / `msql_list` on the Run parameters page */
  hint?: string;
}

/** null = unrestricted; [] = deny high-risk mamori.* ops */
export type ScriptCapabilities = string[] | null;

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

function languageForTarget(targetType: ScriptTargetType): string {
  if (targetType === 'MAMORI') {
    return 'text/javascript';
  }
  if (targetType === 'SSH') {
    return 'text/x-sh';
  }
  return 'text/sql';
}

export class Script implements ISerializable {
  id?: number;
  name: string;
  target_type: ScriptTargetType;
  target_name: string | null;
  language: string;
  body: string;
  parameters: ScriptParameter[];
  capabilities: ScriptCapabilities;
  /** Optional grantee identity the script runs as (Hub RUN_AS). */
  run_as: string | null;
  /** SSH only: secret name for sudo elevation. */
  sudo_secret: string | null;
  /** SSH only: remote kickoff command (script body on stdin). */
  kickoff_cmd: string | null;

  public constructor(
    name: string,
    targetType: ScriptTargetType = 'MAMORI',
    body: string = '',
  ) {
    this.name = name;
    this.target_type = targetType;
    this.target_name = null;
    this.body = body;
    this.language = languageForTarget(targetType);
    this.parameters = [];
    this.capabilities = null;
    this.run_as = null;
    this.sudo_secret = null;
    this.kickoff_cmd = null;
  }

  public static build(ds: any): Script {
    const s = new Script(
      String(col(ds, 'name') ?? ''),
      String(col(ds, 'target_type') || 'MAMORI').toUpperCase() as ScriptTargetType,
      String(col(ds, 'body') || ''),
    );
    s.fromJSON(ds);
    return s;
  }

  public static async list(api: MamoriService): Promise<Script[]> {
    const res = await api.select('SELECT * FROM SYS.SCRIPTS ORDER BY name');
    return queryRows(res).map((r: any) => Script.build(r));
  }

  public static async getByName(api: MamoriService, name: string): Promise<Script | null> {
    const res = await api.select(
      `SELECT * FROM SYS.SCRIPTS WHERE lower(name) = lower('${name.replace(/'/g, "''")}')`,
    );
    const rows = queryRows(res);
    if (rows.length === 0) {
      return null;
    }
    return Script.build(rows[0]);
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
    const targetType = col(record, 'target_type');
    if (targetType != null) {
      this.target_type = String(targetType).toUpperCase() as ScriptTargetType;
    }
    const targetName = col(record, 'target_name');
    this.target_name = targetName == null || targetName === '' ? null : String(targetName);
    const language = col(record, 'language');
    if (language != null) {
      this.language = String(language);
    }
    const body = col(record, 'body');
    if (body != null) {
      this.body = String(body);
    }
    let parameters = col(record, 'parameters');
    if (typeof parameters === 'string') {
      try {
        parameters = JSON.parse(parameters);
      } catch {
        parameters = [];
      }
    }
    this.parameters = Array.isArray(parameters) ? parameters : [];
    let capabilities = col(record, 'capabilities');
    if (typeof capabilities === 'string') {
      try {
        capabilities = JSON.parse(capabilities);
      } catch {
        capabilities = null;
      }
    }
    this.capabilities = capabilities == null ? null : capabilities;
    const runAs = col(record, 'run_as');
    this.run_as = runAs == null || runAs === '' ? null : String(runAs);
    const sudoSecret = col(record, 'sudo_secret');
    this.sudo_secret =
      sudoSecret == null || sudoSecret === '' ? null : String(sudoSecret);
    const kickoffCmd = col(record, 'kickoff_cmd');
    this.kickoff_cmd =
      kickoffCmd == null || kickoffCmd === '' ? null : String(kickoffCmd);
    return this;
  }

  toJSON(): any {
    const res: any = {};
    for (const prop in this) {
      res[prop] = (this as any)[prop];
    }
    return res;
  }

  withBody(body: string): Script {
    this.body = body;
    return this;
  }

  withTarget(targetType: ScriptTargetType, targetName: string | null = null): Script {
    this.target_type = targetType;
    this.target_name = targetName;
    this.language = languageForTarget(targetType);
    if (targetType !== 'SSH') {
      this.sudo_secret = null;
      this.kickoff_cmd = null;
    }
    return this;
  }

  withParameters(parameters: ScriptParameter[]): Script {
    this.parameters = parameters;
    return this;
  }

  withCapabilities(capabilities: ScriptCapabilities): Script {
    this.capabilities = capabilities;
    return this;
  }

  withRunAs(runAs: string | null): Script {
    this.run_as = runAs == null || runAs === '' ? null : String(runAs);
    return this;
  }

  withSudoSecret(sudoSecret: string | null): Script {
    this.sudo_secret =
      sudoSecret == null || sudoSecret === '' ? null : String(sudoSecret);
    return this;
  }

  withKickoffCmd(kickoffCmd: string | null): Script {
    this.kickoff_cmd =
      kickoffCmd == null || kickoffCmd === '' ? null : String(kickoffCmd);
    return this;
  }

  public async create(api: MamoriService): Promise<any> {
    const result = await api.call(
      'CREATE_SCRIPT',
      this.name,
      this.target_type,
      this.target_name,
      this.body,
      JSON.stringify(this.parameters || []),
      this.capabilities == null ? null : JSON.stringify(this.capabilities),
      this.run_as,
      this.sudo_secret,
      this.kickoff_cmd,
    );
    const id = extractId(result);
    if (id != null) {
      this.id = id;
    }
    return result;
  }

  public async update(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Script id is required for update');
    }
    return api.call(
      'UPDATE_SCRIPT',
      this.id,
      this.name,
      this.target_type,
      this.target_name,
      this.body,
      JSON.stringify(this.parameters || []),
      this.capabilities == null ? null : JSON.stringify(this.capabilities),
      this.run_as,
      this.sudo_secret,
      this.kickoff_cmd,
    );
  }

  public async delete(api: MamoriService): Promise<any> {
    if (this.id == null) {
      throw new Error('Script id is required for delete');
    }
    return api.call('DELETE_SCRIPT', this.id);
  }

  /** Assign a tag to this script via ASSIGN_TAG. */
  public async addTag(api: MamoriService, tag: Tag | number | string): Promise<any> {
    return assignResourceTag(api, 'script', this.name, tag);
  }

  /** Remove a tag from this script via CLEAR_TAG. Pass '*' to clear all. */
  public async removeTag(
    api: MamoriService,
    tag: Tag | number | string | '*',
  ): Promise<any> {
    return clearResourceTag(api, 'script', this.name, tag);
  }

  public async run(api: MamoriService, inputs: Record<string, any> = {}): Promise<any> {
    const result = await api.call('RUN_SCRIPT', this.name, JSON.stringify(inputs || {}));
    const row = firstRow(result);
    if (row && typeof row === 'object') {
      const out: any = {
        success: col(row, 'success'),
        result: col(row, 'result'),
        error: col(row, 'error'),
      };
      if (typeof out.result === 'string') {
        try {
          out.result = JSON.parse(out.result);
        } catch {
          /* keep string */
        }
      }
      if (out.success === 'true' || out.success === true) {
        out.success = true;
      } else if (out.success === 'false' || out.success === false) {
        out.success = false;
      }
      return out;
    }
    return row ?? result;
  }
}
