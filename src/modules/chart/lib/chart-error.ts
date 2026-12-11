/**
 * Pola pesan yang dipakai Yahoo Finance saat simbol memang tidak ada /
 * delisted. Contoh nyata (yahoo-finance2 3.15.4, `ZZZZ.JK`):
 * `Error: No data found, symbol may be delisted` (tanpa `code`).
 */
const SYMBOL_UNAVAILABLE_MESSAGE_PATTERNS = [
  /no data found/i,
  /symbol may be delisted/i,
];

/**
 * Apakah error dari `yahooFinance.chart()` menandakan simbol tidak ada
 * (permanen), bukan gangguan sementara.
 *
 * - HTTP 404 dibungkus `HTTPError` dengan `code = 404` → simbol tidak ada.
 * - HTTP 429/5xx dan error jaringan (`TypeError: fetch failed`, timeout) →
 *   sementara, jangan ditandai.
 * - Simbol ngawur dibalas JSON tanpa status non-ok, jadi muncul sebagai `Error`
 *   biasa dengan pesan "No data found, symbol may be delisted".
 */
export function isSymbolUnavailableError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const { code, message } = error as { code?: unknown; message?: unknown };

  // HTTPError yahoo-finance2 menempelkan status HTTP ke `code`. Selain 404
  // (mis. 429/5xx) adalah gangguan sementara.
  if (typeof code === "number") {
    return code === 404;
  }

  if (typeof message !== "string") {
    return false;
  }

  return SYMBOL_UNAVAILABLE_MESSAGE_PATTERNS.some((pattern) =>
    pattern.test(message),
  );
}
