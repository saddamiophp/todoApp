import { getMetrics, resolveRange } from "@/modules/stats";
import { requireAdminPage } from "@/modules/admin/page";

export const metadata = { title: "Admin dashboard" };
export const dynamic = "force-dynamic";

const pct = (r: number | null) => (r === null ? "n/a" : `${(r * 100).toFixed(1)}%`);

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th scope="col" className="px-2 py-1 text-left font-semibold">
      {children}
    </th>
  );
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  await requireAdminPage();
  const sp = await searchParams;
  let range;
  let error = "";
  try {
    range = resolveRange(sp.from || undefined, sp.to || undefined);
  } catch (err) {
    error = (err as Error).message;
    range = resolveRange();
  }
  const m = await getMetrics(range);
  const kpis: [string, string][] = [
    ["Total users", String(m.totalUsers)],
    ["Verification rate", pct(m.verification.rate)],
    ["Activation rate", pct(m.activation.rate)],
    ["DAU", String(m.current.dau)],
    ["WAU", String(m.current.wau)],
    ["MAU", String(m.current.mau)],
  ];
  return (
    <main>
      <h1 className="mb-4 text-2xl font-bold">Usage dashboard</h1>
      <form method="get" className="mb-2 flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-sm">
          From (UTC)
          <input
            type="date"
            name="from"
            defaultValue={m.range.from}
            className="min-h-11 rounded border px-2"
          />
        </label>
        <label className="flex flex-col text-sm">
          To (UTC)
          <input
            type="date"
            name="to"
            defaultValue={m.range.to}
            className="min-h-11 rounded border px-2"
          />
        </label>
        <button type="submit" className="min-h-11 rounded bg-slate-900 px-4 text-white">
          Apply
        </button>
      </form>
      {error && (
        <p role="alert" className="mb-2 text-red-800">
          {error}. Showing the last 30 days.
        </p>
      )}
      <p className="mb-6 text-sm text-slate-700">
        Data as of {m.generatedAt} (UTC). Admin and internal accounts are excluded.
      </p>

      <section aria-labelledby="kpi" className="mb-8">
        <h2 id="kpi" className="sr-only">
          Key numbers
        </h2>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {kpis.map(([k, v]) => (
            <div key={k} className="rounded border p-3">
              <dt className="text-sm text-slate-700">{k}</dt>
              <dd className="text-2xl font-bold">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="daily" className="mb-8">
        <h2 id="daily" className="mb-2 text-lg font-semibold">
          Per day
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Sign-ups, active users and tasks per UTC day</caption>
            <thead>
              <tr>
                <Th>Day</Th>
                <Th>Sign-ups</Th>
                <Th>DAU</Th>
                <Th>WAU</Th>
                <Th>MAU</Th>
                <Th>Tasks created</Th>
                <Th>Tasks completed</Th>
              </tr>
            </thead>
            <tbody>
              {m.signupsPerDay.map((s, i) => (
                <tr key={s.day} className="border-t">
                  <td className="px-2 py-1">{s.day}</td>
                  <td className="px-2 py-1">{s.count}</td>
                  <td className="px-2 py-1">{m.activeUsers[i]?.dau ?? 0}</td>
                  <td className="px-2 py-1">{m.activeUsers[i]?.wau ?? 0}</td>
                  <td className="px-2 py-1">{m.activeUsers[i]?.mau ?? 0}</td>
                  <td className="px-2 py-1">{m.tasksPerDay[i]?.created ?? 0}</td>
                  <td className="px-2 py-1">{m.tasksPerDay[i]?.completed ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="ret">
        <h2 id="ret" className="mb-2 text-lg font-semibold">
          Retention by weekly sign-up cohort
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">D1, D7 and D30 retention per cohort week</caption>
            <thead>
              <tr>
                <Th>Week starting</Th>
                <Th>Users</Th>
                <Th>D1</Th>
                <Th>D7</Th>
                <Th>D30</Th>
              </tr>
            </thead>
            <tbody>
              {m.retention.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-2 py-2">
                    No sign-ups in this range.
                  </td>
                </tr>
              )}
              {m.retention.map((r) => (
                <tr key={r.cohortWeek} className="border-t">
                  <td className="px-2 py-1">{r.cohortWeek}</td>
                  <td className="px-2 py-1">{r.size}</td>
                  <td className="px-2 py-1">{pct(r.d1.rate)}</td>
                  <td className="px-2 py-1">{pct(r.d7.rate)}</td>
                  <td className="px-2 py-1">{pct(r.d30.rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
