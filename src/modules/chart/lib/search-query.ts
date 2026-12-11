const SEARCH_QUERY_MIN_LENGTH = 2;
const SEARCH_QUERY_MAX_LENGTH = 20;
const SEARCH_QUERY_PATTERN = /^[A-Za-z0-9 .&-]+$/;

/**
 * Normalisasi query pencarian saham sebelum dipakai sebagai bagian key cache.
 * Spasi beruntun dirapatkan supaya variasi input tidak membuat key berbeda,
 * dan query di luar batas/karakter wajar ditolak (return `null`).
 */
export function normalizeStockSearchQuery(raw: string): string | null {
  const normalized = raw.trim().replace(/\s+/g, " ");

  if (
    normalized.length < SEARCH_QUERY_MIN_LENGTH ||
    normalized.length > SEARCH_QUERY_MAX_LENGTH
  ) {
    return null;
  }

  if (!SEARCH_QUERY_PATTERN.test(normalized)) {
    return null;
  }

  return normalized;
}
