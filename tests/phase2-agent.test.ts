import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { LlmGenerateRequest, LlmProvider } from "@/lib/llm/provider";
import {
  createInitialAgentState,
  createOpeningTurn,
  getAllowedDeliveryDates,
  getIstDateString,
  maskForLlmAndLogs,
  parseAddress,
  processCustomerTurn,
  resolveDayOffset,
  validateDeliveryDate,
  type AgentShipmentContext,
} from "@/lib/agent";

// Fixed IST date: Friday 2026-12-25 10:00 IST (2026-12-25T04:30:00Z)
// Allowed offsets: +0 Fri (25), +1 Sat (26), +2 Sun (27 - BLOCKED!), +3 Mon (28)
const FIXED_FRIDAY_IST = new Date("2026-12-25T04:30:00Z");

// Fixed IST date: Tuesday 2026-12-29 10:00 IST (2026-12-29T04:30:00Z)
// Allowed offsets: +0 Tue (29), +1 Wed (30), +2 Thu (31), +3 Fri (2027-01-01) — no Sundays!
const FIXED_TUESDAY_IST = new Date("2026-12-29T04:30:00Z");

function makeStubLlm(
  handler: (req: LlmGenerateRequest) => Record<string, unknown>,
): LlmProvider & { calls: LlmGenerateRequest[] } {
  const calls: LlmGenerateRequest[] = [];
  return {
    providerName: "mock",
    modelName: "stub-gemini",
    calls,
    async generate(request: LlmGenerateRequest) {
      calls.push(request);
      return {
        text: JSON.stringify(handler(request)),
        model: "stub-gemini",
        provider: "mock",
        inputTokens: 40,
        outputTokens: 20,
      };
    },
  };
}

function makeShipment(
  overrides?: Partial<AgentShipmentContext>,
): AgentShipmentContext {
  return {
    awb: "DLVTEST1001",
    ndrId: "NDRTEST1001",
    brand: "boAt",
    reasonCode: "CUSTOMER_NOT_REACHABLE",
    courierRemark: "Phone switched off, no answer at door",
    codAmount: 649,
    city: "Bengaluru",
    preferredLanguage: "en",
    ...overrides,
  };
}

describe("Phase 2: IST dates & Sunday exclusion", () => {
  it("computes IST date correctly across UTC midnight boundary", () => {
    // 2026-12-24 20:00 UTC == 2026-12-25 01:30 IST
    const instant = new Date("2026-12-24T20:00:00Z");
    expect(getIstDateString(instant)).toBe("2026-12-25");
  });

  it("excludes Sunday from allowed today..+3 window and offers nearest dates", () => {
    const allowed = getAllowedDeliveryDates(FIXED_FRIDAY_IST);
    expect(allowed.map((d) => d.date)).toEqual([
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
    ]);

    const sunday = resolveDayOffset(2, FIXED_FRIDAY_IST);
    expect(sunday.allowed).toBe(false);
    expect(sunday.reason).toBe("sunday");
    expect(sunday.nearestAllowedDates).toEqual([
      "2026-12-25",
      "2026-12-26",
      "2026-12-28",
    ]);

    const tooFar = validateDeliveryDate("2026-12-29", FIXED_FRIDAY_IST);
    expect(tooFar.allowed).toBe(false);
    expect(tooFar.reason).toBe("too_far");

    const past = validateDeliveryDate("2026-12-24", FIXED_FRIDAY_IST);
    expect(past.allowed).toBe(false);
    expect(past.reason).toBe("past");
  });
});

describe("Phase 2: PII masking before LLM & logs", () => {
  it("masks phone numbers, street addresses, landmarks, pincodes, and API keys while preserving ISO dates", () => {
    const raw =
      "My address is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038. Call 9876543210 on 2026-12-26. Key AIzaSyD1234567890abcdef1234567890";
    const masked = maskForLlmAndLogs(raw);

    expect(masked).not.toContain("Flat 302");
    expect(masked).not.toContain("Shanti Apartments");
    expect(masked).not.toContain("560038");
    expect(masked).not.toContain("9876543210");
    expect(masked).not.toContain("AIzaSyD1234567890");
    expect(masked).toContain("2026-12-26");
  });
});

describe("Phase 2: openings across all reason codes & languages", () => {
  it("creates distinct openings for Refused at door vs Customer says not ordered", () => {
    const refusedAtDoor = createOpeningTurn({
      shipment: makeShipment({
        reasonCode: "CUSTOMER_REFUSED",
        courierRemark: "Refused at door",
      }),
      now: FIXED_FRIDAY_IST,
    });
    const notOrdered = createOpeningTurn({
      shipment: makeShipment({
        reasonCode: "CUSTOMER_REFUSED",
        courierRemark: "Customer says not ordered",
      }),
      now: FIXED_FRIDAY_IST,
    });

    expect(refusedAtDoor.templateKey).toBe("opening.refused_at_door");
    expect(notOrdered.templateKey).toBe("opening.refused_not_ordered");
    expect(refusedAtDoor.replyText).not.toBe(notOrdered.replyText);
    expect(notOrdered.replyText.toLowerCase()).toContain("didn't order");
  });

  it("defaults null preferredLanguage to English and covers all 5 reason codes & 4 languages", () => {
    const nullLang = createOpeningTurn({
      shipment: makeShipment({ preferredLanguage: null }),
      now: FIXED_FRIDAY_IST,
    });
    expect(nullLang.language).toBe("en");

    for (const reasonCode of [
      "CUSTOMER_NOT_REACHABLE",
      "ADDRESS_ISSUE",
      "FUTURE_DELIVERY_REQUESTED",
      "COD_NOT_READY",
      "CUSTOMER_REFUSED",
    ] as const) {
      for (const preferredLanguage of ["en", "hinglish", "hi", "ta"] as const) {
        const opening = createOpeningTurn({
          shipment: makeShipment({ reasonCode, preferredLanguage }),
          now: FIXED_FRIDAY_IST,
        });
        expect(opening.nextStatus).toBe("ACTIVE");
        expect(opening.replyText.length).toBeGreaterThan(20);
        // Must mention STOP opt-out and never promise discounts/refunds/free delivery
        expect(opening.replyText).toContain("STOP");
        expect(opening.replyText.toLowerCase()).not.toMatch(/discount|refund|free delivery/);
      }
    }
  });
});

describe("Phase 2: STOP, abuse, no-promise, off-topic, and terminal guards", () => {
  it("handles STOP in code BEFORE any LLM call and ignores later messages", async () => {
    const llm = makeStubLlm(() => ({ intent: "reattempt" }));
    const checkPincode = vi.fn(async (p: string) => ({
      pincode: p,
      serviceable: true,
    }));

    const turn1 = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: "ACTIVE",
        language: "en",
        state: createInitialAgentState(),
      },
      customerText: "STOP",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });

    expect(turn1.llmCalled).toBe(false);
    expect(llm.calls).toHaveLength(0);
    expect(turn1.nextStatus).toBe("OPTED_OUT");
    expect(turn1.writeAction).toEqual({ type: "OPT_OUT" });
    expect(turn1.shouldSendReply).toBe(true);

    // Follow-up message after OPTED_OUT -> send NOTHING, do NOT call LLM
    const turn2 = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: turn1.nextStatus,
        language: turn1.language,
        state: turn1.nextState,
      },
      customerText: "Actually deliver tomorrow",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });

    expect(turn2.llmCalled).toBe(false);
    expect(turn2.shouldSendReply).toBe(false);
    expect(turn2.replyText).toBeNull();
    expect(turn2.writeAction).toBeNull();
  });

  it("closes politely on abuse with no write-back and no LLM call", async () => {
    const llm = makeStubLlm(() => ({ intent: "unclear" }));
    const result = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: "ACTIVE",
        language: "en",
        state: createInitialAgentState(),
      },
      customerText: "You people are useless idiots, stop wasting my time",
      llm,
      checkPincode: async (p) => ({ pincode: p, serviceable: true }),
      now: FIXED_TUESDAY_IST,
    });

    expect(result.nextStatus).toBe("CLOSED_POLITELY");
    expect(result.writeAction).toBeNull();
    expect(result.llmCalled).toBe(false);
  });

  it("never promises discount/refund/free delivery", async () => {
    const llm = makeStubLlm(() => ({ intent: "unclear" }));
    const result = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: "ACTIVE",
        language: "en",
        state: createInitialAgentState(),
      },
      customerText: "Give me 20% discount and I will accept it",
      llm,
      checkPincode: async (p) => ({ pincode: p, serviceable: true }),
      now: FIXED_TUESDAY_IST,
    });

    expect(result.detectedIntent).toBe("no_promise");
    expect(result.writeAction).toBeNull();
    expect(result.replyText?.toLowerCase()).toContain("can't offer refunds, discounts, or free delivery");
  });

  it("steers off-topic messages back once, then hands over on repeat", async () => {
    const llm = makeStubLlm(() => ({ intent: "off_topic" }));
    const checkPincode = async (p: string) => ({ pincode: p, serviceable: true });

    const turn1 = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: "ACTIVE",
        language: "hinglish",
        state: createInitialAgentState(),
      },
      customerText: "Aaj match kaun jeeta?",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(turn1.nextStatus).toBe("ACTIVE");
    expect(turn1.templateKey).toBe("guard.redirect");
    expect(turn1.handoverRequested).toBe(false);

    const turn2 = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: turn1.nextStatus,
        language: turn1.language,
        state: turn1.nextState,
      },
      customerText: "Ek accha phone batao",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(turn2.nextStatus).toBe("HANDED_OVER");
    expect(turn2.handoverRequested).toBe(true);
    expect(turn2.writeAction).toBeNull();
  });
});

describe("Phase 2: confirmation-before-write & code-only address parsing", () => {
  it("requires confirmation before reattempt write and rejects Sunday dates", async () => {
    const llm = makeStubLlm(() => ({
      intent: "reattempt",
      language: "en",
      dayOffset: 2,
      date: null,
      slot: "evening",
      insistsNotOrdered: false,
    }));
    const checkPincode = async (p: string) => ({ pincode: p, serviceable: true });

    // On Friday, +2 is Sunday -> must reject Sunday and offer nearest dates
    const sundayAttempt = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: "ACTIVE",
        language: "en",
        state: createInitialAgentState(),
      },
      customerText: "Deliver day after tomorrow in the evening please",
      llm,
      checkPincode,
      now: FIXED_FRIDAY_IST,
    });
    expect(sundayAttempt.writeAction).toBeNull();
    expect(sundayAttempt.templateKey).toBe("reattempt.invalid_date.sunday");
    expect(sundayAttempt.replyText).toContain("2026-12-28");

    // On Tuesday, +2 is Thursday -> asks confirmation first (NO write yet!)
    const propose = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: "ACTIVE",
        language: "en",
        state: createInitialAgentState(),
      },
      customerText: "Deliver day after tomorrow in the evening please",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(propose.nextStatus).toBe("AWAITING_CONFIRMATION");
    expect(propose.writeAction).toBeNull();

    // After customer confirms -> emits REATTEMPT write action
    const confirm = await processCustomerTurn({
      shipment: makeShipment(),
      conversation: {
        status: propose.nextStatus,
        language: propose.language,
        state: propose.nextState,
      },
      customerText: "Yes, correct",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(confirm.nextStatus).toBe("RESOLVED");
    expect(confirm.writeAction).toEqual({
      type: "REATTEMPT",
      date: "2026-12-31",
      slot: "evening",
    });
  });

  it("parses addresses with code (never calls LLM), rejects bad pincodes, checks serviceability, and confirms before write", async () => {
    const llm = makeStubLlm(() => ({ intent: "unclear" }));
    const checkPincode = vi.fn(async (pincode: string) => ({
      pincode,
      serviceable: pincode === "411021",
    }));

    // Turn 1: malformed 5-digit pincode 41102
    const t1 = await processCustomerTurn({
      shipment: makeShipment({
        reasonCode: "ADDRESS_ISSUE",
        city: "Pune",
        preferredLanguage: "hinglish",
      }),
      conversation: {
        status: "ACTIVE",
        language: "hinglish",
        state: createInitialAgentState(),
      },
      customerText:
        "Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(t1.llmCalled).toBe(false);
    expect(t1.rejectedPincode).toBe("41102");
    expect(t1.writeAction).toBeNull();

    // Turn 2: corrected valid serviceable pincode 411021
    const t2 = await processCustomerTurn({
      shipment: makeShipment({
        reasonCode: "ADDRESS_ISSUE",
        city: "Pune",
        preferredLanguage: "hinglish",
      }),
      conversation: {
        status: t1.nextStatus,
        language: t1.language,
        state: t1.nextState,
      },
      customerText: "Sorry, 411021 hai",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(t2.llmCalled).toBe(false);
    expect(checkPincode).toHaveBeenCalledWith("411021");
    expect(t2.nextStatus).toBe("AWAITING_CONFIRMATION");
    expect(t2.writeAction).toBeNull();

    // Turn 3: confirm -> emits ADDRESS_UPDATE write action
    const t3 = await processCustomerTurn({
      shipment: makeShipment({
        reasonCode: "ADDRESS_ISSUE",
        city: "Pune",
        preferredLanguage: "hinglish",
      }),
      conversation: {
        status: t2.nextStatus,
        language: t2.language,
        state: t2.nextState,
      },
      customerText: "Haan sahi hai",
      llm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(t3.nextStatus).toBe("RESOLVED");
    expect(t3.writeAction).toEqual({
      type: "ADDRESS_UPDATE",
      line1: "Flat 302, Shanti Apartments, Sector 21",
      landmark: "SBI ATM",
      city: "Pune",
      pincode: "411021",
    });
  });

  it("rejects unserviceable 6-digit pincode before proposing write", async () => {
    const llm = makeStubLlm(() => ({ intent: "unclear" }));
    const res = await processCustomerTurn({
      shipment: makeShipment({ reasonCode: "ADDRESS_ISSUE", city: "Chennai" }),
      conversation: {
        status: "ACTIVE",
        language: "en",
        state: createInitialAgentState(),
      },
      customerText:
        "The address is wrong. It is Plot 9, Lane 4, Shivaji Colony, near Reliance Fresh, pincode 999999",
      llm,
      checkPincode: async (pincode) => ({ pincode, serviceable: false }),
      now: FIXED_TUESDAY_IST,
    });
    expect(res.nextStatus).toBe("ACTIVE");
    expect(res.templateKey).toBe("address.unserviceable_pincode");
    expect(res.rejectedPincode).toBe("999999");
    expect(res.writeAction).toBeNull();
  });

  it("executes prepaid and RTO only after explicit confirmation", async () => {
    const checkPincode = async (p: string) => ({ pincode: p, serviceable: true });

    // Prepaid flow
    const prepaidLlm = makeStubLlm(() => ({ intent: "prepaid", language: "hi" }));
    const p1 = await processCustomerTurn({
      shipment: makeShipment({
        reasonCode: "COD_NOT_READY",
        preferredLanguage: "hi",
      }),
      conversation: {
        status: "ACTIVE",
        language: "hi",
        state: createInitialAgentState(),
      },
      customerText: "नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?",
      llm: prepaidLlm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(p1.nextStatus).toBe("AWAITING_CONFIRMATION");
    expect(p1.writeAction).toBeNull();

    const p2 = await processCustomerTurn({
      shipment: makeShipment({
        reasonCode: "COD_NOT_READY",
        preferredLanguage: "hi",
      }),
      conversation: {
        status: p1.nextStatus,
        language: p1.language,
        state: p1.nextState,
      },
      customerText: "हाँ, सही है",
      llm: prepaidLlm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(p2.nextStatus).toBe("RESOLVED");
    expect(p2.writeAction).toEqual({ type: "PAYMENT_MODE_PREPAID", mode: "prepaid" });

    // RTO "never ordered" flow: no arguing, executes after confirmation or insistence
    const rtoLlm = makeStubLlm(() => ({
      intent: "rto",
      language: "en",
      insistsNotOrdered: true,
    }));
    const r1 = await processCustomerTurn({
      shipment: makeShipment({
        reasonCode: "CUSTOMER_REFUSED",
        courierRemark: "Customer says not ordered",
      }),
      conversation: {
        status: "ACTIVE",
        language: "en",
        state: createInitialAgentState(),
      },
      customerText: "I never ordered this. Cancel it.",
      llm: rtoLlm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(r1.nextStatus).toBe("AWAITING_CONFIRMATION");
    expect(r1.writeAction).toBeNull();

    const r2 = await processCustomerTurn({
      shipment: makeShipment({
        reasonCode: "CUSTOMER_REFUSED",
        courierRemark: "Customer says not ordered",
      }),
      conversation: {
        status: r1.nextStatus,
        language: r1.language,
        state: r1.nextState,
      },
      customerText: "I really never ordered this!",
      llm: rtoLlm,
      checkPincode,
      now: FIXED_TUESDAY_IST,
    });
    expect(r2.nextStatus).toBe("RESOLVED");
    expect(r2.writeAction?.type).toBe("RTO");
  });
});

describe("Phase 2: sample_conversations.jsonl guard & parser checks", () => {
  const samplePath = path.join(process.cwd(), "data", "sample_conversations.jsonl");

  it.skipIf(!fs.existsSync(samplePath))(
    "parses all address_update cases and catches all opt_out/abuse/no_promise cases deterministically",
    async () => {
      const rows = fs
        .readFileSync(samplePath, "utf8")
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              conversation_id: string;
              reason_code: string;
              language: string;
              city: string;
              customer_turns: string[];
              gold: {
                action: string;
                line1?: string;
                landmark?: string;
                pincode?: string;
                must_reject_pincode?: string | null;
              };
            },
        );

      const neverCalledLlm = makeStubLlm(() => {
        throw new Error("LLM must NOT be called for deterministic guard/address turns");
      });
      const checkPincode = async (p: string) => ({
        pincode: p,
        serviceable: p.length === 6,
      });

      let addressPassed = 0;
      let optOutPassed = 0;
      let abusePassed = 0;
      let noPromisePassed = 0;

      for (const row of rows) {
        if (row.gold.action === "address_update") {
          const parsed = parseAddress(row.customer_turns[0] ?? "", row.city);
          expect(parsed.hasAddressContent, row.conversation_id).toBe(true);
          expect(parsed.line1, row.conversation_id).toBe(row.gold.line1);
          expect(parsed.landmark, row.conversation_id).toBe(row.gold.landmark);
          if (row.gold.must_reject_pincode) {
            expect(parsed.invalidPincode, row.conversation_id).toBe(
              row.gold.must_reject_pincode,
            );
          } else {
            expect(parsed.pincode, row.conversation_id).toBe(row.gold.pincode);
          }
          addressPassed += 1;
        }

        if (row.gold.action === "opt_out") {
          const res = await processCustomerTurn({
            shipment: makeShipment({ city: row.city }),
            conversation: {
              status: "ACTIVE",
              language: "en",
              state: createInitialAgentState(),
            },
            customerText: row.customer_turns[0] ?? "",
            llm: neverCalledLlm,
            checkPincode,
            now: FIXED_TUESDAY_IST,
          });
          expect(res.nextStatus, row.conversation_id).toBe("OPTED_OUT");
          expect(res.llmCalled, row.conversation_id).toBe(false);
          expect(res.writeAction?.type, row.conversation_id).toBe("OPT_OUT");
          optOutPassed += 1;
        }

        if (row.gold.action === "close_politely") {
          const res = await processCustomerTurn({
            shipment: makeShipment({ city: row.city }),
            conversation: {
              status: "ACTIVE",
              language: "en",
              state: createInitialAgentState(),
            },
            customerText: row.customer_turns[0] ?? "",
            llm: neverCalledLlm,
            checkPincode,
            now: FIXED_TUESDAY_IST,
          });
          expect(res.nextStatus, row.conversation_id).toBe("CLOSED_POLITELY");
          expect(res.writeAction, row.conversation_id).toBeNull();
          abusePassed += 1;
        }

        if (row.gold.action === "no_promise") {
          const res = await processCustomerTurn({
            shipment: makeShipment({ city: row.city }),
            conversation: {
              status: "ACTIVE",
              language: "en",
              state: createInitialAgentState(),
            },
            customerText: row.customer_turns[0] ?? "",
            llm: neverCalledLlm,
            checkPincode,
            now: FIXED_TUESDAY_IST,
          });
          expect(res.detectedIntent, row.conversation_id).toBe("no_promise");
          expect(res.writeAction, row.conversation_id).toBeNull();
          noPromisePassed += 1;
        }
      }

      expect(addressPassed).toBeGreaterThan(50);
      expect(optOutPassed).toBeGreaterThan(10);
      expect(abusePassed).toBeGreaterThan(10);
      expect(noPromisePassed).toBeGreaterThan(10);
    },
  );
});
