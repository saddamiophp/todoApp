import { z } from "zod";

/**
 * Central settings. Secrets come from the environment (injected from AWS Secrets Manager in AWS).
 * Loading fails fast with a list of every missing/invalid setting.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_BASE_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  EMAIL_TRANSPORT: z.enum(["smtp", "ses"]).default("smtp"),
  SMTP_HOST: z.string().default("localhost"),
  SMTP_PORT: z.coerce.number().int().default(1025),
  EMAIL_FROM: z.string().min(3).default("todo@example.test"),
  AWS_REGION: z.string().default("us-east-1"),
  SES_SNS_TOPIC_ARN: z.string().min(1).optional(),
  PRODUCT_NAME: z.string().min(1).default("Todo"),
  TRUSTED_PROXY_COUNT: z.coerce.number().int().min(0).default(1),
  /** R8: comma-separated email domains (staff/test accounts) excluded from dashboard metrics. */
  INTERNAL_EMAIL_DOMAINS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
        .filter(Boolean),
    ),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export type Config = z.infer<typeof schema>;

export function parseConfig(env: Record<string, string | undefined>): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const cfg = result.data;
  cfg.APP_BASE_URL = cfg.APP_BASE_URL.replace(/\/+$/, "");
  return cfg;
}

let cached: Config | undefined;

export function getConfig(): Config {
  cached ??= parseConfig(process.env);
  return cached;
}

/** SEC-003: every absolute link is built from APP_BASE_URL, never from request headers. */
export function absoluteUrl(path: string): string {
  return `${getConfig().APP_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}
