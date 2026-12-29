import { assertStepUp } from "@/lib/auth";
import { route } from "@/lib/api";
import { userIdParam } from "@/modules/admin/http";
import { enableUser } from "@/modules/admin/service";

export const dynamic = "force-dynamic";

export const POST = route({ auth: "admin" }, async ({ admin, params, ip }) => {
  assertStepUp(admin!);
  return enableUser(admin!, userIdParam(params), ip);
});
