import {
  applySearchResult,
  childMatchesRevealPaths,
  clampFieldsToLevel,
  createHierarchySearchControl,
  HierarchySearchCancelledError,
  isHierarchySearchCancelled,
  maxLevelForScope,
  resolveDatasourceId,
  revealPathsFromSearchResults,
  searchHierarchyLevel,
  searchLevelFromFields,
  searchPlan,
  shouldExpandRevealPath,
} from "../../utils/database-hierarchy-explorer";

describe("database-hierarchy-explorer helpers", () => {
  test("maxLevelForScope maps SYSTEM/DATABASE/SCHEMA/TABLE", () => {
    expect(maxLevelForScope("SYSTEM")).toBe("datasource");
    expect(maxLevelForScope("DATABASE")).toBe("database");
    expect(maxLevelForScope("SCHEMA")).toBe("schema");
    expect(maxLevelForScope("TABLE")).toBe("object");
    expect(maxLevelForScope("unknown")).toBe("object");
  });

  test("searchLevelFromFields picks deepest non-wildcard under max", () => {
    expect(
      searchLevelFromFields(
        {
          datasource: "*",
          database: "*",
          schema: "*",
          object: "customer_pii",
        },
        "object"
      )
    ).toBe("object");

    expect(
      searchLevelFromFields(
        {
          datasource: "oracle193",
          database: "ORCL",
          schema: "*",
          object: "*",
        },
        "object"
      )
    ).toBe("database");

    expect(
      searchLevelFromFields(
        {
          datasource: "*",
          database: "*",
          schema: "*",
          object: "*",
        },
        "object"
      )
    ).toBe("datasource");

    expect(
      searchLevelFromFields(
        {
          datasource: "pg",
          database: "mamori",
          schema: "dev",
          object: "users",
          column: "email",
        },
        "column"
      )
    ).toBe("column");
  });

  test("clampFieldsToLevel resets below max to empty", () => {
    expect(
      clampFieldsToLevel(
        {
          datasource: "ds",
          database: "db",
          schema: "sch",
          object: "obj",
        },
        "schema"
      )
    ).toEqual({
      datasource: "ds",
      database: "db",
      schema: "sch",
      object: "",
    });

    expect(
      clampFieldsToLevel(
        {
          datasource: "ds",
          database: "db",
          schema: "sch",
          object: "obj",
        },
        "datasource"
      )
    ).toEqual({
      datasource: "ds",
      database: "",
      schema: "",
      object: "",
    });

    expect(
      clampFieldsToLevel(
        {
          datasource: "pg",
          database: "mamori",
          schema: "dev",
          object: "users",
          column: "email",
        },
        "object"
      ).column
    ).toBeUndefined();
  });

  test("searchPlan expands wildcard parents", () => {
    expect(
      searchPlan("schema", {
        datasource: "oracle193",
        database: "*",
        schema: "*",
        object: "*",
      })
    ).toEqual({
      level: "schema",
      expandDatasources: false,
      datasourceName: "oracle193",
      expandDatabases: true,
      databases: [],
      expandSchemas: false,
      schemas: [],
    });

    expect(
      searchPlan("object", {
        datasource: "mssql",
        database: "AdventureWorks",
        schema: "dbo",
        object: "*",
      })
    ).toEqual({
      level: "object",
      expandDatasources: false,
      datasourceName: "mssql",
      expandDatabases: false,
      databases: ["AdventureWorks"],
      expandSchemas: false,
      schemas: ["dbo"],
    });
  });

  test("searchHierarchyLevel issues one SEARCH_SCHEMAS call and maps rows", async () => {
    const calls: any[] = [];
    const searchers = {
      searchDatasources: async () => {
        throw new Error("should not call searchDatasources");
      },
      searchDatabases: async () => {
        throw new Error("should not call searchDatabases");
      },
      searchSchemas: async (
        datasourceFilter: string,
        databaseFilter: string,
        schemaFilter: string,
        limit?: number
      ) => {
        calls.push({
          op: "SEARCH_SCHEMAS",
          datasourceFilter,
          databaseFilter,
          schemaFilter,
          limit,
        });
        return [
          {
            datasource_id: 7,
            datasource_name: "oracle193",
            database_name: "ORCLPDB1",
            schema_name: "HR",
          },
          {
            datasource_id: 7,
            datasource_name: "oracle193",
            database_name: "ORCL",
            schema_name: "HR",
          },
          {
            datasource_id: 7,
            datasource_name: "oracle193",
            database_name: "ORCL",
            schema_name: "*",
          },
        ];
      },
      searchObjects: async () => {
        throw new Error("should not call searchObjects");
      },
      searchColumns: async () => {
        throw new Error("should not call searchColumns");
      },
    };

    const results = await searchHierarchyLevel(
      "schema",
      {
        datasource: "oracle193",
        database: "*",
        schema: "*",
        object: "*",
      },
      "hr",
      searchers
    );

    expect(calls).toEqual([
      {
        op: "SEARCH_SCHEMAS",
        datasourceFilter: "oracle193",
        databaseFilter: "*",
        schemaFilter: "hr",
        limit: 50,
      },
    ]);
    expect(results).toEqual([
      {
        name: "HR",
        level: "schema",
        datasource_id: 7,
        datasource_name: "oracle193",
        database_name: "ORCLPDB1",
        schema_name: "HR",
      },
      {
        name: "HR",
        level: "schema",
        datasource_id: 7,
        datasource_name: "oracle193",
        database_name: "ORCL",
        schema_name: "HR",
      },
    ]);
  });

  test("searchHierarchyLevel object uses one SEARCH_OBJECTS call", async () => {
    const calls: any[] = [];
    const searchers = {
      searchDatasources: async () => [],
      searchDatabases: async () => [],
      searchSchemas: async () => [],
      searchObjects: async (
        datasourceFilter: string,
        databaseFilter: string,
        schemaFilter: string,
        objectFilter: string,
        limit?: number
      ) => {
        calls.push({
          op: "SEARCH_OBJECTS",
          datasourceFilter,
          databaseFilter,
          schemaFilter,
          objectFilter,
          limit,
        });
        return [
          {
            datasource_id: 1,
            datasource_name: "oracle193",
            database_name: "ORCL",
            schema_name: "HR",
            object_name: "customer_pii",
            object_type: "TABLE",
          },
          {
            datasource_id: 2,
            datasource_name: "mssql1",
            database_name: "AdventureWorks",
            schema_name: "dbo",
            object_name: "customer_pii",
            object_type: "TABLE",
          },
        ];
      },
      searchColumns: async () => [],
    };

    const results = await searchHierarchyLevel(
      "object",
      {
        datasource: "*",
        database: "*",
        schema: "*",
        object: "*",
      },
      "customer_pii",
      searchers
    );

    expect(calls).toEqual([
      {
        op: "SEARCH_OBJECTS",
        datasourceFilter: "*",
        databaseFilter: "*",
        schemaFilter: "*",
        objectFilter: "customer_pii",
        limit: 50,
      },
    ]);

    expect(results).toEqual([
      {
        name: "customer_pii",
        level: "object",
        datasource_id: 1,
        datasource_name: "oracle193",
        database_name: "ORCL",
        schema_name: "HR",
        object_name: "customer_pii",
      },
      {
        name: "customer_pii",
        level: "object",
        datasource_id: 2,
        datasource_name: "mssql1",
        database_name: "AdventureWorks",
        schema_name: "dbo",
        object_name: "customer_pii",
      },
    ]);

    expect(revealPathsFromSearchResults("object", results)).toEqual([
      {
        datasource: "oracle193",
        database: "ORCL",
        schema: "HR",
        object: "customer_pii",
      },
      {
        datasource: "mssql1",
        database: "AdventureWorks",
        schema: "dbo",
        object: "customer_pii",
      },
    ]);
  });

  test("searchHierarchyLevel column uses one SEARCH_COLUMNS call", async () => {
    const calls: any[] = [];
    const searchers = {
      searchDatasources: async () => [],
      searchDatabases: async () => [],
      searchSchemas: async () => [],
      searchObjects: async () => [],
      searchColumns: async (
        datasourceFilter: string,
        databaseFilter: string,
        schemaFilter: string,
        objectFilter: string,
        columnFilter: string,
        limit?: number
      ) => {
        calls.push({
          op: "SEARCH_COLUMNS",
          datasourceFilter,
          databaseFilter,
          schemaFilter,
          objectFilter,
          columnFilter,
          limit,
        });
        return [
          {
            datasource_id: 1,
            datasource_name: "oracle193",
            database_name: "ORCL",
            schema_name: "HR",
            object_name: "users",
            column_name: "email",
          },
        ];
      },
    };

    const results = await searchHierarchyLevel(
      "column",
      {
        datasource: "oracle193",
        database: "ORCL",
        schema: "HR",
        object: "users",
        column: "*",
      },
      "email",
      searchers
    );

    expect(calls).toEqual([
      {
        op: "SEARCH_COLUMNS",
        datasourceFilter: "oracle193",
        databaseFilter: "ORCL",
        schemaFilter: "HR",
        objectFilter: "users",
        columnFilter: "email",
        limit: 50,
      },
    ]);
    expect(results).toEqual([
      {
        name: "email",
        level: "column",
        datasource_id: 1,
        datasource_name: "oracle193",
        database_name: "ORCL",
        schema_name: "HR",
        object_name: "users",
        column_name: "email",
      },
    ]);
  });

  test("createHierarchySearchControl cancel flips cancelled flag", () => {
    const control = createHierarchySearchControl();
    expect(control.cancelled).toBe(false);
    control.cancel();
    expect(control.cancelled).toBe(true);
    control.cancel();
    expect(control.cancelled).toBe(true);
  });

  test("searchHierarchyLevel stops when control is cancelled during SEARCH call", async () => {
    const control = createHierarchySearchControl();
    let databaseCalls = 0;
    const searchers = {
      searchDatasources: async () => [],
      searchDatabases: async () => {
        databaseCalls += 1;
        control.cancel();
        return [
          {
            datasource_id: 1,
            datasource_name: "ds1",
            database_name: "db1",
          },
        ];
      },
      searchSchemas: async () => [],
      searchObjects: async () => [],
      searchColumns: async () => [],
    };

    await expect(
      searchHierarchyLevel(
        "database",
        {
          datasource: "",
          database: "",
          schema: "",
          object: "x",
        },
        "db",
        searchers,
        "%",
        { control }
      )
    ).rejects.toBeInstanceOf(HierarchySearchCancelledError);

    expect(control.cancelled).toBe(true);
    expect(databaseCalls).toBe(1);
    expect(isHierarchySearchCancelled(new HierarchySearchCancelledError())).toBe(
      true
    );
    expect(isHierarchySearchCancelled(new Error("boom"))).toBe(false);
  });

  test("reveal path match and expand helpers", () => {
    const reveals = [
      {
        datasource: "oracle193",
        database: "ORCL",
        schema: "HR",
        object: "customer_pii",
      },
      {
        datasource: "mssql1",
        database: "AdventureWorks",
        schema: "dbo",
        object: "customer_pii",
      },
    ];

    expect(
      childMatchesRevealPaths(
        { datasource: "*", database: "*", schema: "*", object: "*" },
        "oracle193",
        "datasource",
        reveals
      )
    ).toBe(true);
    expect(
      childMatchesRevealPaths(
        { datasource: "*", database: "*", schema: "*", object: "*" },
        "mysql1",
        "datasource",
        reveals
      )
    ).toBe(false);

    expect(
      childMatchesRevealPaths(
        {
          datasource: "oracle193",
          database: "*",
          schema: "*",
          object: "*",
        },
        "ORCL",
        "database",
        reveals
      )
    ).toBe(true);

    expect(
      shouldExpandRevealPath(
        {
          datasource: "oracle193",
          database: "ORCL",
          schema: "*",
          object: "*",
        },
        reveals
      )
    ).toBe(true);

    expect(
      shouldExpandRevealPath(
        {
          datasource: "oracle193",
          database: "ORCL",
          schema: "HR",
          object: "customer_pii",
        },
        reveals
      )
    ).toBe(false);
  });

  test("applySearchResult fills level and wildcard parents", () => {
    expect(
      applySearchResult(
        {
          datasource: "oracle193",
          database: "*",
          schema: "*",
          object: "*",
        },
        "schema",
        {
          name: "HR",
          level: "schema",
          datasource_id: 7,
          datasource_name: "oracle193",
          database_name: "ORCLPDB1",
          schema_name: "HR",
        }
      )
    ).toEqual({
      datasource: "oracle193",
      database: "ORCLPDB1",
      schema: "HR",
      object: "*",
    });
  });

  test("resolveDatasourceId prefers typedPath system_id then name match", () => {
    expect(
      resolveDatasourceId(
        { datasource: "oracle193", database: "*", schema: "*", object: "*" },
        [{ name: "oracle193", type: "datasource", system_id: 42 }],
        [{ datasource_id: 7, datasource_name: "oracle193" }]
      )
    ).toBe(42);

    expect(
      resolveDatasourceId(
        { datasource: "Oracle193", database: "*", schema: "*", object: "*" },
        [{ name: "Oracle193", type: "datasource" }],
        [
          { datasource_id: 7, datasource_name: "oracle193" },
          { datasource_id: 9, datasource_name: "mssql1" },
        ]
      )
    ).toBe(7);

    expect(
      resolveDatasourceId(
        { datasource: "missing", database: "*", schema: "*", object: "*" },
        [],
        [{ datasource_id: 7, datasource_name: "oracle193" }]
      )
    ).toBe("");
  });
});
