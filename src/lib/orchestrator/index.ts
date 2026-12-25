import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { createLlmProvider } from "@/lib/llm/provider";
import { createTmsClient } from "@/lib/tms";
import { NdrOrchestrator } from "./service";
import { PrismaOrchestratorStore } from "./store";

export {
  NdrOrchestrator,
  OrchestratorConfigError,
  OrchestratorNotFoundError,
} from "./service";
export type {
  OrchestratorOptions,
  StartConversationResult,
  HandleMessageResult,
  PollOpenNdrsResult,
  ReminderHandoverResult,
} from "./service";

export {
  PrismaOrchestratorStore,
  InMemoryOrchestratorStore,
} from "./store";
export type {
  OrchestratorStore,
  ShipmentRecord,
  ConversationRecord,
  MessageRecord,
  EventRecord,
  OptOutRecord,
} from "./store";

export function createDefaultOrchestrator(): NdrOrchestrator {
  const env = getEnv();
  return new NdrOrchestrator({
    store: new PrismaOrchestratorStore(db),
    createTmsClientForKey: (apiKey) =>
      createTmsClient({
        apiKey,
        baseUrl: env.TMS_BASE_URL,
        db,
      }),
    llm: createLlmProvider(env),
    secretForPii: env.PHONE_HASH_SECRET,
    defaultTmsApiKey: env.TMS_API_KEY,
    reminderDelayMinutes: env.REMINDER_DELAY_MINUTES,
    handoverDelayMinutes: env.HANDOVER_DELAY_MINUTES,
  });
}
