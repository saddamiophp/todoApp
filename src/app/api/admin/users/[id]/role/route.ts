import { assertStepUp } from "@/lib/auth";
import { route } from "@/lib/api";
import { roleSchema, userIdParam } from "@/modules/admin/http";
import { setRole } from "@/modules/admin/service";

export const dynamic = "force-dynamic";

export const PUT = route(
  { auth: "admin", schema: roleSchema },
  async ({ admin, params, body, ip }) => {
    assertStepUp(admin!);
    return setRole(admin!, userIdParam(params), body.role, ip);
  },
);
