import {
  PRIVILEGE_MATRIX_DISPLAY_LIMIT,
  buildPrivilegeMatrixExternalQuery,
  buildPrivilegeMatrixRoleidQuery,
  buildPrivilegeMatrixUsernameQuery,
  combinePrivilegeMatrixColumns,
} from "../../utils/privilege-matrix-grantees";

describe("privilege-matrix grantee axis queries", () => {
  test("display username query keeps the UI page limit of 10", () => {
    expect(PRIVILEGE_MATRIX_DISPLAY_LIMIT).toBe(10);
    expect(buildPrivilegeMatrixUsernameQuery("")).toBe("?limit=10");
    expect(buildPrivilegeMatrixUsernameQuery("alice")).toBe(
      "?limit=10&username=alice"
    );
  });

  test("export username query omits limit so all matching users are returned", () => {
    expect(buildPrivilegeMatrixUsernameQuery("", null)).toBe("");
    expect(buildPrivilegeMatrixUsernameQuery("alice", null)).toBe(
      "?username=alice"
    );
    // Regression: Users + Role privilege filter export must not stay capped at 10.
    const exportQ = buildPrivilegeMatrixUsernameQuery("", null);
    expect(exportQ).not.toMatch(/limit=/);
  });

  test("display role query keeps limit=10; export omits limit", () => {
    expect(buildPrivilegeMatrixRoleidQuery("")).toBe("&limit=10");
    expect(buildPrivilegeMatrixRoleidQuery("admin")).toBe(
      "&limit=10&roleid=admin"
    );
    expect(buildPrivilegeMatrixRoleidQuery("", null)).toBe("");
    expect(buildPrivilegeMatrixRoleidQuery("admin", null)).toBe(
      "&roleid=admin"
    );
    expect(buildPrivilegeMatrixRoleidQuery("", null)).not.toMatch(/limit=/);
  });

  test("external query: display has limit 10; export has no limit key", () => {
    expect(buildPrivilegeMatrixExternalQuery("")).toEqual({ limit: 10 });
    expect(buildPrivilegeMatrixExternalQuery("bob")).toEqual({
      limit: 10,
      username: "bob",
    });
    expect(buildPrivilegeMatrixExternalQuery("", null)).toEqual({});
    expect(buildPrivilegeMatrixExternalQuery("bob", null)).toEqual({
      username: "bob",
    });
    expect(buildPrivilegeMatrixExternalQuery("", null)).not.toHaveProperty(
      "limit"
    );
  });

  test("combinePrivilegeMatrixColumns includes every loaded user for export profiles", () => {
    const users = Array.from({ length: 15 }, (_, i) => ({
      username: "user" + (i + 1),
    }));
    const combined = combinePrivilegeMatrixColumns({
      showUsers: true,
      showRoles: false,
      showExternal: false,
      users,
      roles: [],
      external: [],
    });
    expect(combined).toHaveLength(15);
    expect(combined.map((p) => p.username)).toEqual(
      users.map((u) => u.username)
    );
  });
});
