import { notFound, redirect } from "next/navigation";
import { AuthError, requireAdmin, type AdminUser } from "@/lib/auth";

/** Admin pages: anonymous visitors go to log in; every other non-admin gets a 404 (REQ-018). */
export async function requireAdminPage(): Promise<AdminUser> {
  try {
    return await requireAdmin();
  } catch (err) {
    if (err instanceof AuthError) {
      if (err.status === 401) redirect("/login");
      notFound();
    }
    throw err;
  }
}
