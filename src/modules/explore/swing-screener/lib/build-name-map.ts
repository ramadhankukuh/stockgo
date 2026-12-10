/** Row minimal yang dibutuhkan untuk membangun peta ticker → nama. */
export type NameMapRow = {
  StockCode?: string;
  StockName?: string;
};

/**
 * Peta ticker → nama perusahaan dari row Trading Summary IDX.
 * Fungsi murni; dipakai publish screener tanpa perlu cache nama terpisah.
 */
export function buildNameMap(rows: NameMapRow[]): Record<string, string> {
  const map: Record<string, string> = {};

  for (const row of rows) {
    if (row.StockCode && row.StockName) {
      map[row.StockCode] = row.StockName;
    }
  }

  return map;
}
