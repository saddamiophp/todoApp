import { z } from "zod";
import { ApiError } from "@/lib/api";
import { requestSchema } from "@/lib/validation";

export const stepUpSchema = requestSchema({ password: z.string().min(1).max(128) });
export const roleSchema = requestSchema({ role: z.enum(["user", "admin"]) });
export const deleteSchema = requestSchema({ confirmEmail: z.string().min(1).max(320) });

const uuid = z.uuid();

/** Unknown or malformed ids are simply "not found". */
export function userIdParam(params: Record<string, string>): string {
  const parsed = uuid.safeParse(params.id);
  if (!parsed.success) throw new ApiError(404, "User not found");
  return parsed.data;
}

export function pageParam(req: Request): number {
  const raw = new URL(req.url).searchParams.get("page");
  if (raw === null) return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new ApiError(400, "Invalid page");
  return n;
}
