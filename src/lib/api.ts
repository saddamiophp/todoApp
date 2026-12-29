import type { z } from "zod";
import {
  AuthError,
  requireAdmin,
  requireUser,
  requireVerifiedUser,
  type AdminUser,
  type AuthUser,
} from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { getClientIp } from "@/lib/client-ip";
import { logger } from "@/lib/logger";
import { consumeRateLimit, LIMITS } from "@/lib/rate-limit";

export const MAX_BODY_BYTES = 100 * 1024;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly extra: {
      fieldErrors?: Record<string, string[]>;
      headers?: Record<string, string>;
    } = {},
  ) {
    super(message);
  }
}

export function rateLimited(retryAfterSeconds: number): ApiError {
  return new ApiError(429, "Too many requests. Please try again later.", {
    headers: { "Retry-After": String(retryAfterSeconds) },
  });
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** State-changing requests must come from our own origin (CSRF defence in depth next to SameSite=Lax). */
function originOk(req: Request): boolean {
  const origin = req.headers.get("origin");
  return origin !== null && origin === new URL(getConfig().APP_BASE_URL).origin;
}

async function readJson(req: Request): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) throw new ApiError(413, "Request body too large");
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > MAX_BODY_BYTES) throw new ApiError(413, "Request body too large");
  if (buf.byteLength === 0) return {};
  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw new ApiError(400, "Invalid JSON");
  }
}

export type Ctx<S extends z.ZodType | undefined> = {
  req: Request;
  ip: string;
  user: AuthUser | null;
  /** Set for `auth: "admin"` routes (includes the session id and step-up time). */
  admin: AdminUser | null;
  /** Dynamic route segments (e.g. { id }), already awaited. */
  params: Record<string, string>;
  body: S extends z.ZodType ? z.infer<S> : undefined;
};

type Options<S extends z.ZodType | undefined> = {
  schema?: S;
  /** "user" = any signed-in user; "verified" = verified email only (task APIs); omitted = public. */
  auth?: "user" | "verified" | "admin";
};

/**
 * Wraps a route handler with the shared protections: origin check (403), body limit (413),
 * Zod validation (400 + fieldErrors), auth (401/403), per-user API rate limit (429), error mapping.
 * The handler returns a Response or a plain object (sent as JSON 200).
 */
export function route<S extends z.ZodType | undefined = undefined>(
  opts: Options<S>,
  handler: (ctx: Ctx<S>) => Promise<Response | object>,
) {
  return async (
    req: Request,
    routeCtx?: { params?: Promise<Record<string, string>> },
  ): Promise<Response> => {
    try {
      if (!SAFE.has(req.method) && !originOk(req)) throw new ApiError(403, "Forbidden origin");
      const ip = getClientIp(req.headers, getConfig().TRUSTED_PROXY_COUNT);

      let user: AuthUser | null = null;
      let admin: AdminUser | null = null;
      if (opts.auth) {
        if (opts.auth === "admin") user = admin = await requireAdmin();
        else user = opts.auth === "verified" ? await requireVerifiedUser() : await requireUser();
        const rl = await consumeRateLimit(
          `api:user:${user.id}`,
          LIMITS.apiUser.limit,
          LIMITS.apiUser.window,
        );
        if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);
      }

      let body: unknown = undefined;
      if (!SAFE.has(req.method)) {
        const raw = await readJson(req);
        if (opts.schema) {
          const parsed = opts.schema.safeParse(raw);
          if (!parsed.success) {
            throw new ApiError(400, "Validation failed", {
              fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
            });
          }
          body = parsed.data;
        }
      }

      const params = (await routeCtx?.params) ?? {};
      const result = await handler({ req, ip, user, admin, params, body } as Ctx<S>);
      return result instanceof Response ? result : Response.json(result);
    } catch (err) {
      if (err instanceof ApiError) {
        return Response.json(
          {
            error: err.message,
            ...(err.extra.fieldErrors ? { fieldErrors: err.extra.fieldErrors } : {}),
          },
          { status: err.status, headers: err.extra.headers },
        );
      }
      if (err instanceof AuthError) {
        return Response.json(
          { error: err.message, ...(err.code ? { code: err.code } : {}) },
          { status: err.status },
        );
      }
      logger.error({ err: (err as Error).message }, "unhandled route error");
      return Response.json({ error: "Internal server error" }, { status: 500 });
    }
  };
}

