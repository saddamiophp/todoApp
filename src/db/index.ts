import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as { sql?: ReturnType<typeof postgres> };

export function getSql() {
  globalForDb.sql ??= postgres(process.env.DATABASE_URL ?? "", { max: 10 });
  return globalForDb.sql;
}

export function getDb() {
  return drizzle(getSql(), { schema });
}

export type Db = ReturnType<typeof getDb>;
export { schema };
