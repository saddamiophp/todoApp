import { createOrPromoteAdmin } from "../src/modules/admin/service";

/**
 * Usage: pnpm create-admin <email> [password]
 *   The password may also come from the ADMIN_PASSWORD env var (preferred: keeps it out of the
 *   shell history). It is only needed when the account does not exist yet.
 * Creates a verified admin, or promotes an existing user to admin. Exits non-zero on failure.
 */
async function main() {
  const [email, passwordArg] = process.argv.slice(2);
  if (!email || !email.includes("@")) {
    console.error("Usage: pnpm create-admin <email> [password]");
    process.exit(2);
  }
  const password = passwordArg ?? process.env.ADMIN_PASSWORD;
  if (password !== undefined && (password.length < 8 || password.length > 128)) {
    console.error("Password must be 8-128 characters");
    process.exit(2);
  }
  const r = await createOrPromoteAdmin(email, password);
  const e = email.trim().toLowerCase();
  console.log(
    r.created
      ? `Created admin ${e}`
      : r.promoted
        ? `Promoted ${e} to admin`
        : `${e} is already an admin`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
