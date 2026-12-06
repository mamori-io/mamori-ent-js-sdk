/**
 * Helpers for SYS visibility TVF stress tests (deep/wide role tree fixture).
 */

export function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

export function parseFamilies(
  raw: string | undefined,
  defaults: string[],
): string[] {
  if (!raw || !String(raw).trim()) {
    return defaults;
  }
  return String(raw)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) {
    return fallback;
  }
  return Math.floor(n);
}

export function rowCount(rows: any): number | null {
  if (!Array.isArray(rows) || !rows[0]) {
    return null;
  }
  const row = rows[0];
  const n = Number(row.cnt || row.CNT || row.count || row.COUNT);
  return Number.isFinite(n) ? n : null;
}
