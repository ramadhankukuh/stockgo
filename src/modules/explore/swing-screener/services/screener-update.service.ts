import "server-only";

import { redis } from "@/lib/redis/redis";
import { REDIS_TTL } from "@/lib/redis/ttl";
import { formatWIB } from "@/lib/utils/date";
import { getTradingDaysBetween } from "@/lib/utils/trading-day";
import { screenerConfig } from "../lib/screener-config";
import {
  fetchIdxTradingSummary,
  mapAndFilterToCandles,
  toIdxDateParam,
  type IdxRow,
} from "@/lib/idx/idx-client";
import {
  getAllTickers,
  getHistoryForTickers,
  trimCandlesToWindow,
  upsertCandles,
} from "@/lib/db/candles.repository";
import { computeIndicatorsForTicker } from "../lib/indicators";
import type {
  SwingScreenerPayload,
  SwingScreenerResult,
  SwingScreenerSummary,
} from "../types";

/**
 * Pipeline Swing Trade Screener berbasis Turso.
 *
 * Alur harian (dipanggil `/api/market/update`):
 *   1. FETCH 1x ke IDX Trading Summary (dilakukan orkestrator).
 *   2. UPSERT candle hari itu ke Turso + trim rolling window (`ingestIdxRows`).
 *   3. HITUNG indikator dari histori Turso.
 *   4. TULIS hasil ke Redis (`publishSwingScreener`).
 *
 * Backfill: ulangi langkah 2 untuk tiap hari bursa yang belum ada.
 */

/** Key Redis untuk payload screener (dibaca FE). */
const CACHE_KEY = screenerConfig.cacheKey;

/** TTL payload screener: 10 hari (safety net kalau cron gagal / libur panjang). */
const CACHE_TTL_SECONDS = REDIS_TTL.swingScreener;

/**
 * Upsert row Trading Summary ke Turso lalu trim rolling window.
 * Return jumlah row yang di-fetch, candle yang di-upsert, dan baris yang dipangkas.
 */
export async function ingestIdxRows(rows: IdxRow[]): Promise<{
  fetched: number;
  upserted: number;
  trimmed: number;
}> {
  if (rows.length === 0) {
    return { fetched: 0, upserted: 0, trimmed: 0 };
  }

  const candles = mapAndFilterToCandles(rows);
  const upserted = await upsertCandles(candles);
  const trimmed = await trimCandlesToWindow(screenerConfig.historyDays);

  return { fetched: rows.length, upserted, trimmed };
}

/**
 * Hitung indikator dari histori Turso untuk semua ticker, lalu tulis ke Redis.
 * `nameMap` berasal dari row Trading Summary run yang sama (tanpa cache terpisah).
 */
export async function publishSwingScreener(
  nameMap: Record<string, string>,
): Promise<SwingScreenerPayload> {
  const startedAt = Date.now();

  const tickers = await getAllTickers();
  const history = await getHistoryForTickers(tickers, screenerConfig.historyDays);

  const results: SwingScreenerResult[] = [];
  let failed = 0;

  for (const [ticker, candles] of history) {
    try {
      const computed = computeIndicatorsForTicker(
        ticker,
        candles,
        nameMap[ticker] ?? null,
      );
      if (computed) {
        results.push(computed);
      } else {
        failed += 1;
      }
    } catch (error) {
      failed += 1;
      console.warn(`⚠️ [swing-screener] compute gagal ${ticker}:`, error);
    }
  }

  results.sort((a, b) => b.score - a.score || a.ticker.localeCompare(b.ticker));
  const passedResults = results.filter((r) => r.passed);

  const summary: SwingScreenerSummary = {
    fetched: 0,
    universeSize: history.size,
    upserted: 0,
    trimmed: 0,
    screened: results.length,
    passed: passedResults.length,
    failed,
    durationMs: Date.now() - startedAt,
  };

  const payload: SwingScreenerPayload = {
    lastUpdate: new Date().toISOString(),
    lastUpdateFormatted: formatWIB(new Date()),
    total: results.length,
    passedCount: passedResults.length,
    results,
    summary,
  };

  await redis.setStrict(CACHE_KEY, payload, { exSeconds: CACHE_TTL_SECONDS });

  console.log(
    `✅ [swing-screener] publish: ${results.length} ticker, ${passedResults.length} lolos (${summary.durationMs}ms)`,
  );

  return payload;
}

/**
 * Backfill histori dari `startDate` s/d `endDate` (YYYY-MM-DD, inklusif).
 * Hanya hari bursa yang di-request (weekend & libur dilewati). Setelah tiap
 * hari di-upsert, rolling window dipangkas supaya tiap ticker maksimal 250.
 */
export async function runSwingScreenerBackfill(
  startDate: string,
  endDate: string,
): Promise<{
  days: number;
  fetched: number;
  upserted: number;
  trimmed: number;
  skipped: string[];
}> {
  const tradingDays = getTradingDaysBetween(startDate, endDate);
  console.log(
    `🚀 [swing-screener] backfill ${startDate}..${endDate}: ${tradingDays.length} hari bursa`,
  );

  let fetched = 0;
  let upserted = 0;
  let trimmed = 0;
  const skipped: string[] = [];

  for (const day of tradingDays) {
    const { rows } = await fetchIdxTradingSummary(toIdxDateParam(day));
    const result = await ingestIdxRows(rows);

    if (result.fetched === 0) {
      skipped.push(day);
      console.log(`⏭️ [swing-screener] ${day}: tidak ada data (libur?)`);
      continue;
    }

    fetched += result.fetched;
    upserted += result.upserted;
    trimmed += result.trimmed;
    console.log(
      `✅ [swing-screener] ${day}: fetched=${result.fetched}, upserted=${result.upserted}`,
    );
  }

  return { days: tradingDays.length, fetched, upserted, trimmed, skipped };
}

/** Baca payload screener dari Redis (dipakai API route). */
export async function getSwingScreenerCache(): Promise<SwingScreenerPayload | null> {
  return redis.get<SwingScreenerPayload>(CACHE_KEY);
}
