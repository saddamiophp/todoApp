import { notFound } from "next/navigation";
import { z } from "zod";
import { UserActions } from "@/components/admin/user-actions";
import { getUserDetail } from "@/modules/admin/service";
import { requireAdminPage } from "@/modules/admin/page";

export const metadata = { title: "User" };
export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminPage();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const u = await getUserDetail(id);
  if (!u) notFound();
  const rows: [string, string][] = [
    ["Email", u.email],
    ["Signed up", new Date(u.createdAt).toISOString()],
    ["Verified", u.verified ? "Yes" : "No"],
    ["Status", u.status],
    ["Role", u.role],
    ["Last active", u.lastActiveAt ? new Date(u.lastActiveAt).toISOString() : "Never"],
    ["Time zone", u.timezone],
    ["Reminders", u.remindersEnabled ? "On" : "Off"],
    ["Tasks", `${u.taskCount} (${u.openTasks} open, ${u.completedTasks} completed)`],
  ];
  return (
    <main>
      <h1 className="mb-4 text-2xl font-bold">{u.email}</h1>
      <dl className="mb-6 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="font-semibold">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <UserActions
        user={{ id: u.id, email: u.email, status: u.status, role: u.role }}
        isSelf={admin.id === u.id}
      />
    </main>
  );
}
