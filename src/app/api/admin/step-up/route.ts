import { route } from "@/lib/api";
import { stepUpSchema } from "@/modules/admin/http";
import { stepUp } from "@/modules/admin/service";

export const dynamic = "force-dynamic";

export const POST = route({ auth: "admin", schema: stepUpSchema }, async ({ admin, body }) =>
  stepUp(admin!, body.password),
);
