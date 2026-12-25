import { NextResponse } from "next/server";
import { getEnv } from "@/lib/env";

export async function GET() {
  const env = getEnv();

  // Never expose API keys, database URLs, or secrets in responses.
  return NextResponse.json({
    status: "ok",
    service: "dellivery-ndr-rescue",
    llmProvider: env.LLM_PROVIDER,
    llmModelConfigured: Boolean(env.GEMINI_MODEL),
    tmsConfigured: Boolean(env.TMS_API_KEY),
    databaseConfigured: Boolean(env.DATABASE_URL),
    reminderDelayMinutes: env.REMINDER_DELAY_MINUTES,
    handoverDelayMinutes: env.HANDOVER_DELAY_MINUTES,
  });
}
