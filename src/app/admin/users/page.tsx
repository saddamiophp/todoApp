import Link from "next/link";
import { listUsers, PAGE_SIZE } from "@/modules/admin/service";
import { requireAdminPage } from "@/modules/admin/page";

export const metadata = { title: "Users" };
export const dynamic = "force-dynamic";

const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  await requireAdminPage();
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 200);
  const page = Math.min(100_000, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const res = await listUsers({ q, page });
  const pages = Math.max(1, Math.ceil(res.total / PAGE_SIZE));
  const href = (p: number) =>
    `/admin/users?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;
  return (
    <main>
      <h1 className="mb-4 text-2xl font-bold">Users</h1>
      <form method="get" role="search" className="mb-4 flex gap-2">
        <label className="flex flex-col text-sm">
          Search by email
          <input name="q" defaultValue={q} className="min-h-11 rounded border px-2" />
        </label>
        <button type="submit" className="mt-5 min-h-11 rounded bg-slate-900 px-4 text-white">
          Search
        </button>
      </form>
      <p className="mb-2 text-sm text-slate-700">
        {res.total} users, page {page} of {pages}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">Users</caption>
          <thead>
            <tr>
              {["Email", "Signed up", "Verified", "Status", "Last active", "Tasks"].map((h) => (
                <th key={h} scope="col" className="px-2 py-1 text-left font-semibold">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {res.users.map((u) => (
              <tr key={u.id} className="border-t">
                <td className="px-2 py-1">
                  <Link
                    href={`/admin/users/${u.id}`}
                    className="inline-flex min-h-11 items-center underline"
                  >
                    {u.email}
                  </Link>
                  {u.role === "admin" && " (admin)"}
                </td>
                <td className="px-2 py-1">{day(u.createdAt)}</td>
                <td className="px-2 py-1">{u.verified ? "Yes" : "No"}</td>
                <td className="px-2 py-1">{u.status}</td>
                <td className="px-2 py-1">{u.lastActiveAt ? day(u.lastActiveAt) : "Never"}</td>
                <td className="px-2 py-1">{u.taskCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav aria-label="Pagination" className="mt-4 flex gap-4">
        {page > 1 && (
          <Link href={href(page - 1)} className="inline-flex min-h-11 items-center underline">
            Previous
          </Link>
        )}
        {page < pages && (
          <Link href={href(page + 1)} className="inline-flex min-h-11 items-center underline">
            Next
          </Link>
        )}
      </nav>
    </main>
  );
}
