import { handleCreateEvalConversation } from "@/lib/eval/hooks";
import { createDefaultOrchestrator } from "@/lib/orchestrator";

export async function POST(request: Request) {
  return handleCreateEvalConversation(request, createDefaultOrchestrator);
}
