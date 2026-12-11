import { NextRequest, NextResponse } from "next/server";
import { fetchChartData } from "@/modules/chart/services/chart-data.service";
import { rateLimit, rateLimitedResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const symbol = searchParams.get("symbol") ?? "BBRI";

    if (!symbol.trim()) {
      return NextResponse.json(
        { error: "Symbol is required" },
        { status: 400 },
      );
    }

    // `/api/chart` belum punya cache payload (mahal: quoteSummary + chart 10
    // tahun), jadi limit dipasang tepat sebelum fetch upstream.
    const { ok, retryAfter } = await rateLimit(req, {
      limit: 60,
      windowSec: 60,
      prefix: "rl:chart",
    });
    if (!ok) {
      return rateLimitedResponse(retryAfter);
    }

    const data = await fetchChartData(symbol);
    return NextResponse.json(data);
  } catch (error: unknown) {
    console.error("Failed to fetch chart data:", error);
    const message = error instanceof Error ? error.message : "Failed to fetch chart data";
    return NextResponse.json(
      { error: message },
      { status: 500 },
    );
  }
}
