export type HierarchyFlags = {
  schema_is_same_as_db?: boolean | string | number;
  can_switch_db?: boolean | string | number;
  name_path_length?: number | string;
};

export type PathFields = {
  datasource: string;
  database: string;
  schema: string;
  object: string;
  /** Present when the optional Column field is in use (defaults to "" when appended). */
  column?: string;
};

export type TypedPathNode = {
  name?: string;
  type?: string;
  datatype?: string;
  schema_is_same_as_db?: boolean | string | number;
  can_switch_db?: boolean | string | number;
  system_id?: string | number;
};

/** Read hierarchy flags from the datasource node in a typed path, if present. */
export function flagsFromTypedPath(
  typedPath: TypedPathNode[] | null | undefined
): HierarchyFlags {
  const path = Array.isArray(typedPath) ? typedPath : [];
  for (let i = 0; i < path.length; i++) {
    const node = path[i] || {};
    if (String(node.type || "").toLowerCase() === "datasource") {
      return {
        schema_is_same_as_db: node.schema_is_same_as_db,
        can_switch_db: node.can_switch_db,
      };
    }
  }
  return {};
}

export type PathLevel =
  | "datasource"
  | "database"
  | "schema"
  | "object"
  | "column";

export const LEVELS: PathLevel[] = [
  "datasource",
  "database",
  "schema",
  "object",
  "column",
];

const OBJECT_TYPES: { [key: string]: boolean } = {
  table: true,
  view: true,
  procedure: true,
  collection: true,
  resultset: true,
};

const COLUMN_TYPES: { [key: string]: boolean } = {
  column: true,
  resultsetcolumn: true,
};

export function emptyPathFields(): PathFields {
  return {
    datasource: "",
    database: "",
    schema: "",
    object: "",
  };
}

/** Column field may be appended beyond TABLE scope for browsing. */
export function canAppendColumnField(
  scope: string | null | undefined,
  columnFieldVisible: boolean
): boolean {
  if (columnFieldVisible) {
    return false;
  }
  return String(scope || "").toUpperCase() === "TABLE";
}

export function hasColumnField(
  _fields: PathFields | null | undefined,
  columnFieldVisible: boolean
): boolean {
  return !!columnFieldVisible;
}

/** Ensure a Column path field exists (empty when unset). */
export function appendColumnField(
  fields: PathFields | null | undefined
): PathFields {
  const next = Object.assign(emptyPathFields(), fields || {});
  if (next.column == null) {
    next.column = "";
  }
  return next;
}

/** Drop the optional Column field (e.g. when hiding the UI control). */
export function removeColumnField(
  fields: PathFields | null | undefined
): PathFields {
  const next = Object.assign(emptyPathFields(), fields || {});
  delete next.column;
  return next;
}

export function createPathRow(): PathFields {
  return emptyPathFields();
}

function coerceBool(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "t" || value === "true";
}

export function normalizeFlags(flags?: HierarchyFlags | null): HierarchyFlags {
  const f = flags || {};
  return {
    schema_is_same_as_db: coerceBool(f.schema_is_same_as_db),
    can_switch_db: coerceBool(f.can_switch_db),
    name_path_length:
      f.name_path_length == null || f.name_path_length === ("" as unknown)
        ? undefined
        : Number(f.name_path_length),
  };
}

function nodeName(node: TypedPathNode): string {
  const name = node && node.name != null ? String(node.name).trim() : "";
  return name;
}

function isUnsetPathValue(value: unknown): boolean {
  if (value == null) {
    return true;
  }
  const s = String(value).trim();
  return !s || s === "*";
}

/**
 * Map a DatasourceTree typedPath to path fields by node type (never by index).
 * Absent levels stay empty. For schema-as-db hierarchies only, a schema node also
 * fills Database when Database is still unset.
 */
export function fieldsFromTypedPath(
  typedPath: TypedPathNode[] | null | undefined,
  flags?: HierarchyFlags | null
): PathFields {
  const f = normalizeFlags(flags);
  const fields = emptyPathFields();
  const path = Array.isArray(typedPath) ? typedPath : [];

  for (let i = 0; i < path.length; i++) {
    const node = path[i] || {};
    const type = String(node.type || "").toLowerCase();
    const name = nodeName(node);

    if (type === "datasource") {
      fields.datasource = name;
    } else if (type === "database") {
      fields.database = name;
    } else if (type === "schema") {
      fields.schema = name;
      // Schema-as-db trees emit schema with no database node; mirror into Database.
      if (f.schema_is_same_as_db && isUnsetPathValue(fields.database)) {
        fields.database = name;
      }
    } else if (OBJECT_TYPES[type]) {
      fields.object = name;
    } else if (COLUMN_TYPES[type]) {
      fields.column = name;
    }
  }

  return fields;
}

/** Quote a single hierarchy identifier for federated SQL. */
export function quoteHierarchyIdent(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function pathSegmentValue(value: unknown): string {
  const s = value == null ? "" : String(value).trim();
  if (!s || s === "*") {
    return "";
  }
  return s;
}

/**
 * Build a dotted federated FQN from path fields, quoting each non-wildcard
 * segment. Empty / "*" levels are omitted.
 */
export function buildFederatedFullName(
  fields: PathFields | null | undefined
): string {
  const src = fields || emptyPathFields();
  const parts = [
    pathSegmentValue(src.datasource),
    pathSegmentValue(src.database),
    pathSegmentValue(src.schema),
    pathSegmentValue(src.object),
  ]
    .filter((p) => !!p)
    .map((p) => quoteHierarchyIdent(p));
  return parts.join(".");
}

function filterValue(value: unknown): string {
  const s = value == null ? "" : String(value).trim();
  if (!s || s === "*") {
    return "";
  }
  return s;
}

/**
 * Convert path fields into DatasourceTree name-filter props.
 * "*" / empty clears a level. When schema_is_same_as_db and Database is
 * empty but Schema is set, Schema is also applied as databaseNameFilter
 * because schemas hang directly under the datasource.
 */
export function filtersFromFields(
  fields: PathFields | null | undefined,
  flags?: HierarchyFlags | null
): {
  datasourceNameFilter: string;
  databaseNameFilter: string;
  schemaNameFilter: string;
  objectNameFilter: string;
  columnNameFilter: string;
} {
  const f = normalizeFlags(flags);
  const src = fields || emptyPathFields();
  let databaseNameFilter = filterValue(src.database);
  const schemaNameFilter = filterValue(src.schema);

  if (f.schema_is_same_as_db && !databaseNameFilter && schemaNameFilter) {
    databaseNameFilter = schemaNameFilter;
  }

  return {
    datasourceNameFilter: filterValue(src.datasource),
    databaseNameFilter,
    schemaNameFilter,
    objectNameFilter: filterValue(src.object),
    columnNameFilter: filterValue(src.column),
  };
}

/** Higher-level edit resets all lower levels to empty. */
export function clearLowerFields(
  fields: PathFields | null | undefined,
  changedLevel: PathLevel
): PathFields {
  const next = Object.assign(emptyPathFields(), fields || {});
  const idx = LEVELS.indexOf(changedLevel);
  if (idx < 0) {
    return next;
  }
  const columnIdx = LEVELS.indexOf("column");
  for (let i = idx + 1; i < LEVELS.length; i++) {
    const level = LEVELS[i];
    if (level === "column" && next.column == null) {
      continue;
    }
    next[level] = "";
  }
  if (idx < columnIdx && next.column != null) {
    next.column = "";
  }
  return next;
}

/** "All" / empty → "%"; otherwise LIKE pattern for TYPEDESCRIPTION. */
export function filtertypeForDbType(typeDescription: string | null | undefined): string {
  const s = typeDescription == null ? "" : String(typeDescription).trim();
  if (!s || /^all$/i.test(s)) {
    return "%";
  }
  return s;
}

export function clampActiveIndex(
  rows: PathFields[] | null | undefined,
  activeIndex: number
): number {
  const len = Array.isArray(rows) ? rows.length : 0;
  if (len <= 0) {
    return 0;
  }
  const n = Number(activeIndex);
  if (!Number.isFinite(n) || n < 0) {
    return 0;
  }
  return Math.min(Math.floor(n), len - 1);
}

export function removePathRow(
  rows: PathFields[],
  index: number,
  activeIndex: number
): { rows: PathFields[]; activeIndex: number } {
  if (!Array.isArray(rows) || rows.length <= 1) {
    return {
      rows: rows && rows.length ? rows.slice() : [emptyPathFields()],
      activeIndex: 0,
    };
  }
  const next = rows.slice();
  const removeAt = Math.max(0, Math.min(index, next.length - 1));
  next.splice(removeAt, 1);
  let active = clampActiveIndex(rows, activeIndex);
  if (removeAt < active) {
    active -= 1;
  } else if (removeAt === active) {
    active = Math.min(active, next.length - 1);
  }
  return { rows: next, activeIndex: clampActiveIndex(next, active) };
}

export function applyPasteToActiveRow(
  rows: PathFields[],
  activeIndex: number,
  typedPath: TypedPathNode[] | null | undefined,
  flags?: HierarchyFlags | null
): { rows: PathFields[]; activeIndex: number } {
  const list = Array.isArray(rows) && rows.length ? rows.slice() : [emptyPathFields()];
  const idx = clampActiveIndex(list, activeIndex);
  list[idx] = fieldsFromTypedPath(typedPath, flags);
  return { rows: list, activeIndex: idx };
}

export type TableRefFromColumnPath = {
  tableName: string;
  tableType: "table" | "resultset";
  columnName: string;
  columnDatatype: string;
};

/**
 * Build the federated table FQN + column for a DatasourceTree column typedPath.
 * Uses fieldsFromTypedPath so schema-as-db (MySQL/Postgres) mirrors schema into
 * Database and yields a 4-part name (not a 3-part name that Derby misreads).
 */
export function tableRefFromColumnTypedPath(
  typedPath: TypedPathNode[] | null | undefined
): TableRefFromColumnPath {
  const path = Array.isArray(typedPath) ? typedPath : [];
  const leaf = path.length ? path[path.length - 1] || {} : {};
  const tablePath = path.length > 1 ? path.slice(0, -1) : path;

  let tableType: "table" | "resultset" = "table";
  for (let i = 0; i < tablePath.length; i++) {
    if (String((tablePath[i] || {}).type || "").toLowerCase() === "resultsets") {
      tableType = "resultset";
      break;
    }
  }

  const flags = flagsFromTypedPath(path);
  const fields = fieldsFromTypedPath(tablePath, flags);
  const tableName = buildFederatedFullName(fields);
  const rawCol = leaf && leaf.name != null ? String(leaf.name).trim() : "";
  const columnName = rawCol ? quoteHierarchyIdent(rawCol) : '""';
  const columnDatatype =
    leaf && leaf.datatype != null ? String(leaf.datatype) : "";

  return { tableName, tableType, columnName, columnDatatype };
}
