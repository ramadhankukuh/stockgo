import { NextResponse } from "next/server";

import { redis } from "@/lib/redis/redis";
import { REDIS_KEYS } from "@/lib/redis/keys";
import { withCdnCache, withNoStore } from "@/lib/http/cache-headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/index-summary — baca cache hasil cron `/api/market/update`.
 * `?force=1` tetap diterima tetapi diabaikan (tidak memicu fetch IDX).
 */
export async function GET() {
  try {
    const cached = await redis.get(REDIS_KEYS.indexSummary);

    if (cached) {
      return withCdnCache(NextResponse.json(cached));
    }

    return withNoStore(
      NextResponse.json(
        { error: "Data belum tersedia. Menunggu update harian." },
        { status: 503 },
      ),
    );
  } catch (error) {
    console.error(error);
    return withNoStore(
      NextResponse.json(
        { error: "Failed to fetch index summary" },
        { status: 500 },
      ),
    );
  }
}
