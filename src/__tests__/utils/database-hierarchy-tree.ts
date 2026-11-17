import {
  appendChildTypedPath,
  childFullNameSegment,
  chooseDatasourceChildLoad,
  filterHierarchyChildRows,
  HierarchyChildRow,
  resolveDatasourceDatabaseName,
  resolveEffectiveDatabaseName,
  shouldFallbackToSchemasNull,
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

  test("chooseDatasourceChildLoad — Volt / schema-as-db / canChangeDb", () => {
    expect(
      chooseDatasourceChildLoad({
        datasourceType: 310,
        schemaIsDb: false,
        canChangeDb: false,
        databaseName: "x",
      })
    ).toEqual({ call: "get_remote_objects_volt" });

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
});
