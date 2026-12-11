export function normalizeIdxSymbol(raw: string) {
  const normalized = raw.trim().toUpperCase();
  if (!normalized) return "";
  return normalized.endsWith(".JK") ? normalized : `${normalized}.JK`;
}

export function stripJk(symbol: string) {
  return symbol.replace(/\.JK$/i, "");
}

/** Kode IDX valid (setelah `stripJk`) sebelum dipakai membentuk key cache/URL. */
const IDX_SYMBOL_PATTERN = /^[A-Z0-9]{2,6}$/;

export function isValidIdxSymbol(code: string) {
  return IDX_SYMBOL_PATTERN.test(code);
}
