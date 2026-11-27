import {
  emptyPathFields,
  PathFields,
  PathLevel,
  TypedPathNode,
} from "./database-hierarchy-path";

export type ExplorerLevel = PathLevel;

export const LEVELS: ExplorerLevel[] = [
  "datasource",
  "database",
  "schema",
  "object",
  "column",
];

/** Tree browse / expand fetchers (single-DS GET_REMOTE_* style). */
export type HierarchyFetchers = {
  datasources: (type: string, filter: string) => Promise<any[]>;
  databases: (id: any, filter: string) => Promise<any[]>;
  schemas: (id: any, database: string, filter: string) => Promise<any[]>;
  objects: (
    id: any,
    database: string,
    schema: string,
    filter: string
  ) => Promise<any[]>;
};

/** Server-side parallel SEARCH_* procedure wrappers — one CALL per level. */
export type HierarchySearchers = {
  searchDatasources: (
    typeFilter: string,
    nameFilter: string,
    limit?: number
  ) => Promise<any[]>;
  searchDatabases: (
    datasourceFilter: string,
    databaseFilter: string,
    limit?: number
  ) => Promise<any[]>;
  searchSchemas: (
    datasourceFilter: string,
    databaseFilter: string,
    schemaFilter: string,
    limit?: number
  ) => Promise<any[]>;
  searchObjects: (
    datasourceFilter: string,
    databaseFilter: string,
    schemaFilter: string,
    objectFilter: string,
    limit?: number
  ) => Promise<any[]>;
  searchColumns: (
    datasourceFilter: string,
    databaseFilter: string,
    schemaFilter: string,
    objectFilter: string,
    columnFilter: string,
    limit?: number
  ) => Promise<any[]>;
};

export const DEFAULT_HIERARCHY_SEARCH_LIMIT = 50;

export type SearchResultItem = {
  name: string;
  level: ExplorerLevel;
  datasource_id?: string | number;
  datasource_name?: string;
  database_name?: string;
  schema_name?: string;
  object_name?: string;
  column_name?: string;
};

export type SearchPlan = {
  level: ExplorerLevel;
  expandDatasources: boolean;
  datasourceName: string;
  expandDatabases: boolean;
  databases: string[];
  expandSchemas: boolean;
  schemas: string[];
};

/** Cooperative cancel token for in-flight hierarchy fan-out search. */
export type HierarchySearchControl = {
  readonly cancelled: boolean;
  cancel(): void;
};

export type SearchHierarchyOptions = {
  control?: HierarchySearchControl | null;
};

export class HierarchySearchCancelledError extends Error {
  readonly isHierarchySearchCancelled = true;

  constructor(message: string = "Hierarchy search cancelled") {
    super(message);
    this.name = "HierarchySearchCancelledError";
  }
}

export function createHierarchySearchControl(): HierarchySearchControl {
  let cancelled = false;
  return {
    get cancelled() {
      return cancelled;
    },
    cancel() {
      cancelled = true;
    },
  };
}

export function isHierarchySearchCancelled(error: unknown): boolean {
  return !!(
    error &&
    typeof error === "object" &&
    (error as { isHierarchySearchCancelled?: boolean }).isHierarchySearchCancelled
  );
}

function throwIfSearchCancelled(control?: HierarchySearchControl | null): void {
  if (control && control.cancelled) {
    throw new HierarchySearchCancelledError();
  }
}

function isWildcard(value: unknown): boolean {
  if (value == null) {
    return true;
  }
  const s = String(value).trim();
  return !s || s === "*";
}

function fieldValue(fields: PathFields, level: ExplorerLevel): string {
  const v = fields && fields[level];
  return v == null ? "*" : String(v);
}

/** Highest path level allowed by Object Privileges scope. */
export function maxLevelForScope(scope: string | null | undefined): ExplorerLevel {
  switch (String(scope || "").toUpperCase()) {
    case "SYSTEM":
      return "datasource";
    case "DATABASE":
      return "database";
    case "SCHEMA":
      return "schema";
    case "TABLE":
      return "object";
    default:
      return "object";
  }
}

/**
 * Deepest non-wildcard path level at or below maxLevel — the level to search.
 * When every level is wildcard, returns the top level (datasource).
 */
export function searchLevelFromFields(
  fields: PathFields | null | undefined,
  maxLevel: ExplorerLevel
): ExplorerLevel {
  const src = fields || emptyPathFields();
  const maxIdx = LEVELS.indexOf(maxLevel);
  if (maxIdx < 0) {
    return "datasource";
  }
  let found: ExplorerLevel = LEVELS[0];
  for (let i = 0; i <= maxIdx; i++) {
    const level = LEVELS[i];
    if (!isWildcard(src[level])) {
      found = level;
    }
  }
  return found;
}

/**
 * Map search hits to concrete path rows for tree reveal/expand.
 */
export function revealPathsFromSearchResults(
  level: ExplorerLevel,
  results: SearchResultItem[] | null | undefined
): PathFields[] {
  const list = Array.isArray(results) ? results : [];
  return list.map((hit) => {
    const path = emptyPathFields();
    if (hit.datasource_name) {
      path.datasource = String(hit.datasource_name);
    }
    if (hit.database_name && !isWildcard(hit.database_name)) {
      path.database = String(hit.database_name);
    }
    if (hit.schema_name && !isWildcard(hit.schema_name)) {
      path.schema = String(hit.schema_name);
    }
    if (hit.object_name && !isWildcard(hit.object_name)) {
      path.object = String(hit.object_name);
    }
    if (level === "datasource") {
      path.datasource = String(hit.name || hit.datasource_name || "*");
    } else if (level === "database") {
      path.database = String(hit.name || hit.database_name || "*");
    } else if (level === "schema") {
      path.schema = String(hit.name || hit.schema_name || "*");
    } else if (level === "object") {
      path.object = String(hit.name || hit.object_name || "*");
    } else if (level === "column") {
      path.column = String(hit.column_name || hit.name || "*");
      if (hit.object_name) {
        path.object = String(hit.object_name);
      }
    }
    return path;
  });
}

function levelValue(fields: PathFields, level: ExplorerLevel): string {
  const v = fields[level];
  return v == null ? "*" : String(v);
}

function namesEqual(a: string, b: string): boolean {
  return String(a || "").toLowerCase() === String(b || "").toLowerCase();
}

/**
 * Whether a child under parentFields belongs on any reveal path.
 */
export function childMatchesRevealPaths(
  parentFields: PathFields | null | undefined,
  childName: string | null | undefined,
  childLevel: ExplorerLevel,
  revealPaths: PathFields[] | null | undefined
): boolean {
  const paths = Array.isArray(revealPaths) ? revealPaths : [];
  if (!paths.length) {
    return true;
  }
  const parent = parentFields || emptyPathFields();
  const child = String(childName || "");
  const childIdx = LEVELS.indexOf(childLevel);
  if (childIdx < 0) {
    return true;
  }

  return paths.some((reveal) => {
    for (let i = 0; i < childIdx; i++) {
      const level = LEVELS[i];
      const parentVal = levelValue(parent, level);
      const revealVal = levelValue(reveal, level);
      if (isWildcard(parentVal)) {
        continue;
      }
      if (isWildcard(revealVal) || !namesEqual(parentVal, revealVal)) {
        return false;
      }
    }
    const revealChild = levelValue(reveal, childLevel);
    if (isWildcard(revealChild)) {
      return true;
    }
    return namesEqual(child, revealChild);
  });
}

/**
 * Expand a node when some reveal path continues past it (not only equal to it).
 */
export function shouldExpandRevealPath(
  nodeFields: PathFields | null | undefined,
  revealPaths: PathFields[] | null | undefined
): boolean {
  const paths = Array.isArray(revealPaths) ? revealPaths : [];
  if (!paths.length) {
    return false;
  }
  const node = nodeFields || emptyPathFields();

  return paths.some((reveal) => {
    let deepestSet = -1;
    for (let i = 0; i < LEVELS.length; i++) {
      if (!isWildcard(levelValue(node, LEVELS[i]))) {
        deepestSet = i;
      }
    }
    if (deepestSet < 0) {
      return false;
    }
    for (let i = 0; i <= deepestSet; i++) {
      const level = LEVELS[i];
      const nodeVal = levelValue(node, level);
      const revealVal = levelValue(reveal, level);
      if (isWildcard(nodeVal)) {
        continue;
      }
      if (isWildcard(revealVal) || !namesEqual(nodeVal, revealVal)) {
        return false;
      }
    }
    for (let i = deepestSet + 1; i < LEVELS.length; i++) {
      if (!isWildcard(levelValue(reveal, LEVELS[i]))) {
        return true;
      }
    }
    return false;
  });
}

/** Reset every level below maxLevel to empty. */
export function clampFieldsToLevel(
  fields: PathFields | null | undefined,
  maxLevel: ExplorerLevel
): PathFields {
  const next = Object.assign({}, emptyPathFields(), fields || {});
  const maxIdx = LEVELS.indexOf(maxLevel);
  for (let i = maxIdx + 1; i < LEVELS.length; i++) {
    const level = LEVELS[i];
    if (level === "column") {
      delete next.column;
      continue;
    }
    next[level] = "";
  }
  return next;
}

/** Build which parents to expand when searching a level. */
export function searchPlan(
  level: ExplorerLevel,
  fields: PathFields | null | undefined
): SearchPlan {
  const src = fields || emptyPathFields();
  const ds = fieldValue(src, "datasource");
  const db = fieldValue(src, "database");
  const sch = fieldValue(src, "schema");

  const plan: SearchPlan = {
    level,
    expandDatasources: isWildcard(ds),
    datasourceName: isWildcard(ds) ? "" : ds,
    expandDatabases: false,
    databases: [],
    expandSchemas: false,
    schemas: [],
  };

  if (level === "datasource") {
    return plan;
  }

  if (level === "database") {
    return plan;
  }

  if (level === "schema") {
    if (isWildcard(db)) {
      plan.expandDatabases = true;
    } else {
      plan.databases = [db];
    }
    return plan;
  }

  // object
  if (isWildcard(db)) {
    plan.expandDatabases = true;
  } else {
    plan.databases = [db];
  }
  if (isWildcard(sch)) {
    plan.expandSchemas = true;
  } else {
    plan.schemas = [sch];
  }
  return plan;
}

function dropStarRows(rows: any[], nameKey: string): any[] {
  return (rows || []).filter((row) => {
    if (!row) {
      return false;
    }
    const name = row[nameKey] != null ? String(row[nameKey]) : "";
    return name && name !== "*";
  });
}

function dedupeKey(parts: Array<string | number | null | undefined>): string {
  return parts.map((p) => String(p == null ? "" : p).toLowerCase()).join("\0");
}

function pathFilter(value: unknown): string {
  if (value == null) {
    return "*";
  }
  const s = String(value).trim();
  return !s || s === "*" ? "*" : s;
}

function termFilter(term: string): string {
  if (term == null) {
    return "*";
  }
  const s = String(term).trim();
  return !s || s === "*" ? "*" : s;
}

function mapSearchRows(
  level: ExplorerLevel,
  raw: any[] | null | undefined
): SearchResultItem[] {
  const rows = Array.isArray(raw) ? raw : [];
  const results: SearchResultItem[] = [];
  const seen: { [key: string]: boolean } = {};

  const push = (item: SearchResultItem) => {
    const key = dedupeKey([
      item.level,
      item.datasource_id,
      item.datasource_name,
      item.database_name,
      item.schema_name,
      item.object_name,
      item.column_name || item.name,
    ]);
    if (seen[key]) {
      return;
    }
    seen[key] = true;
    results.push(item);
  };

  if (level === "datasource") {
    dropStarRows(rows, "datasource_name").forEach((d) => {
      push({
        name: String(d.datasource_name),
        level: "datasource",
        datasource_id: d.datasource_id,
        datasource_name: String(d.datasource_name),
      });
    });
    return results;
  }

  if (level === "database") {
    dropStarRows(rows, "database_name").forEach((row) => {
      push({
        name: String(row.database_name),
        level: "database",
        datasource_id: row.datasource_id,
        datasource_name: String(row.datasource_name || ""),
        database_name: String(row.database_name),
      });
    });
    return results;
  }

  if (level === "schema") {
    dropStarRows(rows, "schema_name").forEach((row) => {
      push({
        name: String(row.schema_name),
        level: "schema",
        datasource_id: row.datasource_id,
        datasource_name: String(row.datasource_name || ""),
        database_name: String(row.database_name || ""),
        schema_name: String(row.schema_name),
      });
    });
    return results;
  }

  if (level === "object") {
    dropStarRows(rows, "object_name").forEach((row) => {
      push({
        name: String(row.object_name),
        level: "object",
        datasource_id: row.datasource_id,
        datasource_name: String(row.datasource_name || ""),
        database_name: String(row.database_name || ""),
        schema_name: String(row.schema_name || ""),
        object_name: String(row.object_name),
      });
    });
    return results;
  }

  dropStarRows(rows, "column_name").forEach((row) => {
    push({
      name: String(row.column_name),
      level: "column",
      datasource_id: row.datasource_id,
      datasource_name: String(row.datasource_name || ""),
      database_name: String(row.database_name || ""),
      schema_name: String(row.schema_name || ""),
      object_name: String(row.object_name || ""),
      column_name: String(row.column_name),
    });
  });
  return results;
}

/**
 * Search a hierarchy level via one server SEARCH_* CALL (injected searchers).
 * Drops "*" rows and dedupes by full path. Pass `options.control` to cancel
 * before/after the in-flight CALL.
 */
export async function searchHierarchyLevel(
  level: ExplorerLevel,
  fields: PathFields | null | undefined,
  term: string,
  searchers: HierarchySearchers,
  datasourceType: string = "%",
  options?: SearchHierarchyOptions | null
): Promise<SearchResultItem[]> {
  const control = options && options.control;
  throwIfSearchCancelled(control);

  const f = fields || emptyPathFields();
  const dsFilter = pathFilter(f.datasource);
  const dbFilter = pathFilter(f.database);
  const schemaFilter = pathFilter(f.schema);
  const objectFilter = pathFilter(f.object);
  const filter = termFilter(term);
  const limit = DEFAULT_HIERARCHY_SEARCH_LIMIT;
  const typeFilter =
    datasourceType == null || String(datasourceType).trim() === ""
      ? "%"
      : String(datasourceType);

  let raw: any[] = [];
  if (level === "datasource") {
    raw = await Promise.resolve(
      searchers.searchDatasources(typeFilter, filter, limit)
    );
  } else if (level === "database") {
    raw = await Promise.resolve(
      searchers.searchDatabases(dsFilter, filter, limit)
    );
  } else if (level === "schema") {
    raw = await Promise.resolve(
      searchers.searchSchemas(dsFilter, dbFilter, filter, limit)
    );
  } else if (level === "object") {
    raw = await Promise.resolve(
      searchers.searchObjects(dsFilter, dbFilter, schemaFilter, filter, limit)
    );
  } else if (level === "column") {
    raw = await Promise.resolve(
      searchers.searchColumns(
        dsFilter,
        dbFilter,
        schemaFilter,
        objectFilter,
        filter,
        limit
      )
    );
  }

  throwIfSearchCancelled(control);
  return mapSearchRows(level, raw);
}

/**
 * Apply a search hit: set the chosen level and fill any wildcard parents from
 * the result's parent context.
 */
export function applySearchResult(
  fields: PathFields | null | undefined,
  level: ExplorerLevel,
  result: SearchResultItem | null | undefined
): PathFields {
  const next = Object.assign({}, emptyPathFields(), fields || {});
  if (!result) {
    return next;
  }

  if (result.datasource_name && isWildcard(next.datasource)) {
    next.datasource = String(result.datasource_name);
  }
  if (result.database_name && isWildcard(next.database)) {
    next.database = String(result.database_name);
  }
  if (result.schema_name && isWildcard(next.schema)) {
    next.schema = String(result.schema_name);
  }

  const name = String(result.name || "").trim() || "*";
  next[level] = name;

  const idx = LEVELS.indexOf(level);
  for (let i = idx + 1; i < LEVELS.length; i++) {
    const lower = LEVELS[i];
    if (lower === "column") {
      if (next.column != null) {
        next.column = "*";
      }
      continue;
    }
    next[lower] = "*";
  }

  return next;
}

/**
 * Resolve grant.datasource_id from typed path system_id, else case-insensitive
 * name match in knownDatasources.
 */
export function resolveDatasourceId(
  fields: PathFields | null | undefined,
  typedPath: TypedPathNode[] | null | undefined,
  knownDatasources:
    | Array<{ datasource_id?: string | number; datasource_name?: string }>
    | null
    | undefined
): string | number {
  const path = Array.isArray(typedPath) ? typedPath : [];
  for (let i = 0; i < path.length; i++) {
    const node = path[i] || {};
    if (String(node.type || "").toLowerCase() === "datasource") {
      if (node.system_id != null && node.system_id !== "") {
        return node.system_id;
      }
      break;
    }
  }

  const name = fields && fields.datasource != null ? String(fields.datasource).trim() : "";
  if (!name || name === "*") {
    return "";
  }
  const needle = name.toLowerCase();
  const list = Array.isArray(knownDatasources) ? knownDatasources : [];
  for (let i = 0; i < list.length; i++) {
    const row = list[i] || {};
    if (String(row.datasource_name || "").toLowerCase() === needle) {
      return row.datasource_id != null ? row.datasource_id : "";
    }
  }
  return "";
}
