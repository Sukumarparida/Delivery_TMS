import { handlePostEvalMessage } from "@/lib/eval/hooks";
import { createDefaultOrchestrator } from "@/lib/orchestrator";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return handlePostEvalMessage(request, id, createDefaultOrchestrator);
}
