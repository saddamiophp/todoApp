import { ApiError, rateLimited, route } from "@/lib/api";
import { loginSchema, sessionMeta, withSessionCookie } from "@/modules/auth/http";
import { login } from "@/modules/auth/service";

export const dynamic = "force-dynamic";

export const POST = route({ schema: loginSchema }, async ({ body, req, ip }) => {
  const result = await login(body, sessionMeta(req, ip));
  if (!result.ok) {
    if (result.retryAfterSeconds) throw rateLimited(result.retryAfterSeconds);
    throw new ApiError(401, "Incorrect email or password.");
  }
  return withSessionCookie({ ok: true, emailVerified: result.emailVerified }, result.token);
});
