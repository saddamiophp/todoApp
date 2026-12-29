import { route } from "@/lib/api";
import { pageParam } from "@/modules/admin/http";
import { listAudit } from "@/modules/admin/service";

export const dynamic = "force-dynamic";

export const GET = route({ auth: "admin" }, async ({ req }) => listAudit(pageParam(req)));
