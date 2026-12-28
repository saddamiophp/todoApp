import { ApiError, route } from "@/lib/api";
import { createTaskSchema, viewSchema } from "@/modules/tasks/http";
import { createTask, listTasks } from "@/modules/tasks/service";

export const dynamic = "force-dynamic";

export const GET = route({ auth: "verified" }, async ({ req, user }) => {
  const parsed = viewSchema.safeParse(new URL(req.url).searchParams.get("view") ?? undefined);
  if (!parsed.success) {
    throw new ApiError(400, "Validation failed", {
      fieldErrors: { view: ["view must be all, today or completed"] },
    });
  }
  return listTasks(user!, parsed.data);
});

export const POST = route({ auth: "verified", schema: createTaskSchema }, async ({ user, body }) =>
  Response.json(
    // Hand-mapped fields only (SEC-001): never spread `body`.
    await createTask(user!, {
      title: body.title,
      notes: body.notes,
      dueDate: body.dueDate,
      dueTime: body.dueTime,
      reminderEnabled: body.reminderEnabled,
    }),
    { status: 201 },
  ),
);
