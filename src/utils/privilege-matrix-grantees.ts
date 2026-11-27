/** Display page size for the privileges matrix grantee axis (UI only). */
export const PRIVILEGE_MATRIX_DISPLAY_LIMIT = 10;

export type PrivilegeMatrixGranteeFilter = string | null | undefined;

/**
 * Build `/v1/users` query string.
 * Pass `limit: null` (or omit with unlimited) for export so all matching users are returned.
 */
export function buildPrivilegeMatrixUsernameQuery(
  filter: PrivilegeMatrixGranteeFilter,
  limit: number | null = PRIVILEGE_MATRIX_DISPLAY_LIMIT
): string {
  const parts: string[] = [];
  if (limit != null && limit > 0) {
    parts.push("limit=" + encodeURIComponent(String(limit)));
  }
  const username = filter == null ? "" : String(filter).trim();
  if (username) {
    parts.push("username=" + encodeURIComponent(username));
  }
  return parts.length ? "?" + parts.join("&") : "";
}

/**
 * Build `/v1/roles` query suffix (leading `&` historically used by the matrix).
 * Pass `limit: null` for export so all matching roles are returned.
 */
export function buildPrivilegeMatrixRoleidQuery(
  filter: PrivilegeMatrixGranteeFilter,
  limit: number | null = PRIVILEGE_MATRIX_DISPLAY_LIMIT
): string {
  const parts: string[] = [];
  if (limit != null && limit > 0) {
    parts.push("limit=" + encodeURIComponent(String(limit)));
  }
  const roleid = filter == null ? "" : String(filter).trim();
  if (roleid) {
    parts.push("roleid=" + encodeURIComponent(roleid));
  }
  if (!parts.length) {
    return "";
  }
  return "&" + parts.join("&");
}

/**
 * Build external-users search payload.
 * Pass `limit: null` for export so all matching directory users are returned.
 */
export function buildPrivilegeMatrixExternalQuery(
  filter: PrivilegeMatrixGranteeFilter,
  limit: number | null = PRIVILEGE_MATRIX_DISPLAY_LIMIT
): { limit?: number; username?: string } {
  const result: { limit?: number; username?: string } = {};
  if (limit != null && limit > 0) {
    result.limit = limit;
  }
  const username = filter == null ? "" : String(filter).trim();
  if (username) {
    result.username = username;
  }
  return result;
}

export type PrivilegeMatrixColumnSources = {
  showUsers?: boolean;
  showRoles?: boolean;
  showExternal?: boolean;
  users?: Array<{ username?: string }>;
  roles?: Array<{ roleid?: string }>;
  external?: Array<{ username?: string }>;
};

/** Combine loaded grantee lists into the matrix column axis order (users, external, roles). */
export function combinePrivilegeMatrixColumns(
  sources: PrivilegeMatrixColumnSources | null | undefined
): Array<{ username?: string; roleid?: string }> {
  const s = sources || {};
  let combined: Array<{ username?: string; roleid?: string }> = [];
  if (s.showUsers) {
    combined = combined.concat(Array.isArray(s.users) ? s.users : []);
  }
  if (s.showExternal) {
    combined = combined.concat(Array.isArray(s.external) ? s.external : []);
  }
  if (s.showRoles) {
    combined = combined.concat(Array.isArray(s.roles) ? s.roles : []);
  }
  return combined;
}
