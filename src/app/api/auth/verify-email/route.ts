import { ApiError, route } from "@/lib/api";
import { sessionMeta, tokenSchema, withSessionCookie } from "@/modules/auth/http";
import { verifyEmail } from "@/modules/auth/service";

export const dynamic = "force-dynamic";

export const POST = route({ schema: tokenSchema }, async ({ body, req, ip }) => {
  const session = await verifyEmail(body.token, sessionMeta(req, ip));
  if (!session) throw new ApiError(400, "This link is invalid or has expired.");
  return withSessionCookie({ ok: true }, session);
});
