import { getExploreCategories } from "@/modules/explore/global-market/services/explore-data.service";
import { rateLimit, rateLimitedResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    // Belum ada cache payload untuk explore (satu request = quote + sparkline
    // puluhan simbol), jadi limit dipasang sebelum memanggil Yahoo.
    const { ok, retryAfter } = await rateLimit(req, {
      limit: 30,
      windowSec: 60,
      prefix: "rl:explore",
    });
    if (!ok) {
      return rateLimitedResponse(retryAfter);
    }

    const categories = await getExploreCategories();
    return Response.json(categories);
  } catch (error) {
    console.error(error);
    return Response.json(
      { error: "Failed to fetch explore data" },
      { status: 500 },
    );
  }
}
