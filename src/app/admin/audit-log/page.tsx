import Link from "next/link";
import { listAudit, PAGE_SIZE } from "@/modules/admin/service";
import { requireAdminPage } from "@/modules/admin/page";

export const metadata = { title: "Audit log" };
export const dynamic = "force-dynamic";

const link = "inline-flex min-h-11 items-center underline";

export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  await requireAdminPage();
  const page = Math.min(100_000, Math.max(1, Math.floor(Number((await searchParams).page)) || 1));
  const res = await listAudit(page);
  const pages = Math.max(1, Math.ceil(res.total / PAGE_SIZE));
  return (
    <main>
      <h1 className="mb-4 text-2xl font-bold">Audit log</h1>
      <p className="mb-2 text-sm text-slate-700">
        Newest first. Page {page} of {pages}.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Admin actions</caption>
          <thead>
            <tr>
              {["Time (UTC)", "Admin", "Action", "Target"].map((h) => (
                <th key={h} scope="col" className="px-2 py-1 text-left font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {res.entries.map((e) => (
              <tr key={e.id} className="border-t">
                <td className="px-2 py-1">{new Date(e.createdAt).toISOString()}</td>
                <td className="px-2 py-1">{e.adminEmail}</td>
                <td className="px-2 py-1">{e.action}</td>
                <td className="px-2 py-1">{e.targetEmail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav aria-label="Pagination" className="mt-4 flex gap-4">
        {page > 1 && (
          <Link href={`/admin/audit-log?page=${page - 1}`} className={link}>
            Previous
          </Link>
        )}
        {page < pages && (
          <Link href={`/admin/audit-log?page=${page + 1}`} className={link}>
            Next
          </Link>
        )}
      </nav>
    </main>
  );
}
