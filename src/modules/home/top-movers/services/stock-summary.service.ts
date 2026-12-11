import "server-only";

import { redis } from "@/lib/redis/redis";
import type { StockSummaryPayload } from "@/modules/home/types";
import type { IdxRow } from "@/lib/idx/idx-client";

import { REDIS_KEYS } from "@/lib/redis/keys";
import { buildStockSummaryPayload } from "../lib/build-stock-summary";

/** Sumber row Trading Summary yang sudah di-fetch sebelumnya. */
export type StockSummarySource = {
  rows: IdxRow[];
  recordsTotal: number;
};

/**
 * Bentuk payload `stockSummary` dari row Trading Summary lalu simpan ke Redis.
 * @param source row hasil fetch IDX oleh orkestrator `/api/market/update`.
 */
export async function fetchAndCacheStockSummary(
  source: StockSummarySource,
): Promise<StockSummaryPayload> {
  const payload = buildStockSummaryPayload(
    source.rows,
    source.recordsTotal,
    new Date(),
  );

  await redis.setStrict(REDIS_KEYS.stockSummary, payload);

  return payload;
}
