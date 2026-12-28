import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { users } from "@/db/schema";

let container: StartedPostgreSqlContainer;
let sql: ReturnType<typeof postgres>;

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:17").start();
  sql = postgres(container.getConnectionUri(), { max: 1 });
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
});

afterAll(async () => {
  await sql?.end();
  await container?.stop();
});

it("applies migrations and treats email case-insensitively", async () => {
  const db = drizzle(sql);
  await db.insert(users).values({ email: "A@Example.com", passwordHash: "x" });
  const rows = await sql`select id from users where email = 'a@example.com'`;
  expect(rows).toHaveLength(1);
  await expect(
    db.insert(users).values({ email: "a@EXAMPLE.com", passwordHash: "y" }),
  ).rejects.toThrow();
});
