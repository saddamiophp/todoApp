import Link from "next/link";
import { requireAdminPage } from "@/modules/admin/page";

export const dynamic = "force-dynamic";

const link = "inline-flex min-h-11 items-center px-3 underline";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdminPage();
  return (
    <div className="mx-auto max-w-5xl px-4 py-6">
      <nav aria-label="Admin" className="mb-6 flex flex-wrap items-center gap-1 border-b pb-2">
        <Link href="/tasks" className={link}>
          Back to tasks
        </Link>
        <Link href="/admin" className={link}>
          Dashboard
        </Link>
        <Link href="/admin/users" className={link}>
          Users
        </Link>
        <Link href="/admin/audit-log" className={link}>
          Audit log
        </Link>
      </nav>
      {children}
    </div>
  );
}
