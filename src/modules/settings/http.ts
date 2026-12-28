import { z } from "zod";
import { isValidTimeZone } from "@/lib/timezone";
import { requestSchema } from "@/lib/validation";
import { passwordField } from "@/modules/auth/http";

/** SEC-001: strict allow-list. role, status, email, emailVerifiedAt etc. are rejected with 400. */
export const patchMeSchema = requestSchema({
  timeZone: z.string().max(100).refine(isValidTimeZone, "Choose a valid time zone").optional(),
  remindersEnabled: z.boolean().optional(),
}).refine((v) => v.timeZone !== undefined || v.remindersEnabled !== undefined, {
  message: "Nothing to update",
});

export const changePasswordSchema = requestSchema({
  currentPassword: z.string().min(1, "Enter your current password").max(128),
  newPassword: passwordField,
});
