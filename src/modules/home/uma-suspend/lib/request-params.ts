export const UMA_DEFAULT_RESULT_COUNT = 10;
export const SUSPEND_DEFAULT_RESULT_COUNT = 20;

const RESULT_COUNT_MIN = 1;
const RESULT_COUNT_MAX = 100;

const SUSPEND_TYPES = ["Suspend", "Unsuspend"] as const;

export type SuspendType = (typeof SUSPEND_TYPES)[number];
export type SuspendTypeFilter = SuspendType | "all" | "invalid";

/**
 * Batasi `resultCount` ke rentang wajar: nilai aneh tidak boleh ikut ke URL IDX
 * maupun ke key cache (key jadi tak terbatas kalau string mentah dipakai).
 */
export function parseResultCount(raw: string | null, fallback: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(parsed, RESULT_COUNT_MIN), RESULT_COUNT_MAX);
}

/**
 * `type` hanya boleh `Suspend`/`Unsuspend` (tanpa filter = `all`).
 * Nilai lain ditandai `invalid` karena IDX tidak punya tipe lain — hasil
 * filternya selalu kosong, jadi tidak perlu fetch maupun membentuk key baru.
 */
export function parseSuspendType(raw: string | null): SuspendTypeFilter {
  if (!raw) {
    return "all";
  }

  const normalized = raw.trim().toLowerCase();
  const match = SUSPEND_TYPES.find(
    (type) => type.toLowerCase() === normalized,
  );

  return match ?? "invalid";
}
