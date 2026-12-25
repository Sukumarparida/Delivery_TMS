import { describe, expect, it, vi } from "vitest";
import type { LlmProvider } from "@/lib/llm/provider";
import {
  InMemoryRateLimitStore,
  InMemoryTmsWriteStore,
  TmsRateLimiter,
  createTmsClient,
  type TmsNdrEvent,
} from "@/lib/tms";
import {
  InMemoryOrchestratorStore,
  NdrOrchestrator,
} from "@/lib/orchestrator";
import { handleCronTick, handleTmsWebhook } from "@/lib/ingestion/handlers";
import {
  handleGetChat,
  handlePostChatMessage,
  type PublicChatPayload,
} from "@/lib/chat/handlers";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeNdr(overrides?: Partial<TmsNdrEvent>): TmsNdrEvent {
  return {
    ndr_id: "NDR_P4_001",
    awb: "DLV_P4_001",
    brand: "boAt",
    reason_code: "CUSTOMER_NOT_REACHABLE",
    courier_remark: "Phone switched off, no answer at door",
    attempt_no: 1,
    attempted_at: "2026-12-29T03:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 799,
    customer: {
      name: "Asha Verma",
      phone: "9876543210",
      preferred_language: "en",
    },
    address: {
      line1: "42 Indiranagar",
      city: "Bengaluru",
      pincode: "560038",
    },
    items: [{ sku: "SKU1", name: "Earbuds", qty: 1 }],
    ...overrides,
  };
}

function makeHarness(options?: {
  initialNow?: Date;
  fetchFn?: typeof fetch;
  llm?: LlmProvider;
}) {
  let currentNow = options?.initialNow ?? new Date("2026-12-29T04:30:00Z");
  const store = new InMemoryOrchestratorStore();
  const rateStore = new InMemoryRateLimitStore();
  const writeStore = new InMemoryTmsWriteStore();

  const defaultFetch = vi.fn(async () =>
    jsonResponse({ items: [], next_page: null }),
  );

  const orchestrator = new NdrOrchestrator({
    store,
    createTmsClientForKey: (apiKey) =>
      createTmsClient({
        apiKey,
        rateLimiter: new TmsRateLimiter({
          store: rateStore,
          now: () => currentNow.getTime(),
          sleep: async () => {},
        }),
        writeStore,
        fetchFn: options?.fetchFn ?? (defaultFetch as unknown as typeof fetch),
        maxRetries: 1,
        baseBackoffMs: 1,
        now: () => currentNow.getTime(),
        sleep: async () => {},
        random: () => 0,
      }),
    llm:
      options?.llm ??
      ({
        providerName: "mock",
        modelName: "stub-gemini",
        async generate() {
          return {
            text: JSON.stringify({
              intent: "reattempt",
              language: "en",
              dayOffset: 1,
              date: null,
              slot: "morning",
              insistsNotOrdered: false,
            }),
            model: "stub-gemini",
            provider: "mock",
            inputTokens: 30,
            outputTokens: 15,
          };
        },
      } satisfies LlmProvider),
    secretForPii: "phase4-test-secret-123456",
    defaultTmsApiKey: "default-poll-key",
    reminderDelayMinutes: 60,
    handoverDelayMinutes: 60,
    now: () => currentNow,
  });

  return {
    store,
    writeStore,
    orchestrator,
    advanceMinutes: (mins: number) => {
      currentNow = new Date(currentNow.getTime() + mins * 60_000);
    },
  };
}

describe("Phase 4: protected /api/cron/tick & reminders/handover", () => {
  it("rejects unauthorized cron tick requests with 401", async () => {
    const { orchestrator } = makeHarness();
    const env = {
      NODE_ENV: "test",
      WEBHOOK_SECRET: "cron-secret-xyz",
    } as NodeJS.ProcessEnv;

    const noAuth = await handleCronTick(
      new Request("http://localhost/api/cron/tick", { method: "POST" }),
      () => orchestrator,
      env,
    );
    expect(noAuth.status).toBe(401);

    const wrongAuth = await handleCronTick(
      new Request("http://localhost/api/cron/tick", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-secret" },
      }),
      () => orchestrator,
      env,
    );
    expect(wrongAuth.status).toBe(401);
  });

  it("polls open NDRs, starts once per ndr_id, sends 1 reminder at 1h, and hands over at 2h", async () => {
    const ndr1 = makeNdr({ ndr_id: "NDR_1", awb: "AWB_1" });
    const ndr2 = makeNdr({ ndr_id: "NDR_2", awb: "AWB_2" });

    const fetchFn = vi.fn(async () =>
      jsonResponse({ items: [ndr1, ndr2], next_page: null }),
    );
    const { store, orchestrator, advanceMinutes } = makeHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const env = {
      NODE_ENV: "test",
      WEBHOOK_SECRET: "cron-secret-xyz",
    } as NodeJS.ProcessEnv;

    // Tick 1 (t=0): polls 2 NDRs -> starts 2 conversations
    const t1 = await handleCronTick(
      new Request("http://localhost/api/cron/tick", {
        method: "POST",
        headers: { "x-cron-secret": "cron-secret-xyz" },
      }),
      () => orchestrator,
      env,
    );
    expect(t1.status).toBe(200);
    const b1 = (await t1.json()) as {
      poll: { polledCount: number; startedCount: number; skippedExistingCount: number };
      timers: { remindersSent: number; handedOver: number };
    };
    expect(b1.poll).toEqual({
      polledCount: 2,
      startedCount: 2,
      skippedExistingCount: 0,
      suppressedOptOutCount: 0,
    });
    expect(b1.timers).toEqual({ remindersSent: 0, handedOver: 0 });

    // Tick 2 (t=+30m): polls same 2 NDRs -> skips both, no reminder yet
    advanceMinutes(30);
    const t2 = await handleCronTick(
      new Request("http://localhost/api/cron/tick", {
        method: "GET",
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
      () => orchestrator,
      env,
    );
    const b2 = (await t2.json()) as typeof b1;
    expect(b2.poll.startedCount).toBe(0);
    expect(b2.poll.skippedExistingCount).toBe(2);
    expect(b2.timers).toEqual({ remindersSent: 0, handedOver: 0 });

    // Tick 3 (t=+61m): sends 1 reminder each (total 2 reminders)
    advanceMinutes(31);
    const t3 = await handleCronTick(
      new Request("http://localhost/api/cron/tick", {
        method: "POST",
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
      () => orchestrator,
      env,
    );
    const b3 = (await t3.json()) as typeof b1;
    expect(b3.timers).toEqual({ remindersSent: 2, handedOver: 0 });
    expect(
      [...store.conversations.values()].every(
        (c) => c.status === "REMINDED" && c.reminderCount === 1,
      ),
    ).toBe(true);

    // Tick 4 (t=+122m): hands over both to HUMAN (no second reminder)
    advanceMinutes(61);
    const t4 = await handleCronTick(
      new Request("http://localhost/api/cron/tick", {
        method: "POST",
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
      () => orchestrator,
      env,
    );
    const b4 = (await t4.json()) as typeof b1;
    expect(b4.timers).toEqual({ remindersSent: 0, handedOver: 2 });
    expect(
      [...store.conversations.values()].every(
        (c) => c.status === "HANDED_OVER" && c.owner === "HUMAN",
      ),
    ).toBe(true);
  });
});

describe("Phase 4: webhook receiver deduplicated with polling", () => {
  it("authenticates webhook, creates conversation on ndr.created, and deduplicates with polling", async () => {
    const ndr = makeNdr({ ndr_id: "NDR_WH_1", awb: "AWB_WH_1" });
    const fetchFn = vi.fn(async () =>
      jsonResponse({ items: [ndr], next_page: null }),
    );

    const { store, orchestrator } = makeHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const env = {
      NODE_ENV: "test",
      WEBHOOK_SECRET: "wh-secret-123",
    } as NodeJS.ProcessEnv;

    // Unauthorized rejected
    const badRes = await handleTmsWebhook(
      new Request("http://localhost/api/webhooks/tms", {
        method: "POST",
        body: JSON.stringify({ event: "ndr.created", data: ndr }),
      }),
      () => orchestrator,
      env,
    );
    expect(badRes.status).toBe(401);

    // Valid webhook arrives first
    const whRes1 = await handleTmsWebhook(
      new Request("http://localhost/api/webhooks/tms?secret=wh-secret-123", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "ndr.created", data: ndr }),
      }),
      () => orchestrator,
      env,
    );
    expect(whRes1.status).toBe(200);
    const whBody1 = (await whRes1.json()) as {
      conversation_id: string;
      deduped: boolean;
    };
    expect(whBody1.deduped).toBe(false);
    expect(store.conversations.size).toBe(1);

    // Polling runs next and sees the same ndr_id -> MUST NOT create duplicate
    const pollRes = await orchestrator.pollOpenNdrs();
    expect(pollRes.startedCount).toBe(0);
    expect(pollRes.skippedExistingCount).toBe(1);
    expect(store.conversations.size).toBe(1);

    // Duplicate webhook arrives -> deduped: true, still 1 opening message
    const whRes2 = await handleTmsWebhook(
      new Request("http://localhost/api/webhooks/tms", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": "wh-secret-123",
        },
        body: JSON.stringify({ event: "ndr.created", data: ndr }),
      }),
      () => orchestrator,
      env,
    );
    const whBody2 = (await whRes2.json()) as { deduped: boolean };
    expect(whBody2.deduped).toBe(true);
    expect(store.messages).toHaveLength(1);
  });
});

describe("Phase 4: unguessable chat link API", () => {
  it("generates unguessable tokens, hides PII on GET, and processes customer replies on POST", async () => {
    const ndr = makeNdr({ ndr_id: "NDR_CHAT_1", awb: "AWB_CHAT_1" });
    const fetchFn = vi.fn(async () => jsonResponse({ ok: true }));
    const { store, orchestrator } = makeHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const started = await orchestrator.startConversationFromNdr({
      ndr,
      source: "TMS_WEBHOOK",
    });
    const conv = await store.findConversationById(started.conversation_id);
    expect(conv?.accessToken.length).toBeGreaterThanOrEqual(24);

    // Unknown token -> 404
    const notFound = await handleGetChat("nonexistent-token-1234", store);
    expect(notFound.status).toBe(404);

    // GET chat payload -> no phone, no address, no apiKey
    const getRes = await handleGetChat(conv!.accessToken, store);
    expect(getRes.status).toBe(200);
    const payload = (await getRes.json()) as PublicChatPayload;
    expect(payload.awb).toBe("AWB_CHAT_1");
    expect(payload.customerFirstName).toBe("Asha");
    expect(payload.messages).toHaveLength(1);
    expect(JSON.stringify(payload)).not.toContain("9876543210");
    expect(JSON.stringify(payload)).not.toContain("560038");

    // POST customer reply -> proposes reattempt
    const post1 = await handlePostChatMessage(
      new Request(`http://localhost/api/chat/${conv!.accessToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Deliver tomorrow morning please" }),
      }),
      conv!.accessToken,
      store,
      () => orchestrator,
    );
    expect(post1.status).toBe(200);
    const after1 = (await post1.json()) as PublicChatPayload;
    expect(after1.status).toBe("AWAITING_CONFIRMATION");
    expect(after1.messages).toHaveLength(3);

    // POST confirmation -> resolves and executes TMS write
    const post2 = await handlePostChatMessage(
      new Request(`http://localhost/api/chat/${conv!.accessToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Yes, correct" }),
      }),
      conv!.accessToken,
      store,
      () => orchestrator,
    );
    expect(post2.status).toBe(200);
    const after2 = (await post2.json()) as PublicChatPayload;
    expect(after2.status).toBe("RESOLVED");
    expect(after2.closed).toBe(true);
    expect(after2.messages).toHaveLength(5);
  });
});
