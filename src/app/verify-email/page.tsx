import { VerifyEmailClient } from "@/components/auth/verify";
import Link from "next/link";
export const metadata = {
  title: "Verify your email",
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
        <h1 className="text-2xl font-bold">Verify your email</h1>
        <p className="mt-4">
          This verification link is incomplete.{" "}
          <Link href="/login" className="underline">
            Log in
          </Link>{" "}
          to request a new one.
        </p>
      </main>
    );
  return <VerifyEmailClient token={token} />;
}
