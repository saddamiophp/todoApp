import { route } from "@/lib/api";
import { emailOnlySchema } from "@/modules/auth/http";
import { requestPasswordReset } from "@/modules/auth/service";

export const dynamic = "force-dynamic";

/** Same confirmation whether or not the account exists. */
export const POST = route({ schema: emailOnlySchema }, async ({ body, ip }) => {
  await requestPasswordReset(body.email, ip);
  return { ok: true };
});
