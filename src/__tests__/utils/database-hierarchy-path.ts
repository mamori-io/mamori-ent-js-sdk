import {
  appendColumnField,
  applyPasteToActiveRow,
  buildFederatedFullName,
  canAppendColumnField,
  clearLowerFields,
  clampActiveIndex,
  createPathRow,
  emptyPathFields,
  fieldsFromTypedPath,
  filtersFromFields,
  filtertypeForDbType,
  flagsFromTypedPath,
  hasColumnField,
  normalizeFlags,
  quoteHierarchyIdent,
  removePathRow,
  tableRefFromColumnTypedPath,
} from "../../utils/database-hierarchy-path";

describe("database-hierarchy-path helpers", () => {
  test("emptyPathFields and createPathRow default to empty", () => {
    expect(emptyPathFields()).toEqual({
      datasource: "",
      database: "",
      schema: "",
      object: "",
    });
    expect(emptyPathFields().column).toBeUndefined();
    expect(createPathRow()).toEqual(emptyPathFields());
  });

  test("normalizeFlags coerces truthy/falsey catalog values", () => {
    expect(
      normalizeFlags({
        schema_is_same_as_db: "1",
        can_switch_db: "f",
        name_path_length: "3",
      })
    ).toEqual({
      schema_is_same_as_db: true,
      can_switch_db: false,
      name_path_length: 3,
    });
    expect(normalizeFlags(null)).toEqual({
      schema_is_same_as_db: false,
      can_switch_db: false,
      name_path_length: undefined,
    });
  });

  test("fieldsFromTypedPath maps by node type — default SQL (Oracle/Postgres)", () => {
    const fields = fieldsFromTypedPath(
      [
        { name: "oracle193", type: "datasource" },
        { name: "ORCL", type: "database" },
        { name: "HR", type: "schema" },
        { name: "EMPLOYEES", type: "table" },
      ],
      { can_switch_db: false, schema_is_same_as_db: false }
    );
    expect(fields).toEqual({
      datasource: "oracle193",
      database: "ORCL",
      schema: "HR",
      object: "EMPLOYEES",
    });
  });

  test("fieldsFromTypedPath multi-DB switch still maps by type", () => {
    const fields = fieldsFromTypedPath(
      [
        { name: "mssql1", type: "datasource" },
        { name: "AdventureWorks", type: "database" },
        { name: "dbo", type: "schema" },
        { name: "Person", type: "table" },
      ],
      { can_switch_db: true }
    );
    expect(fields.database).toBe("AdventureWorks");
    expect(fields.schema).toBe("dbo");
    expect(fields.object).toBe("Person");
  });

  test("fieldsFromTypedPath schema-as-db mirrors schema into Database when unset", () => {
    const fields = fieldsFromTypedPath(
      [
        { name: "mysql1", type: "datasource" },
        { name: "sakila", type: "schema" },
        { name: "actor", type: "table" },
      ],
      { schema_is_same_as_db: true }
    );
    expect(fields).toEqual({
      datasource: "mysql1",
      database: "sakila",
      schema: "sakila",
      object: "actor",
    });
  });

  test("fieldsFromTypedPath flat/short path leaves unused levels empty", () => {
    const fields = fieldsFromTypedPath(
      [
        { name: "mongo1", type: "datasource" },
        { name: "users", type: "collection" },
      ],
      { name_path_length: 2 }
    );
    expect(fields).toEqual({
      datasource: "mongo1",
      database: "",
      schema: "",
      object: "users",
    });
  });

  test("fieldsFromTypedPath long Cirro/Hub paths never use index-based mapping", () => {
    const fields = fieldsFromTypedPath([
      { name: "HUB", type: "datasource" },
      { name: "extra", type: "resultsets" },
      { name: "myschema", type: "schema" },
      { name: "myview", type: "view" },
    ]);
    expect(fields.datasource).toBe("HUB");
    expect(fields.schema).toBe("myschema");
    expect(fields.object).toBe("myview");
    // Without schema_is_same_as_db, do not mirror schema into Database
    expect(fields.database).toBe("");
  });

  test("fieldsFromTypedPath Oracle flat schema path does not mirror schema into Database", () => {
    const fields = fieldsFromTypedPath(
      [
        { name: "oracle193", type: "datasource" },
        { name: "CRED01", type: "schema" },
        { name: "SELECT_TEXT_TEST", type: "table" },
      ],
      { can_switch_db: false, schema_is_same_as_db: false }
    );
    expect(fields).toEqual({
      datasource: "oracle193",
      database: "",
      schema: "CRED01",
      object: "SELECT_TEXT_TEST",
    });
  });

  test("fieldsFromTypedPath with synthetic database node fills Database for Oracle", () => {
    const fields = fieldsFromTypedPath(
      [
        { name: "oracle193", type: "datasource" },
        { name: "ORCLPDB1", type: "database" },
        { name: "CRED01", type: "schema" },
        { name: "SELECT_TEXT_TEST", type: "table" },
      ],
      { can_switch_db: false, schema_is_same_as_db: false }
    );
    expect(fields).toEqual({
      datasource: "oracle193",
      database: "ORCLPDB1",
      schema: "CRED01",
      object: "SELECT_TEXT_TEST",
    });
  });

  test("flagsFromTypedPath reads flags from datasource node", () => {
    expect(
      flagsFromTypedPath([
        {
          name: "oracle193",
          type: "datasource",
          schema_is_same_as_db: false,
          can_switch_db: "0",
        },
        { name: "ORCL", type: "database" },
      ])
    ).toEqual({
      schema_is_same_as_db: false,
      can_switch_db: "0",
    });
    expect(flagsFromTypedPath([])).toEqual({});
  });

  test("quoteHierarchyIdent quotes and escapes identifiers", () => {
    expect(quoteHierarchyIdent("ORCL")).toBe('"ORCL"');
    expect(quoteHierarchyIdent('a"b')).toBe('"a""b"');
  });

  test("buildFederatedFullName builds 4-part Oracle FQN and skips wildcards", () => {
    expect(
      buildFederatedFullName({
        datasource: "oracle193",
        database: "ORCLPDB1",
        schema: "CRED01",
        object: "SELECT_TEXT_TEST",
      })
    ).toBe('"oracle193"."ORCLPDB1"."CRED01"."SELECT_TEXT_TEST"');

    expect(
      buildFederatedFullName({
        datasource: "oracle193",
        database: "*",
        schema: "CRED01",
        object: "T1",
      })
    ).toBe('"oracle193"."CRED01"."T1"');

    expect(buildFederatedFullName(emptyPathFields())).toBe("");
  });

  test("fieldsFromTypedPath missing levels stay empty", () => {
    expect(fieldsFromTypedPath([{ name: "ds1", type: "datasource" }])).toEqual({
      datasource: "ds1",
      database: "",
      schema: "",
      object: "",
    });
    expect(fieldsFromTypedPath(null)).toEqual(emptyPathFields());
  });

  test("filtersFromFields clears wildcards and schema-as-db copies schema to database filter", () => {
    expect(
      filtersFromFields(
        {
          datasource: "ds1",
          database: "*",
          schema: "sakila",
          object: "actor",
        },
        { schema_is_same_as_db: true }
      )
    ).toEqual({
      datasourceNameFilter: "ds1",
      databaseNameFilter: "sakila",
      schemaNameFilter: "sakila",
      objectNameFilter: "actor",
      columnNameFilter: "",
    });

    expect(
      filtersFromFields({
        datasource: "*",
        database: "ORCL",
        schema: "*",
        object: "*",
      })
    ).toEqual({
      datasourceNameFilter: "",
      databaseNameFilter: "ORCL",
      schemaNameFilter: "",
      objectNameFilter: "",
      columnNameFilter: "",
    });
  });

  test("clearLowerFields resets levels below the edited one", () => {
    const start = {
      datasource: "ds1",
      database: "db1",
      schema: "sch1",
      object: "tbl1",
    };
    expect(clearLowerFields(start, "database")).toEqual({
      datasource: "ds1",
      database: "db1",
      schema: "",
      object: "",
    });
    expect(clearLowerFields(start, "datasource")).toEqual({
      datasource: "ds1",
      database: "",
      schema: "",
      object: "",
    });
  });

  test("filtertypeForDbType maps All/empty to %", () => {
    expect(filtertypeForDbType("All")).toBe("%");
    expect(filtertypeForDbType("")).toBe("%");
    expect(filtertypeForDbType(null)).toBe("%");
    expect(filtertypeForDbType("Oracle")).toBe("Oracle");
  });

  test("clampActiveIndex / removePathRow / applyPasteToActiveRow", () => {
    const rows = [
      createPathRow(),
      {
        datasource: "ds1",
        database: "db1",
        schema: "s1",
        object: "t1",
      },
      {
        datasource: "ds2",
        database: "*",
        schema: "*",
        object: "*",
      },
    ];
    expect(clampActiveIndex(rows, 99)).toBe(2);
    expect(clampActiveIndex([], -1)).toBe(0);

    const removed = removePathRow(rows, 0, 1);
    expect(removed.rows).toHaveLength(2);
    expect(removed.activeIndex).toBe(0);

    const pasted = applyPasteToActiveRow(
      removed.rows,
      0,
      [
        { name: "oracle193", type: "datasource" },
        { name: "HR", type: "schema" },
        { name: "EMP", type: "table" },
      ],
      { schema_is_same_as_db: false }
    );
    expect(pasted.activeIndex).toBe(0);
    expect(pasted.rows[0]).toEqual({
      datasource: "oracle193",
      database: "",
      schema: "HR",
      object: "EMP",
    });
  });

  test("tableRefFromColumnTypedPath MySQL schema-as-db yields 4-part table FQN", () => {
    const ref = tableRefFromColumnTypedPath([
      {
        name: "test_mysql",
        type: "datasource",
        schema_is_same_as_db: true,
        can_switch_db: false,
      },
      { name: "mysql", type: "schema" },
      { name: "help_keyword", type: "table" },
      { name: "help_keyword_id", type: "column", datatype: "integer(4)" },
    ]);
    expect(ref.tableType).toBe("table");
    expect(ref.tableName).toBe(
      '"test_mysql"."mysql"."mysql"."help_keyword"'
    );
    expect(ref.columnName).toBe('"help_keyword_id"');
    expect(ref.columnDatatype).toBe("integer(4)");
  });

  test("tableRefFromColumnTypedPath Oracle with synthetic DB keeps 4-part FQN", () => {
    const ref = tableRefFromColumnTypedPath([
      {
        name: "oracle193",
        type: "datasource",
        schema_is_same_as_db: false,
        can_switch_db: false,
      },
      { name: "ORCLPDB1", type: "database" },
      { name: "CRED01", type: "schema" },
      { name: "SELECT_TEXT_TEST", type: "table" },
      { name: "C1", type: "column", datatype: "varchar(10)" },
    ]);
    expect(ref.tableName).toBe(
      '"oracle193"."ORCLPDB1"."CRED01"."SELECT_TEXT_TEST"'
    );
    expect(ref.columnName).toBe('"C1"');
  });

  test("tableRefFromColumnTypedPath resultsets marks tableType resultset", () => {
    const ref = tableRefFromColumnTypedPath([
      { name: "test_mysql", type: "datasource", schema_is_same_as_db: true },
      { name: "Result Sets", type: "resultsets" },
      { name: "rs1", type: "resultset" },
      { name: "col1", type: "resultsetcolumn" },
    ]);
    expect(ref.tableType).toBe("resultset");
    expect(ref.tableName).toBe('"test_mysql"."rs1"');
    expect(ref.columnName).toBe('"col1"');
  });

  test("canAppendColumnField only when scope reaches object and column not enabled", () => {
    expect(canAppendColumnField("TABLE", false)).toBe(true);
    expect(canAppendColumnField("TABLE", true)).toBe(false);
    expect(canAppendColumnField("SCHEMA", false)).toBe(false);
    expect(canAppendColumnField("SYSTEM", false)).toBe(false);
  });

  test("appendColumnField / hasColumnField", () => {
    const base = emptyPathFields();
    expect(hasColumnField(base, false)).toBe(false);
    expect(hasColumnField(base, true)).toBe(true);
    expect(appendColumnField(base)).toEqual({
      datasource: "",
      database: "",
      schema: "",
      object: "",
      column: "",
    });
  });

  test("fieldsFromTypedPath maps column nodes", () => {
    expect(
      fieldsFromTypedPath(
        [
          { name: "pg", type: "datasource" },
          { name: "mamori", type: "database" },
          { name: "dev", type: "schema" },
          { name: "users", type: "table" },
          { name: "id", type: "column", datatype: "int" },
        ],
        { can_switch_db: true }
      )
    ).toEqual({
      datasource: "pg",
      database: "mamori",
      schema: "dev",
      object: "users",
      column: "id",
    });
  });

  test("filtersFromFields includes columnNameFilter", () => {
    expect(
      filtersFromFields({
        datasource: "pg",
        database: "mamori",
        schema: "dev",
        object: "users",
        column: "id",
      })
    ).toMatchObject({
      objectNameFilter: "users",
      columnNameFilter: "id",
    });
  });
});
