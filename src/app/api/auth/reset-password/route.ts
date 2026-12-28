import { ApiError, route } from "@/lib/api";
import { resetSchema, sessionMeta, withSessionCookie } from "@/modules/auth/http";
import { resetPassword } from "@/modules/auth/service";

export const dynamic = "force-dynamic";

export const POST = route({ schema: resetSchema }, async ({ body, req, ip }) => {
  const session = await resetPassword(body, sessionMeta(req, ip));
  if (!session) throw new ApiError(400, "This link is invalid or has expired.");
  return withSessionCookie({ ok: true }, session);
});
