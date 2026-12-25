import { handleTmsWebhook } from "@/lib/ingestion/handlers";
import { createDefaultOrchestrator } from "@/lib/orchestrator";

export async function POST(request: Request) {
  return handleTmsWebhook(request, createDefaultOrchestrator);
}
