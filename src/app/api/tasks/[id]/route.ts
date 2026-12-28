import { route } from "@/lib/api";
import { patchTaskSchema } from "@/modules/tasks/http";
import { deleteTask, getTask, parseTaskId, updateTask } from "@/modules/tasks/service";

export const dynamic = "force-dynamic";

export const GET = route({ auth: "verified" }, ({ user, params }) =>
  getTask(user!, parseTaskId(params)),
);

export const PATCH = route(
  { auth: "verified", schema: patchTaskSchema },
  ({ user, params, body }) =>
    // SEC-001: only these five fields are ever copied from the request.
    updateTask(user!, parseTaskId(params), {
      title: body.title,
      notes: body.notes,
      dueDate: body.dueDate,
      dueTime: body.dueTime,
      reminderEnabled: body.reminderEnabled,
    }),
);

export const DELETE = route({ auth: "verified" }, ({ user, params }) =>
  deleteTask(user!, parseTaskId(params)),
);
