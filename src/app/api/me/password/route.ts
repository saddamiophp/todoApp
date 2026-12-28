import { cookies } from "next/headers";
import { ApiError, route } from "@/lib/api";
import { SESSION_COOKIE } from "@/lib/auth";
import { changePasswordSchema } from "@/modules/settings/http";
import { changePassword } from "@/modules/settings/service";

export const dynamic = "force-dynamic";

export const POST = route(
  { auth: "user", schema: changePasswordSchema },
  async ({ user, body }) => {
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
    const result = await changePassword(user!, token, body);
    if (!result.ok) {
      throw new ApiError(400, "Validation failed", {
        fieldErrors: { currentPassword: ["Current password is incorrect"] },
      });
    }
    return { ok: true };
  },
);
