import { describe, expect, it, vi } from "vitest";
import {
  createOpsSessionToken,
  isOpsRequestAuthorized,
  verifyOpsSessionToken,
} from "@/lib/ops/auth";
import { computeMedian, computeOpsMetrics } from "@/lib/ops/metrics";
import {
  handleGetOpsConversation,
  handleListOpsConversations,
  handleOpsAgentMessage,
  handleOpsLogin,
  handleOpsLogout,
  handleOpsRelease,
  handleOpsTakeover,
} from "@/lib/ops/handlers";
import {
  maskPhoneDisplay,
  maskPincodeDisplay,
  type OpsConversationDetail,
  type OpsConversationListResponse,
  type OpsFilters,
  type OpsRepository,
} from "@/lib/ops/repository";
import {
  InMemoryOrchestratorStore,
  NdrOrchestrator,
} from "@/lib/orchestrator";
import {
  InMemoryRateLimitStore,
  InMemoryTmsWriteStore,
  TmsRateLimiter,
  createTmsClient,
  type TmsNdrEvent,
} from "@/lib/tms";
import type { LlmProvider } from "@/lib/llm/provider";

const OPS_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: "test",
  OPS_API_KEY: "ops-super-secret-2026",
  PHONE_HASH_SECRET: "pii-salt-2026",
  REMINDER_DELAY_MINUTES: "60",
  HANDOVER_DELAY_MINUTES: "60",
};

function makeFakeRepo(): OpsRepository & { lastFilters: OpsFilters | null } {
  const detail: OpsConversationDetail = {
    id: "conv_1",
    awb: "DLV_OPS_1",
    ndrId: "NDR_OPS_1",
    brand: "boAt",
    reasonCode: "CUSTOMER_NOT_REACHABLE",
    courierRemark: "Phone switched off",
    language: "en",
    status: "ACTIVE",
    owner: "BOT",
    assignedAgent: null,
    customerFirstName: "Asha",
    maskedPhone: maskPhoneDisplay("9876543210"),
    addressCity: "Bengaluru",
    maskedPincode: maskPincodeDisplay("560038"),
    codAmount: 699,
    paymentMode: "COD",
    rescued: false,
    resolvedOutcome: null,
    attemptedAt: "2026-12-29T03:00:00.000Z",
    firstMessagedAt: "2026-12-29T03:05:00.000Z",
    handedOverAt: null,
    resolvedAt: null,
    llmCostInr: 0.02,
    messages: [],
    events: [],
    tmsWrites: [],
  };

  const repo: OpsRepository & { lastFilters: OpsFilters | null } = {
    lastFilters: null,
    async listConversations(filters) {
      repo.lastFilters = filters;
      const response: OpsConversationListResponse = {
        items: [
          {
            id: detail.id,
            awb: detail.awb,
            ndrId: detail.ndrId,
            brand: detail.brand,
            reasonCode: detail.reasonCode,
            courierRemark: detail.courierRemark,
            language: detail.language,
            status: detail.status,
            owner: detail.owner,
            assignedAgent: detail.assignedAgent,
            maskedPhone: detail.maskedPhone,
            maskedCity: detail.addressCity,
            codAmount: detail.codAmount,
            paymentMode: detail.paymentMode,
            rescued: detail.rescued,
            resolvedOutcome: detail.resolvedOutcome,
            firstMessagedAt: detail.firstMessagedAt,
            lastMessageAt: null,
            attemptedAt: detail.attemptedAt,
            resolvedAt: detail.resolvedAt,
            llmCostInr: detail.llmCostInr,
          },
        ],
        metrics: computeOpsMetrics([
          {
            status: detail.status,
            owner: detail.owner,
            firstMessagedAt: new Date(detail.firstMessagedAt!),
            attemptedAt: new Date(detail.attemptedAt),
            resolvedAt: null,
            rescued: false,
            llmCostMicroInr: 20_000,
          },
        ]),
        brands: ["boAt"],
      };
      return response;
    },
    async getConversationDetail(id) {
      return id === detail.id ? { ...detail } : null;
    },
    async takeoverConversation({ id, agentName, now }) {
      if (id !== detail.id) return null;
      detail.owner = "HUMAN";
      detail.assignedAgent = agentName;
      detail.status = "HANDED_OVER";
      detail.handedOverAt = now.toISOString();
      return { ...detail };
    },
    async releaseConversation({ id }) {
      if (id !== detail.id) return null;
      detail.owner = "BOT";
      detail.assignedAgent = null;
      detail.status = "ACTIVE";
      return { ...detail };
    },
    async sendAgentMessage({ id, agentName, text, now }) {
      if (id !== detail.id) return null;
      detail.owner = "HUMAN";
      detail.assignedAgent = agentName;
      detail.messages.push({
        id: `m_${detail.messages.length + 1}`,
        role: "AGENT",
        content: text,
        language: detail.language,
        intent: "agent_reply",
        createdAt: now.toISOString(),
      });
      return { ...detail };
    },
  };

  return repo;
}

describe("Phase 5: ops authentication & session cookies", () => {
  it("logs in with OPS_API_KEY, sets HttpOnly session cookie, and rejects bad passwords", async () => {
    const badRes = await handleOpsLogin(
      new Request("http://localhost/api/ops/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "wrong" }),
      }),
      OPS_ENV,
    );
    expect(badRes.status).toBe(401);

    const okRes = await handleOpsLogin(
      new Request("http://localhost/api/ops/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "ops-super-secret-2026" }),
      }),
      OPS_ENV,
    );
    expect(okRes.status).toBe(200);
    const setCookie = okRes.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("ndr_ops_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).not.toContain("ops-super-secret-2026");

    const cookiePair = setCookie.split(";")[0] ?? "";
    const authedReq = new Request("http://localhost/api/ops/conversations", {
      headers: { Cookie: cookiePair },
    });
    expect(isOpsRequestAuthorized(authedReq, OPS_ENV)).toBe(true);

    const logoutRes = await handleOpsLogout(OPS_ENV);
    expect(logoutRes.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("rejects tampered or expired session tokens and supports Bearer header", () => {
    const now = 1_700_000_000_000;
    const token = createOpsSessionToken(OPS_ENV, now);
    expect(token).toBeTruthy();
    expect(verifyOpsSessionToken(token, OPS_ENV, now + 1000)).toBe(true);
    expect(verifyOpsSessionToken(`${token}x`, OPS_ENV, now + 1000)).toBe(false);
    expect(
      verifyOpsSessionToken(token, OPS_ENV, now + 13 * 60 * 60 * 1000),
    ).toBe(false);

    const bearerReq = new Request("http://localhost/api/ops/conversations", {
      headers: { Authorization: "Bearer ops-super-secret-2026" },
    });
    expect(isOpsRequestAuthorized(bearerReq, OPS_ENV)).toBe(true);
  });
});

describe("Phase 5: ops metrics & PII masking", () => {
  it("computes contacted, resolved, rescued %, median time to resolve, and cost", () => {
    expect(computeMedian([])).toBeNull();
    expect(computeMedian([30, 10, 20])).toBe(20);
    expect(computeMedian([10, 20, 30, 40])).toBe(25);

    const base = Date.parse("2026-12-29T04:00:00Z");
    const metrics = computeOpsMetrics([
      {
        status: "RESOLVED",
        owner: "BOT",
        firstMessagedAt: new Date(base + 5 * 60_000),
        attemptedAt: new Date(base),
        resolvedAt: new Date(base + 20 * 60_000),
        rescued: true,
        llmCostMicroInr: 100_000,
      },
      {
        status: "RESOLVED",
        owner: "BOT",
        firstMessagedAt: new Date(base + 5 * 60_000),
        attemptedAt: new Date(base),
        resolvedAt: new Date(base + 40 * 60_000),
        rescued: true,
        llmCostMicroInr: 200_000,
      },
      {
        status: "RESOLVED",
        owner: "BOT",
        firstMessagedAt: new Date(base + 5 * 60_000),
        attemptedAt: new Date(base),
        resolvedAt: new Date(base + 60 * 60_000),
        rescued: false, // RTO
        llmCostMicroInr: 100_000,
      },
      {
        status: "ACTIVE",
        owner: "BOT",
        firstMessagedAt: new Date(base + 5 * 60_000),
        attemptedAt: new Date(base),
        resolvedAt: null,
        rescued: false,
        llmCostMicroInr: 0,
      },
      {
        status: "OPTED_OUT",
        owner: "BOT",
        firstMessagedAt: null,
        attemptedAt: new Date(base),
        resolvedAt: null,
        rescued: false,
        llmCostMicroInr: 0,
      },
    ]);

    expect(metrics.total).toBe(5);
    expect(metrics.contacted).toBe(4);
    expect(metrics.resolved).toBe(3);
    expect(metrics.rescuedCount).toBe(2);
    expect(metrics.rescuedPct).toBe(50);
    expect(metrics.medianTimeToResolveMinutes).toBe(40);
    expect(metrics.avgCostPerRescuedInr).toBe(0.2);
    expect(metrics.optedOutCount).toBe(1);
  });

  it("masks phone numbers and pincodes for ops lists", () => {
    expect(maskPhoneDisplay("9876543210")).toBe("••••••3210");
    expect(maskPhoneDisplay("3210")).toBe("••••••3210");
    expect(maskPincodeDisplay("560038")).toBe("56••••");
  });
});

describe("Phase 5: ops API handlers & filters", () => {
  it("gates all endpoints and applies status, reason, brand, and language filters", async () => {
    const repo = makeFakeRepo();

    const unauth = await handleListOpsConversations(
      new Request("http://localhost/api/ops/conversations"),
      repo,
      OPS_ENV,
    );
    expect(unauth.status).toBe(401);

    const authHeaders = { "x-ops-key": "ops-super-secret-2026" };
    const listRes = await handleListOpsConversations(
      new Request(
        "http://localhost/api/ops/conversations?status=ACTIVE&reason=CUSTOMER_NOT_REACHABLE&brand=boAt&language=en&search=DLV",
        { headers: authHeaders },
      ),
      repo,
      OPS_ENV,
    );
    expect(listRes.status).toBe(200);
    expect(repo.lastFilters).toEqual({
      status: "ACTIVE",
      reason: "CUSTOMER_NOT_REACHABLE",
      brand: "boAt",
      language: "en",
      search: "DLV",
    });

    const detailRes = await handleGetOpsConversation(
      new Request("http://localhost/api/ops/conversations/conv_1", {
        headers: authHeaders,
      }),
      "conv_1",
      repo,
      OPS_ENV,
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(JSON.stringify(detailJson)).not.toContain("9876543210");

    const takeRes = await handleOpsTakeover(
      new Request("http://localhost/api/ops/conversations/conv_1/takeover", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ agentName: "Fatima" }),
      }),
      "conv_1",
      repo,
      OPS_ENV,
    );
    const takeJson = (await takeRes.json()) as OpsConversationDetail;
    expect(takeJson.owner).toBe("HUMAN");
    expect(takeJson.status).toBe("HANDED_OVER");

    const msgRes = await handleOpsAgentMessage(
      new Request("http://localhost/api/ops/conversations/conv_1/messages", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Hi, Fatima here to help!", agentName: "Fatima" }),
      }),
      "conv_1",
      repo,
      OPS_ENV,
    );
    const msgJson = (await msgRes.json()) as OpsConversationDetail;
    expect(msgJson.messages).toHaveLength(1);
    expect(msgJson.messages[0]?.role).toBe("AGENT");

    const relRes = await handleOpsRelease(
      new Request("http://localhost/api/ops/conversations/conv_1/release", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ agentName: "Fatima" }),
      }),
      "conv_1",
      repo,
      OPS_ENV,
    );
    const relJson = (await relRes.json()) as OpsConversationDetail;
    expect(relJson.owner).toBe("BOT");
    expect(relJson.status).toBe("ACTIVE");
  });
});

describe("Phase 5: human takeover stops the bot in orchestrator", () => {
  it("silences the bot while owner=HUMAN and resumes after release to BOT", async () => {
    const store = new InMemoryOrchestratorStore();
    const llmGenerate = vi.fn(async () => ({
      text: JSON.stringify({
        intent: "reattempt",
        language: "en",
        dayOffset: 1,
        date: null,
        slot: "morning",
        insistsNotOrdered: false,
      }),
      model: "stub-gemini",
      provider: "mock" as const,
      inputTokens: 20,
      outputTokens: 10,
    }));

    const llm: LlmProvider = {
      providerName: "mock",
      modelName: "stub-gemini",
      generate: llmGenerate,
    };

    const orchestrator = new NdrOrchestrator({
      store,
      createTmsClientForKey: (apiKey) =>
        createTmsClient({
          apiKey,
          rateLimiter: new TmsRateLimiter({
            store: new InMemoryRateLimitStore(),
            sleep: async () => {},
          }),
          writeStore: new InMemoryTmsWriteStore(),
          fetchFn: vi.fn(async () =>
            new Response(JSON.stringify({ ok: true }), { status: 200 }),
          ) as unknown as typeof fetch,
          sleep: async () => {},
        }),
      llm,
      secretForPii: "ops-takeover-secret",
      defaultTmsApiKey: "tms-key",
    });

    const ndr: TmsNdrEvent = {
      ndr_id: "NDR_TO_1",
      awb: "AWB_TO_1",
      brand: "boAt",
      reason_code: "CUSTOMER_NOT_REACHABLE",
      courier_remark: "No answer",
      attempt_no: 1,
      attempted_at: "2026-12-29T03:00:00.000Z",
      payment_mode: "COD",
      cod_amount: 599,
      customer: { name: "Riya", phone: "9123456789", preferred_language: "en" },
      address: { line1: "10 Park St", city: "Mumbai", pincode: "400001" },
      items: [],
    };

    const started = await orchestrator.startConversationFromNdr({
      ndr,
      source: "TMS_WEBHOOK",
    });

    // Human agent takes over -> bot must STOP
    await store.updateConversation(started.conversation_id, {
      owner: "HUMAN",
      status: "HANDED_OVER",
    });

    const whileHuman = await orchestrator.handleIncomingMessage({
      conversationId: started.conversation_id,
      text: "Please deliver tomorrow morning",
    });
    expect(whileHuman.messages).toHaveLength(0);
    expect(llmGenerate).not.toHaveBeenCalled();

    // Message MUST still be saved for the human agent
    const msgs = await store.listMessages(started.conversation_id);
    expect(msgs.some((m) => m.role === "CUSTOMER")).toBe(true);

    // Release back to BOT -> bot responds again
    await store.updateConversation(started.conversation_id, {
      owner: "BOT",
      status: "ACTIVE",
    });

    const afterRelease = await orchestrator.handleIncomingMessage({
      conversationId: started.conversation_id,
      text: "Please deliver tomorrow morning",
    });
    expect(afterRelease.messages).toHaveLength(1);
    expect(llmGenerate).toHaveBeenCalledTimes(1);
  });
});
