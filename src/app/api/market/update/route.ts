import { handleMarketUpdate } from "@/modules/market/services/market-update.service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export const GET = handleMarketUpdate;
