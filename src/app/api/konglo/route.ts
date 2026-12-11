import { NextResponse } from "next/server";
import { redis } from "@/lib/redis/redis";
import { REDIS_KEYS } from "@/lib/redis/keys";
import { withCdnCache, withNoStore } from "@/lib/http/cache-headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cached = await redis.get(REDIS_KEYS.konglo);

    if (!cached) {
      // Kontrak lama: cache kosong tetap 200 dengan placeholder ini. Tetap
      // no-store supaya "cache kosong" tidak tersimpan di CDN.
      return withNoStore(
        NextResponse.json({
          message: "Cache belum tersedia. Menunggu cron job.",
          data: [],
        }),
      );
    }

    return withCdnCache(NextResponse.json(cached));
  } catch (err: unknown) {
    console.error("Konglo API error:", err);
    const message = err instanceof Error ? err.message : "Konglo API error";
    return withNoStore(
      NextResponse.json(
        { error: message },
        { status: 500 },
      ),
    );
  }
}
