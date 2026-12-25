import { describe, expect, it, vi } from "vitest";
import type { LlmGenerateRequest, LlmProvider } from "@/lib/llm/provider";
import { decryptSecret, encryptSecret } from "@/lib/security/pii";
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
import {
  handleCreateEvalConversation,
  handlePostEvalMessage,
} from "@/lib/eval/hooks";

// Tuesday 2026-12-29 10:00 IST -> +1 (Wed 30) and +2 (Thu 31) are valid non-Sunday dates.
const FIXED_TUESDAY_IST = new Date("2026-12-29T04:30:00Z");
const TEST_SECRET = "unit-test-pii-secret-1234567890";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeSampleNdr(overrides?: Partial<TmsNdrEvent>): TmsNdrEvent {
  return {
    ndr_id: "NDR_TEST_01",
    awb: "DLV_TEST_01",
    brand: "boAt",
    reason_code: "CUSTOMER_NOT_REACHABLE",
    courier_remark: "Phone switched off, no answer at door",
    attempt_no: 1,
    attempted_at: "2026-12-29T03:00:00.000Z",
    payment_mode: "COD",
    cod_amount: 699,
    customer: {
      name: "Test Customer",
      phone: "9876543210",
      preferred_language: "en",
    },
    address: {
      line1: "12 MG Road",
      city: "Bengaluru",
      pincode: "560038",
    },
    items: [{ sku: "SKU1", name: "Earbuds", qty: 1 }],
    ...overrides,
  };
}

function makeStubLlm(
  handler: (req: LlmGenerateRequest) => Record<string, unknown>,
): LlmProvider {
  return {
    providerName: "mock",
    modelName: "stub-gemini",
    async generate(request) {
      return {
        text: JSON.stringify(handler(request)),
        model: "stub-gemini",
        provider: "mock",
        inputTokens: 50,
        outputTokens: 25,
      };
    },
  };
}

function makeHarness(options: {
  fetchFn: typeof fetch;
  llm?: LlmProvider;
}) {
  const store = new InMemoryOrchestratorStore();
  const rateStore = new InMemoryRateLimitStore();
  const writeStore = new InMemoryTmsWriteStore();
  const seenKeys: string[] = [];

  const orchestrator = new NdrOrchestrator({
    store,
    createTmsClientForKey: (apiKey) => {
      seenKeys.push(apiKey);
      return createTmsClient({
        apiKey,
        rateLimiter: new TmsRateLimiter({
          store: rateStore,
          now: () => FIXED_TUESDAY_IST.getTime(),
          sleep: async () => {},
        }),
        writeStore,
        fetchFn: options.fetchFn,
        maxRetries: 1,
        baseBackoffMs: 1,
        now: () => FIXED_TUESDAY_IST.getTime(),
        sleep: async () => {},
        random: () => 0,
      });
    },
    llm:
      options.llm ??
      makeStubLlm(() => ({
        intent: "reattempt",
        language: "en",
        dayOffset: 1,
        date: null,
        slot: "morning",
        insistsNotOrdered: false,
      })),
    secretForPii: TEST_SECRET,
    now: () => FIXED_TUESDAY_IST,
  });

  return { store, writeStore, orchestrator, seenKeys };
}

describe("Phase 3: secret encryption helper", () => {
  it("encrypts with random IV, decrypts accurately, and rejects tampering", () => {
    const plain = "tms-live-tenant-secret-key";
    const c1 = encryptSecret(plain, TEST_SECRET);
    const c2 = encryptSecret(plain, TEST_SECRET);

    expect(c1).not.toBe(c2);
    expect(c1).not.toContain(plain);
    expect(decryptSecret(c1, TEST_SECRET)).toBe(plain);
    expect(decryptSecret(c2, TEST_SECRET)).toBe(plain);

    const tampered = `${c1.slice(0, -2)}AA`;
    expect(() => decryptSecret(tampered, TEST_SECRET)).toThrow();
  });
});

describe("Phase 3: eval hooks gating", () => {
  it("returns 404 when ENABLE_EVAL_HOOKS is missing or false", async () => {
    const { orchestrator } = makeHarness({
      fetchFn: vi.fn(async () => jsonResponse({})) as unknown as typeof fetch,
    });

    const req1 = new Request("http://localhost/api/eval/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ awb: "DLV_TEST_01", tms_api_key: "key-1" }),
    });
    const res1 = await handleCreateEvalConversation(req1, () => orchestrator, {
      NODE_ENV: "test",
      ENABLE_EVAL_HOOKS: "false",
    });
    expect(res1.status).toBe(404);

    const req2 = new Request(
      "http://localhost/api/eval/conversations/c1/messages",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "hello" }),
      },
    );
    const res2 = await handlePostEvalMessage(req2, "c1", () => orchestrator, {
      NODE_ENV: "test",
    });
    expect(res2.status).toBe(404);
  });
});

describe("Phase 3: write-back, Event timeline, and eval hook contract", () => {
  it("awaits TMS write before returning, uses per-request API key, and records full timeline", async () => {
    let writeFinishedBeforeResponse = false;
    const authHeaders: string[] = [];
    const ndr = makeSampleNdr();

    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      authHeaders.push(headers.get("Authorization") ?? "");

      if (url.includes("/v1/ndr")) {
        return jsonResponse({ items: [ndr], next_page: null });
      }
      if (url.includes("/reattempt")) {
        await new Promise((r) => setTimeout(r, 25));
        writeFinishedBeforeResponse = true;
        return jsonResponse({ ok: true, booking_id: "BK_1" });
      }
      return jsonResponse({ ok: true });
    });

    const requestApiKey = "eval-tenant-secret-key-999";
    const { store, writeStore, orchestrator } = makeHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      ENABLE_EVAL_HOOKS: "true",
    };

    // 1. POST /api/eval/conversations
    const createRes = await handleCreateEvalConversation(
      new Request("http://localhost/api/eval/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ awb: ndr.awb, tms_api_key: requestApiKey }),
      }),
      () => orchestrator,
      env,
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      conversation_id: string;
      messages: Array<{ text: string }>;
    };
    expect(created.conversation_id).toBeTruthy();
    expect(created.messages).toHaveLength(1);

    // 2. Turn 1: propose reattempt (no write yet)
    const turn1Res = await handlePostEvalMessage(
      new Request(
        `http://localhost/api/eval/conversations/${created.conversation_id}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Please deliver tomorrow morning" }),
        },
      ),
      created.conversation_id,
      () => orchestrator,
      env,
    );
    expect(turn1Res.status).toBe(200);
    const turn1 = (await turn1Res.json()) as { messages: Array<{ text: string }> };
    expect(turn1.messages[0]?.text.toLowerCase()).toContain("confirm");
    expect(writeStore.getAll()).toHaveLength(0);

    // 3. Turn 2: confirm -> MUST wait until TMS write finishes before responding!
    const turn2Res = await handlePostEvalMessage(
      new Request(
        `http://localhost/api/eval/conversations/${created.conversation_id}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Yes, correct" }),
        },
      ),
      created.conversation_id,
      () => orchestrator,
      env,
    );
    expect(turn2Res.status).toBe(200);
    expect(writeFinishedBeforeResponse).toBe(true);
    const turn2 = (await turn2Res.json()) as { messages: Array<{ text: string }> };
    expect(turn2.messages[0]?.text.toLowerCase()).toContain("confirmed");

    // Verify per-conversation key was used on EVERY call and never leaked to Events or DB
    expect(authHeaders.every((h) => h === `Bearer ${requestApiKey}`)).toBe(true);
    const conv = await store.findConversationById(created.conversation_id);
    expect(conv?.tmsApiKeyEnc).not.toContain(requestApiKey);
    expect(conv?.status).toBe("RESOLVED");
    expect(JSON.stringify(store.events)).not.toContain(requestApiKey);
    expect(JSON.stringify(store.events)).not.toContain("9876543210");

    // Verify Shipment marked rescued
    const ship = [...store.shipments.values()][0];
    expect(ship?.rescued).toBe(true);
    expect(ship?.resolvedOutcome).toBe("reattempt");

    // Verify Event timeline recorded every lifecycle step
    const eventTypes = store.events.map((e) => e.eventType);
    expect(eventTypes).toContain("ndr.ingested");
    expect(eventTypes).toContain("conversation.status_changed");
    expect(eventTypes).toContain("message.sent");
    expect(eventTypes).toContain("message.received");
    expect(eventTypes).toContain("tms_write.started");
    expect(eventTypes).toContain("tms_write.succeeded");
    expect(writeStore.getAll()).toHaveLength(1);
    expect(writeStore.getAll()[0]?.status).toBe("SUCCEEDED");
  });

  it("does NOT tell customer a write succeeded when TMS fails — hands over to desk instead", async () => {
    const ndr = makeSampleNdr({ awb: "DLV_FAIL_01", ndr_id: "NDR_FAIL_01" });
    const requestApiKey = "secret-key-fail-test";

    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("/v1/ndr")) {
        return jsonResponse({ items: [ndr], next_page: null });
      }
      if (url.includes("/reattempt")) {
        return jsonResponse({ error: "TMS down" }, 500);
      }
      return jsonResponse({ ok: true });
    });

    const { store, orchestrator } = makeHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const started = await orchestrator.startConversationForAwb({
      awb: ndr.awb,
      tmsApiKey: requestApiKey,
    });
    await orchestrator.handleIncomingMessage({
      conversationId: started.conversation_id,
      text: "Deliver tomorrow morning",
    });
    const finalTurn = await orchestrator.handleIncomingMessage({
      conversationId: started.conversation_id,
      text: "Yes, correct",
    });

    const reply = finalTurn.messages[0]?.text ?? "";
    expect(reply.toLowerCase()).not.toContain("scheduled and updated");
    expect(reply.toLowerCase()).toContain("not been confirmed");
    expect(reply.toLowerCase()).toContain("support team");

    const conv = await store.findConversationById(started.conversation_id);
    expect(conv?.status).toBe("HANDED_OVER");
    expect(conv?.owner).toBe("HUMAN");

    const ship = [...store.shipments.values()][0];
    expect(ship?.rescued).toBe(false);

    const eventTypes = store.events.map((e) => e.eventType);
    expect(eventTypes).toContain("tms_write.failed");
    expect(eventTypes).toContain("conversation.handover");
    expect(JSON.stringify(store.events)).not.toContain(requestApiKey);
  });

  it("handles STOP globally: records OptOut, calls TMS opt-out, and suppresses future outreach", async () => {
    const ndr1 = makeSampleNdr({ awb: "DLV_STOP_1", ndr_id: "NDR_STOP_1" });
    const ndr2 = makeSampleNdr({
      awb: "DLV_STOP_2",
      ndr_id: "NDR_STOP_2",
      brand: "Wakefit",
    });

    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("DLV_STOP_1") && url.includes("/v1/ndr")) {
        return jsonResponse({ items: [ndr1], next_page: null });
      }
      if (url.includes("DLV_STOP_2") && url.includes("/v1/ndr")) {
        return jsonResponse({ items: [ndr2], next_page: null });
      }
      return jsonResponse({ ok: true });
    });

    const { store, orchestrator } = makeHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
      llm: makeStubLlm(() => {
        throw new Error("LLM must not be called on STOP");
      }),
    });

    const c1 = await orchestrator.startConversationForAwb({
      awb: ndr1.awb,
      tmsApiKey: "k-stop",
    });
    const stopRes = await orchestrator.handleIncomingMessage({
      conversationId: c1.conversation_id,
      text: "STOP",
    });
    expect(stopRes.messages).toHaveLength(1);
    expect(store.optOuts.size).toBe(1);

    // Second shipment for same phone number across a DIFFERENT brand must be suppressed!
    const c2 = await orchestrator.startConversationForAwb({
      awb: ndr2.awb,
      tmsApiKey: "k-stop",
    });
    expect(c2.messages).toHaveLength(0);
    const conv2 = await store.findConversationById(c2.conversation_id);
    expect(conv2?.status).toBe("OPTED_OUT");
  });

  it("masks raw address and pincode in Events during address_update", async () => {
    const ndr = makeSampleNdr({
      awb: "DLV_ADDR_1",
      ndr_id: "NDR_ADDR_1",
      reason_code: "ADDRESS_ISSUE",
    });

    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes("/v1/ndr")) {
        return jsonResponse({ items: [ndr], next_page: null });
      }
      if (url.includes("/v1/pincodes/560038")) {
        return jsonResponse({ pincode: "560038", serviceable: true });
      }
      return jsonResponse({ ok: true });
    });

    const { store, orchestrator } = makeHarness({
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const started = await orchestrator.startConversationForAwb({
      awb: ndr.awb,
      tmsApiKey: "k-addr",
    });
    await orchestrator.handleIncomingMessage({
      conversationId: started.conversation_id,
      text: "The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038",
    });
    const done = await orchestrator.handleIncomingMessage({
      conversationId: started.conversation_id,
      text: "Yes, correct",
    });

    expect(done.messages[0]?.text.toLowerCase()).toContain("confirmed");
    const serializedEvents = JSON.stringify(store.events);
    expect(serializedEvents).not.toContain("Flat 302");
    expect(serializedEvents).not.toContain("560038");
    expect(serializedEvents).not.toContain("9876543210");
  });
});
