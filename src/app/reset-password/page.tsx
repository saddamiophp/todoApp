import { ResetPasswordForm } from "@/components/auth/forms";
import Link from "next/link";
export const metadata = {
  title: "Choose a new password",
  robots: { index: false },
  referrer: "no-referrer",
};
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  if (!token)
    return (
      <main className="mx-auto max-w-md p-8">
        <h1 className="text-2xl font-bold">Reset your password</h1>
        <p className="mt-4">
          This reset link is incomplete.{" "}
          <Link href="/forgot-password" className="underline">
            Request a new one
          </Link>
          .
        </p>
      </main>
    );
  return <ResetPasswordForm token={token} />;
}
