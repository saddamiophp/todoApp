import { sessionCookieHeader } from "@/lib/auth";
import { requestSchema } from "@/lib/validation";
import { z } from "zod";
import type { SessionMeta } from "./service";

export const emailField = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email("Enter a valid email address").max(254));
export const passwordField = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password must be at most 128 characters");

export const signUpSchema = requestSchema({
  email: emailField,
  password: passwordField,
  timezone: z.string().max(100).optional(),
});
export const emailOnlySchema = requestSchema({ email: emailField });
export const loginSchema = requestSchema({
  email: emailField,
  password: z.string().min(1).max(128),
});
export const tokenSchema = requestSchema({ token: z.string().min(10).max(200) });
export const resetSchema = requestSchema({
  token: z.string().min(10).max(200),
  password: passwordField,
});

export function sessionMeta(req: Request, ip: string): SessionMeta {
  return { ip, userAgent: req.headers.get("user-agent") };
}

export function withSessionCookie(
  body: object,
  token: string | null,
  init: ResponseInit = {},
): Response {
  const res = Response.json(body, init);
  res.headers.append("Set-Cookie", sessionCookieHeader(token));
  return res;
}
