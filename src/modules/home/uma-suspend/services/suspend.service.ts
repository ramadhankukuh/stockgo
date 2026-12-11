import "server-only";

import { NextResponse } from "next/server";

import { rateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { redis } from "@/lib/redis/redis";
import {
  IDX_ENDPOINTS,
  IDX_FILE_BASE_URL,
  idxInfoHeaders,
} from "@/lib/constants/idx";
import { REDIS_KEYS } from "@/lib/redis/keys";
import { REDIS_TTL } from "@/lib/redis/ttl";
import {
  SUSPEND_DEFAULT_RESULT_COUNT,
  parseResultCount,
  parseSuspendType,
} from "@/modules/home/uma-suspend/lib/request-params";

const IDX_SUSPEND_API = IDX_ENDPOINTS.suspend;

export async function getSuspend(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const resultCount = parseResultCount(
      searchParams.get("resultCount"),
      SUSPEND_DEFAULT_RESULT_COUNT,
    );
    const typeParam = parseSuspendType(searchParams.get("type"));

    // IDX hanya punya dua tipe; nilai lain selalu menghasilkan daftar kosong,
    // jadi tidak perlu fetch, rate limit, maupun key cache baru.
    if (typeParam === "invalid") {
      return NextResponse.json({ total: 0, items: [] });
    }

    const type = typeParam === "all" ? null : typeParam;

    // Satu entri per resultCount (payload "all"); Suspend/Unsuspend difilter
    // lokal setelah dibaca sehingga ketiga tab berbagi cache dan upstream IDX
    // hanya dipanggil sekali per window TTL.
    const cacheKey = REDIS_KEYS.stockInfoSuspend(resultCount);
    const cached = await redis.get<{
      total: number;
      items: { tipe?: string }[];
    }>(cacheKey);

    if (cached) {
      return NextResponse.json(filterSuspendPayload(cached, type));
    }

    const { ok, retryAfter } = await rateLimit(req, {
      limit: 30,
      windowSec: 60,
      prefix: "rl:suspend",
    });
    if (!ok) {
      return rateLimitedResponse(retryAfter);
    }

    const url = `${IDX_SUSPEND_API}?resultCount=${resultCount}`;

    const res = await fetch(url, {
      headers: idxInfoHeaders,
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error("Gagal fetch Suspend IDX");
    }

    const json = await res.json();

    const items = (json.Results || []).map(
      (x: {
        Date?: string;
        Kode?: string;
        Judul?: string;
        Info_Type?: string;
        Data_Download?: string | null;
      }) => ({
        tanggal: x.Date,
        kode: x.Kode,
        judul: x.Judul,
        tipe: x.Info_Type, // Suspend | Unsuspend
        file: x.Data_Download ? `${IDX_FILE_BASE_URL}${x.Data_Download}` : null,
      }),
    );

    const payload = {
      total: items.length,
      items,
    };

    await redis.set(cacheKey, payload, { exSeconds: REDIS_TTL.stockInfo });
    return NextResponse.json(filterSuspendPayload(payload, type));
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Terjadi kesalahan";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * Filter payload "all" per tipe (Suspend/Unsuspend). `total` = jumlah item
 * hasil filter, persis seperti logika filter lama sebelum entri dipecah
 * per tipe. `type` null (all) mengembalikan payload apa adanya.
 */
function filterSuspendPayload(
  payload: { total: number; items: { tipe?: string }[] },
  type: string | null,
) {
  if (!type) {
    return payload;
  }

  const items = payload.items.filter(
    (x) => x.tipe?.toLowerCase() === type.toLowerCase(),
  );

  return {
    total: items.length,
    items,
  };
}
