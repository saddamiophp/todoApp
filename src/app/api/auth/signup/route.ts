import { route } from "@/lib/api";
import { resolveTimezone, signUp } from "@/modules/auth/service";
import { signUpSchema } from "@/modules/auth/http";

export const dynamic = "force-dynamic";

/** Always answers the same way, whether or not the email already exists (SEC-002). */
export const POST = route({ schema: signUpSchema }, async ({ body, ip }) => {
  await signUp({ ...body, timezone: resolveTimezone(body.timezone) }, ip);
  return { ok: true };
});
