import { getSql } from "@/db";

export const dynamic = "force-dynamic";

/** Liveness + DB check (REQ-026). */
export async function GET() {
  try {
    await getSql()`select 1`;
    return Response.json({ status: "ok", db: "ok" });
  } catch {
    return Response.json({ status: "error", db: "down" }, { status: 503 });
  }
}
