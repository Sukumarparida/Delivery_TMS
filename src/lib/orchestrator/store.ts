import crypto from "node:crypto";
import { Prisma, type ConversationOwner, type ConversationStatus, type EventSource, type Language, type MessageRole, type NdrReasonCode, type PaymentMode, type PrismaClient } from "@prisma/client";
import type { AgentConversationState } from "@/lib/agent";

export interface ShipmentRecord {
  id: string;
  awb: string;
  ndrId: string;
  brand: string;
  reasonCode: NdrReasonCode;
  courierRemark: string | null;
  attemptNo: number;
  attemptedAt: Date;
  paymentMode: PaymentMode;
  codAmount: number;
  customerName: string;
  customerPhone: string;
  customerPhoneHash: string;
  customerPhoneLast4: string;
  preferredLanguage: Language | null;
  addressLine1: string;
  addressLandmark: string | null;
  addressCity: string;
  addressPincode: string;
  itemsJson: unknown;
  tmsStatus: string;
  resolvedOutcome: string | null;
  rescued: boolean;
  resolvedAt: Date | null;
}

export interface ConversationRecord {
  id: string;
  shipmentId: string;
  awb: string;
  ndrId: string;
  accessToken: string;
  status: ConversationStatus;
  owner: ConversationOwner;
  language: Language;
  assignedAgent: string | null;
  reminderCount: number;
  reminderDueAt: Date | null;
  handoverDueAt: Date | null;
  firstMessagedAt: Date | null;
  lastCustomerMessageAt: Date | null;
  lastBotMessageAt: Date | null;
  handedOverAt: Date | null;
  closedAt: Date | null;
  pendingActionJson: unknown;
  tmsApiKeyEnc: string | null;
  llmCostMicroInr: number;
}

export interface MessageRecord {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  redactedContent: string | null;
  language: Language | null;
  intent: string | null;
  metadataJson: unknown;
  createdAt: Date;
}

export interface EventRecord {
  id: string;
  shipmentId: string | null;
  conversationId: string | null;
  source: EventSource;
  eventType: string;
  dedupeKey: string | null;
  payloadJson: unknown;
  createdAt: Date;
}

export interface OptOutRecord {
  id: string;
  phoneHash: string;
  phoneLast4: string | null;
  sourceAwb: string | null;
  reason: string;
  tmsSyncedAt: Date | null;
  createdAt: Date;
}

export interface UpsertShipmentInput {
  awb: string;
  ndrId: string;
  brand: string;
  reasonCode: NdrReasonCode;
  courierRemark: string | null;
  attemptNo: number;
  attemptedAt: Date;
  paymentMode: PaymentMode;
  codAmount: number;
  customerName: string;
  customerPhone: string;
  customerPhoneHash: string;
  customerPhoneLast4: string;
  preferredLanguage: Language | null;
  addressLine1: string;
  addressLandmark: string | null;
  addressCity: string;
  addressPincode: string;
  itemsJson: unknown;
  tmsStatus: string;
  lastSyncedAt: Date;
}

export interface UpdateConversationInput {
  status?: ConversationStatus;
  owner?: ConversationOwner;
  language?: Language;
  reminderCount?: number;
  reminderDueAt?: Date | null;
  handoverDueAt?: Date | null;
  firstMessagedAt?: Date | null;
  lastCustomerMessageAt?: Date | null;
  lastBotMessageAt?: Date | null;
  handedOverAt?: Date | null;
  closedAt?: Date | null;
  pendingActionJson?: AgentConversationState | null;
  tmsApiKeyEnc?: string | null;
  llmCostMicroInrIncrement?: number;
}

export interface CreateMessageInput {
  conversationId: string;
  role: MessageRole;
  content: string;
  redactedContent: string | null;
  language: Language | null;
  intent: string | null;
  metadataJson?: Record<string, unknown>;
}

export interface CreateEventInput {
  shipmentId?: string | null;
  conversationId?: string | null;
  source: EventSource;
  eventType: string;
  dedupeKey?: string | null;
  payloadJson: Record<string, unknown>;
}

export interface OrchestratorStore {
  upsertShipment(input: UpsertShipmentInput): Promise<ShipmentRecord>;
  findShipmentById(id: string): Promise<ShipmentRecord | null>;
  updateShipmentOutcome(
    id: string,
    patch: {
      rescued?: boolean;
      resolvedOutcome?: string | null;
      resolvedAt?: Date | null;
      paymentMode?: PaymentMode;
      addressLine1?: string;
      addressLandmark?: string | null;
      addressCity?: string;
      addressPincode?: string;
    },
  ): Promise<ShipmentRecord>;

  findConversationById(id: string): Promise<ConversationRecord | null>;
  findConversationByAccessToken(
    accessToken: string,
  ): Promise<ConversationRecord | null>;
  findConversationByNdrId(ndrId: string): Promise<ConversationRecord | null>;
  listConversationsDueForReminder(now: Date): Promise<ConversationRecord[]>;
  listConversationsDueForHandover(now: Date): Promise<ConversationRecord[]>;
  createConversation(input: {
    shipmentId: string;
    awb: string;
    ndrId: string;
    status: ConversationStatus;
    owner: ConversationOwner;
    language: Language;
    pendingActionJson?: AgentConversationState | null;
    tmsApiKeyEnc?: string | null;
  }): Promise<ConversationRecord>;
  updateConversation(
    id: string,
    patch: UpdateConversationInput,
  ): Promise<ConversationRecord>;

  listMessages(conversationId: string): Promise<MessageRecord[]>;
  createMessage(input: CreateMessageInput): Promise<MessageRecord>;
  createEvent(input: CreateEventInput): Promise<EventRecord>;

  isOptedOut(phoneHash: string): Promise<boolean>;
  recordOptOut(input: {
    phoneHash: string;
    phoneLast4: string;
    sourceAwb: string;
    reason: string;
  }): Promise<OptOutRecord>;
  markOptOutSynced(phoneHash: string, syncedAt: Date): Promise<void>;
}

export class PrismaOrchestratorStore implements OrchestratorStore {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async upsertShipment(input: UpsertShipmentInput): Promise<ShipmentRecord> {
    return this.prisma.shipment.upsert({
      where: { awb: input.awb },
      create: {
        ...input,
        itemsJson: input.itemsJson as Prisma.InputJsonValue,
      },
      update: {
        ndrId: input.ndrId,
        brand: input.brand,
        reasonCode: input.reasonCode,
        courierRemark: input.courierRemark,
        attemptNo: input.attemptNo,
        attemptedAt: input.attemptedAt,
        paymentMode: input.paymentMode,
        codAmount: input.codAmount,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        customerPhoneHash: input.customerPhoneHash,
        customerPhoneLast4: input.customerPhoneLast4,
        preferredLanguage: input.preferredLanguage,
        addressLine1: input.addressLine1,
        addressLandmark: input.addressLandmark,
        addressCity: input.addressCity,
        addressPincode: input.addressPincode,
        itemsJson: input.itemsJson as Prisma.InputJsonValue,
        tmsStatus: input.tmsStatus,
        lastSyncedAt: input.lastSyncedAt,
      },
    });
  }

  async findShipmentById(id: string): Promise<ShipmentRecord | null> {
    return this.prisma.shipment.findUnique({ where: { id } });
  }

  async updateShipmentOutcome(
    id: string,
    patch: {
      rescued?: boolean;
      resolvedOutcome?: string | null;
      resolvedAt?: Date | null;
      paymentMode?: PaymentMode;
      addressLine1?: string;
      addressLandmark?: string | null;
      addressCity?: string;
      addressPincode?: string;
    },
  ): Promise<ShipmentRecord> {
    return this.prisma.shipment.update({
      where: { id },
      data: patch,
    });
  }

  async findConversationById(id: string): Promise<ConversationRecord | null> {
    return this.prisma.conversation.findUnique({ where: { id } });
  }

  async findConversationByAccessToken(
    accessToken: string,
  ): Promise<ConversationRecord | null> {
    return this.prisma.conversation.findUnique({ where: { accessToken } });
  }

  async findConversationByNdrId(
    ndrId: string,
  ): Promise<ConversationRecord | null> {
    return this.prisma.conversation.findUnique({ where: { ndrId } });
  }

  async listConversationsDueForReminder(
    now: Date,
  ): Promise<ConversationRecord[]> {
    return this.prisma.conversation.findMany({
      where: {
        owner: "BOT",
        reminderCount: 0,
        status: { in: ["ACTIVE", "AWAITING_CONFIRMATION"] },
        reminderDueAt: { lte: now },
      },
      orderBy: { reminderDueAt: "asc" },
    });
  }

  async listConversationsDueForHandover(
    now: Date,
  ): Promise<ConversationRecord[]> {
    return this.prisma.conversation.findMany({
      where: {
        owner: "BOT",
        status: "REMINDED",
        handoverDueAt: { lte: now },
      },
      orderBy: { handoverDueAt: "asc" },
    });
  }

  async createConversation(input: {
    shipmentId: string;
    awb: string;
    ndrId: string;
    status: ConversationStatus;
    owner: ConversationOwner;
    language: Language;
    pendingActionJson?: AgentConversationState | null;
    tmsApiKeyEnc?: string | null;
  }): Promise<ConversationRecord> {
    const accessToken = crypto.randomBytes(24).toString("base64url");
    return this.prisma.conversation.create({
      data: {
        shipmentId: input.shipmentId,
        awb: input.awb,
        ndrId: input.ndrId,
        accessToken,
        status: input.status,
        owner: input.owner,
        language: input.language,
        pendingActionJson:
          input.pendingActionJson === null
            ? Prisma.DbNull
            : input.pendingActionJson === undefined
              ? undefined
              : (input.pendingActionJson as unknown as Prisma.InputJsonValue),
        tmsApiKeyEnc: input.tmsApiKeyEnc ?? null,
      },
    });
  }

  async updateConversation(
    id: string,
    patch: UpdateConversationInput,
  ): Promise<ConversationRecord> {
    const { llmCostMicroInrIncrement, pendingActionJson, ...rest } = patch;
    return this.prisma.conversation.update({
      where: { id },
      data: {
        ...rest,
        ...(pendingActionJson !== undefined
          ? {
              pendingActionJson:
                pendingActionJson === null
                  ? Prisma.DbNull
                  : (pendingActionJson as unknown as Prisma.InputJsonValue),
            }
          : {}),
        ...(llmCostMicroInrIncrement && llmCostMicroInrIncrement > 0
          ? { llmCostMicroInr: { increment: llmCostMicroInrIncrement } }
          : {}),
      },
    });
  }

  async listMessages(conversationId: string): Promise<MessageRecord[]> {
    return this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: "asc" },
    });
  }

  async createMessage(input: CreateMessageInput): Promise<MessageRecord> {
    return this.prisma.message.create({
      data: {
        conversationId: input.conversationId,
        role: input.role,
        content: input.content,
        redactedContent: input.redactedContent,
        language: input.language,
        intent: input.intent,
        metadataJson: (input.metadataJson ??
          undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }

  async createEvent(input: CreateEventInput): Promise<EventRecord> {
    if (input.dedupeKey) {
      return this.prisma.event.upsert({
        where: { dedupeKey: input.dedupeKey },
        create: {
          shipmentId: input.shipmentId ?? null,
          conversationId: input.conversationId ?? null,
          source: input.source,
          eventType: input.eventType,
          dedupeKey: input.dedupeKey,
          payloadJson: input.payloadJson as Prisma.InputJsonValue,
        },
        update: {},
      });
    }
    return this.prisma.event.create({
      data: {
        shipmentId: input.shipmentId ?? null,
        conversationId: input.conversationId ?? null,
        source: input.source,
        eventType: input.eventType,
        payloadJson: input.payloadJson as Prisma.InputJsonValue,
      },
    });
  }

  async isOptedOut(phoneHash: string): Promise<boolean> {
    const existing = await this.prisma.optOut.findUnique({
      where: { phoneHash },
      select: { id: true },
    });
    return existing !== null;
  }

  async recordOptOut(input: {
    phoneHash: string;
    phoneLast4: string;
    sourceAwb: string;
    reason: string;
  }): Promise<OptOutRecord> {
    return this.prisma.optOut.upsert({
      where: { phoneHash: input.phoneHash },
      create: {
        phoneHash: input.phoneHash,
        phoneLast4: input.phoneLast4,
        sourceAwb: input.sourceAwb,
        reason: input.reason,
      },
      update: {},
    });
  }

  async markOptOutSynced(phoneHash: string, syncedAt: Date): Promise<void> {
    await this.prisma.optOut.updateMany({
      where: { phoneHash },
      data: { tmsSyncedAt: syncedAt },
    });
  }
}

/**
 * In-memory OrchestratorStore mirroring Prisma semantics for unit tests.
 */
export class InMemoryOrchestratorStore implements OrchestratorStore {
  readonly shipments = new Map<string, ShipmentRecord>();
  readonly conversations = new Map<string, ConversationRecord>();
  readonly messages: MessageRecord[] = [];
  readonly events: EventRecord[] = [];
  readonly optOuts = new Map<string, OptOutRecord>();

  async upsertShipment(input: UpsertShipmentInput): Promise<ShipmentRecord> {
    for (const existing of this.shipments.values()) {
      if (existing.awb === input.awb) {
        Object.assign(existing, {
          ...input,
        });
        return { ...existing };
      }
    }
    const record: ShipmentRecord = {
      id: `ship_${crypto.randomUUID()}`,
      ...input,
      resolvedOutcome: null,
      rescued: false,
      resolvedAt: null,
    };
    this.shipments.set(record.id, record);
    return { ...record };
  }

  async findShipmentById(id: string): Promise<ShipmentRecord | null> {
    const s = this.shipments.get(id);
    return s ? { ...s } : null;
  }

  async updateShipmentOutcome(
    id: string,
    patch: {
      rescued?: boolean;
      resolvedOutcome?: string | null;
      resolvedAt?: Date | null;
      paymentMode?: PaymentMode;
      addressLine1?: string;
      addressLandmark?: string | null;
      addressCity?: string;
      addressPincode?: string;
    },
  ): Promise<ShipmentRecord> {
    const s = this.shipments.get(id);
    if (!s) throw new Error(`Shipment not found: ${id}`);
    Object.assign(s, patch);
    return { ...s };
  }

  async findConversationById(id: string): Promise<ConversationRecord | null> {
    const c = this.conversations.get(id);
    return c ? { ...c } : null;
  }

  async findConversationByAccessToken(
    accessToken: string,
  ): Promise<ConversationRecord | null> {
    for (const c of this.conversations.values()) {
      if (c.accessToken === accessToken) return { ...c };
    }
    return null;
  }

  async findConversationByNdrId(
    ndrId: string,
  ): Promise<ConversationRecord | null> {
    for (const c of this.conversations.values()) {
      if (c.ndrId === ndrId) return { ...c };
    }
    return null;
  }

  async listConversationsDueForReminder(
    now: Date,
  ): Promise<ConversationRecord[]> {
    return [...this.conversations.values()]
      .filter(
        (c) =>
          c.owner === "BOT" &&
          c.reminderCount === 0 &&
          (c.status === "ACTIVE" || c.status === "AWAITING_CONFIRMATION") &&
          c.reminderDueAt !== null &&
          c.reminderDueAt.getTime() <= now.getTime(),
      )
      .map((c) => ({ ...c }));
  }

  async listConversationsDueForHandover(
    now: Date,
  ): Promise<ConversationRecord[]> {
    return [...this.conversations.values()]
      .filter(
        (c) =>
          c.owner === "BOT" &&
          c.status === "REMINDED" &&
          c.handoverDueAt !== null &&
          c.handoverDueAt.getTime() <= now.getTime(),
      )
      .map((c) => ({ ...c }));
  }

  async createConversation(input: {
    shipmentId: string;
    awb: string;
    ndrId: string;
    status: ConversationStatus;
    owner: ConversationOwner;
    language: Language;
    pendingActionJson?: AgentConversationState | null;
    tmsApiKeyEnc?: string | null;
  }): Promise<ConversationRecord> {
    const record: ConversationRecord = {
      id: `conv_${crypto.randomUUID()}`,
      shipmentId: input.shipmentId,
      awb: input.awb,
      ndrId: input.ndrId,
      accessToken: crypto.randomBytes(24).toString("base64url"),
      status: input.status,
      owner: input.owner,
      language: input.language,
      assignedAgent: null,
      reminderCount: 0,
      reminderDueAt: null,
      handoverDueAt: null,
      firstMessagedAt: null,
      lastCustomerMessageAt: null,
      lastBotMessageAt: null,
      handedOverAt: null,
      closedAt: null,
      pendingActionJson: input.pendingActionJson ?? null,
      tmsApiKeyEnc: input.tmsApiKeyEnc ?? null,
      llmCostMicroInr: 0,
    };
    this.conversations.set(record.id, record);
    return { ...record };
  }

  async updateConversation(
    id: string,
    patch: UpdateConversationInput,
  ): Promise<ConversationRecord> {
    const c = this.conversations.get(id);
    if (!c) throw new Error(`Conversation not found: ${id}`);
    const { llmCostMicroInrIncrement, ...rest } = patch;
    Object.assign(c, rest);
    if (llmCostMicroInrIncrement && llmCostMicroInrIncrement > 0) {
      c.llmCostMicroInr += llmCostMicroInrIncrement;
    }
    return { ...c };
  }

  async listMessages(conversationId: string): Promise<MessageRecord[]> {
    return this.messages
      .filter((m) => m.conversationId === conversationId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((m) => ({ ...m }));
  }

  async createMessage(input: CreateMessageInput): Promise<MessageRecord> {
    const record: MessageRecord = {
      id: `msg_${crypto.randomUUID()}`,
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      redactedContent: input.redactedContent,
      language: input.language,
      intent: input.intent,
      metadataJson: input.metadataJson ?? null,
      createdAt: new Date(Date.now() + this.messages.length),
    };
    this.messages.push(record);
    return { ...record };
  }

  async createEvent(input: CreateEventInput): Promise<EventRecord> {
    if (input.dedupeKey) {
      const existing = this.events.find((e) => e.dedupeKey === input.dedupeKey);
      if (existing) return { ...existing };
    }
    const record: EventRecord = {
      id: `evt_${crypto.randomUUID()}`,
      shipmentId: input.shipmentId ?? null,
      conversationId: input.conversationId ?? null,
      source: input.source,
      eventType: input.eventType,
      dedupeKey: input.dedupeKey ?? null,
      payloadJson: input.payloadJson,
      createdAt: new Date(Date.now() + this.events.length),
    };
    this.events.push(record);
    return { ...record };
  }

  async isOptedOut(phoneHash: string): Promise<boolean> {
    return this.optOuts.has(phoneHash);
  }

  async recordOptOut(input: {
    phoneHash: string;
    phoneLast4: string;
    sourceAwb: string;
    reason: string;
  }): Promise<OptOutRecord> {
    const existing = this.optOuts.get(input.phoneHash);
    if (existing) return { ...existing };
    const record: OptOutRecord = {
      id: `opt_${crypto.randomUUID()}`,
      phoneHash: input.phoneHash,
      phoneLast4: input.phoneLast4,
      sourceAwb: input.sourceAwb,
      reason: input.reason,
      tmsSyncedAt: null,
      createdAt: new Date(),
    };
    this.optOuts.set(input.phoneHash, record);
    return { ...record };
  }

  async markOptOutSynced(phoneHash: string, syncedAt: Date): Promise<void> {
    const existing = this.optOuts.get(phoneHash);
    if (existing) existing.tmsSyncedAt = syncedAt;
  }
}
