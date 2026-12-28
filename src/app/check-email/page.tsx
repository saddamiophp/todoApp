import { CheckEmail } from "@/components/auth/forms";
export const metadata = { title: "Check your email" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ email?: string }>;
}) {
  const { email } = await searchParams;
  return <CheckEmail email={typeof email === "string" ? email : ""} />;
}
