import { route } from "@/lib/api";
import { emailOnlySchema } from "@/modules/auth/http";
import { resendVerification } from "@/modules/auth/service";

export const dynamic = "force-dynamic";

export const POST = route({ schema: emailOnlySchema }, async ({ body, ip }) => {
  await resendVerification(body.email, ip);
  return { ok: true };
});
