import { redirect } from "next/navigation";
import { TasksClient } from "@/components/tasks/tasks-client";
import { AuthError, requireUser } from "@/lib/auth";
import { VIEWS, type View } from "@/modules/tasks/http";

export const metadata = { title: "Tasks" };
export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[] }>;
}) {
  const raw = (await searchParams).view;
  const view: View = VIEWS.find((v) => v === raw) ?? "all";
  let user;
  try {
    user = await requireUser();
  } catch (err) {
    if (err instanceof AuthError) redirect("/login");
    throw err;
  }
  if (!user.emailVerified) redirect(`/check-email?email=${encodeURIComponent(user.email)}`);
  return <TasksClient view={view} timeZone={user.timezone} isAdmin={user.role === "admin"} />;
}
