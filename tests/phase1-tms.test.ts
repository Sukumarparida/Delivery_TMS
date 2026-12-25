import { describe, expect, it, vi } from "vitest";
import {
  InMemoryRateLimitStore,
  InMemoryTmsWriteStore,
  TmsApiError,
  TmsClient,
  TmsRateLimiter,
  TmsRateLimitError,
  TmsTimeoutError,
  createTmsClient,
  deriveIdempotencyKey,
  hashApiKey,
  parseRetryAfterMs,
} from "@/lib/tms";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

function makeTestHarness(options?: {
  apiKey?: string;
  nowMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxRequestsPerMinute?: number;
  writeReserve?: number;
  fetchFn: typeof fetch;
  rateStore?: InMemoryRateLimitStore;
  writeStore?: InMemoryTmsWriteStore;
}) {
  let currentTime = options?.nowMs ?? 1_700_000_000_000;
  const sleeps: number[] = [];
  const rateStore = options?.rateStore ?? new InMemoryRateLimitStore();
  const writeStore = options?.writeStore ?? new InMemoryTmsWriteStore();

  const sleep = async (ms: number) => {
    sleeps.push(ms);
    currentTime += ms;
  };

  const rateLimiter = new TmsRateLimiter({
    store: rateStore,
    maxRequestsPerMinute: options?.maxRequestsPerMinute ?? 30,
    writeReserve: options?.writeReserve ?? 5,
    pollWaitMs: 100,
    now: () => currentTime,
    sleep,
  });

  const client = createTmsClient({
    apiKey: options?.apiKey ?? "tenant-key-alpha",
    rateLimiter,
    writeStore,
    fetchFn: options?.fetchFn,
    maxRetries: options?.maxRetries ?? 3,
    baseBackoffMs: options?.baseBackoffMs ?? 200,
    maxBackoffMs: options?.maxBackoffMs ?? 5_000,
    timeoutMs: 500,
    now: () => currentTime,
    sleep,
    random: () => 0,
  });

  return {
    client,
    rateStore,
    writeStore,
    rateLimiter,
    sleeps,
    getNow: () => currentTime,
    advanceTime: (ms: number) => {
      currentTime += ms;
    },
  };
}

describe("Phase 1: idempotency key & Retry-After helpers", () => {
  it("derives deterministic Idempotency-Key independent of JSON key order", () => {
    const k1 = deriveIdempotencyKey({
      awb: "DLV1001",
      ndrId: "NDR001",
      action: "ADDRESS_UPDATE",
      payload: { line1: "Flat 3", landmark: "SBI", city: "Pune", pincode: "411001" },
    });
    const k2 = deriveIdempotencyKey({
      awb: "DLV1001",
      ndrId: "NDR001",
      action: "ADDRESS_UPDATE",
      payload: { pincode: "411001", city: "Pune", landmark: "SBI", line1: "Flat 3" },
    });
    const k3 = deriveIdempotencyKey({
      awb: "DLV1001",
      ndrId: "NDR001",
      action: "ADDRESS_UPDATE",
      payload: { line1: "Flat 4", landmark: "SBI", city: "Pune", pincode: "411001" },
    });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).toMatch(/^ndr_[0-9a-f]{32}$/);
  });

  it("hashes API keys without storing raw values", () => {
    const raw = "super-secret-tenant-key";
    const hashed = hashApiKey(raw);
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
    expect(hashed).not.toContain(raw);
  });

  it("parses Retry-After seconds and HTTP-date headers", () => {
    const now = Date.parse("2026-12-25T10:00:00Z");
    expect(parseRetryAfterMs("3", now, 500)).toBe(3000);
    expect(parseRetryAfterMs("0.5", now, 500)).toBe(500);
    expect(parseRetryAfterMs("Fri, 25 Dec 2026 10:00:05 GMT", now, 500)).toBe(5000);
    expect(parseRetryAfterMs(null, now, 750)).toBe(750);
    expect(parseRetryAfterMs("not-a-date", now, 750)).toBe(750);
  });
});

describe("Phase 1: retries on 500s and 429s", () => {
  it("retries 500s with exponential backoff and succeeds", async () => {
    let calls = 0;
    const fetchFn = vi.fn(async () => {
      calls += 1;
      if (calls <= 3) {
        return jsonResponse({ error: "temporary outage" }, 500);
      }
      return jsonResponse({ awb: "DLV100", status: "open" }, 200);
    });

    const { client, sleeps } = makeTestHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRetries: 3,
      baseBackoffMs: 200,
    });

    const shipment = await client.getShipment("DLV100");
    expect(shipment.status).toBe("open");
    expect(calls).toBe(4);
    expect(sleeps).toEqual([200, 400, 800]);
  });

  it("marks TmsWrite as DEAD_LETTER when 500 retries are exhausted", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: "down" }, 503));
    const { client, writeStore } = makeTestHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRetries: 2,
      baseBackoffMs: 100,
    });

    await expect(
      client.markRto({
        shipmentId: "ship_1",
        awb: "DLV500",
        ndrId: "NDR500",
        payload: { reason: "customer confirmed refusal" },
      }),
    ).rejects.toBeInstanceOf(TmsApiError);

    const writes = writeStore.getAll();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.status).toBe("DEAD_LETTER");
    expect(writes[0]?.attempts).toBe(3);
  });

  it("waits for Retry-After on 429 and shares blockedUntil across instances", async () => {
    let calls = 0;
    const fetchFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(
          { error: "rate limited" },
          429,
          { "Retry-After": "4" },
        );
      }
      return jsonResponse({ pincode: "560038", serviceable: true }, 200);
    });

    const sharedRateStore = new InMemoryRateLimitStore();
    const sharedWriteStore = new InMemoryTmsWriteStore();
    const now = 1_700_000_000_000;
    const h1 = makeTestHarness({
      apiKey: "shared-key",
      nowMs: now,
      fetchFn: fetchFn as unknown as typeof fetch,
      rateStore: sharedRateStore,
      writeStore: sharedWriteStore,
    });
    const h2 = makeTestHarness({
      apiKey: "shared-key",
      nowMs: now,
      fetchFn: fetchFn as unknown as typeof fetch,
      rateStore: sharedRateStore,
      writeStore: sharedWriteStore,
    });

    const result1 = await h1.client.checkPincode("560038");
    expect(result1.serviceable).toBe(true);
    expect(h1.sleeps).toContain(4000);

    // Instance 2 shares the same rate-limit DB state and sees the 429 pause window
    const result2 = await h2.client.checkPincode("560038");
    expect(result2.serviceable).toBe(true);
    expect(h2.sleeps).toContain(4000);
  });

  it("does not retry non-429 4xx errors and marks TmsWrite as FAILED", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ error: "invalid pincode" }, 400),
    );
    const { client, writeStore } = makeTestHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRetries: 3,
    });

    await expect(
      client.updateAddress({
        shipmentId: "ship_bad",
        awb: "DLVBAD",
        ndrId: "NDRBAD",
        payload: {
          line1: "12 MG Road",
          landmark: "Metro",
          city: "Bengaluru",
          pincode: "000000",
        },
      }),
    ).rejects.toBeInstanceOf(TmsApiError);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const writes = writeStore.getAll();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.status).toBe("FAILED");
    expect(writes[0]?.responseStatus).toBe(400);
  });

  it("throws TmsRateLimitError when 429 persists past maxRetries", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse({ error: "too many" }, 429, { "Retry-After": "1" }),
    );
    const { client } = makeTestHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRetries: 1,
    });

    await expect(client.getShipment("DLV429")).rejects.toBeInstanceOf(
      TmsRateLimitError,
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe("Phase 1: lost-response write safety (no double booking)", () => {
  it("reuses the exact same Idempotency-Key when a write succeeds server-side but loses response", async () => {
    const bookingsByKey = new Map<string, { bookingId: string; date: string; slot: string }>();
    const seenKeys: string[] = [];
    const seenPreSavedBeforeCall: boolean[] = [];
    let attempt = 0;

    const writeStore = new InMemoryTmsWriteStore();

    const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
      attempt += 1;
      const headers = new Headers(init?.headers);
      const idempotencyKey = headers.get("Idempotency-Key") ?? "";
      seenKeys.push(idempotencyKey);

      // Verify TmsWrite was persisted BEFORE the HTTP call left the process
      seenPreSavedBeforeCall.push(Boolean(writeStore.getByKey(idempotencyKey)));

      const body = JSON.parse(String(init?.body ?? "{}")) as {
        date: string;
        slot: string;
      };

      // Server executes the booking on attempt 1...
      if (!bookingsByKey.has(idempotencyKey)) {
        bookingsByKey.set(idempotencyKey, {
          bookingId: `BK_${bookingsByKey.size + 1}`,
          date: body.date,
          slot: body.slot,
        });
      }

      // ...but attempt 1's response is LOST (timeout / dropped connection)!
      if (attempt === 1) {
        const abortErr = new Error("Response lost (timeout)");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      // Attempt 2 arrives with same Idempotency-Key and returns original booking
      return jsonResponse(
        { ok: true, booking: bookingsByKey.get(idempotencyKey) },
        200,
      );
    });

    const { client } = makeTestHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      writeStore,
      maxRetries: 2,
      baseBackoffMs: 50,
    });

    const result = await client.scheduleReattempt({
      shipmentId: "ship_1",
      conversationId: "conv_1",
      awb: "DLV777",
      ndrId: "NDR777",
      payload: { date: "2026-12-26", slot: "morning", note: "gate 2" },
    });

    expect(result.deduped).toBe(false);
    expect(result.attempts).toBe(2);
    expect(seenPreSavedBeforeCall).toEqual([true, true]);
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).toBe(seenKeys[1]);
    expect(result.idempotencyKey).toBe(seenKeys[0]);
    // Server must have created EXACTLY ONE booking!
    expect(bookingsByKey.size).toBe(1);

    // Calling the same write again (even from a brand-new client instance)
    // hits the SUCCEEDED TmsWrite row and makes ZERO extra HTTP calls.
    const secondClient = makeTestHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      writeStore,
    }).client;

    const replay = await secondClient.scheduleReattempt({
      shipmentId: "ship_1",
      conversationId: "conv_1",
      awb: "DLV777",
      ndrId: "NDR777",
      payload: { slot: "morning", note: "gate 2", date: "2026-12-26" },
    });

    expect(replay.deduped).toBe(true);
    expect(replay.idempotencyKey).toBe(result.idempotencyKey);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(bookingsByKey.size).toBe(1);
    expect(writeStore.getAll()).toHaveLength(1);
    expect(writeStore.getAll()[0]?.status).toBe("SUCCEEDED");
  });

  it("retries timed-out reads and throws TmsTimeoutError when exhausted", async () => {
    const fetchFn = vi.fn(async () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    });
    const { client } = makeTestHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRetries: 1,
      baseBackoffMs: 50,
    });

    await expect(client.getShipment("DLVTO")).rejects.toBeInstanceOf(
      TmsTimeoutError,
    );
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe("Phase 1: DB-backed 30 req/min rate limit & write priority", () => {
  it("enforces 30 req/min per API key across client instances while isolating keys", async () => {
    const sharedRateStore = new InMemoryRateLimitStore();
    const sharedWriteStore = new InMemoryTmsWriteStore();
    const fetchFn = vi.fn(async () => jsonResponse({ ok: true }, 200));

    const startNow = 1_700_000_000_000;
    const hA1 = makeTestHarness({
      apiKey: "key-A",
      nowMs: startNow,
      rateStore: sharedRateStore,
      writeStore: sharedWriteStore,
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRequestsPerMinute: 30,
      writeReserve: 0,
    });
    const hA2 = makeTestHarness({
      apiKey: "key-A",
      nowMs: startNow,
      rateStore: sharedRateStore,
      writeStore: sharedWriteStore,
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRequestsPerMinute: 30,
      writeReserve: 0,
    });
    const hB = makeTestHarness({
      apiKey: "key-B",
      nowMs: startNow,
      rateStore: sharedRateStore,
      writeStore: sharedWriteStore,
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRequestsPerMinute: 30,
      writeReserve: 0,
    });

    // Instance 1 consumes 20 slots, Instance 2 consumes 10 slots -> total 30 for key-A
    for (let i = 0; i < 20; i++) {
      await hA1.client.checkPincode("560038");
    }
    for (let i = 0; i < 10; i++) {
      await hA2.client.checkPincode("560038");
    }
    expect(hA1.sleeps).toHaveLength(0);
    expect(hA2.sleeps).toHaveLength(0);

    // 31st call for key-A MUST wait for the 60s sliding window to advance
    await hA2.client.checkPincode("560038");
    expect(hA2.sleeps).toHaveLength(1);
    expect(hA2.sleeps[0]).toBe(60_000);

    // Meanwhile key-B has its own independent 30 req/min bucket -> NO wait
    await hB.client.checkPincode("560038");
    expect(hB.sleeps).toHaveLength(0);
  });

  it("prioritizes customer writes ahead of polling requests", async () => {
    const order: string[] = [];
    const rateStore = new InMemoryRateLimitStore();
    const writeStore = new InMemoryTmsWriteStore();

    const rateLimiter = new TmsRateLimiter({
      store: rateStore,
      maxRequestsPerMinute: 30,
      writeReserve: 5,
      pollWaitMs: 50,
      now: () => 1_700_000_000_000,
      sleep: async () => {},
    });

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    // Hold the queue busy with an initial read
    const initial = rateLimiter.schedule("k", "read", async () => {
      order.push("initial");
      await firstGate;
    });

    // Enqueue poll BEFORE write while queue is busy
    const poll = rateLimiter.schedule("k", "poll", async () => {
      order.push("poll");
    });
    const write = rateLimiter.schedule("k", "write", async () => {
      order.push("write");
    });

    releaseFirst();
    await Promise.all([initial, poll, write]);

    // Write must jump ahead of poll!
    expect(order).toEqual(["initial", "write", "poll"]);
    expect(writeStore.getAll()).toHaveLength(0);
  });

  it("reserves headroom for customer writes when polling nears the cap", async () => {
    const rateStore = new InMemoryRateLimitStore();
    const keyHash = hashApiKey("priority-key");
    const now = 1_700_000_000_000;

    // Fill 25 of 30 slots (leaving the 5 reserved for writes)
    for (let i = 0; i < 25; i++) {
      const r = await rateStore.tryAcquire({
        keyHash,
        priority: "poll",
        nowMs: now,
        maxRequests: 30,
        windowMs: 60_000,
        writeReserve: 5,
        staleWriteMs: 60_000,
      });
      expect(r.allowed).toBe(true);
    }

    // 26th poll must yield
    const pollBlocked = await rateStore.tryAcquire({
      keyHash,
      priority: "poll",
      nowMs: now,
      maxRequests: 30,
      windowMs: 60_000,
      writeReserve: 5,
      staleWriteMs: 60_000,
    });
    expect(pollBlocked.allowed).toBe(false);

    // Customer write CAN still use the reserved 5 slots!
    const writeAllowed = await rateStore.tryAcquire({
      keyHash,
      priority: "write",
      nowMs: now,
      maxRequests: 30,
      windowMs: 60_000,
      writeReserve: 5,
      staleWriteMs: 60_000,
    });
    expect(writeAllowed.allowed).toBe(true);
  });
});

describe("Phase 1: all documented endpoints & parameterized API key", () => {
  it("covers paginated NDR list and all read/write endpoints with Bearer auth", async () => {
    const calls: Array<{ method: string; url: string; auth: string | null; body: unknown }> = [];

    const fetchFn = vi.fn(async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({
        method: init?.method ?? "GET",
        url: input,
        auth: headers.get("Authorization"),
        body: parsedBody,
      });

      if (input.includes("/v1/ndr") && input.includes("page=1")) {
        return jsonResponse({
          items: [{ ndr_id: "NDR1", awb: "AWB1" }],
          next_page: 2,
        });
      }
      if (input.includes("/v1/ndr") && input.includes("page=2")) {
        return jsonResponse({
          items: [{ ndr_id: "NDR2", awb: "AWB2" }],
          next_page: null,
        });
      }
      return jsonResponse({ ok: true });
    });

    const { client } = makeTestHarness({
      apiKey: "tenant-xyz-secret",
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const ndrs = await client.listNdrs({ status: "open", perPage: 50 });
    expect(ndrs).toHaveLength(2);
    expect(ndrs[0]?.ndr_id).toBe("NDR1");
    expect(ndrs[1]?.ndr_id).toBe("NDR2");

    await client.getShipment("AWB1");
    await client.checkPincode("560038");
    await client.scheduleReattempt({
      shipmentId: "s1",
      awb: "AWB1",
      ndrId: "NDR1",
      payload: { date: "2026-12-26", slot: "afternoon", note: "ring bell" },
    });
    await client.updateAddress({
      shipmentId: "s1",
      awb: "AWB1",
      ndrId: "NDR1",
      payload: {
        line1: "Flat 302",
        landmark: "SBI ATM",
        city: "Bengaluru",
        pincode: "560038",
      },
    });
    await client.switchPaymentMode({
      shipmentId: "s1",
      awb: "AWB1",
      ndrId: "NDR1",
    });
    await client.markRto({
      shipmentId: "s1",
      awb: "AWB1",
      ndrId: "NDR1",
      payload: { reason: "not ordered" },
    });
    await client.optOut({
      shipmentId: "s1",
      awb: "AWB1",
      ndrId: "NDR1",
    });

    expect(calls.every((c) => c.auth === "Bearer tenant-xyz-secret")).toBe(true);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /v1/ndr",
      "GET /v1/ndr",
      "GET /v1/shipments/AWB1",
      "GET /v1/pincodes/560038",
      "POST /v1/shipments/AWB1/reattempt",
      "POST /v1/shipments/AWB1/address",
      "POST /v1/shipments/AWB1/payment-mode",
      "POST /v1/shipments/AWB1/rto",
      "POST /v1/shipments/AWB1/opt-out",
    ]);
    expect(calls[6]?.body).toEqual({ mode: "prepaid" });
    expect(calls[8]?.body).toEqual({});
  });

  it("rejects empty API key and never leaks API key in errors", async () => {
    expect(
      () =>
        new TmsClient({
          apiKey: "   ",
          rateLimiter: new TmsRateLimiter({ store: new InMemoryRateLimitStore() }),
          writeStore: new InMemoryTmsWriteStore(),
        }),
    ).toThrow("API key");

    const secret = "sk-live-do-not-leak-123456";
    const fetchFn = vi.fn(async () => {
      throw new Error(`socket failed with token ${secret}`);
    });
    const { client } = makeTestHarness({
      apiKey: secret,
      fetchFn: fetchFn as unknown as typeof fetch,
      maxRetries: 0,
    });

    await expect(client.getShipment("AWB9")).rejects.not.toThrow(secret);
    await expect(client.getShipment("AWB9")).rejects.toThrow("[REDACTED_API_KEY]");
  });
});
