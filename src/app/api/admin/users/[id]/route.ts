import { assertStepUp } from "@/lib/auth";
import { ApiError, route } from "@/lib/api";
import { deleteSchema, userIdParam } from "@/modules/admin/http";
import { deleteUser, getUserDetail } from "@/modules/admin/service";

export const dynamic = "force-dynamic";

export const GET = route({ auth: "admin" }, async ({ params }) => {
  const u = await getUserDetail(userIdParam(params));
  if (!u) throw new ApiError(404, "User not found");
  return u;
});

export const DELETE = route(
  { auth: "admin", schema: deleteSchema },
  async ({ admin, params, body, ip }) => {
    assertStepUp(admin!);
    return deleteUser(admin!, userIdParam(params), body.confirmEmail, ip);
  },
);
