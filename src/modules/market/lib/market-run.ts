import { idxRowDate, type IdxRow } from "@/lib/idx/idx-client";
import type { MarketStepName, MarketStepResult } from "../types";

/** Langkah yang wajib sukses agar satu run dianggap sukses. */
const CRITICAL_STEPS: MarketStepName[] = [
  "ingest",
  "stockSummary",
  "netForeign",
  "swing",
];

/**
 * Apakah row Trading Summary berasal dari hari bursa yang diminta.
 * Row kosong / tanggal beda = data IDX hari itu belum terbit.
 */
export function isIdxDataFresh(rows: IdxRow[], todayWib: string): boolean {
  for (const row of rows) {
    const date = idxRowDate(row);
    if (date) return date === todayWib;
  }

  return false;
}

/** Ringkas status langkah kritis menjadi status HTTP run. */
export function summarizeRun(
  steps: Partial<Record<MarketStepName, MarketStepResult>>,
): { ok: boolean; httpStatus: number } {
  const ok = CRITICAL_STEPS.every(
    (name) => steps[name]?.status === "ok",
  );

  return { ok, httpStatus: ok ? 200 : 500 };
}
