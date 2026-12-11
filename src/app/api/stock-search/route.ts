import { NextRequest, NextResponse } from "next/server";
import { searchIdxStocks } from "@/modules/chart/services/stock-search.service";
import { normalizeStockSearchQuery } from "@/modules/chart/lib/search-query";
import { rateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { redis } from "@/lib/redis/redis";
import { REDIS_KEYS } from "@/lib/redis/keys";
import { REDIS_TTL } from "@/lib/redis/ttl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const q = normalizeStockSearchQuery(searchParams.get("q") ?? "");

    if (!q) {
      return NextResponse.json({ results: [] });
    }

    const cacheKey = REDIS_KEYS.stockSearch(q);

    // Cache dulu: pencarian yang sudah pernah di-cache tidak memakai budget
    // rate limit (FE melakukan banyak pencarian wajar saat mengetik).
    const cached = await redis.get(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    const { ok, retryAfter } = await rateLimit(req, {
      limit: 30,
      windowSec: 60,
      prefix: "rl:search",
    });
    if (!ok) {
      return rateLimitedResponse(retryAfter);
    }

    // `readThrough` membaca key lagi setelah `redis.get` di atas (cache miss =
    // GET dua kali). Loader + SET eksplisit menghindari GET ganda itu.
    const payload = await searchIdxStocks(q);
    await redis.set(cacheKey, payload, { exSeconds: REDIS_TTL.stockSearch });
    return NextResponse.json(payload);
  } catch (error: unknown) {
    console.error("Failed to search stocks:", error);
    return NextResponse.json({ results: [] });
  }
}
