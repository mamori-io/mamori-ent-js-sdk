import {
  appendChildTypedPath,
  buildChildQuery,
  childFullNameSegment,
  chooseDatasourceChildLoad,
  filterHierarchyChildRows,
  groupHierarchyRowsByDatabase,
  HierarchyChildRow,
  iconForHierarchyNode,
  resolveDatasourceDatabaseName,
  resolveEffectiveDatabaseName,
  shouldAutoExpandNode,
  shouldFallbackToSchemasNull,
  VOLT_DUMMY_NAME,
  VOLT_SYSTEM_TYPE_ID,
} from "../../utils/database-hierarchy-tree";

const names = (rows: HierarchyChildRow[]) => rows.map((r) => r.name);

describe("database-hierarchy-tree helpers", () => {
  test("resolveDatasourceDatabaseName prefers prop then item.databasename; empty → null", () => {
    expect(resolveDatasourceDatabaseName(" ORCL ", { databasename: "OTHER" })).toBe(
      "ORCL"
    );
    expect(resolveDatasourceDatabaseName("  ", { databasename: " ORCL " })).toBe(
      "ORCL"
    );
    expect(resolveDatasourceDatabaseName(null, { databasename: "" })).toBeNull();
    expect(resolveDatasourceDatabaseName(undefined, undefined)).toBeNull();
    expect(resolveDatasourceDatabaseName("", { databasename: null })).toBeNull();
  });

  test("chooseDatasourceChildLoad — schema-as-db / canChangeDb", () => {
    expect(
      chooseDatasourceChildLoad({
        schemaIsDb: true,
        canChangeDb: false,
        databaseName: null,
      })
    ).toEqual({ call: "get_remote_schemas", databaseName: null });

    expect(
      chooseDatasourceChildLoad({
        schemaIsDb: false,
        canChangeDb: true,
        databaseName: null,
      })
    ).toEqual({ call: "get_remote_databases" });
  });

  test("chooseDatasourceChildLoad — Oracle-style !canChangeDb with/without DB name", () => {
    expect(
      chooseDatasourceChildLoad({
        schemaIsDb: false,
        canChangeDb: false,
        databaseName: "ORCL",
      })
    ).toEqual({ call: "get_remote_schemas", databaseName: "ORCL" });

    expect(
      chooseDatasourceChildLoad({
        schemaIsDb: false,
        canChangeDb: false,
        databaseName: null,
      })
    ).toEqual({ call: "get_remote_databases_then_schemas_null" });
  });

  test("shouldFallbackToSchemasNull only when strategy needs it and DBs empty", () => {
    const strategy = { call: "get_remote_databases_then_schemas_null" as const };
    expect(shouldFallbackToSchemasNull(strategy, [])).toBe(true);
    expect(
      shouldFallbackToSchemasNull(strategy, [{ type: "resultsets", name: "Result Sets" }])
    ).toBe(true);
    expect(
      shouldFallbackToSchemasNull(strategy, [{ type: "database", name: "ORCL" }])
    ).toBe(false);
    expect(
      shouldFallbackToSchemasNull(
        { call: "get_remote_schemas", databaseName: "ORCL" },
        []
      )
    ).toBe(false);
  });

  test("filterHierarchyChildRows under datasource uses schema filter when !canChangeDb", () => {
    const rows = [
      { name: "Result Sets", type: "resultsets" },
      { name: "HR", type: "schema" },
      { name: "SCOTT", type: "schema" },
      { name: "EMP", type: "table" },
    ];

    const filtered = filterHierarchyChildRows({
      parentType: "datasource",
      canChangeDb: false,
      databaseNameFilter: "ORCL",
      schemaNameFilter: "hr",
      objectNameFilter: "",
      rows,
    });
    expect(names(filtered)).toEqual(["Result Sets", "HR"]);

    const dbSwitch = filterHierarchyChildRows({
      parentType: "datasource",
      canChangeDb: true,
      databaseNameFilter: "orc",
      schemaNameFilter: "hr",
      rows: [
        { name: "Result Sets", type: "resultsets" },
        { name: "ORCL", type: "database" },
        { name: "OTHER", type: "database" },
      ],
    });
    expect(names(dbSwitch)).toEqual(["Result Sets", "ORCL"]);
  });

  test("filterHierarchyChildRows keeps Result Sets and applies object filter on Volt objects", () => {
    const rows = [
      { name: "Result Sets", type: "resultsets" },
      { name: "orders", type: "table" },
      { name: "users", type: "table" },
    ];
    const filtered = filterHierarchyChildRows({
      parentType: "datasource",
      canChangeDb: false,
      schemaNameFilter: "",
      objectNameFilter: "ord",
      rows,
    });
    expect(names(filtered)).toEqual(["Result Sets", "orders"]);
  });

  test("filterHierarchyChildRows hideHub on root", () => {
    const rows = [
      { name: "HUB", type: "datasource", datasource_type: 10 },
      { name: "oracle193", type: "datasource", datasource_type: 2 },
    ];
    const filtered = filterHierarchyChildRows({
      parentType: "root",
      canChangeDb: false,
      hideHub: true,
      datasourceNameFilter: "",
      rows,
    });
    expect(names(filtered)).toEqual(["oracle193"]);
  });

  test("filterHierarchyChildRows drops disabled datasources on root", () => {
    expect(
      names(
        filterHierarchyChildRows({
          parentType: "root",
          canChangeDb: true,
          hideHub: false,
          nameFilterEnabled: false,
          rows: [
            { name: "live", type: "datasource", status: null },
            { name: "off", type: "datasource", status: "disabled" },
            { name: "padded", type: "datasource", status: "disabled   " },
            { name: "ok", type: "datasource", status: "connection refused" },
          ],
        })
      )
    ).toEqual(["live", "ok"]);
  });

  test("resolveEffectiveDatabaseName prefers field filter when !canChangeDb", () => {
    expect(
      resolveEffectiveDatabaseName({
        propDatabaseName: null,
        item: { databasename: "ORCLPDB1" },
        databaseNameFilter: "OTHERPDB",
        canChangeDb: false,
      })
    ).toBe("OTHERPDB");

    expect(
      resolveEffectiveDatabaseName({
        propDatabaseName: null,
        item: { databasename: "ORCLPDB1" },
        databaseNameFilter: "",
        canChangeDb: false,
      })
    ).toBe("ORCLPDB1");

    // canChangeDb: filter is for child DB nodes, not the load arg
    expect(
      resolveEffectiveDatabaseName({
        propDatabaseName: "FROM_PROP",
        item: { databasename: "ORCLPDB1" },
        databaseNameFilter: "OTHERPDB",
        canChangeDb: true,
      })
    ).toBe("FROM_PROP");
  });

  test("appendChildTypedPath injects synthetic database under Oracle datasource", () => {
    const parent = [{ name: "oracle193", type: "datasource" }];
    const next = appendChildTypedPath({
      parentTypedPath: parent,
      parentType: "datasource",
      child: { name: "CRED01", type: "schema" },
      canChangeDb: false,
      schemaIsDb: false,
      resolvedDatabase: "ORCLPDB1",
    });
    expect(next).toEqual([
      { name: "oracle193", type: "datasource" },
      { name: "ORCLPDB1", type: "database" },
      { name: "CRED01", type: "schema" },
    ]);
  });

  test("appendChildTypedPath does not inject database when canChangeDb or no resolved DB", () => {
    expect(
      appendChildTypedPath({
        parentTypedPath: [{ name: "mssql1", type: "datasource" }],
        parentType: "datasource",
        child: { name: "AdventureWorks", type: "database" },
        canChangeDb: true,
        schemaIsDb: false,
        resolvedDatabase: "ignored",
      })
    ).toEqual([
      { name: "mssql1", type: "datasource" },
      { name: "AdventureWorks", type: "database" },
    ]);

    expect(
      appendChildTypedPath({
        parentTypedPath: [{ name: "oracle193", type: "datasource" }],
        parentType: "datasource",
        child: { name: "CRED01", type: "schema" },
        canChangeDb: false,
        schemaIsDb: false,
        resolvedDatabase: null,
      })
    ).toEqual([
      { name: "oracle193", type: "datasource" },
      { name: "CRED01", type: "schema" },
    ]);
  });

  test("childFullNameSegment includes DB for Oracle schema under datasource", () => {
    expect(
      childFullNameSegment({
        parentType: "datasource",
        child: { name: "CRED01", type: "schema" },
        canChangeDb: false,
        schemaIsDb: false,
        resolvedDatabase: "ORCLPDB1",
        datasourceType: 7,
      })
    ).toBe('"ORCLPDB1"."CRED01"');

    expect(
      childFullNameSegment({
        parentType: "schema",
        child: { name: "SELECT_TEXT_TEST", type: "table" },
        canChangeDb: false,
        schemaIsDb: false,
        resolvedDatabase: "ORCLPDB1",
        datasourceType: 7,
      })
    ).toBe('"SELECT_TEXT_TEST"');

    // schema-as-db doubles the schema segment
    expect(
      childFullNameSegment({
        parentType: "datasource",
        child: { name: "sakila", type: "schema" },
        canChangeDb: false,
        schemaIsDb: true,
        resolvedDatabase: null,
        datasourceType: 1,
      })
    ).toBe('"sakila"."sakila"');
  });

  test("iconForHierarchyNode maps types and special datasource names", () => {
    expect(iconForHierarchyNode("datasource", "oracle193")).toBe("server");
    expect(iconForHierarchyNode("datasource", "CIRRO")).toBe("mamori");
    expect(iconForHierarchyNode("datasource", "hub")).toBe("mamori");
    expect(iconForHierarchyNode("datasource", "SYS")).toBe("mamori");
    expect(iconForHierarchyNode("database", "ORCL")).toBe("database");
    expect(iconForHierarchyNode("schema", "HR")).toBe("folder");
    expect(iconForHierarchyNode("table", "EMP")).toBe("table");
    expect(iconForHierarchyNode("resultset", "rs1")).toBe("table");
    expect(iconForHierarchyNode("view", "v1")).toBe("show");
    expect(iconForHierarchyNode("procedure", "p1")).toBe("cog");
    expect(iconForHierarchyNode("collection", "c1")).toBe("list");
    expect(iconForHierarchyNode("column", "id")).toBe("column");
    expect(iconForHierarchyNode("resultsetcolumn", "id")).toBe("column");
    expect(iconForHierarchyNode("parameter", "x")).toBe("variable");
  });

  test("buildChildQuery root SQL matches DatasourceTree.fillNode", () => {
    const result = buildChildQuery({
      type: "root",
      filtertype: "%",
      hideHub: true,
    });
    expect(result.sortNeeded).toBe(false);
    expect(result.query).toContain("FROM SYS.SYSREMOTESYSTEMS sys");
    expect(result.query).toContain("sys.AUTHORIZED=1");
    expect(result.query).toContain(
      "exists (select 1 from SYS.DATASOURCES ds where ds.systemid = sys.systemid and ds.enabled)"
    );
    expect(result.query).toContain(
      "lower(rtrim(cast(sys.status as varchar(256)))) <> 'disabled'"
    );
    expect(result.query).toContain("upper(sys.SYSTEMNAME) <> 'HUB'");
    expect(result.query).toContain("'%' = '%' or upper(t.TYPENAME) = upper('%')");
  });

  test("buildChildQuery datasource uses chooseDatasourceChildLoad", () => {
    const databases = buildChildQuery({
      type: "datasource",
      systemId: 42,
      itemId: 42,
      datasource_type: 9,
      schemaIsDb: false,
      canChangeDb: true,
      resolvedDatabase: null,
    });
    expect(databases.query).toBe("call get_remote_databases(42)");
    expect(databases.loadStrategy).toEqual({ call: "get_remote_databases" });

    const schemas = buildChildQuery({
      type: "datasource",
      systemId: 7,
      itemId: 7,
      datasource_type: 2,
      schemaIsDb: false,
      canChangeDb: false,
      resolvedDatabase: "ORCLPDB1",
    });
    expect(schemas.query).toBe("call get_remote_schemas(7, 'ORCLPDB1')");
    expect(schemas.loadStrategy).toEqual({
      call: "get_remote_schemas",
      databaseName: "ORCLPDB1",
    });

    const voltDs = buildChildQuery({
      type: "datasource",
      systemId: 3,
      itemId: 3,
      datasource_type: VOLT_SYSTEM_TYPE_ID,
      schemaIsDb: true,
      canChangeDb: false,
      resolvedDatabase: null,
    });
    expect(voltDs.query).toBeNull();
    expect(voltDs.syntheticChildren).toEqual([
      { type: "database", name: VOLT_DUMMY_NAME, systemid: 3 },
    ]);

    const voltDb = buildChildQuery({
      type: "database",
      systemId: 3,
      itemId: VOLT_DUMMY_NAME,
      datasource_type: VOLT_SYSTEM_TYPE_ID,
    });
    expect(voltDb.query).toBeNull();
    expect(voltDb.syntheticChildren).toEqual([
      { type: "schema", name: VOLT_DUMMY_NAME, systemid: 3 },
    ]);
  });

  test("buildChildQuery database/schema/table/procedure/resultsets SQL", () => {
    expect(
      buildChildQuery({
        type: "database",
        systemId: 5,
        itemId: "AdventureWorks",
      }).query
    ).toBe("call get_remote_schemas(5, 'AdventureWorks')");

    const schema = buildChildQuery({
      type: "schema",
      systemId: 5,
      itemId: "dbo",
      databaseName: "AdventureWorks",
    });
    expect(schema.query).toBe(
      "call get_remote_objects(5, 'AdventureWorks', 'dbo')"
    );
    expect(schema.sortNeeded).toBe(true);

    const table = buildChildQuery({
      type: "table",
      fullname: '"mssql"."AdventureWorks"."dbo"."Employees"',
      typedPath: [
        { name: "mssql", type: "datasource" },
        { name: "AdventureWorks", type: "database" },
        { name: "dbo", type: "schema" },
        { name: "Employees", type: "table" },
      ],
      schemaIsDb: false,
      canChangeDb: true,
    });
    expect(table.query).toBe(
      'describe_query select * from "mssql"."AdventureWorks"."dbo"."Employees"'
    );

    expect(
      buildChildQuery({
        type: "procedure",
        systemId: 5,
        databaseName: "AdventureWorks",
        name: "usp_Get",
        path: ["mssql", "AdventureWorks", "dbo", "usp_Get"],
      }).query
    ).toBe(
      "CALL GET_REMOTE_PROCEDURE_PARAMETERS(5, 'AdventureWorks', 'dbo', 'usp_Get')"
    );

    expect(
      buildChildQuery({
        type: "procedure",
        systemId: 5,
        databaseName: "db",
        name: "p",
        path: ["ds", "p"],
      }).query
    ).toBe("CALL GET_REMOTE_PROCEDURE_PARAMETERS(5, 'db', '*', 'p')");

    expect(
      buildChildQuery({
        type: "resultsets",
        databaseName: "oracle193",
      }).query
    ).toBe("call result_set_info('oracle193', null)");

    expect(
      buildChildQuery({
        type: "resultset",
        name: "rs1",
        path: ["oracle193", "Result Sets", "rs1"],
      }).query
    ).toBe("call result_set_info('oracle193', 'rs1')");
  });

  test("appendChildTypedPath copies system_id from datasource child", () => {
    const next = appendChildTypedPath({
      parentTypedPath: [],
      parentType: "root",
      child: {
        name: "oracle193",
        type: "datasource",
        systemid: 99,
      } as HierarchyChildRow,
      canChangeDb: false,
      schemaIsDb: false,
    });
    expect(next[0]).toMatchObject({
      name: "oracle193",
      type: "datasource",
      system_id: 99,
    });
  });

  test("shouldAutoExpandNode opens matching nodes at every level", () => {
    const filters = {
      datasourceNameFilter: "test_pg14",
      databaseNameFilter: "mamori",
      schemaNameFilter: "dev",
      objectNameFilter: "",
    };

    expect(
      shouldAutoExpandNode({
        type: "datasource",
        name: "test_pg14",
        filters,
      })
    ).toBe(true);
    expect(
      shouldAutoExpandNode({
        type: "datasource",
        name: "oracle193",
        filters,
      })
    ).toBe(false);

    expect(
      shouldAutoExpandNode({
        type: "database",
        name: "mamori_app",
        filters,
      })
    ).toBe(true);
    expect(
      shouldAutoExpandNode({
        type: "database",
        name: "other",
        filters,
      })
    ).toBe(false);

    expect(
      shouldAutoExpandNode({
        type: "schema",
        name: "dev",
        filters,
      })
    ).toBe(true);
    expect(
      shouldAutoExpandNode({
        type: "schema",
        name: "public",
        filters,
      })
    ).toBe(false);

    expect(
      shouldAutoExpandNode({
        type: "schema",
        name: "dev",
        filters: { ...filters, schemaNameFilter: "" },
      })
    ).toBe(false);

    expect(
      shouldAutoExpandNode({
        type: "table",
        name: "users",
        filters: { ...filters, objectNameFilter: "user" },
      })
    ).toBe(true);

    expect(
      shouldAutoExpandNode({
        type: "column",
        name: "email",
        filters: { columnNameFilter: "mail" },
      })
    ).toBe(true);
    expect(
      shouldAutoExpandNode({
        type: "column",
        name: "id",
        filters: { columnNameFilter: "mail" },
      })
    ).toBe(false);
  });

  test("groupHierarchyRowsByDatabase inserts subheadings under flat datasource schemas", () => {
    const rows: HierarchyChildRow[] = [
      { name: "Result Sets", type: "resultsets" },
      { name: "SYS", type: "schema", databasename: "ORCL" },
      { name: "HR", type: "schema", databasename: "ORCLPDB1" },
      { name: "SCOTT", type: "schema", databasename: "ORCLPDB1" },
    ];

    const grouped = groupHierarchyRowsByDatabase(rows, { schemaIsDb: false });
    expect(names(grouped)).toEqual([
      "Result Sets",
      "ORCL",
      "SYS",
      "ORCLPDB1",
      "HR",
      "SCOTT",
    ]);
    expect(grouped[1]).toMatchObject({
      type: "database-group",
      name: "ORCL",
      databasename: "ORCL",
    });
    expect(grouped[3]).toMatchObject({
      type: "database-group",
      name: "ORCLPDB1",
    });
  });

  test("groupHierarchyRowsByDatabase skips schema-as-db and database children", () => {
    expect(
      groupHierarchyRowsByDatabase(
        [
          { name: "sakila", type: "schema", databasename: "sakila" },
          { name: "world", type: "schema", databasename: "world" },
        ],
        { schemaIsDb: true }
      ).map((r) => r.name)
    ).toEqual(["sakila", "world"]);

    expect(
      groupHierarchyRowsByDatabase(
        [
          { name: "AdventureWorks", type: "database" },
          { name: "master", type: "database" },
        ],
        { schemaIsDb: false }
      ).map((r) => r.name)
    ).toEqual(["AdventureWorks", "master"]);
  });
});
