import Link from "next/link";
import { redirect } from "next/navigation";
import { SettingsClient } from "@/components/settings/settings-client";
import { AuthError, requireUser } from "@/lib/auth";
import { toProfile } from "@/modules/settings/service";

export const metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function Page() {
  let profile;
  try {
    profile = toProfile(await requireUser());
  } catch (err) {
    if (err instanceof AuthError) redirect("/login");
    throw err;
  }
  return (
    <main className="mx-auto max-w-xl p-8">
      <p className="mb-4 text-sm">
        <Link href="/tasks" className="underline">
          ← Back to tasks
        </Link>
      </p>
      <h1 className="mb-6 text-2xl font-bold">Settings</h1>
      <SettingsClient initial={profile} />
    </main>
  );
}
