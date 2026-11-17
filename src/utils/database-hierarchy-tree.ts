export type HierarchyChildRow = {
  name?: string;
  fullname?: string;
  type?: string;
  datatype?: string;
  datasource_type?: string | number;
  databasename?: string | null;
  schema_is_same_as_db?: boolean | string | number;
  can_switch_db?: boolean | string | number;
  SCHEMA_IS_SAME_AS_DB?: boolean | string | number;
  CAN_SWITCH_DB?: boolean | string | number;
};

export type TypedPathNode = {
  name?: string;
  type?: string;
  datatype?: string;
  schema_is_same_as_db?: boolean | string | number;
  can_switch_db?: boolean | string | number;
};

export type DatasourceChildLoad =
  | { call: "get_remote_objects_volt" }
  | { call: "get_remote_databases" }
  | { call: "get_remote_schemas"; databaseName: string | null }
  | { call: "get_remote_databases_then_schemas_null" };

const OBJECT_TYPES: { [key: string]: boolean } = {
  table: true,
  view: true,
  procedure: true,
  collection: true,
  resultset: true,
};

function quoteIdent(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

/** Prefer explicit databaseName prop, else item.databasename; trim; empty → null. */
export function resolveDatasourceDatabaseName(
  databaseName: string | null | undefined,
  item?: { databasename?: string | null } | null
): string | null {
  const fromProp = databaseName == null ? "" : String(databaseName).trim();
  if (fromProp) {
    return fromProp;
  }
  const fromItem =
    item && item.databasename != null ? String(item.databasename).trim() : "";
  return fromItem || null;
}

/**
 * Resolve the database name used for Oracle-style loads / FQN.
 * When !canChangeDb, a committed Database field (databaseNameFilter) overrides
 * DATABASENAME so path fields drive get_remote_schemas and describe_query.
 */
export function resolveEffectiveDatabaseName(opts: {
  propDatabaseName?: string | null;
  item?: { databasename?: string | null } | null;
  databaseNameFilter?: string | null;
  canChangeDb: boolean;
}): string | null {
  if (!opts.canChangeDb) {
    const fromFilter =
      opts.databaseNameFilter == null
        ? ""
        : String(opts.databaseNameFilter).trim();
    if (fromFilter && fromFilter !== "*") {
      return fromFilter;
    }
  }
  return resolveDatasourceDatabaseName(opts.propDatabaseName, opts.item);
}

/**
 * Append a child node to typedPath. Under a !canChangeDb datasource with a
 * resolved DB, insert a synthetic database node before the child (UI stays flat).
 */
export function appendChildTypedPath(opts: {
  parentTypedPath?: TypedPathNode[] | null;
  parentType: string;
  child: HierarchyChildRow;
  canChangeDb: boolean;
  schemaIsDb: boolean;
  resolvedDatabase?: string | null;
}): TypedPathNode[] {
  const parent = Array.isArray(opts.parentTypedPath)
    ? opts.parentTypedPath.slice()
    : [];
  const childNode: TypedPathNode = {
    name: opts.child.name,
    type: opts.child.type,
    datatype: opts.child.datatype,
  };
  if (opts.child.schema_is_same_as_db != null) {
    childNode.schema_is_same_as_db = opts.child.schema_is_same_as_db as
      | boolean
      | string
      | number;
  } else if ((opts.child as any).SCHEMA_IS_SAME_AS_DB != null) {
    childNode.schema_is_same_as_db = (opts.child as any).SCHEMA_IS_SAME_AS_DB;
  }
  if (opts.child.can_switch_db != null) {
    childNode.can_switch_db = opts.child.can_switch_db as
      | boolean
      | string
      | number;
  } else if ((opts.child as any).CAN_SWITCH_DB != null) {
    childNode.can_switch_db = (opts.child as any).CAN_SWITCH_DB;
  }

  const injectDb =
    opts.parentType === "datasource" &&
    !opts.canChangeDb &&
    !opts.schemaIsDb &&
    !!opts.resolvedDatabase &&
    String(opts.child.type || "").toLowerCase() !== "database" &&
    String(opts.child.type || "").toLowerCase() !== "resultsets";

  if (injectDb) {
    parent.push({ name: String(opts.resolvedDatabase), type: "database" });
  }
  parent.push(childNode);
  return parent;
}

/**
 * Build the fullname segment(s) contributed by a child under its parent.
 * Oracle flat schemas under datasource include the resolved DB segment.
 */
export function childFullNameSegment(opts: {
  parentType: string;
  child: HierarchyChildRow;
  canChangeDb: boolean;
  schemaIsDb: boolean;
  resolvedDatabase?: string | null;
  datasourceType?: number | string | null;
}): string {
  const name = String(
    opts.child.fullname || opts.child.name || ""
  );
  const childType = String(opts.child.type || "").toLowerCase();
  const typeId = Number(opts.datasourceType);

  let segment: string;
  if (opts.schemaIsDb && childType === "schema") {
    if (typeId === 310) {
      segment = '"default".' + quoteIdent(name);
    } else {
      segment = quoteIdent(name) + "." + quoteIdent(name);
    }
  } else {
    segment = quoteIdent(name);
  }

  const injectDb =
    opts.parentType === "datasource" &&
    !opts.canChangeDb &&
    !opts.schemaIsDb &&
    !!opts.resolvedDatabase &&
    childType !== "database" &&
    childType !== "resultsets";

  if (injectDb) {
    return quoteIdent(String(opts.resolvedDatabase)) + "." + segment;
  }
  return segment;
}

/**
 * Decide how to load children under a datasource node.
 * Oracle-style (!canChangeDb && !schemaIsDb) with a DB name → schemas(name).
 * Without a DB name → try databases, then fall back to schemas(null).
 */
export function chooseDatasourceChildLoad(opts: {
  datasourceType?: number | string | null;
  schemaIsDb: boolean;
  canChangeDb: boolean;
  databaseName: string | null;
}): DatasourceChildLoad {
  const typeId = Number(opts.datasourceType);
  if (typeId === 310) {
    return { call: "get_remote_objects_volt" };
  }
  if (opts.schemaIsDb) {
    return { call: "get_remote_schemas", databaseName: null };
  }
  if (opts.canChangeDb) {
    return { call: "get_remote_databases" };
  }
  if (opts.databaseName) {
    return { call: "get_remote_schemas", databaseName: opts.databaseName };
  }
  return { call: "get_remote_databases_then_schemas_null" };
}

/** True when the databases probe returned no real DB rows (Result Sets alone ≠ success). */
export function shouldFallbackToSchemasNull(
  strategy: DatasourceChildLoad,
  databaseRows: HierarchyChildRow[] | null | undefined
): boolean {
  if (strategy.call !== "get_remote_databases_then_schemas_null") {
    return false;
  }
  const rows = Array.isArray(databaseRows) ? databaseRows : [];
  return !rows.some((row) => {
    const type = String(row && row.type != null ? row.type : "").toLowerCase();
    return type && type !== "resultsets";
  });
}

export type FilterHierarchyChildRowsOpts = {
  parentType: string;
  canChangeDb: boolean;
  hideHub?: boolean;
  datasourceNameFilter?: string;
  databaseNameFilter?: string;
  schemaNameFilter?: string;
  objectNameFilter?: string;
  rows: HierarchyChildRow[];
};

/**
 * Filter loaded tree children. Under datasource:
 * canChangeDb → databaseNameFilter; else → schemaNameFilter (Oracle schemas).
 * Result Sets always kept. Object filter applies to object-typed children under datasource.
 */
export function filterHierarchyChildRows(
  opts: FilterHierarchyChildRowsOpts
): HierarchyChildRow[] {
  let rows = Array.isArray(opts.rows) ? opts.rows.slice() : [];

  if (opts.parentType === "root" && opts.hideHub) {
    rows = rows.filter((row) => {
      const name = String(row.name || row.fullname || "").toUpperCase();
      const typeId = String(row.datasource_type != null ? row.datasource_type : "");
      return name !== "HUB" && typeId !== "10";
    });
  }

  let filter = "";
  if (opts.parentType === "root") {
    filter = opts.datasourceNameFilter || "";
  } else if (opts.parentType === "datasource") {
    filter = opts.canChangeDb
      ? opts.databaseNameFilter || ""
      : opts.schemaNameFilter || "";
  } else if (opts.parentType === "database") {
    filter = opts.schemaNameFilter || "";
  } else if (opts.parentType === "schema") {
    filter = opts.objectNameFilter || "";
  } else {
    return rows;
  }

  const needle =
    filter && String(filter).trim() ? String(filter).trim().toLowerCase() : "";
  const objectNeedle =
    opts.parentType === "datasource" &&
    opts.objectNameFilter &&
    String(opts.objectNameFilter).trim()
      ? String(opts.objectNameFilter).trim().toLowerCase()
      : "";

  if (!needle && !objectNeedle) {
    return rows;
  }

  return rows.filter((row) => {
    if (row.type === "resultsets") {
      return true;
    }
    const name = String(row.name || row.fullname || "").toLowerCase();
    if (needle && name.indexOf(needle) === -1) {
      return false;
    }
    const rowType = String(row.type || "").toLowerCase();
    if (objectNeedle && OBJECT_TYPES[rowType] && name.indexOf(objectNeedle) === -1) {
      return false;
    }
    return true;
  });
}
