import { NextResponse } from "next/server";

import { getNetForeignFromCache } from "@/modules/tools/foreign-flow/services/net-foreign.service";
import { withCdnCache, withNoStore } from "@/lib/http/cache-headers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/net-foreign — baca cache hasil cron `/api/market/update`.
 * `?force=1` tetap diterima (dipakai tombol refresh FE) tetapi diabaikan:
 * route ini hanya membaca cache, tidak membangun ulang dari Turso/IDX.
 */
export async function GET() {
  try {
    const cached = await getNetForeignFromCache();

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
        { error: "Failed to fetch net foreign data" },
        { status: 500 },
      ),
    );
  }
}
