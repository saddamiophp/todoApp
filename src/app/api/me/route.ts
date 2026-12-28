import { route } from "@/lib/api";
// Side effect: registers the tasks module's reminder recompute on time-zone change (REQ-015).
import "@/modules/tasks/service";
import { patchMeSchema } from "@/modules/settings/http";
import { toProfile, updateProfile } from "@/modules/settings/service";

export const dynamic = "force-dynamic";

export const GET = route({ auth: "user" }, async ({ user }) => toProfile(user!));

export const PATCH = route({ auth: "user", schema: patchMeSchema }, async ({ user, body }) =>
  // Hand-mapped fields only (SEC-001): never spread `body` into the update.
  updateProfile(user!, { timeZone: body.timeZone, remindersEnabled: body.remindersEnabled }),
);
