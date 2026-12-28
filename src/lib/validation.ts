import { z } from "zod";

/**
 * SEC-001 convention for request schemas:
 *  - always build them with `requestSchema({...})` (a `.strict()` object: unknown keys are rejected),
 *  - list only the fields a client may set (explicit allow-list),
 *  - map validated fields to Drizzle columns by hand. NEVER spread a request body into
 *    `.set()` / `.values()`.
 */
export function requestSchema<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).strict();
}
