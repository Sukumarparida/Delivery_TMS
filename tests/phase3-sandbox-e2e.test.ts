import { describe, expect, it } from "vitest";
import { getAllowedDeliveryDates } from "@/lib/agent";
import {
  InMemoryOrchestratorStore,
  NdrOrchestrator,
} from "@/lib/orchestrator";
import {
  InMemoryRateLimitStore,
  InMemoryTmsWriteStore,
  TmsRateLimiter,
  createTmsClient,
} from "@/lib/tms";
import type { LlmProvider } from "@/lib/llm/provider";

const RUN_SANDBOX_E2E = process.env.RUN_SANDBOX_E2E === "true";
const SANDBOX_BASE_URL =
  process.env.TMS_BASE_URL ?? "https://d2fx6o52qv8n2b.cloudfront.net";

describe("Phase 3: live sandbox E2E using POST /v1/sandbox/ndr", () => {
  it.skipIf(!RUN_SANDBOX_E2E)(
    "creates a fresh sandbox NDR, runs conversation + confirmation, writes back to TMS, and verifies shipment",
    async () => {
      // 1. Obtain an isolated sandbox tenant API key (never logged)
      const tenantRes = await fetch(`${SANDBOX_BASE_URL}/v1/sandbox/tenants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: `ndr-rescue-e2e-${Date.now()}` }),
      });
      expect(tenantRes.ok).toBe(true);
      const tenantData = (await tenantRes.json()) as {
        api_key?: string;
        key?: string;
        token?: string;
      };
      const apiKey = tenantData.api_key ?? tenantData.key ?? tenantData.token ?? "";
      expect(apiKey.length).toBeGreaterThan(5);

      // 2. Create a fresh NDR in the sandbox using POST /v1/sandbox/ndr
      const ndrRes = await fetch(`${SANDBOX_BASE_URL}/v1/sandbox/ndr`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          reason_code: "CUSTOMER_NOT_REACHABLE",
          language: "en",
          customer_name: "E2E Test Customer",
        }),
      });
      expect(ndrRes.ok).toBe(true);
      const createdNdr = (await ndrRes.json()) as {
        awb: string;
        ndr_id: string;
      };
      expect(createdNdr.awb).toBeTruthy();

      // 3. Pick a guaranteed allowed IST delivery date (not Sunday)
      const allowedDates = getAllowedDeliveryDates();
      const targetDate = allowedDates[allowedDates.length - 1]!.date;

      const stubLlm: LlmProvider = {
        providerName: "mock",
        modelName: "e2e-classifier",
        async generate() {
          return {
            text: JSON.stringify({
              intent: "reattempt",
              language: "en",
              dayOffset: null,
              date: targetDate,
              slot: "evening",
              insistsNotOrdered: false,
            }),
            model: "e2e-classifier",
            provider: "mock",
            inputTokens: 20,
            outputTokens: 15,
          };
        },
      };

      const store = new InMemoryOrchestratorStore();
      const rateStore = new InMemoryRateLimitStore();
      const writeStore = new InMemoryTmsWriteStore();
      const tmsClient = createTmsClient({
        apiKey,
        baseUrl: SANDBOX_BASE_URL,
        rateLimiter: new TmsRateLimiter({ store: rateStore }),
        writeStore,
        maxRetries: 4,
        baseBackoffMs: 500,
      });

      const orchestrator = new NdrOrchestrator({
        store,
        createTmsClientForKey: () => tmsClient,
        llm: stubLlm,
        secretForPii: "e2e-ephemeral-secret",
      });

      // 4. Start conversation for the fresh NDR
      const started = await orchestrator.startConversationForAwb({
        awb: createdNdr.awb,
        tmsApiKey: apiKey,
      });
      expect(started.messages).toHaveLength(1);

      // 5. Propose reattempt date + slot
      const turn1 = await orchestrator.handleIncomingMessage({
        conversationId: started.conversation_id,
        text: `Please deliver on ${targetDate} in the evening`,
      });
      expect(turn1.messages[0]?.text.toLowerCase()).toContain("confirm");

      // 6. Confirm -> triggers real TMS write-back (with Idempotency-Key + retries!)
      const turn2 = await orchestrator.handleIncomingMessage({
        conversationId: started.conversation_id,
        text: "Yes, correct",
      });
      expect(turn2.messages[0]?.text.toLowerCase()).toContain("confirmed");

      // 7. Verify write succeeded in TmsWrite, Shipment, Event timeline, and live sandbox GET
      const writes = writeStore.getAll();
      expect(writes).toHaveLength(1);
      expect(writes[0]?.status).toBe("SUCCEEDED");

      const shipment = await tmsClient.getShipment(createdNdr.awb);
      expect(JSON.stringify(shipment).toLowerCase()).toContain("reattempt");

      const eventTypes = store.events.map((e) => e.eventType);
      expect(eventTypes).toContain("ndr.ingested");
      expect(eventTypes).toContain("tms_write.started");
      expect(eventTypes).toContain("tms_write.succeeded");
      expect(JSON.stringify(store.events)).not.toContain(apiKey);
    },
    60_000,
  );
});
