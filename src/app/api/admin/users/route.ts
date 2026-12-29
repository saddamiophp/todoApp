import { route } from "@/lib/api";
import { pageParam } from "@/modules/admin/http";
import { listUsers } from "@/modules/admin/service";

export const dynamic = "force-dynamic";

export const GET = route({ auth: "admin" }, async ({ req }) => {
  const q = new URL(req.url).searchParams.get("q")?.slice(0, 200) ?? undefined;
  return listUsers({ q, page: pageParam(req) });
});
