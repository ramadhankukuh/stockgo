import "server-only";

import { NextRequest, NextResponse } from "next/server";
import { yahooFinance } from "@/lib/yahoo-finance";
import { rateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { redis } from "@/lib/redis/redis";
import { REDIS_KEYS } from "@/lib/redis/keys";
import { REDIS_TTL } from "@/lib/redis/ttl";
import {
  normalizeIdxSymbol,
  isValidIdxSymbol,
  stripJk,
} from "@/lib/utils/symbol";
import {
  formatDateWIB,
  formatTimeWIB,
  isIdxSessionTime,
  toWIB,
} from "@/lib/utils/wib";
import { isSymbolUnavailableError } from "@/modules/chart/lib/chart-error";

const WINDOW_DAYS = 5; // window mundur untuk fallback ke sesi trading terakhir
const FETCH_ERROR_MESSAGE = "Failed to fetch intraday chart";

/**
 * Ambil candle 15 menit dari Yahoo. Marker `chartUnavailable` hanya ditulis
 * bila error menunjukkan simbol memang tidak ada/delisted (lihat
 * `isSymbolUnavailableError`) supaya request berikutnya tidak menembak Yahoo
 * lagi untuk kode yang sama. Error sementara (jaringan, timeout, 429/5xx)
 * hanya dicatat — Yahoo akan dicoba lagi pada request berikutnya.
 */
async function fetchIntradayChart(
  symbol: string,
  shortCode: string,
  now: Date,
) {
  const start = new Date(now.getTime() - WINDOW_DAYS * 24 * 60 * 60 * 1000);

  try {
    return await yahooFinance.chart(
      symbol,
      {
        period1: start,
        period2: now,
        interval: "15m",
      },
      { validateResult: false } as any,
    );
  } catch (error) {
    console.error("Failed to fetch intraday chart:", error);

    if (isSymbolUnavailableError(error)) {
      await redis.set(REDIS_KEYS.chartUnavailable(shortCode), true, {
        exSeconds: REDIS_TTL.chartUnavailable,
      });
    }

    return null;
  }
}

/**
 * Filter quotes intraday untuk tanggal tertentu (WIB) dalam jam trading IDX
 * (09:00–16:00 WIB). Bar terakhir jam 16:00 = hasil closing auction, jadi
 * TIDAK dibuang (filter lama `< 16` membuat chart 1D berhenti di 15:45).
 * Return titik `{ time, open, high, low, close, price }` terurut ascending —
 * OHLC dipakai untuk menggambar candlestick 15 menit di range 1D.
 */
function filterIntraday(
  quotes: {
    date: Date;
    open: number | null;
    high: number | null;
    low: number | null;
    close: number | null;
  }[],
  targetYear: number,
  targetMonth: number,
  targetDay: number,
) {
  return quotes
    .filter(
      (q): q is typeof q & Record<"open" | "high" | "low" | "close", number> =>
        q.open !== null &&
        q.open !== undefined &&
        q.high !== null &&
        q.high !== undefined &&
        q.low !== null &&
        q.low !== undefined &&
        q.close !== null &&
        q.close !== undefined &&
        Number.isFinite(q.close),
    )
    .map((q) => ({
      date: q.date,
      wib: toWIB(q.date),
      open: Number(q.open),
      high: Number(q.high),
      low: Number(q.low),
      close: Number(q.close),
    }))
    .filter(
      (d) =>
        d.wib.year === targetYear &&
        d.wib.month === targetMonth &&
        d.wib.day === targetDay,
    )
    // 09:00 s.d. 15:59 + bar 16:00 (closing auction). Tidak ada bar > 16:00
    // karena IDX tidak punya sesi setelah penutupan.
    .filter(
      (d) =>
        isIdxSessionTime(d.wib, { includeClosingAuction: true }),
    )
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((d) => ({
      time: formatTimeWIB(d.date),
      price: d.close,
      open: d.open,
      high: d.high,
      low: d.low,
      close: d.close,
    }));
}

export async function getIntradayChart(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const rawSymbol = searchParams.get("symbol") ?? "";
    const symbol = normalizeIdxSymbol(rawSymbol);

    if (!symbol) {
      return NextResponse.json(
        { error: "Symbol is required" },
        { status: 400 },
      );
    }

    const shortCode = stripJk(symbol);

    if (!isValidIdxSymbol(shortCode)) {
      return NextResponse.json({ error: "Invalid symbol" }, { status: 400 });
    }

    const cacheKey = REDIS_KEYS.chartIntraday(shortCode);

    const cached = await redis.get(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    const unavailable = await redis.get(
      REDIS_KEYS.chartUnavailable(shortCode),
    );
    if (unavailable) {
      return NextResponse.json(
        { error: FETCH_ERROR_MESSAGE },
        { status: 500 },
      );
    }

    // Hanya hitungan saat benar-benar menembak Yahoo (cache/marker di atas
    // tidak memakai budget). Berbagi budget dengan `/api/chart` & hourly.
    const { ok, retryAfter } = await rateLimit(req, {
      limit: 60,
      windowSec: 60,
      prefix: "rl:chart",
    });
    if (!ok) {
      return rateLimitedResponse(retryAfter);
    }

    const now = new Date();
    const { year, month, day } = toWIB(now);

    const chart = await fetchIntradayChart(symbol, shortCode, now);

    if (!chart) {
      return NextResponse.json(
        { error: FETCH_ERROR_MESSAGE },
        { status: 500 },
      );
    }

    let points = filterIntraday(chart.quotes, year, month, day);
    let date = formatDateWIB(now);

    if (points.length === 0) {
      // Walk back untuk menemukan sesi trading terakhir (weekend / libur).
      for (let i = 1; i <= WINDOW_DAYS; i++) {
        const prev = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        const prevWIB = toWIB(prev);
        points = filterIntraday(
          chart.quotes,
          prevWIB.year,
          prevWIB.month,
          prevWIB.day,
        );
        if (points.length > 0) {
          date = `${prevWIB.year}-${String(prevWIB.month + 1).padStart(2, "0")}-${String(prevWIB.day).padStart(2, "0")}`;
          break;
        }
      }
    }

    const payload = { symbol: shortCode, date, points };

    // Cache pendek supaya toggle range 1D bolak-balik tidak spam Yahoo Finance.
    await redis.set(cacheKey, payload, { exSeconds: REDIS_TTL.chartIntraday });

    return NextResponse.json(payload);
  } catch (error: unknown) {
    console.error("Failed to fetch intraday chart:", error);
    const message =
      error instanceof Error
        ? error.message
        : "Failed to fetch intraday chart";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
