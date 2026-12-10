export type MarketStepName =
  | "idx"
  | "ingest"
  | "stockSummary"
  | "netForeign"
  | "swing"
  | "indexSummary";

export type MarketStepResult = {
  status: "ok" | "failed" | "skipped";
  durationMs: number;
  count?: number;
  error?: string;
};

export type MarketLastRun = {
  date: string;
  startedAt: string;
  durationMs: number;
  ok: boolean;
  reason?: "idx_not_published" | "step_failed";
  steps: Partial<Record<MarketStepName, MarketStepResult>>;
  lastSuccessDate: string | null;
};
