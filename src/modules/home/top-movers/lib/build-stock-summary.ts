import type { IdxRow } from "@/lib/idx/idx-client";
import type {
  StockSummaryItem,
  StockSummaryPayload,
} from "@/modules/home/types";
import { formatWIB } from "@/lib/utils/date";

function toNumber(value: unknown) {
  const parsed = Number.parseFloat(String(value ?? 0));
  return Number.isFinite(parsed) ? parsed : 0;
}

function toInteger(value: unknown) {
  const parsed = Number.parseInt(String(value ?? 0), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Petakan row Trading Summary IDX ke payload `stockSummary` (dibaca FE).
 * Fungsi murni: `now` dioper agar hasil bisa diprediksi tanpa efek samping.
 */
export function buildStockSummaryPayload(
  rows: IdxRow[],
  recordsTotal: number,
  now: Date,
): StockSummaryPayload {
  const items: StockSummaryItem[] = rows.map((item: IdxRow) => {
    const previous = toNumber(item.Previous);
    const close = toNumber(item.Close);
    const changePct =
      previous !== 0 ? ((close - previous) / previous) * 100 : 0;

    const foreignSellVolume = toInteger(item.ForeignSell);
    const foreignBuyVolume = toInteger(item.ForeignBuy);

    const foreignSell = Math.round(foreignSellVolume * close);
    const foreignBuy = Math.round(foreignBuyVolume * close);
    const foreignNet = foreignBuy - foreignSell;

    return {
      stockCode: String(item.StockCode ?? ""),
      stockName: String(item.StockName ?? ""),
      previous: String(item.Previous ?? "0"),
      close: String(item.Close ?? "0"),
      change: String(item.Change ?? "0"),
      changePct: Number.parseFloat(changePct.toFixed(2)),
      volume: toInteger(item.Volume),
      value: toInteger(item.Value),
      frequency: toInteger(item.Frequency),
      foreignSell,
      foreignBuy,
      foreignNet,
    };
  });

  return {
    lastUpdate: now.toISOString(),
    lastUpdateFormatted: formatWIB(now),
    total: recordsTotal || items.length,
    items,
  };
}
