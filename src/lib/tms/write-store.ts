import crypto from "node:crypto";
import type { Prisma, PrismaClient, TmsWriteAction, TmsWriteStatus } from "@prisma/client";

export interface TmsWriteRecord {
  id: string;
  shipmentId: string;
  conversationId: string | null;
  action: TmsWriteAction;
  idempotencyKey: string;
  endpoint: string;
  requestPayload: unknown;
  responseStatus: number | null;
  responseBody: unknown;
  status: TmsWriteStatus;
  attempts: number;
  lastError: string | null;
  nextRetryAt: Date | null;
  completedAt: Date | null;
}

export interface CreateOrLoadWriteInput {
  shipmentId: string;
  conversationId?: string | null;
  action: TmsWriteAction;
  idempotencyKey: string;
  endpoint: string;
  requestPayload: unknown;
}

export interface TmsWriteStore {
  getOrCreatePending(input: CreateOrLoadWriteInput): Promise<TmsWriteRecord>;
  markInProgress(id: string, attempts: number): Promise<TmsWriteRecord>;
  markAttemptFailed(
    id: string,
    params: {
      attempts: number;
      status: Extract<TmsWriteStatus, "PENDING" | "FAILED" | "DEAD_LETTER">;
      responseStatus?: number | null;
      responseBody?: unknown;
      lastError: string;
      nextRetryAt?: Date | null;
    },
  ): Promise<TmsWriteRecord>;
  markSucceeded(
    id: string,
    params: {
      attempts: number;
      responseStatus: number;
      responseBody: unknown;
      completedAt: Date;
    },
  ): Promise<TmsWriteRecord>;
}

/**
 * Prisma-backed outbox store writing directly to the TmsWrite table.
 */
export class PrismaTmsWriteStore implements TmsWriteStore {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async getOrCreatePending(
    input: CreateOrLoadWriteInput,
  ): Promise<TmsWriteRecord> {
    return this.prisma.tmsWrite.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      create: {
        shipmentId: input.shipmentId,
        conversationId: input.conversationId ?? null,
        action: input.action,
        idempotencyKey: input.idempotencyKey,
        endpoint: input.endpoint,
        requestPayload: input.requestPayload as Prisma.InputJsonValue,
        status: "PENDING",
      },
      update: {},
    });
  }

  async markInProgress(id: string, attempts: number): Promise<TmsWriteRecord> {
    return this.prisma.tmsWrite.update({
      where: { id },
      data: {
        status: "IN_PROGRESS",
        attempts,
        nextRetryAt: null,
      },
    });
  }

  async markAttemptFailed(
    id: string,
    params: {
      attempts: number;
      status: Extract<TmsWriteStatus, "PENDING" | "FAILED" | "DEAD_LETTER">;
      responseStatus?: number | null;
      responseBody?: unknown;
      lastError: string;
      nextRetryAt?: Date | null;
    },
  ): Promise<TmsWriteRecord> {
    return this.prisma.tmsWrite.update({
      where: { id },
      data: {
        attempts: params.attempts,
        status: params.status,
        responseStatus: params.responseStatus ?? null,
        ...(params.responseBody !== undefined
          ? { responseBody: params.responseBody as Prisma.InputJsonValue }
          : {}),
        lastError: params.lastError,
        nextRetryAt: params.nextRetryAt ?? null,
      },
    });
  }

  async markSucceeded(
    id: string,
    params: {
      attempts: number;
      responseStatus: number;
      responseBody: unknown;
      completedAt: Date;
    },
  ): Promise<TmsWriteRecord> {
    return this.prisma.tmsWrite.update({
      where: { id },
      data: {
        attempts: params.attempts,
        status: "SUCCEEDED",
        responseStatus: params.responseStatus,
        responseBody: params.responseBody as Prisma.InputJsonValue,
        lastError: null,
        nextRetryAt: null,
        completedAt: params.completedAt,
      },
    });
  }
}

/**
 * In-memory TmsWrite store for deterministic unit testing without a live Postgres instance.
 */
export class InMemoryTmsWriteStore implements TmsWriteStore {
  private readonly byKey = new Map<string, TmsWriteRecord>();
  private readonly byId = new Map<string, TmsWriteRecord>();

  getAll(): TmsWriteRecord[] {
    return [...this.byId.values()];
  }

  getByKey(idempotencyKey: string): TmsWriteRecord | undefined {
    return this.byKey.get(idempotencyKey);
  }

  async getOrCreatePending(
    input: CreateOrLoadWriteInput,
  ): Promise<TmsWriteRecord> {
    const existing = this.byKey.get(input.idempotencyKey);
    if (existing) {
      return { ...existing };
    }
    const record: TmsWriteRecord = {
      id: `tw_${crypto.randomUUID()}`,
      shipmentId: input.shipmentId,
      conversationId: input.conversationId ?? null,
      action: input.action,
      idempotencyKey: input.idempotencyKey,
      endpoint: input.endpoint,
      requestPayload: input.requestPayload,
      responseStatus: null,
      responseBody: null,
      status: "PENDING",
      attempts: 0,
      lastError: null,
      nextRetryAt: null,
      completedAt: null,
    };
    this.byKey.set(record.idempotencyKey, record);
    this.byId.set(record.id, record);
    return { ...record };
  }

  async markInProgress(id: string, attempts: number): Promise<TmsWriteRecord> {
    const record = this.byId.get(id);
    if (!record) throw new Error(`TmsWrite not found: ${id}`);
    record.status = "IN_PROGRESS";
    record.attempts = attempts;
    record.nextRetryAt = null;
    return { ...record };
  }

  async markAttemptFailed(
    id: string,
    params: {
      attempts: number;
      status: Extract<TmsWriteStatus, "PENDING" | "FAILED" | "DEAD_LETTER">;
      responseStatus?: number | null;
      responseBody?: unknown;
      lastError: string;
      nextRetryAt?: Date | null;
    },
  ): Promise<TmsWriteRecord> {
    const record = this.byId.get(id);
    if (!record) throw new Error(`TmsWrite not found: ${id}`);
    record.attempts = params.attempts;
    record.status = params.status;
    record.responseStatus = params.responseStatus ?? null;
    if (params.responseBody !== undefined) {
      record.responseBody = params.responseBody;
    }
    record.lastError = params.lastError;
    record.nextRetryAt = params.nextRetryAt ?? null;
    return { ...record };
  }

  async markSucceeded(
    id: string,
    params: {
      attempts: number;
      responseStatus: number;
      responseBody: unknown;
      completedAt: Date;
    },
  ): Promise<TmsWriteRecord> {
    const record = this.byId.get(id);
    if (!record) throw new Error(`TmsWrite not found: ${id}`);
    record.attempts = params.attempts;
    record.status = "SUCCEEDED";
    record.responseStatus = params.responseStatus;
    record.responseBody = params.responseBody;
    record.lastError = null;
    record.nextRetryAt = null;
    record.completedAt = params.completedAt;
    return { ...record };
  }
}
