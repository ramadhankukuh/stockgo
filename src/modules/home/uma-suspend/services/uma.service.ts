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
  UMA_DEFAULT_RESULT_COUNT,
  parseResultCount,
} from "@/modules/home/uma-suspend/lib/request-params";

const IDX_UMA_API = IDX_ENDPOINTS.uma;

export async function getUma(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const resultCount = parseResultCount(
      searchParams.get("resultCount"),
      UMA_DEFAULT_RESULT_COUNT,
    );

    const cacheKey = REDIS_KEYS.stockInfoUma(resultCount);
    const cached = await redis.get(cacheKey);
    if (cached) {
      return NextResponse.json(cached);
    }

    const { ok, retryAfter } = await rateLimit(req, {
      limit: 30,
      windowSec: 60,
      prefix: "rl:uma",
    });
    if (!ok) {
      return rateLimitedResponse(retryAfter);
    }

    const url = `${IDX_UMA_API}?resultCount=${resultCount}`;

    const res = await fetch(url, {
      headers: idxInfoHeaders,
      cache: "no-store",
    });

    if (!res.ok) {
      throw new Error("Gagal fetch UMA IDX");
    }

    const json = await res.json();

    const items = (json.Results || []).map(
      (x: {
        UMADate?: string;
        CompanyID?: string;
        Judul?: string;
        Attachment?: string | null;
      }) => ({
        tanggal: x.UMADate,
        kode: x.CompanyID,
        judul: x.Judul,
        file: x.Attachment ? `${IDX_FILE_BASE_URL}${x.Attachment}` : null,
      }),
    );

    const payload = {
      total: items.length,
      items,
    };

    await redis.set(cacheKey, payload, { exSeconds: REDIS_TTL.stockInfo });
    return NextResponse.json(payload);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Terjadi kesalahan";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
