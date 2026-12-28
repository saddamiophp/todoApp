import { route } from "@/lib/api";
import { reopenTask, parseTaskId } from "@/modules/tasks/service";

export const dynamic = "force-dynamic";

export const POST = route({ auth: "verified" }, ({ user, params }) =>
  reopenTask(user!, parseTaskId(params)),
);
