import "server-only";

import { NextResponse } from "next/server";

import { env } from "@/lib/env";
import {
  fetchIdxTradingSummary,
  toIdxDateParam,
  type IdxRow,
} from "@/lib/idx/idx-client";
import { REDIS_KEYS } from "@/lib/redis/keys";
import { hasRedisBackend, redis } from "@/lib/redis/redis";
import { isCronAuthorized, unauthorizedResponse } from "@/lib/server/cron-auth";
import { tradingDayGuard } from "@/lib/server/trading-day-guard";
import { toWIBDateString } from "@/lib/utils/trading-day";
import {
  buildNameMap,
  ingestIdxRows,
  publishSwingScreener,
} from "@/modules/explore/swing-screener/server";
import { fetchAndCacheIndexSummary } from "@/modules/home/server";
import { fetchAndCacheStockSummary } from "@/modules/home/top-movers/server";
import { updateNetForeignCache } from "@/modules/tools/foreign-flow/server";
import { isIdxDataFresh, summarizeRun } from "../lib/market-run";
import type {
  MarketLastRun,
  MarketStepName,
  MarketStepResult,
} from "../types";

const NET_FOREIGN_DAYS = 30;

type MarketSteps = Partial<Record<MarketStepName, MarketStepResult>>;

type MarketUpdateBody = {
  success: boolean;
  date: string;
  reason?: MarketLastRun["reason"];
  steps: MarketSteps;
  durationMs: number;
  timestamp: string;
};

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 300);
}

/**
 * Jalankan satu langkah pipeline sambil mencatat durasi & error.
 * Return `true` bila sukses. Tidak pernah melempar error.
 */
async function runStep(
  steps: MarketSteps,
  name: MarketStepName,
  fn: () => Promise<number | void>,
): Promise<boolean> {
  const startedAt = Date.now();

  try {
    const count = await fn();
    steps[name] = {
      status: "ok",
      durationMs: Date.now() - startedAt,
      ...(typeof count === "number" ? { count } : {}),
    };
    return true;
  } catch (error: unknown) {
    steps[name] = {
      status: "failed",
      durationMs: Date.now() - startedAt,
      error: errorMessage(error),
    };
    console.error(`[market] langkah ${name} gagal:`, error);
    return false;
  }
}

async function readLastRun(): Promise<MarketLastRun | null> {
  try {
    return await redis.get<MarketLastRun>(REDIS_KEYS.marketLastRun);
  } catch (error) {
    console.error("[market] gagal membaca heartbeat:", error);
    return null;
  }
}

async function writeLastRun(entry: MarketLastRun): Promise<void> {
  try {
    await redis.setStrict(REDIS_KEYS.marketLastRun, entry);
  } catch (error) {
    console.error("[market] gagal menulis heartbeat:", error);
  }
}

/** Susun body response, tulis heartbeat, lalu catat satu baris ringkasan. */
async function finish(input: {
  date: string;
  startedAt: Date;
  steps: MarketSteps;
  ok: boolean;
  reason?: MarketLastRun["reason"];
  previous: MarketLastRun | null;
}): Promise<{ body: MarketUpdateBody; httpStatus: number }> {
  const durationMs = Date.now() - input.startedAt.getTime();
  const lastSuccessDate = input.ok
    ? input.date
    : (input.previous?.lastSuccessDate ?? null);

  const entry: MarketLastRun = {
    date: input.date,
    startedAt: input.startedAt.toISOString(),
    durationMs,
    ok: input.ok,
    ...(input.reason ? { reason: input.reason } : {}),
    steps: input.steps,
    lastSuccessDate,
  };

  await writeLastRun(entry);

  const failedSteps = Object.entries(input.steps)
    .filter(([, result]) => result?.status !== "ok")
    .map(([name]) => name);

  console.log(
    `[market] run ${input.date} ok=${input.ok} durasi=${durationMs}ms` +
      (failedSteps.length > 0 ? ` tidakOk=${failedSteps.join(",")}` : ""),
  );

  const httpStatus = input.ok
    ? 200
    : input.reason === "idx_not_published"
      ? 503
      : 500;

  return {
    body: {
      success: input.ok,
      date: input.date,
      ...(input.reason ? { reason: input.reason } : {}),
      steps: input.steps,
      durationMs,
      timestamp: new Date().toISOString(),
    },
    httpStatus,
  };
}

/** Orkestrasi update pasar harian; selalu mengembalikan body + status HTTP. */
async function runMarketUpdate(): Promise<{
  body: MarketUpdateBody;
  httpStatus: number;
}> {
  const startedAt = new Date();
  const date = toWIBDateString();
  const previous = await readLastRun();
  const steps: MarketSteps = {};

  const idxStartedAt = Date.now();
  let rows: IdxRow[] = [];
  let recordsTotal = 0;

  try {
    const summary = await fetchIdxTradingSummary(toIdxDateParam(date));
    rows = summary.rows;
    recordsTotal = summary.recordsTotal;
    steps.idx = {
      status: "ok",
      durationMs: Date.now() - idxStartedAt,
      count: rows.length,
    };
  } catch (error: unknown) {
    steps.idx = {
      status: "failed",
      durationMs: Date.now() - idxStartedAt,
      error: errorMessage(error),
    };
    console.error("[market] gagal fetch Trading Summary IDX:", error);
  }

  const base = { date, startedAt, steps, previous };

  if (steps.idx?.status === "failed") {
    return finish({ ...base, ok: false, reason: "step_failed" });
  }

  // IDX belum menerbitkan data hari ini: jangan sentuh Turso/Redis cache.
  if (!isIdxDataFresh(rows, date)) {
    return finish({ ...base, ok: false, reason: "idx_not_published" });
  }

  const ingestOk = await runStep(
    steps,
    "ingest",
    async () => (await ingestIdxRows(rows)).upserted,
  );

  await runStep(
    steps,
    "stockSummary",
    async () => (await fetchAndCacheStockSummary({ rows, recordsTotal })).total,
  );

  if (ingestOk) {
    await runStep(
      steps,
      "netForeign",
      async () => (await updateNetForeignCache(NET_FOREIGN_DAYS)).totalDays,
    );

    await runStep(
      steps,
      "swing",
      async () => (await publishSwingScreener(buildNameMap(rows))).total,
    );
  } else {
    steps.netForeign = { status: "skipped", durationMs: 0 };
    steps.swing = { status: "skipped", durationMs: 0 };
  }

  // Non-fatal: kegagalan dicatat, tetapi tidak membuat run gagal.
  await runStep(
    steps,
    "indexSummary",
    async () => (await fetchAndCacheIndexSummary()).data.length,
  );

  const { ok } = summarizeRun(steps);
  return finish({
    ...base,
    ok,
    ...(ok ? {} : { reason: "step_failed" as const }),
  });
}

/**
 * GET /api/market/update — cron tunggal update pasar harian.
 * Auth cron fail-closed di production; `?force=1` hanya melewati guard hari bursa.
 */
export async function handleMarketUpdate(req: Request) {
  if (!isCronAuthorized(req)) return unauthorizedResponse();

  const skipped = tradingDayGuard(
    req,
    "Bukan hari bursa (weekend/libur) — update pasar dilewati.",
  );
  if (skipped) return skipped;

  if (env.isProduction && !hasRedisBackend()) {
    return NextResponse.json(
      { success: false, error: "Redis belum dikonfigurasi." },
      { status: 500 },
    );
  }

  const result = await runMarketUpdate();
  return NextResponse.json(result.body, { status: result.httpStatus });
}
