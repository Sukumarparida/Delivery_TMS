import { NextResponse } from "next/server";
import { z } from "zod";
import type { ConversationStatus } from "@prisma/client";
import {
  OrchestratorNotFoundError,
  type NdrOrchestrator,
  type OrchestratorStore,
} from "@/lib/orchestrator";

const chatMessageSchema = z.object({
  text: z.string().trim().min(1).max(2000),
});

const TERMINAL_CHAT_STATUSES = new Set<ConversationStatus>([
  "OPTED_OUT",
  "CLOSED_POLITELY",
  "RESOLVED",
]);

export interface PublicChatPayload {
  awb: string;
  brand: string;
  codAmount: number;
  customerFirstName: string;
  status: ConversationStatus;
  owner: "BOT" | "HUMAN";
  language: string;
  closed: boolean;
  messages: Array<{
    id: string;
    role: string;
    content: string;
    createdAt: string;
  }>;
}

async function buildPublicChatPayload(
  store: OrchestratorStore,
  accessToken: string,
): Promise<PublicChatPayload | null> {
  const conv = await store.findConversationByAccessToken(accessToken);
  if (!conv) return null;

  const shipment = await store.findShipmentById(conv.shipmentId);
  if (!shipment) return null;

  const messages = await store.listMessages(conv.id);
  const firstName = shipment.customerName.split(/\s+/)[0] || "Customer";

  return {
    awb: conv.awb,
    brand: shipment.brand,
    codAmount: shipment.codAmount,
    customerFirstName: firstName,
    status: conv.status,
    owner: conv.owner,
    language: conv.language,
    closed: TERMINAL_CHAT_STATUSES.has(conv.status),
    messages: messages
      .filter((m) => m.role !== "SYSTEM")
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        createdAt: m.createdAt.toISOString(),
      })),
  };
}

export async function handleGetChat(
  accessToken: string,
  store: OrchestratorStore,
): Promise<NextResponse> {
  if (!accessToken || accessToken.length < 8) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const payload = await buildPublicChatPayload(store, accessToken);
  if (!payload) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }
  return NextResponse.json(payload);
}

export async function handlePostChatMessage(
  request: Request,
  accessToken: string,
  store: OrchestratorStore,
  orchestratorFactory: () => NdrOrchestrator,
): Promise<NextResponse> {
  if (!accessToken || accessToken.length < 8) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = chatMessageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Message text is required" },
      { status: 400 },
    );
  }

  try {
    const orchestrator = orchestratorFactory();
    await orchestrator.handleIncomingMessageByToken({
      accessToken,
      text: parsed.data.text,
    });

    const payload = await buildPublicChatPayload(store, accessToken);
    if (!payload) {
      return NextResponse.json(
        { error: "Conversation not found" },
        { status: 404 },
      );
    }
    return NextResponse.json(payload);
  } catch (err) {
    if (err instanceof OrchestratorNotFoundError) {
      return NextResponse.json(
        { error: "Conversation not found" },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Unable to process message right now" },
      { status: 500 },
    );
  }
}
