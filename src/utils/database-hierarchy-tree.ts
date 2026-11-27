import {
  buildFederatedFullName,
  fieldsFromTypedPath,
} from "./database-hierarchy-path";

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
  systemid?: string | number;
  id?: string | number;
  system_id?: string | number;
  status?: string | null;
  available?: boolean | string | number | null;
};

export type TypedPathNode = {
  name?: string;
  type?: string;
  datatype?: string;
  schema_is_same_as_db?: boolean | string | number;
  can_switch_db?: boolean | string | number;
  system_id?: string | number;
};

/** VoltDB remote system type id (SYSREMOTESYSTEMTYPES). */
export const VOLT_SYSTEM_TYPE_ID = 310;

/** Synthetic database/schema name used for VoltDB hierarchy browsing. */
export const VOLT_DUMMY_NAME = "voltdb";

export type DatasourceChildLoad =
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

/** SQL string literal quoting matching mamori libs/utils quote(). */
function sqlQuote(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return "null";
  }
  return "'" + String(value).replace(/'/g, "''") + "'";
}

export type BuildChildQueryNode = {
  type: string;
  filtertype?: string;
  hideHub?: boolean;
  systemId?: string | number;
  itemId?: string | number;
  databaseName?: string | null;
  name?: string;
  fullname?: string;
  path?: string[];
  schemaIsDb?: boolean;
  canChangeDb?: boolean;
  datasource_type?: number | string | null;
  typedPath?: TypedPathNode[] | null;
  resolvedDatabase?: string | null;
};

export type BuildChildQueryResult = {
  query: string | null;
  sortNeeded: boolean;
  loadStrategy?: DatasourceChildLoad;
  /** When set, fillNode applies these rows without running SQL (e.g. VoltDB dummies). */
  syntheticChildren?: HierarchyChildRow[];
};

/**
 * Icon name for a hierarchy node type (DatasourceTree mounted switch).
 */
export function iconForHierarchyNode(
  type: string | null | undefined,
  name?: string | null
): string {
  switch (String(type || "").toLowerCase()) {
    case "collection":
      return "list";
    case "column":
    case "resultsetcolumn":
      return "column";
    case "database":
      return "database";
    case "datasource": {
      const upper = String(name || "").toUpperCase();
      if (upper === "CIRRO" || upper === "HUB" || upper === "SYS") {
        return "mamori";
      }
      return "server";
    }
    case "parameter":
      return "variable";
    case "procedure":
      return "cog";
    case "resultset":
    case "table":
      return "table";
    case "view":
      return "show";
    case "schema":
      return "folder";
    default:
      return "";
  }
}

/**
 * Build the child-load SQL for a hierarchy node (DatasourceTree.fillNode).
 */
export function buildChildQuery(node: BuildChildQueryNode): BuildChildQueryResult {
  const type = String(node.type || "").toLowerCase();
  let query: string | null = null;
  let sortNeeded = false;
  let loadStrategy: DatasourceChildLoad | undefined;

  switch (type) {
    case "root": {
      const filtertype = node.filtertype == null ? "%" : String(node.filtertype);
      query =
        "SELECT sys.SYSTEMID AS id, sys.SYSTEMID AS systemid, sys.SYSTEMNAME as name, t.TYPENAME, 'datasource' AS type, sys.available," +
        "  sys.latest_connection, sys.status, case when SYSTEMOWNER is null then 1 else 2 end AS rank, sys.SYSTEMTYPEID AS datasource_type," +
        "  case when sys.SYSTEMTYPEID in (1, 30, 300, 310) then true else false end as schema_is_same_as_db," +
        "  case when sys.SYSTEMTYPEID in (1, 9, 300) then true else false end as can_switch_db," +
        "  sys.DATABASENAME as databasename" +
        "  FROM SYS.SYSREMOTESYSTEMS sys" +
        "  JOIN SYS.SYSREMOTESYSTEMTYPES t ON t.TYPEID = sys.SYSTEMTYPEID and (" +
        sqlQuote(filtertype) +
        " = '%' or upper(t.TYPENAME) = upper(" +
        sqlQuote(filtertype) +
        ") or t.TYPEDESCRIPTION like " +
        sqlQuote(filtertype) +
        ")" +
        " WHERE sys.AUTHORIZED=1 and sys.SYSTEMNAME <> 'MAMORI'" +
        " and exists (select 1 from SYS.DATASOURCES ds where ds.systemid = sys.systemid and ds.enabled)" +
        " and (sys.status is null or lower(rtrim(cast(sys.status as varchar(256)))) <> 'disabled')" +
        (node.hideHub
          ? " and upper(sys.SYSTEMNAME) <> 'HUB' and sys.SYSTEMTYPEID <> 10"
          : "") +
        " ORDER BY rank, lower(SYSTEMNAME)";
      break;
    }
    case "datasource": {
      if (Number(node.datasource_type) === VOLT_SYSTEM_TYPE_ID) {
        return {
          query: null,
          sortNeeded: false,
          syntheticChildren: [
            {
              type: "database",
              name: VOLT_DUMMY_NAME,
              systemid: node.systemId,
            },
          ],
        };
      }
      loadStrategy = chooseDatasourceChildLoad({
        datasourceType: node.datasource_type,
        schemaIsDb: !!node.schemaIsDb,
        canChangeDb: !!node.canChangeDb,
        databaseName: node.resolvedDatabase == null ? null : node.resolvedDatabase,
      });
      query = datasourceChildQuerySql(node.systemId, node.itemId, loadStrategy);
      break;
    }
    case "database":
      if (Number(node.datasource_type) === VOLT_SYSTEM_TYPE_ID) {
        return {
          query: null,
          sortNeeded: false,
          syntheticChildren: [
            {
              type: "schema",
              name: VOLT_DUMMY_NAME,
              systemid: node.systemId,
            },
          ],
        };
      }
      query =
        "call get_remote_schemas(" +
        String(node.systemId) +
        ", " +
        sqlQuote(node.itemId == null ? null : String(node.itemId)) +
        ")";
      break;
    case "schema":
      query =
        "call get_remote_objects(" +
        String(node.systemId) +
        ", " +
        sqlQuote(node.databaseName == null ? null : String(node.databaseName)) +
        ", " +
        sqlQuote(node.itemId == null ? null : String(node.itemId)) +
        ")";
      sortNeeded = true;
      break;
    case "table":
    case "view": {
      const fields = fieldsFromTypedPath(node.typedPath, {
        schema_is_same_as_db: node.schemaIsDb,
        can_switch_db: node.canChangeDb,
      });
      const fqn = buildFederatedFullName(fields);
      query = "describe_query select * from " + (fqn || node.fullname || "");
      break;
    }
    case "procedure": {
      const path = Array.isArray(node.path) ? node.path : [];
      if (2 < path.length) {
        query =
          "CALL GET_REMOTE_PROCEDURE_PARAMETERS(" +
          String(node.systemId) +
          ", " +
          sqlQuote(node.databaseName == null ? null : String(node.databaseName)) +
          ", " +
          sqlQuote(path[path.length - 2]) +
          ", " +
          sqlQuote(node.name == null ? null : String(node.name)) +
          ")";
      } else {
        query =
          "CALL GET_REMOTE_PROCEDURE_PARAMETERS(" +
          String(node.systemId) +
          ", " +
          sqlQuote(node.databaseName == null ? null : String(node.databaseName)) +
          ", '*', " +
          sqlQuote(node.name == null ? null : String(node.name)) +
          ")";
      }
      sortNeeded = false;
      break;
    }
    case "resultsets":
      query =
        "call result_set_info(" +
        sqlQuote(node.databaseName == null ? null : String(node.databaseName)) +
        ", null)";
      break;
    case "resultset": {
      const path = Array.isArray(node.path) ? node.path : [];
      query =
        "call result_set_info(" +
        sqlQuote(path[0] == null ? null : String(path[0])) +
        ", " +
        sqlQuote(node.name == null ? null : String(node.name)) +
        ")";
      break;
    }
    default:
      break;
  }

  return { query, sortNeeded, loadStrategy };
}

/** SQL for a DatasourceChildLoad strategy (DatasourceTree.datasourceChildQuery). */
export function datasourceChildQuerySql(
  systemId: string | number | null | undefined,
  itemId: string | number | null | undefined,
  strategy: DatasourceChildLoad
): string | null {
  switch (strategy.call) {
    case "get_remote_databases":
    case "get_remote_databases_then_schemas_null":
      return "call get_remote_databases(" + String(itemId) + ")";
    case "get_remote_schemas":
      return (
        "call get_remote_schemas(" +
        String(systemId) +
        ", " +
        sqlQuote(strategy.databaseName) +
        ")"
      );
    default:
      return null;
  }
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
  const childType = String(opts.child.type || "").toLowerCase();
  if (childType === "datasource") {
    const sid =
      opts.child.systemid != null
        ? opts.child.systemid
        : opts.child.system_id != null
          ? opts.child.system_id
          : opts.child.id;
    if (sid != null && sid !== "") {
      childNode.system_id = sid;
    }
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

  let segment: string;
  if (opts.schemaIsDb && childType === "schema") {
    segment = quoteIdent(name) + "." + quoteIdent(name);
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
  // VoltDB (310) is handled in buildChildQuery via syntheticChildren, not SQL.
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
  nameFilterEnabled?: boolean;
  datasourceNameFilter?: string;
  databaseNameFilter?: string;
  schemaNameFilter?: string;
  objectNameFilter?: string;
  columnNameFilter?: string;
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

  if (opts.parentType === "root") {
    rows = rows.filter((row) => {
      const status = String(row.status == null ? "" : row.status)
        .trim()
        .toLowerCase();
      if (status === "disabled") {
        return false;
      }
      if (!opts.hideHub) {
        return true;
      }
      const name = String(row.name || row.fullname || "").toUpperCase();
      const typeId = String(
        row.datasource_type != null ? row.datasource_type : ""
      );
      return name !== "HUB" && typeId !== "10";
    });
  }

  if (opts.nameFilterEnabled === false) {
    return rows;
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
  } else if (
    opts.parentType === "table" ||
    opts.parentType === "view" ||
    opts.parentType === "resultset"
  ) {
    filter = opts.columnNameFilter || "";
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

export type HierarchyNameFilters = {
  datasourceNameFilter?: string;
  databaseNameFilter?: string;
  schemaNameFilter?: string;
  objectNameFilter?: string;
  columnNameFilter?: string;
};

function filterNeedle(value: string | null | undefined): string {
  const s = value == null ? "" : String(value).trim();
  if (!s || s === "*") {
    return "";
  }
  return s.toLowerCase();
}

/**
 * Whether a tree node should auto-open based on path field filters.
 * Applies at datasource / database / schema / object levels (substring match).
 */
export function shouldAutoExpandNode(opts: {
  type: string | null | undefined;
  name: string | null | undefined;
  filters: HierarchyNameFilters | null | undefined;
}): boolean {
  const filters = opts.filters || {};
  const type = String(opts.type || "").toLowerCase();
  let needle = "";
  if (type === "datasource") {
    needle = filterNeedle(filters.datasourceNameFilter);
  } else if (type === "database") {
    needle = filterNeedle(filters.databaseNameFilter);
  } else if (type === "schema") {
    needle = filterNeedle(filters.schemaNameFilter);
  } else if (OBJECT_TYPES[type]) {
    needle = filterNeedle(filters.objectNameFilter);
  } else if (type === "column" || type === "resultsetcolumn") {
    needle = filterNeedle(filters.columnNameFilter);
  } else {
    return false;
  }
  if (!needle) {
    return false;
  }
  const name = String(opts.name || "").toLowerCase();
  return name.indexOf(needle) !== -1;
}

/**
 * Insert database-group subheading rows when schemas (etc.) under a datasource
 * carry distinct databasename values. Skipped for schema-as-db and when
 * children are already database nodes.
 */
export function groupHierarchyRowsByDatabase(
  rows: HierarchyChildRow[] | null | undefined,
  opts?: { schemaIsDb?: boolean } | null
): HierarchyChildRow[] {
  const list = Array.isArray(rows) ? rows.slice() : [];
  if (opts && opts.schemaIsDb) {
    return list;
  }
  if (list.some((r) => String(r.type || "").toLowerCase() === "database")) {
    return list;
  }

  const leading: HierarchyChildRow[] = [];
  const rest: HierarchyChildRow[] = [];
  list.forEach((row) => {
    const type = String(row.type || "").toLowerCase();
    if (type === "resultsets" || type === "database-group") {
      leading.push(row);
    } else {
      rest.push(row);
    }
  });

  const byDb: { [key: string]: HierarchyChildRow[] } = {};
  const dbOrder: string[] = [];
  let anyDb = false;
  rest.forEach((row) => {
    const db =
      row.databasename != null && String(row.databasename).trim()
        ? String(row.databasename).trim()
        : "";
    if (db) {
      anyDb = true;
    }
    const key = db || "";
    if (!byDb[key]) {
      byDb[key] = [];
      dbOrder.push(key);
    }
    byDb[key].push(row);
  });

  if (!anyDb) {
    return list;
  }

  dbOrder.sort((a, b) => {
    if (!a) {
      return 1;
    }
    if (!b) {
      return -1;
    }
    return a.localeCompare(b);
  });

  const out: HierarchyChildRow[] = leading.slice();
  dbOrder.forEach((db) => {
    const group = byDb[db] || [];
    group.sort((a, b) =>
      String(a.name || a.fullname || "").localeCompare(
        String(b.name || b.fullname || "")
      )
    );
    if (db) {
      out.push({
        name: db,
        fullname: db,
        type: "database-group",
        databasename: db,
      });
    }
    group.forEach((row) => out.push(row));
  });
  return out;
}
