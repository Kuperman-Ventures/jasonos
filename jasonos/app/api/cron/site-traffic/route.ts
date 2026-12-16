// GET /api/cron/site-traffic?source=cron
// POST /api/cron/site-traffic  — Sync now, while signed in
//
// Schedule lives in vercel.ts (06:10 America/New_York during EST).

import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { cronUnauthorizedResponse, isAuthorizedCronRequest } from "@/lib/auth/cron";
import { syncSiteTraffic } from "@/lib/site-traffic/sync";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

async function handle(request: Request) {
  const url = new URL(request.url);
  const isCron = url.searchParams.get("source") === "cron";

  if (isCron && !isAuthorizedCronRequest(request)) {
    return cronUnauthorizedResponse();
  }

  if (!isCron && request.method !== "POST") {
    return NextResponse.json(
      { error: "POST while signed in, or GET ?source=cron" },
      { status: 400 }
    );
  }

  const result = await syncSiteTraffic();
  for (const source of result.sources) {
    if (source.error) console.error(`[site-traffic] ${source.source}: ${source.error}`);
  }
  try {
    revalidatePath("/traffic");
  } catch {
    // Next only has a static generation store during a real request.
  }
  return NextResponse.json(result, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
