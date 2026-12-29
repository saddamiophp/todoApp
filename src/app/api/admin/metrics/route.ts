import { ApiError, route } from "@/lib/api";
import { getMetrics, resolveRange } from "@/modules/stats";

export const dynamic = "force-dynamic";

export const GET = route({ auth: "admin" }, async ({ req }) => {
  const sp = new URL(req.url).searchParams;
  let range;
  try {
    range = resolveRange(sp.get("from") ?? undefined, sp.get("to") ?? undefined);
  } catch (err) {
    throw new ApiError(400, (err as Error).message);
  }
  return getMetrics(range);
});
