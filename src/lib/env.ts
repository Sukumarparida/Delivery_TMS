import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_URL_UNPOOLED: z.string().min(1).optional(),
  TMS_BASE_URL: z
    .string()
    .url()
    .default("https://d2fx6o52qv8n2b.cloudfront.net"),
  TMS_API_KEY: z.string().optional(),
  LLM_PROVIDER: z.enum(["gemini", "mock"]).default("gemini"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().min(1).default("gemini-2.5-flash"),
  PHONE_HASH_SECRET: z.string().min(1).default("dev-only-change-me"),
  WEBHOOK_SECRET: z.string().optional(),
  OPS_API_KEY: z.string().optional(),
  // Orchestrator timing (configurable per discovery.md)
  REMINDER_DELAY_MINUTES: z.coerce.number().int().positive().default(60),
  HANDOVER_DELAY_MINUTES: z.coerce.number().int().positive().default(60),
  ENABLE_EVAL_HOOKS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  return envSchema.parse(source);
}

let cachedEnv: AppEnv | undefined;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = loadEnv();
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = undefined;
}
