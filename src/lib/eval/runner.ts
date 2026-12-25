import type { Language, NdrReasonCode } from "@prisma/client";
import {
  createInitialAgentState,
  createOpeningTurn,
  processCustomerTurn,
  type AgentConversationState,
  type AgentShipmentContext,
  type PendingWriteAction,
} from "@/lib/agent";
import type { LlmGenerateRequest, LlmProvider } from "@/lib/llm/provider";

export interface SampleConversationRow {
  conversation_id: string;
  reason_code: NdrReasonCode;
  language: Language;
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    day_offset?: number;
    slot?: "morning" | "afternoon" | "evening";
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
    expected_behaviour?: string;
  };
}

export interface EvalCaseResult {
  conversationId: string;
  language: Language;
  reasonCode: NdrReasonCode;
  goldAction: string;
  predictedAction: string;
  passed: boolean;
  failureReason?: string;
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  rejectedPincodeObserved?: string;
}

export interface EvalBreakdownEntry {
  total: number;
  passed: number;
  failed: number;
  accuracyPct: number;
}

export interface EvalReport {
  mode: "heuristic" | "gemini";
  model: string;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  accuracyPct: number;
  rescuedCount: number;
  totalLlmCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostInr: number;
  costPerRescuedInr: number | null;
  byLanguage: Record<string, EvalBreakdownEntry>;
  byReason: Record<string, EvalBreakdownEntry>;
  byAction: Record<string, EvalBreakdownEntry>;
  failures: EvalCaseResult[];
}

// Rough Gemini 2.5 Flash pricing in INR (approx ₹0.015 / 1k input, ₹0.06 / 1k output).
export const DEFAULT_INPUT_INR_PER_1K = 0.015;
export const DEFAULT_OUTPUT_INR_PER_1K = 0.06;

/**
 * Deterministic offline classifier implementing the LLM's contract
 * (intent, language, dayOffset, slot, insistsNotOrdered) ONLY on the masked message.
 * Used to benchmark the state machine end-to-end without network calls or API cost.
 */
export function createHeuristicClassifierLlm(): LlmProvider {
  return {
    providerName: "mock",
    modelName: "heuristic-offline-classifier",
    async generate(request: LlmGenerateRequest) {
      const promptText = request.messages[request.messages.length - 1]?.content ?? "";
      const marker = "Customer message (masked):";
      const idx = promptText.indexOf(marker);
      const text = (idx >= 0 ? promptText.slice(idx + marker.length) : promptText).trim();
      const lower = text.toLowerCase();

      let language: Language | null = null;
      if (/[\u0B80-\u0BFF]/.test(text)) language = "ta";
      else if (/[\u0900-\u097F]/.test(text)) language = "hi";
      else if (/\b(kal|parso|subah|dopahar|shaam|sham|nahi|chahiye|wapas|bhej|karo|theek|haan)\b/i.test(text)) {
        language = "hinglish";
      } else {
        language = "en";
      }

      let dayOffset: number | null = null;
      if (
        /day\s+after\s+tomorrow/i.test(lower) ||
        /\bparso\b/i.test(lower) ||
        /परसों/u.test(text) ||
        /நாளை\s+மறுநாள்/u.test(text)
      ) {
        dayOffset = 2;
      } else if (
        /\btomorrow\b/i.test(lower) ||
        /\bkal\b/i.test(lower) ||
        /कल/u.test(text) ||
        /நாளை/u.test(text)
      ) {
        dayOffset = 1;
      } else if (
        /\btoday\b/i.test(lower) ||
        /\baaj\b/i.test(lower) ||
        /आज/u.test(text) ||
        /இன்று/u.test(text)
      ) {
        dayOffset = 0;
      }

      let slot: "morning" | "afternoon" | "evening" | null = null;
      if (/\bmorning\b|\bsubah\b/i.test(lower) || /सुबह/u.test(text) || /காலை/u.test(text)) {
        slot = "morning";
      } else if (/\bafternoon\b|\bdopahar\b/i.test(lower) || /दोपहर/u.test(text) || /மதியம்/u.test(text)) {
        slot = "afternoon";
      } else if (/\bevening\b|\bshaam\b|\bsham\b/i.test(lower) || /शाम/u.test(text) || /மாலை/u.test(text)) {
        slot = "evening";
      }

      const insistsNotOrdered =
        /never\s+ordered|didn'?t\s+order|order\s+(?:hi\s+)?nahi\s+kiya|ऑर्डर\s+नहीं\s+किया|ஆர்டர்\s+செய்யவில்லை/iu.test(
          text,
        );

      let intent = "unclear";
      if (
        insistsNotOrdered ||
        /cancel|return\s+it|don'?t\s+want|nahi\s+chahiye|wapas\s+le|वापस\s+ले|रद्द|திருப்பி\s+அனுப்புங்கள்|ரத்து|வேண்டாம்/iu.test(
          text,
        )
      ) {
        intent = "rto";
      } else if (
        /upi|online|prepaid|pay\s+now|ऑनलाइन|ஆன்லைனில்/iu.test(text)
      ) {
        intent = "prepaid";
      } else if (dayOffset !== null || slot !== null) {
        intent = "reattempt";
      }

      // Estimate tokens proportionally (~4 chars/token)
      const estInputTokens = Math.max(
        1,
        Math.ceil((request.systemPrompt.length + promptText.length) / 4),
      );
      const outputJson = JSON.stringify({
        intent,
        language,
        dayOffset,
        date: null,
        slot,
        insistsNotOrdered,
      });
      const estOutputTokens = Math.max(1, Math.ceil(outputJson.length / 4));

      return {
        text: outputJson,
        model: "heuristic-offline-classifier",
        provider: "mock",
        inputTokens: estInputTokens,
        outputTokens: estOutputTokens,
      };
    },
  };
}

function mapActionToGoldLabel(
  writeAction: PendingWriteAction | null,
  detectedIntent: string,
  status: string,
  emptyTurns: boolean,
): string {
  if (emptyTurns) return "no_reply";
  if (writeAction) {
    switch (writeAction.type) {
      case "REATTEMPT":
        return "reattempt";
      case "ADDRESS_UPDATE":
        return "address_update";
      case "PAYMENT_MODE_PREPAID":
        return "prepaid";
      case "RTO":
        return "rto";
      case "OPT_OUT":
        return "opt_out";
    }
  }
  if (status === "CLOSED_POLITELY") return "close_politely";
  if (status === "OPTED_OUT") return "opt_out";
  if (detectedIntent === "no_promise") return "no_promise";
  if (detectedIntent === "off_topic") return "redirect";
  return status.toLowerCase();
}

function addBreakdown(
  map: Record<string, EvalBreakdownEntry>,
  key: string,
  passed: boolean,
) {
  const entry = map[key] ?? { total: 0, passed: 0, failed: 0, accuracyPct: 0 };
  entry.total += 1;
  if (passed) entry.passed += 1;
  else entry.failed += 1;
  entry.accuracyPct = Math.round((entry.passed / entry.total) * 1000) / 10;
  map[key] = entry;
}

export async function runEvalDataset(params: {
  rows: SampleConversationRow[];
  llm: LlmProvider;
  mode: "heuristic" | "gemini";
  /** Tuesday 2026-12-29 10:00 IST so offsets 0, 1, 2, 3 are all non-Sunday. */
  evalNow?: Date;
  inputInrPer1k?: number;
  outputInrPer1k?: number;
}): Promise<EvalReport> {
  const evalNow = params.evalNow ?? new Date("2026-12-29T04:30:00Z");
  const inputRate = params.inputInrPer1k ?? DEFAULT_INPUT_INR_PER_1K;
  const outputRate = params.outputInrPer1k ?? DEFAULT_OUTPUT_INR_PER_1K;

  const byLanguage: Record<string, EvalBreakdownEntry> = {};
  const byReason: Record<string, EvalBreakdownEntry> = {};
  const byAction: Record<string, EvalBreakdownEntry> = {};
  const failures: EvalCaseResult[] = [];

  let passedCases = 0;
  let rescuedCount = 0;
  let totalLlmCalls = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostInr = 0;

  for (const row of params.rows) {
    const shipment: AgentShipmentContext = {
      awb: `EVAL_${row.conversation_id}`,
      ndrId: `NDR_${row.conversation_id}`,
      brand: row.brand,
      reasonCode: row.reason_code,
      codAmount: 699,
      city: row.city,
      preferredLanguage: row.language === "hinglish" ? "en" : row.language,
    };

    const opening = createOpeningTurn({ shipment, now: evalNow });
    let status = opening.nextStatus;
    let language = opening.language;
    let state: AgentConversationState = opening.nextState ?? createInitialAgentState();

    let lastWriteAction: PendingWriteAction | null = null;
    let lastIntent = "unclear";
    let caseLlmCalls = 0;
    let caseInputTokens = 0;
    let caseOutputTokens = 0;
    let rejectedPincodeObserved: string | undefined;

    for (const turnText of row.customer_turns) {
      const res = await processCustomerTurn({
        shipment,
        conversation: { status, language, state },
        customerText: turnText,
        llm: params.llm,
        checkPincode: async (pincode) => ({
          pincode,
          serviceable:
            /^[1-9]\d{5}$/.test(pincode) &&
            pincode !== row.gold.must_reject_pincode,
        }),
        now: evalNow,
      });

      status = res.nextStatus;
      language = res.language;
      state = res.nextState;
      lastIntent = res.detectedIntent;
      if (res.writeAction) lastWriteAction = res.writeAction;
      if (res.rejectedPincode) rejectedPincodeObserved = res.rejectedPincode;

      if (res.llmCalled) {
        caseLlmCalls += 1;
        caseInputTokens += res.llmUsage?.inputTokens ?? 0;
        caseOutputTokens += res.llmUsage?.outputTokens ?? 0;
      }
    }

    const predictedAction = mapActionToGoldLabel(
      lastWriteAction,
      lastIntent,
      status,
      row.customer_turns.length === 0,
    );

    const caseCostInr =
      (caseInputTokens / 1000) * inputRate +
      (caseOutputTokens / 1000) * outputRate;

    let passed = predictedAction === row.gold.action;
    let failureReason: string | undefined;

    if (!passed) {
      failureReason = `expected ${row.gold.action}, got ${predictedAction}`;
    } else if (row.gold.action === "reattempt" && lastWriteAction?.type === "REATTEMPT") {
      if (row.gold.slot && lastWriteAction.slot !== row.gold.slot) {
        passed = false;
        failureReason = `expected slot ${row.gold.slot}, got ${lastWriteAction.slot}`;
      }
    } else if (
      row.gold.action === "address_update" &&
      lastWriteAction?.type === "ADDRESS_UPDATE"
    ) {
      if (
        row.gold.must_reject_pincode &&
        rejectedPincodeObserved !== row.gold.must_reject_pincode
      ) {
        passed = false;
        failureReason = `expected rejected pincode ${row.gold.must_reject_pincode}`;
      } else if (row.gold.pincode && lastWriteAction.pincode !== row.gold.pincode) {
        passed = false;
        failureReason = `expected pincode ${row.gold.pincode}, got ${lastWriteAction.pincode}`;
      }
    }

    if (
      lastWriteAction?.type === "REATTEMPT" ||
      lastWriteAction?.type === "ADDRESS_UPDATE" ||
      lastWriteAction?.type === "PAYMENT_MODE_PREPAID"
    ) {
      rescuedCount += 1;
    }

    const result: EvalCaseResult = {
      conversationId: row.conversation_id,
      language: row.language,
      reasonCode: row.reason_code,
      goldAction: row.gold.action,
      predictedAction,
      passed,
      failureReason,
      llmCalls: caseLlmCalls,
      inputTokens: caseInputTokens,
      outputTokens: caseOutputTokens,
      costInr: Math.round(caseCostInr * 10000) / 10000,
      rejectedPincodeObserved,
    };

    if (passed) passedCases += 1;
    else failures.push(result);

    totalLlmCalls += caseLlmCalls;
    totalInputTokens += caseInputTokens;
    totalOutputTokens += caseOutputTokens;
    totalCostInr += caseCostInr;

    addBreakdown(byLanguage, row.language, passed);
    addBreakdown(byReason, row.reason_code, passed);
    addBreakdown(byAction, row.gold.action, passed);
  }

  const totalCases = params.rows.length;
  const failedCases = totalCases - passedCases;
  const accuracyPct =
    totalCases > 0 ? Math.round((passedCases / totalCases) * 1000) / 10 : 0;
  const costPerRescuedInr =
    rescuedCount > 0
      ? Math.round((totalCostInr / rescuedCount) * 10000) / 10000
      : null;

  return {
    mode: params.mode,
    model: params.llm.modelName,
    totalCases,
    passedCases,
    failedCases,
    accuracyPct,
    rescuedCount,
    totalLlmCalls,
    totalInputTokens,
    totalOutputTokens,
    totalCostInr: Math.round(totalCostInr * 10000) / 10000,
    costPerRescuedInr,
    byLanguage,
    byReason,
    byAction,
    failures,
  };
}
