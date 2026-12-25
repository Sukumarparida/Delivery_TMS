import type { PrismaClient } from "@prisma/client";
import type { TmsRequestPriority } from "./types";

export const DEFAULT_MAX_REQUESTS_PER_MINUTE = 30;
export const DEFAULT_WINDOW_MS = 60_000;
export const DEFAULT_WRITE_RESERVE = 5;
export const DEFAULT_STALE_WRITE_MS = 60_000;
export const DEFAULT_POLL_WAIT_MS = 250;

export interface RateLimitReservation {
  allowed: boolean;
  waitMs: number;
}

export interface RateLimitStore {
  tryAcquire(params: {
    keyHash: string;
    priority: TmsRequestPriority;
    nowMs: number;
    maxRequests: number;
    windowMs: number;
    writeReserve: number;
    staleWriteMs: number;
  }): Promise<RateLimitReservation>;

  recordBlockedUntil(keyHash: string, blockedUntilMs: number): Promise<void>;
  beginWrite(keyHash: string, nowMs: number): Promise<void>;
  endWrite(keyHash: string): Promise<void>;
}

export interface TmsRateLimiterOptions {
  store: RateLimitStore;
  maxRequestsPerMinute?: number;
  windowMs?: number;
  writeReserve?: number;
  staleWriteMs?: number;
  pollWaitMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const PRIORITY_RANK: Record<TmsRequestPriority, number> = {
  write: 0,
  read: 1,
  poll: 2,
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Coordinates the 30 req/min per-key limit across serverless instances via RateLimitStore,
 * AND gives customer writes priority over polling both in-process and cross-instance.
 */
export class TmsRateLimiter {
  private readonly store: RateLimitStore;
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly writeReserve: number;
  private readonly staleWriteMs: number;
  private readonly pollWaitMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  private readonly queues = new Map<
    string,
    Array<{
      priority: TmsRequestPriority;
      seq: number;
      run: () => void;
    }>
  >();
  private readonly draining = new Set<string>();
  private seqCounter = 0;

  constructor(options: TmsRateLimiterOptions) {
    this.store = options.store;
    this.maxRequests =
      options.maxRequestsPerMinute ?? DEFAULT_MAX_REQUESTS_PER_MINUTE;
    this.windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
    this.writeReserve = Math.min(
      options.writeReserve ?? DEFAULT_WRITE_RESERVE,
      Math.max(0, this.maxRequests - 1),
    );
    this.staleWriteMs = options.staleWriteMs ?? DEFAULT_STALE_WRITE_MS;
    this.pollWaitMs = options.pollWaitMs ?? DEFAULT_POLL_WAIT_MS;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  /**
   * Executes a single outbound TMS HTTP attempt once a rate-limit slot is reserved.
   * Customer writes jump ahead of queued polling/read work and signal activeWrites in the DB.
   */
  async schedule<T>(
    keyHash: string,
    priority: TmsRequestPriority,
    fn: () => Promise<T>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queue = this.queues.get(keyHash) ?? [];
      queue.push({
        priority,
        seq: this.seqCounter++,
        run: async () => {
          const isWrite = priority === "write";
          if (isWrite) {
            await this.store.beginWrite(keyHash, this.now());
          }
          try {
            await this.waitForSlot(keyHash, priority);
            const result = await fn();
            resolve(result);
          } catch (err) {
            reject(err);
          } finally {
            if (isWrite) {
              await this.store.endWrite(keyHash).catch(() => {
                // Best effort cleanup; staleWriteMs protects polling from permanent starvation.
              });
            }
          }
        },
      });

      queue.sort((a, b) => {
        const diff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        return diff !== 0 ? diff : a.seq - b.seq;
      });
      this.queues.set(keyHash, queue);

      void this.drain(keyHash);
    });
  }

  async reportRateLimit(keyHash: string, retryAfterMs: number): Promise<void> {
    const blockedUntilMs = this.now() + Math.max(0, retryAfterMs);
    await this.store.recordBlockedUntil(keyHash, blockedUntilMs);
  }

  private async drain(keyHash: string): Promise<void> {
    if (this.draining.has(keyHash)) {
      return;
    }
    this.draining.add(keyHash);
    try {
      while (true) {
        const queue = this.queues.get(keyHash);
        if (!queue || queue.length === 0) {
          this.queues.delete(keyHash);
          return;
        }
        const next = queue.shift();
        if (next) {
          await next.run();
        }
      }
    } finally {
      this.draining.delete(keyHash);
    }
  }

  private async waitForSlot(
    keyHash: string,
    priority: TmsRequestPriority,
  ): Promise<void> {
    while (true) {
      const reservation = await this.store.tryAcquire({
        keyHash,
        priority,
        nowMs: this.now(),
        maxRequests: this.maxRequests,
        windowMs: this.windowMs,
        writeReserve: this.writeReserve,
        staleWriteMs: this.staleWriteMs,
      });
      if (reservation.allowed) {
        return;
      }
      await this.sleep(Math.max(1, reservation.waitMs || this.pollWaitMs));
    }
  }
}

/**
 * Postgres-backed rate-limit store using Prisma.
 * Locks the bucket row with FOR UPDATE inside a transaction so concurrent
 * serverless instances never exceed 30 req/min per API key.
 */
export class PrismaRateLimitStore implements RateLimitStore {
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  async tryAcquire(params: {
    keyHash: string;
    priority: TmsRequestPriority;
    nowMs: number;
    maxRequests: number;
    windowMs: number;
    writeReserve: number;
    staleWriteMs: number;
  }): Promise<RateLimitReservation> {
    const nowDate = new Date(params.nowMs);
    const windowCutoff = new Date(params.nowMs - params.windowMs);

    return this.prisma.$transaction(async (tx) => {
      await tx.tmsRateLimitBucket.upsert({
        where: { keyHash: params.keyHash },
        create: { keyHash: params.keyHash },
        update: {},
      });

      // Row-level lock ensures strict cross-instance accounting under Postgres READ COMMITTED.
      await tx.$queryRaw`
        SELECT key_hash FROM tms_rate_limit_buckets
        WHERE key_hash = ${params.keyHash}
        FOR UPDATE
      `;

      const bucket = await tx.tmsRateLimitBucket.findUniqueOrThrow({
        where: { keyHash: params.keyHash },
      });

      if (bucket.blockedUntil && bucket.blockedUntil.getTime() > params.nowMs) {
        return {
          allowed: false,
          waitMs: bucket.blockedUntil.getTime() - params.nowMs,
        };
      }

      // Recover from any crashed worker that incremented activeWrites without decrementing.
      let activeWrites = bucket.activeWrites;
      if (
        activeWrites > 0 &&
        bucket.lastWriteAt &&
        params.nowMs - bucket.lastWriteAt.getTime() > params.staleWriteMs
      ) {
        activeWrites = 0;
        await tx.tmsRateLimitBucket.update({
          where: { keyHash: params.keyHash },
          data: { activeWrites: 0 },
        });
      }

      // Prune slots older than the sliding 60-second window.
      await tx.tmsRateLimitSlot.deleteMany({
        where: {
          keyHash: params.keyHash,
          createdAt: { lte: windowCutoff },
        },
      });

      const currentCount = await tx.tmsRateLimitSlot.count({
        where: { keyHash: params.keyHash },
      });

      // Non-write requests yield when writes are active on another instance.
      if (params.priority !== "write" && activeWrites > 0) {
        return { allowed: false, waitMs: DEFAULT_POLL_WAIT_MS };
      }

      const effectiveLimit =
        params.priority === "write"
          ? params.maxRequests
          : Math.max(1, params.maxRequests - params.writeReserve);

      if (currentCount >= effectiveLimit) {
        const oldest = await tx.tmsRateLimitSlot.findFirst({
          where: { keyHash: params.keyHash },
          orderBy: { createdAt: "asc" },
          select: { createdAt: true },
        });
        const waitMs = oldest
          ? Math.max(1, oldest.createdAt.getTime() + params.windowMs - params.nowMs)
          : DEFAULT_POLL_WAIT_MS;
        return { allowed: false, waitMs };
      }

      await tx.tmsRateLimitSlot.create({
        data: {
          keyHash: params.keyHash,
          priority: params.priority,
          createdAt: nowDate,
        },
      });

      return { allowed: true, waitMs: 0 };
    });
  }

  async recordBlockedUntil(
    keyHash: string,
    blockedUntilMs: number,
  ): Promise<void> {
    const candidate = new Date(blockedUntilMs);
    await this.prisma.$transaction(async (tx) => {
      await tx.tmsRateLimitBucket.upsert({
        where: { keyHash },
        create: { keyHash, blockedUntil: candidate },
        update: {},
      });
      await tx.$queryRaw`
        SELECT key_hash FROM tms_rate_limit_buckets
        WHERE key_hash = ${keyHash}
        FOR UPDATE
      `;
      const bucket = await tx.tmsRateLimitBucket.findUniqueOrThrow({
        where: { keyHash },
      });
      if (!bucket.blockedUntil || candidate > bucket.blockedUntil) {
        await tx.tmsRateLimitBucket.update({
          where: { keyHash },
          data: { blockedUntil: candidate },
        });
      }
    });
  }

  async beginWrite(keyHash: string, nowMs: number): Promise<void> {
    const nowDate = new Date(nowMs);
    await this.prisma.tmsRateLimitBucket.upsert({
      where: { keyHash },
      create: { keyHash, activeWrites: 1, lastWriteAt: nowDate },
      update: {
        activeWrites: { increment: 1 },
        lastWriteAt: nowDate,
      },
    });
  }

  async endWrite(keyHash: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const bucket = await tx.tmsRateLimitBucket.findUnique({
        where: { keyHash },
      });
      if (!bucket) return;
      await tx.tmsRateLimitBucket.update({
        where: { keyHash },
        data: { activeWrites: Math.max(0, bucket.activeWrites - 1) },
      });
    });
  }
}

interface MemoryBucket {
  blockedUntilMs: number;
  activeWrites: number;
  lastWriteAtMs: number;
  slots: number[];
}

/**
 * In-memory implementation mirroring PrismaRateLimitStore semantics for unit tests.
 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, MemoryBucket>();

  private getBucket(keyHash: string): MemoryBucket {
    let bucket = this.buckets.get(keyHash);
    if (!bucket) {
      bucket = {
        blockedUntilMs: 0,
        activeWrites: 0,
        lastWriteAtMs: 0,
        slots: [],
      };
      this.buckets.set(keyHash, bucket);
    }
    return bucket;
  }

  async tryAcquire(params: {
    keyHash: string;
    priority: TmsRequestPriority;
    nowMs: number;
    maxRequests: number;
    windowMs: number;
    writeReserve: number;
    staleWriteMs: number;
  }): Promise<RateLimitReservation> {
    const bucket = this.getBucket(params.keyHash);

    if (bucket.blockedUntilMs > params.nowMs) {
      return { allowed: false, waitMs: bucket.blockedUntilMs - params.nowMs };
    }

    if (
      bucket.activeWrites > 0 &&
      bucket.lastWriteAtMs > 0 &&
      params.nowMs - bucket.lastWriteAtMs > params.staleWriteMs
    ) {
      bucket.activeWrites = 0;
    }

    const cutoff = params.nowMs - params.windowMs;
    bucket.slots = bucket.slots.filter((ts) => ts > cutoff);

    if (params.priority !== "write" && bucket.activeWrites > 0) {
      return { allowed: false, waitMs: DEFAULT_POLL_WAIT_MS };
    }

    const effectiveLimit =
      params.priority === "write"
        ? params.maxRequests
        : Math.max(1, params.maxRequests - params.writeReserve);

    if (bucket.slots.length >= effectiveLimit) {
      const oldest = bucket.slots[0] ?? params.nowMs;
      return {
        allowed: false,
        waitMs: Math.max(1, oldest + params.windowMs - params.nowMs),
      };
    }

    bucket.slots.push(params.nowMs);
    return { allowed: true, waitMs: 0 };
  }

  async recordBlockedUntil(
    keyHash: string,
    blockedUntilMs: number,
  ): Promise<void> {
    const bucket = this.getBucket(keyHash);
    if (blockedUntilMs > bucket.blockedUntilMs) {
      bucket.blockedUntilMs = blockedUntilMs;
    }
  }

  async beginWrite(keyHash: string, nowMs: number): Promise<void> {
    const bucket = this.getBucket(keyHash);
    bucket.activeWrites += 1;
    bucket.lastWriteAtMs = nowMs;
  }

  async endWrite(keyHash: string): Promise<void> {
    const bucket = this.getBucket(keyHash);
    bucket.activeWrites = Math.max(0, bucket.activeWrites - 1);
  }
}
