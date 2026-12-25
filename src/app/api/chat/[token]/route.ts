import { db } from "@/lib/db";
import { handleGetChat, handlePostChatMessage } from "@/lib/chat/handlers";
import {
  PrismaOrchestratorStore,
  createDefaultOrchestrator,
} from "@/lib/orchestrator";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  return handleGetChat(token, new PrismaOrchestratorStore(db));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  return handlePostChatMessage(
    request,
    token,
    new PrismaOrchestratorStore(db),
    createDefaultOrchestrator,
  );
}
