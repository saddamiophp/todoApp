import { cookies } from "next/headers";
import { route } from "@/lib/api";
import { SESSION_COOKIE } from "@/lib/auth";
import { withSessionCookie } from "@/modules/auth/http";
import { logout } from "@/modules/auth/service";

export const dynamic = "force-dynamic";

export const POST = route({}, async () => {
  await logout((await cookies()).get(SESSION_COOKIE)?.value);
  return withSessionCookie({ ok: true }, null);
});
