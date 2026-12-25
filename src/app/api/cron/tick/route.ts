import { handleCronTick } from "@/lib/ingestion/handlers";
import { createDefaultOrchestrator } from "@/lib/orchestrator";

export async function GET(request: Request) {
  return handleCronTick(request, createDefaultOrchestrator);
}

export async function POST(request: Request) {
  return handleCronTick(request, createDefaultOrchestrator);
}
