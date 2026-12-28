import { hash, verify } from "@node-rs/argon2";

// Argon2id (algorithm id 2). OWASP-recommended minimum parameters. `Algorithm` is a const enum in
// the package, so the numeric value is used to stay compatible with isolated transpilers.
const options = { algorithm: 2 as never, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, options);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/** Verifies against a dummy hash so unknown-email logins cost the same as wrong-password ones. */
let dummy: Promise<string> | undefined;
export async function burnPasswordTime(password: string): Promise<void> {
  dummy ??= hashPassword("dummy-password-for-timing");
  await verifyPassword(await dummy, password);
}
