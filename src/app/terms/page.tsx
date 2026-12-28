import Link from "next/link";
export const metadata = { title: "Terms of Service" };
export default function Page() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="mb-4 text-2xl font-bold">Terms of Service</h1>
      <p>
        This is a placeholder. The final terms of service will be published before public launch.
      </p>
      <p className="mt-6">
        <Link href="/" className="underline">
          Back to home
        </Link>
      </p>
    </main>
  );
}
