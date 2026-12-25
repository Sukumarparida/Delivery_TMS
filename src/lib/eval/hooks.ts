import { NextResponse } from "next/server";
import { z } from "zod";
import {
  OrchestratorConfigError,
  OrchestratorNotFoundError,
  type NdrOrchestrator,
} from "@/lib/orchestrator";
import { TmsApiError, TmsError } from "@/lib/tms";

export const createEvalConversationSchema = z.object({
  awb: z.string().trim().min(1),
  tms_api_key: z.string().trim().min(1),
});

export const postEvalMessageSchema = z.object({
  text: z.string(),
});

export function isEvalHooksEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.ENABLE_EVAL_HOOKS === "true";
}

function mapErrorToResponse(err: unknown): NextResponse {
  if (err instanceof OrchestratorNotFoundError) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  if (err instanceof OrchestratorConfigError) {
    return NextResponse.json({ error: "Configuration error" }, { status: 400 });
  }
  if (err instanceof TmsApiError) {
    return NextResponse.json(
      { error: "Upstream TMS request failed", status: err.status },
      { status: err.status >= 400 && err.status < 500 ? 400 : 502 },
    );
  }
  if (err instanceof TmsError) {
    return NextResponse.json(
      { error: "Upstream TMS unavailable" },
      { status: 502 },
    );
  }
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

export async function handleCreateEvalConversation(
  request: Request,
  orchestratorFactory: () => NdrOrchestrator,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!isEvalHooksEnabled(env)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createEvalConversationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Expected body { awb, tms_api_key }" },
      { status: 400 },
    );
  }

  try {
    const orchestrator = orchestratorFactory();
    // Never log parsed.data.tms_api_key
    const result = await orchestrator.startConversationForAwb({
      awb: parsed.data.awb,
      tmsApiKey: parsed.data.tms_api_key,
      source: "TMS_POLL",
    });

    return NextResponse.json({
      conversation_id: result.conversation_id,
      messages: result.messages.map((m) => ({ text: m.text })),
    });
  } catch (err) {
    return mapErrorToResponse(err);
  }
}

export async function handlePostEvalMessage(
  request: Request,
  conversationId: string,
  orchestratorFactory: () => NdrOrchestrator,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!isEvalHooksEnabled(env)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = postEvalMessageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Expected body { text }" },
      { status: 400 },
    );
  }

  try {
    const orchestrator = orchestratorFactory();
    // Awaits ALL actions including TMS writes & Event recording before responding.
    const result = await orchestrator.handleIncomingMessage({
      conversationId,
      text: parsed.data.text,
    });

    return NextResponse.json({
      messages: result.messages.map((m) => ({ text: m.text })),
    });
  } catch (err) {
    return mapErrorToResponse(err);
  }
}
