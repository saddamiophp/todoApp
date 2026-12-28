import { route } from "@/lib/api";
import { completeTask, parseTaskId } from "@/modules/tasks/service";

export const dynamic = "force-dynamic";

export const POST = route({ auth: "verified" }, ({ user, params }) =>
  completeTask(user!, parseTaskId(params)),
);
