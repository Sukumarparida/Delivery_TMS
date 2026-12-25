import type {
  ConversationOwner,
  ConversationStatus,
  Language,
  NdrReasonCode,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import { maskForLlmAndLogs } from "@/lib/agent";
import { computeOpsMetrics, type OpsMetrics } from "./metrics";

export interface OpsFilters {
  status?: ConversationStatus;
  reason?: NdrReasonCode;
  brand?: string;
  language?: Language;
  search?: string;
}

export interface OpsConversationListItem {
  id: string;
  awb: string;
  ndrId: string;
  brand: string;
  reasonCode: NdrReasonCode;
  courierRemark: string | null;
  language: Language;
  status: ConversationStatus;
  owner: ConversationOwner;
  assignedAgent: string | null;
  maskedPhone: string;
  maskedCity: string;
  codAmount: number;
  paymentMode: "COD" | "PREPAID";
  rescued: boolean;
  resolvedOutcome: string | null;
  firstMessagedAt: string | null;
  lastMessageAt: string | null;
  attemptedAt: string;
  resolvedAt: string | null;
  llmCostInr: number;
}

export interface OpsConversationListResponse {
  items: OpsConversationListItem[];
  metrics: OpsMetrics;
  brands: string[];
}

export interface OpsConversationDetail {
  id: string;
  awb: string;
  ndrId: string;
  brand: string;
  reasonCode: NdrReasonCode;
  courierRemark: string | null;
  language: Language;
  status: ConversationStatus;
  owner: ConversationOwner;
  assignedAgent: string | null;
  customerFirstName: string;
  maskedPhone: string;
  addressCity: string;
  maskedPincode: string;
  codAmount: number;
  paymentMode: "COD" | "PREPAID";
  rescued: boolean;
  resolvedOutcome: string | null;
  attemptedAt: string;
  firstMessagedAt: string | null;
  handedOverAt: string | null;
  resolvedAt: string | null;
  llmCostInr: number;
  messages: Array<{
    id: string;
    role: string;
    content: string;
    language: string | null;
    intent: string | null;
    createdAt: string;
  }>;
  events: Array<{
    id: string;
    source: string;
    eventType: string;
    payloadJson: unknown;
    createdAt: string;
  }>;
  tmsWrites: Array<{
    id: string;
    action: string;
    status: string;
    attempts: number;
    responseStatus: number | null;
    lastError: string | null;
    createdAt: string;
    completedAt: string | null;
  }>;
}

export function maskPhoneDisplay(last4: string | null | undefined): string {
  const safe = (last4 ?? "").replace(/\D/g, "").slice(-4);
  return safe ? `••••••${safe}` : "••••••";
}

export function maskPincodeDisplay(pincode: string | null | undefined): string {
  const safe = (pincode ?? "").replace(/\D/g, "");
  if (safe.length < 3) return "••••••";
  return `${safe.slice(0, 2)}••••`;
}

export interface OpsRepository {
  listConversations(filters: OpsFilters): Promise<OpsConversationListResponse>;
  getConversationDetail(id: string): Promise<OpsConversationDetail | null>;
  takeoverConversation(params: {
    id: string;
    agentName: string;
    now: Date;
  }): Promise<OpsConversationDetail | null>;
  releaseConversation(params: {
    id: string;
    agentName: string;
    now: Date;
    reminderDelayMinutes: number;
    handoverDelayMinutes: number;
  }): Promise<OpsConversationDetail | null>;
  sendAgentMessage(params: {
    id: string;
    agentName: string;
    text: string;
    now: Date;
  }): Promise<OpsConversationDetail | null>;
}

const TERMINAL_STATUSES = new Set<ConversationStatus>([
  "OPTED_OUT",
  "CLOSED_POLITELY",
  "RESOLVED",
]);

export class PrismaOpsRepository implements OpsRepository {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async listConversations(
    filters: OpsFilters,
  ): Promise<OpsConversationListResponse> {
    const where: Prisma.ConversationWhereInput = {};
    if (filters.status) where.status = filters.status;
    if (filters.language) where.language = filters.language;

    const shipmentWhere: Prisma.ShipmentWhereInput = {};
    if (filters.reason) shipmentWhere.reasonCode = filters.reason;
    if (filters.brand) shipmentWhere.brand = filters.brand;
    if (Object.keys(shipmentWhere).length > 0) {
      where.shipment = shipmentWhere;
    }

    if (filters.search?.trim()) {
      const q = filters.search.trim();
      where.OR = [
        { awb: { contains: q, mode: "insensitive" } },
        { ndrId: { contains: q, mode: "insensitive" } },
      ];
    }

    const [rows, allBrands, allForMetrics] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        include: { shipment: true },
        orderBy: { updatedAt: "desc" },
        take: 200,
      }),
      this.prisma.shipment.findMany({
        distinct: ["brand"],
        select: { brand: true },
        orderBy: { brand: "asc" },
      }),
      this.prisma.conversation.findMany({
        include: {
          shipment: {
            select: {
              attemptedAt: true,
              resolvedAt: true,
              rescued: true,
            },
          },
        },
      }),
    ]);

    const items: OpsConversationListItem[] = rows.map((c) => {
      const lastMsg =
        c.lastCustomerMessageAt && c.lastBotMessageAt
          ? c.lastCustomerMessageAt > c.lastBotMessageAt
            ? c.lastCustomerMessageAt
            : c.lastBotMessageAt
          : (c.lastCustomerMessageAt ?? c.lastBotMessageAt);

      return {
        id: c.id,
        awb: c.awb,
        ndrId: c.ndrId,
        brand: c.shipment.brand,
        reasonCode: c.shipment.reasonCode,
        courierRemark: c.shipment.courierRemark,
        language: c.language,
        status: c.status,
        owner: c.owner,
        assignedAgent: c.assignedAgent,
        maskedPhone: maskPhoneDisplay(c.shipment.customerPhoneLast4),
        maskedCity: c.shipment.addressCity,
        codAmount: c.shipment.codAmount,
        paymentMode: c.shipment.paymentMode,
        rescued: c.shipment.rescued,
        resolvedOutcome: c.shipment.resolvedOutcome,
        firstMessagedAt: c.firstMessagedAt?.toISOString() ?? null,
        lastMessageAt: lastMsg?.toISOString() ?? null,
        attemptedAt: c.shipment.attemptedAt.toISOString(),
        resolvedAt: c.shipment.resolvedAt?.toISOString() ?? null,
        llmCostInr: Math.round((c.llmCostMicroInr / 1_000_000) * 100) / 100,
      };
    });

    const metrics = computeOpsMetrics(
      allForMetrics.map((c) => ({
        status: c.status,
        owner: c.owner,
        firstMessagedAt: c.firstMessagedAt,
        attemptedAt: c.shipment.attemptedAt,
        resolvedAt: c.shipment.resolvedAt,
        rescued: c.shipment.rescued,
        llmCostMicroInr: c.llmCostMicroInr,
      })),
    );

    return {
      items,
      metrics,
      brands: allBrands.map((b) => b.brand),
    };
  }

  async getConversationDetail(
    id: string,
  ): Promise<OpsConversationDetail | null> {
    const c = await this.prisma.conversation.findUnique({
      where: { id },
      include: {
        shipment: true,
        messages: { orderBy: { createdAt: "asc" } },
        events: { orderBy: { createdAt: "asc" } },
        tmsWrites: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!c) return null;

    const firstName = c.shipment.customerName.split(/\s+/)[0] || "Customer";

    return {
      id: c.id,
      awb: c.awb,
      ndrId: c.ndrId,
      brand: c.shipment.brand,
      reasonCode: c.shipment.reasonCode,
      courierRemark: c.shipment.courierRemark,
      language: c.language,
      status: c.status,
      owner: c.owner,
      assignedAgent: c.assignedAgent,
      customerFirstName: firstName,
      maskedPhone: maskPhoneDisplay(c.shipment.customerPhoneLast4),
      addressCity: c.shipment.addressCity,
      maskedPincode: maskPincodeDisplay(c.shipment.addressPincode),
      codAmount: c.shipment.codAmount,
      paymentMode: c.shipment.paymentMode,
      rescued: c.shipment.rescued,
      resolvedOutcome: c.shipment.resolvedOutcome,
      attemptedAt: c.shipment.attemptedAt.toISOString(),
      firstMessagedAt: c.firstMessagedAt?.toISOString() ?? null,
      handedOverAt: c.handedOverAt?.toISOString() ?? null,
      resolvedAt: c.shipment.resolvedAt?.toISOString() ?? null,
      llmCostInr: Math.round((c.llmCostMicroInr / 1_000_000) * 100) / 100,
      messages: c.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.redactedContent ?? maskForLlmAndLogs(m.content),
        language: m.language,
        intent: m.intent,
        createdAt: m.createdAt.toISOString(),
      })),
      events: c.events.map((e) => ({
        id: e.id,
        source: e.source,
        eventType: e.eventType,
        payloadJson: e.payloadJson,
        createdAt: e.createdAt.toISOString(),
      })),
      tmsWrites: c.tmsWrites.map((w) => ({
        id: w.id,
        action: w.action,
        status: w.status,
        attempts: w.attempts,
        responseStatus: w.responseStatus,
        lastError: w.lastError,
        createdAt: w.createdAt.toISOString(),
        completedAt: w.completedAt?.toISOString() ?? null,
      })),
    };
  }

  async takeoverConversation(params: {
    id: string;
    agentName: string;
    now: Date;
  }): Promise<OpsConversationDetail | null> {
    const existing = await this.prisma.conversation.findUnique({
      where: { id: params.id },
    });
    if (!existing) return null;

    const nextStatus: ConversationStatus = TERMINAL_STATUSES.has(
      existing.status,
    )
      ? existing.status
      : "HANDED_OVER";

    await this.prisma.$transaction([
      this.prisma.conversation.update({
        where: { id: params.id },
        data: {
          owner: "HUMAN",
          assignedAgent: params.agentName,
          status: nextStatus,
          handedOverAt: existing.handedOverAt ?? params.now,
          reminderDueAt: null,
          handoverDueAt: null,
        },
      }),
      this.prisma.event.create({
        data: {
          shipmentId: existing.shipmentId,
          conversationId: existing.id,
          source: "OPS",
          eventType: "conversation.takeover",
          payloadJson: {
            agent: params.agentName,
            fromOwner: existing.owner,
            toOwner: "HUMAN",
            fromStatus: existing.status,
            toStatus: nextStatus,
          },
        },
      }),
    ]);

    return this.getConversationDetail(params.id);
  }

  async releaseConversation(params: {
    id: string;
    agentName: string;
    now: Date;
    reminderDelayMinutes: number;
    handoverDelayMinutes: number;
  }): Promise<OpsConversationDetail | null> {
    const existing = await this.prisma.conversation.findUnique({
      where: { id: params.id },
    });
    if (!existing) return null;

    const isTerminal = TERMINAL_STATUSES.has(existing.status);
    const nextStatus: ConversationStatus = isTerminal
      ? existing.status
      : "ACTIVE";

    const reminderDueAt =
      isTerminal || existing.reminderCount > 0
        ? null
        : new Date(params.now.getTime() + params.reminderDelayMinutes * 60_000);
    const handoverDueAt = isTerminal
      ? null
      : existing.reminderCount > 0
        ? new Date(params.now.getTime() + params.handoverDelayMinutes * 60_000)
        : new Date(
            params.now.getTime() +
              (params.reminderDelayMinutes + params.handoverDelayMinutes) *
                60_000,
          );

    await this.prisma.$transaction([
      this.prisma.conversation.update({
        where: { id: params.id },
        data: {
          owner: "BOT",
          assignedAgent: null,
          status: nextStatus,
          reminderDueAt,
          handoverDueAt,
        },
      }),
      this.prisma.event.create({
        data: {
          shipmentId: existing.shipmentId,
          conversationId: existing.id,
          source: "OPS",
          eventType: "conversation.released",
          payloadJson: {
            agent: params.agentName,
            fromOwner: existing.owner,
            toOwner: "BOT",
            fromStatus: existing.status,
            toStatus: nextStatus,
          },
        },
      }),
    ]);

    return this.getConversationDetail(params.id);
  }

  async sendAgentMessage(params: {
    id: string;
    agentName: string;
    text: string;
    now: Date;
  }): Promise<OpsConversationDetail | null> {
    const existing = await this.prisma.conversation.findUnique({
      where: { id: params.id },
    });
    if (!existing) return null;

    const redacted = maskForLlmAndLogs(params.text);

    await this.prisma.$transaction([
      this.prisma.message.create({
        data: {
          conversationId: existing.id,
          role: "AGENT",
          content: params.text,
          redactedContent: redacted,
          language: existing.language,
          intent: "agent_reply",
          metadataJson: { agent: params.agentName },
        },
      }),
      this.prisma.conversation.update({
        where: { id: existing.id },
        data: {
          owner: "HUMAN",
          assignedAgent: params.agentName,
          lastBotMessageAt: params.now,
        },
      }),
      this.prisma.event.create({
        data: {
          shipmentId: existing.shipmentId,
          conversationId: existing.id,
          source: "OPS",
          eventType: "message.sent",
          payloadJson: {
            role: "AGENT",
            agent: params.agentName,
            redactedText: redacted,
          },
        },
      }),
    ]);

    return this.getConversationDetail(params.id);
  }
}
