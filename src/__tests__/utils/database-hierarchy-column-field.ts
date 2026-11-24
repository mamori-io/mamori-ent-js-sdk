import {
  appendColumnField,
  canAppendColumnField,
  emptyPathFields,
  fieldsFromTypedPath,
  filtersFromFields,
  hasColumnField,
} from "../../utils/database-hierarchy-path";
import {
  clampFieldsToLevel,
  searchLevelFromFields,
} from "../../utils/database-hierarchy-explorer";
import { shouldAutoExpandNode } from "../../utils/database-hierarchy-tree";

describe("column path field", () => {
  test("emptyPathFields omits column until appended", () => {
    expect(emptyPathFields()).toEqual({
      datasource: "",
      database: "",
      schema: "",
      object: "",
    });
    expect(emptyPathFields().column).toBeUndefined();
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

  test("searchLevelFromFields reaches column when present", () => {
    expect(
      searchLevelFromFields(
        {
          datasource: "pg",
          database: "mamori",
          schema: "dev",
          object: "users",
          column: "id",
        },
        "column"
      )
    ).toBe("column");
  });

  test("clampFieldsToLevel object clears column", () => {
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

  test("shouldAutoExpandNode matches column filter", () => {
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
});
