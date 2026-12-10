import "server-only";

import { NextResponse } from "next/server";

import { env } from "@/lib/env";

export function isCronAuthorized(req: Request): boolean {
  if (!env.cronSecret) return !env.isProduction;

  return (
    req.headers.get("authorization") === `Bearer ${env.cronSecret}` ||
    req.headers.get("x-cron-secret") === env.cronSecret
  );
}

export function unauthorizedResponse() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}
