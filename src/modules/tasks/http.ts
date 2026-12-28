import { z } from "zod";
import { requestSchema } from "@/lib/validation";

export const TITLE_MAX = 500;
export const NOTES_MAX = 10_000;
export const MAX_OPEN_TASKS = 10_000;

const title = z
  .string()
  .trim()
  .min(1, "Enter a title")
  .max(TITLE_MAX, `Title must be at most ${TITLE_MAX} characters`);
const notes = z.string().max(NOTES_MAX, `Notes must be at most ${NOTES_MAX} characters`).nullable();
const dueDate = z.iso
  .date("Enter a valid date (YYYY-MM-DD)")
  .refine((d) => d >= "1970-01-01" && d <= "2999-12-31", "Enter a date between 1970 and 2999");
const dueTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "Enter a valid time (HH:MM)");

/** SEC-001: strict allow-list. Anything else (userId, completedAt, deletedAt, …) is a 400. */
export const createTaskSchema = requestSchema({
  title,
  notes: notes.optional(),
  dueDate: dueDate.nullable().optional(),
  dueTime: dueTime.nullable().optional(),
  reminderEnabled: z.boolean().optional(),
}).refine((v) => !v.dueTime || !!v.dueDate, {
  path: ["dueTime"],
  message: "A time needs a due date",
});

/**
 * SEC-001: PATCH may only touch title, notes, dueDate, dueTime and reminderEnabled.
 * `.strict()` rejects userId, reminderSentAt, deletedAt, completedAt, … with 400.
 */
export const patchTaskSchema = requestSchema({
  title: title.optional(),
  notes: notes.optional(),
  dueDate: dueDate.nullable().optional(),
  dueTime: dueTime.nullable().optional(),
  reminderEnabled: z.boolean().optional(),
});

export const VIEWS = ["all", "today", "completed"] as const;
export type View = (typeof VIEWS)[number];
export const viewSchema = z.enum(VIEWS).default("all");

export const idSchema = z.uuid();
