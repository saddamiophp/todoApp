import { route } from "@/lib/api";
import { restoreTask, parseTaskId } from "@/modules/tasks/service";

export const dynamic = "force-dynamic";

export const POST = route({ auth: "verified" }, ({ user, params }) =>
  restoreTask(user!, parseTaskId(params)),
);
