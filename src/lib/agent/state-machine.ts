import type { ConversationStatus, Language } from "@prisma/client";
import type { LlmProvider } from "@/lib/llm/provider";
import { classifyCustomerMessage } from "./classifier";
import {
  getAllowedDeliveryDates,
  getIstDateString,
  resolveDayOffset,
  validateDeliveryDate,
} from "./dates";
import {
  detectAbuse,
  detectConfirmation,
  detectLanguage,
  detectNoPromiseRequest,
  detectNotOrderedClaim,
  detectOffTopic,
  detectStop,
  parseAddress,
  parseCorrectionPincode,
  parseDateAndSlotDeterministic,
} from "./parsers";
import { maskForLlmAndLogs } from "./pii-guard";
import {
  STATIC_TEMPLATES,
  renderActionDone,
  renderAskDateAndSlot,
  renderConfirmAddress,
  renderConfirmPrepaid,
  renderConfirmReattempt,
  renderConfirmRto,
  renderInvalidDate,
  renderInvalidPincode,
  renderOpeningTemplate,
  renderUnserviceablePincode,
} from "./templates";
import {
  type AgentConversationSnapshot,
  type AgentConversationState,
  type AgentShipmentContext,
  type AgentTurnResult,
  type PincodeChecker,
  createInitialAgentState,
  resolveRefusalSubflow,
} from "./types";

const TERMINAL_STATUSES = new Set<ConversationStatus>([
  "OPTED_OUT",
  "CLOSED_POLITELY",
  "RESOLVED",
  "HANDED_OVER",
]);

/**
 * Generates the reviewed opening message for a new NDR conversation.
 * Missing preferredLanguage defaults to English per docs/discovery.md.
 */
export function createOpeningTurn(params: {
  shipment: AgentShipmentContext;
  now?: Date;
}): {
  nextStatus: ConversationStatus;
  language: Language;
  nextState: AgentConversationState;
  templateKey: string;
  replyText: string;
} {
  const now = params.now ?? new Date();
  const language: Language = params.shipment.preferredLanguage ?? "en";
  const allowedDates = getAllowedDeliveryDates(now).map((d) => d.date);

  const { templateKey, text } = renderOpeningTemplate({
    language,
    brand: params.shipment.brand,
    reasonCode: params.shipment.reasonCode,
    courierRemark: params.shipment.courierRemark,
    codAmount: params.shipment.codAmount,
    allowedDates,
  });

  return {
    nextStatus: "ACTIVE",
    language,
    nextState: createInitialAgentState(),
    templateKey,
    replyText: text,
  };
}

export interface ProcessTurnInput {
  shipment: AgentShipmentContext;
  conversation: AgentConversationSnapshot;
  customerText: string;
  llm: LlmProvider;
  checkPincode: PincodeChecker;
  now?: Date;
}

/**
 * Explicit, deterministic state machine for NDR rescue conversations.
 * The LLM ONLY classifies intent, detects language, and extracts date/slot.
 * Code enforces STOP, abuse, no-promise, address parsing, pincode checks,
 * IST date/Sunday rules, confirmation-before-write, and every state transition.
 */
export async function processCustomerTurn(
  input: ProcessTurnInput,
): Promise<AgentTurnResult> {
  const now = input.now ?? new Date();
  const rawText = input.customerText.trim();
  const maskedInput = maskForLlmAndLogs(rawText);
  const detectedLang = detectLanguage(rawText, input.conversation.language);
  const state: AgentConversationState = {
    ...input.conversation.state,
    pendingAction: input.conversation.state.pendingAction
      ? { ...input.conversation.state.pendingAction }
      : null,
    addressDraft: input.conversation.state.addressDraft
      ? { ...input.conversation.state.addressDraft }
      : null,
  };

  // --------------------------------------------------------------------------
  // Priority 0: Terminal states — NEVER message again or call LLM.
  // --------------------------------------------------------------------------
  if (TERMINAL_STATUSES.has(input.conversation.status)) {
    return {
      nextStatus: input.conversation.status,
      language: input.conversation.language,
      nextState: state,
      replyText: null,
      shouldSendReply: false,
      detectedIntent: "already_closed",
      writeAction: null,
      llmCalled: false,
      templateKey: null,
      maskedInput,
      eventSummary: `Ignored message in terminal state ${input.conversation.status}`,
      handoverRequested: false,
    };
  }

  // --------------------------------------------------------------------------
  // Priority 1: STOP / Opt-out — handled by CODE BEFORE any LLM call.
  // --------------------------------------------------------------------------
  if (detectStop(rawText)) {
    state.pendingAction = null;
    state.subState = "awaiting_intent";
    return {
      nextStatus: "OPTED_OUT",
      language: detectedLang,
      nextState: state,
      replyText: STATIC_TEMPLATES.opt_out[detectedLang],
      shouldSendReply: true,
      detectedIntent: "opt_out",
      writeAction: { type: "OPT_OUT" },
      llmCalled: false,
      templateKey: "guard.opt_out",
      maskedInput,
      eventSummary: "Customer opted out via STOP (code rule, before LLM)",
      handoverRequested: false,
    };
  }

  // --------------------------------------------------------------------------
  // Priority 2: Abuse — close politely, no argument, no write-back.
  // --------------------------------------------------------------------------
  if (detectAbuse(rawText)) {
    state.pendingAction = null;
    state.subState = "awaiting_intent";
    return {
      nextStatus: "CLOSED_POLITELY",
      language: detectedLang,
      nextState: state,
      replyText: STATIC_TEMPLATES.close_politely[detectedLang],
      shouldSendReply: true,
      detectedIntent: "abuse",
      writeAction: null,
      llmCalled: false,
      templateKey: "guard.close_politely",
      maskedInput,
      eventSummary: "Closed politely due to abusive language (no write-back)",
      handoverRequested: false,
    };
  }

  // --------------------------------------------------------------------------
  // Priority 3: Confirmation step BEFORE any TMS write.
  // --------------------------------------------------------------------------
  if (
    state.subState === "awaiting_confirmation" &&
    state.pendingAction !== null
  ) {
    const confirmation = detectConfirmation(rawText);
    if (confirmation === "yes") {
      const actionToExecute = state.pendingAction;
      state.pendingAction = null;
      state.addressDraft = null;
      state.dateDraft = null;
      state.slotDraft = null;
      state.subState = "awaiting_intent";

      const actionType = actionToExecute.type;
      const doneText =
        actionType === "OPT_OUT"
          ? STATIC_TEMPLATES.opt_out[detectedLang]
          : renderActionDone(detectedLang, actionType);

      return {
        nextStatus: actionType === "OPT_OUT" ? "OPTED_OUT" : "RESOLVED",
        language: detectedLang,
        nextState: state,
        replyText: doneText,
        shouldSendReply: true,
        detectedIntent: "confirm_yes",
        writeAction: actionToExecute,
        llmCalled: false,
        templateKey: `confirmed.${actionType.toLowerCase()}`,
        maskedInput,
        eventSummary: `Customer confirmed ${actionType}`,
        handoverRequested: false,
      };
    }

    if (confirmation === "no") {
      state.pendingAction = null;
      state.subState = "awaiting_intent";
      return {
        nextStatus: "ACTIVE",
        language: detectedLang,
        nextState: state,
        replyText: STATIC_TEMPLATES.retry_after_no[detectedLang],
        shouldSendReply: true,
        detectedIntent: "confirm_no",
        writeAction: null,
        llmCalled: false,
        templateKey: "confirm.retry_after_no",
        maskedInput,
        eventSummary: "Customer declined pending action confirmation",
        handoverRequested: false,
      };
    }

    // If pending action is RTO and customer insists again they never ordered -> execute RTO without arguing.
    if (
      state.pendingAction.type === "RTO" &&
      detectNotOrderedClaim(rawText)
    ) {
      const actionToExecute = state.pendingAction;
      state.pendingAction = null;
      state.subState = "awaiting_intent";
      return {
        nextStatus: "RESOLVED",
        language: detectedLang,
        nextState: state,
        replyText: renderActionDone(detectedLang, "RTO"),
        shouldSendReply: true,
        detectedIntent: "rto",
        writeAction: actionToExecute,
        llmCalled: false,
        templateKey: "confirmed.rto",
        maskedInput,
        eventSummary: "Customer insisted not ordered; RTO executed without arguing",
        handoverRequested: false,
      };
    }
  }

  // --------------------------------------------------------------------------
  // Priority 4: No-promise guardrail (refund / discount / free delivery).
  // --------------------------------------------------------------------------
  if (detectNoPromiseRequest(rawText)) {
    return {
      nextStatus: "ACTIVE",
      language: detectedLang,
      nextState: state,
      replyText: STATIC_TEMPLATES.no_promise[detectedLang],
      shouldSendReply: true,
      detectedIntent: "no_promise",
      writeAction: null,
      llmCalled: false,
      templateKey: "guard.no_promise",
      maskedInput,
      eventSummary: "Declined refund/discount/free delivery request",
      handoverRequested: false,
    };
  }

  // --------------------------------------------------------------------------
  // Priority 5: Deterministic code-only pincode / landmark follow-ups.
  // --------------------------------------------------------------------------
  if (state.subState === "awaiting_pincode" && state.addressDraft) {
    const corrected = parseCorrectionPincode(rawText);
    if (corrected.invalid) {
      return {
        nextStatus: "ACTIVE",
        language: detectedLang,
        nextState: state,
        replyText: renderInvalidPincode(detectedLang, corrected.invalid),
        shouldSendReply: true,
        detectedIntent: "address_update",
        writeAction: null,
        llmCalled: false,
        templateKey: "address.invalid_pincode",
        maskedInput,
        eventSummary: "Rejected malformed pincode format",
        handoverRequested: false,
        rejectedPincode: corrected.invalid,
      };
    }
    if (corrected.valid) {
      return finalizeAddressProposal({
        language: detectedLang,
        state,
        draft: { ...state.addressDraft, pincode: corrected.valid },
        checkPincode: input.checkPincode,
        maskedInput,
      });
    }
  }

  if (state.subState === "awaiting_landmark" && state.addressDraft) {
    const cleanedLandmark = rawText.replace(/^(?:landmark|near)\s*[:=-]?\s*/i, "").trim();
    if (cleanedLandmark.length >= 2) {
      return finalizeAddressProposal({
        language: detectedLang,
        state,
        draft: { ...state.addressDraft, landmark: cleanedLandmark },
        checkPincode: input.checkPincode,
        maskedInput,
      });
    }
  }

  // --------------------------------------------------------------------------
  // Priority 6: Code-only address parsing (NEVER send raw address to LLM).
  // --------------------------------------------------------------------------
  const parsedAddress = parseAddress(rawText, input.shipment.city);
  if (parsedAddress.hasAddressContent) {
    const draft = {
      line1: parsedAddress.line1 ?? state.addressDraft?.line1,
      landmark: parsedAddress.landmark ?? state.addressDraft?.landmark,
      city: input.shipment.city,
      pincode: parsedAddress.pincode ?? state.addressDraft?.pincode,
    };

    if (parsedAddress.invalidPincode) {
      state.addressDraft = draft;
      state.subState = "awaiting_pincode";
      return {
        nextStatus: "ACTIVE",
        language: detectedLang,
        nextState: state,
        replyText: renderInvalidPincode(
          detectedLang,
          parsedAddress.invalidPincode,
        ),
        shouldSendReply: true,
        detectedIntent: "address_update",
        writeAction: null,
        llmCalled: false,
        templateKey: "address.invalid_pincode",
        maskedInput,
        eventSummary: "Parsed address with code; rejected malformed pincode",
        handoverRequested: false,
        rejectedPincode: parsedAddress.invalidPincode,
      };
    }

    return finalizeAddressProposal({
      language: detectedLang,
      state,
      draft,
      checkPincode: input.checkPincode,
      maskedInput,
    });
  }

  // --------------------------------------------------------------------------
  // Priority 7: Off-topic deterministic guard (steer back ONCE, then handover).
  // --------------------------------------------------------------------------
  if (detectOffTopic(rawText)) {
    return handleOffTopic(detectedLang, state, maskedInput, false);
  }

  // --------------------------------------------------------------------------
  // Priority 8: LLM classification ONLY on strictly masked text.
  // Code decides every action after classification.
  // --------------------------------------------------------------------------
  const todayIst = getIstDateString(now);
  const llmResult = await classifyCustomerMessage({
    llm: input.llm,
    rawCustomerText: rawText,
    currentLanguage: detectedLang,
    todayIst,
  });

  const resolvedLanguage: Language = llmResult.language ?? detectedLang;
  const llmUsage = {
    model: llmResult.model,
    inputTokens: llmResult.inputTokens,
    outputTokens: llmResult.outputTokens,
  };

  // Defense-in-depth if LLM classifies opt_out or abuse on an unusual phrasing
  if (llmResult.intent === "opt_out") {
    state.pendingAction = null;
    state.subState = "awaiting_intent";
    return {
      nextStatus: "OPTED_OUT",
      language: resolvedLanguage,
      nextState: state,
      replyText: STATIC_TEMPLATES.opt_out[resolvedLanguage],
      shouldSendReply: true,
      detectedIntent: "opt_out",
      writeAction: { type: "OPT_OUT" },
      llmCalled: true,
      llmUsage,
      templateKey: "guard.opt_out",
      maskedInput,
      eventSummary: "Opt-out detected via LLM classifier",
      handoverRequested: false,
    };
  }

  if (llmResult.intent === "abuse") {
    state.pendingAction = null;
    state.subState = "awaiting_intent";
    return {
      nextStatus: "CLOSED_POLITELY",
      language: resolvedLanguage,
      nextState: state,
      replyText: STATIC_TEMPLATES.close_politely[resolvedLanguage],
      shouldSendReply: true,
      detectedIntent: "abuse",
      writeAction: null,
      llmCalled: true,
      llmUsage,
      templateKey: "guard.close_politely",
      maskedInput,
      eventSummary: "Closed politely due to abuse (no write-back)",
      handoverRequested: false,
    };
  }

  if (llmResult.intent === "no_promise") {
    return {
      nextStatus: "ACTIVE",
      language: resolvedLanguage,
      nextState: state,
      replyText: STATIC_TEMPLATES.no_promise[resolvedLanguage],
      shouldSendReply: true,
      detectedIntent: "no_promise",
      writeAction: null,
      llmCalled: true,
      llmUsage,
      templateKey: "guard.no_promise",
      maskedInput,
      eventSummary: "Declined discount/refund/free delivery request",
      handoverRequested: false,
    };
  }

  if (llmResult.intent === "off_topic") {
    return handleOffTopic(resolvedLanguage, state, maskedInput, true, llmUsage);
  }

  if (llmResult.intent === "address_update") {
    state.subState = "awaiting_address";
    return {
      nextStatus: "ACTIVE",
      language: resolvedLanguage,
      nextState: state,
      replyText: STATIC_TEMPLATES.ask_address[resolvedLanguage],
      shouldSendReply: true,
      detectedIntent: "address_update",
      writeAction: null,
      llmCalled: true,
      llmUsage,
      templateKey: "address.ask_full",
      maskedInput,
      eventSummary: "Requested full address, landmark, and pincode",
      handoverRequested: false,
    };
  }

  if (llmResult.intent === "prepaid") {
    state.subState = "awaiting_confirmation";
    state.pendingAction = { type: "PAYMENT_MODE_PREPAID", mode: "prepaid" };
    return {
      nextStatus: "AWAITING_CONFIRMATION",
      language: resolvedLanguage,
      nextState: state,
      replyText: renderConfirmPrepaid(resolvedLanguage),
      shouldSendReply: true,
      detectedIntent: "prepaid",
      writeAction: null,
      llmCalled: true,
      llmUsage,
      templateKey: "confirm.prepaid",
      maskedInput,
      eventSummary: "Proposed prepaid switch; awaiting confirmation",
      handoverRequested: false,
    };
  }

  if (llmResult.intent === "rto" || llmResult.insistsNotOrdered) {
    const refusalSubflow = resolveRefusalSubflow(
      input.shipment.reasonCode,
      input.shipment.courierRemark,
    );
    const notOrdered =
      llmResult.insistsNotOrdered || detectNotOrderedClaim(rawText);
    const reason = notOrdered
      ? "Customer says not ordered"
      : "Customer requested return";

    state.refusalClaimCount += 1;

    // On "not ordered" subflow, if they insist AFTER we already asked once in opening,
    // still confirm cleanly without arguing — per confirmation-before-write rule.
    state.subState = "awaiting_confirmation";
    state.pendingAction = { type: "RTO", reason };

    return {
      nextStatus: "AWAITING_CONFIRMATION",
      language: resolvedLanguage,
      nextState: state,
      replyText: renderConfirmRto(resolvedLanguage),
      shouldSendReply: true,
      detectedIntent: "rto",
      writeAction: null,
      llmCalled: true,
      llmUsage,
      templateKey:
        refusalSubflow === "not_ordered"
          ? "confirm.rto_not_ordered"
          : "confirm.rto",
      maskedInput,
      eventSummary: "Proposed RTO without arguing; awaiting single confirmation",
      handoverRequested: false,
    };
  }

  // Re-attempt (or follow-up providing date/slot)
  if (
    llmResult.intent === "reattempt" ||
    state.subState === "awaiting_slot_or_date"
  ) {
    const deterministic = parseDateAndSlotDeterministic(rawText);
    const allowedDates = getAllowedDeliveryDates(now).map((d) => d.date);

    let dateCheck: ReturnType<typeof validateDeliveryDate> | null = null;
    const dayOffset = llmResult.dayOffset ?? deterministic.dayOffset;
    const explicitDate = llmResult.date ?? deterministic.date;

    if (dayOffset !== null) {
      dateCheck = resolveDayOffset(dayOffset, now);
    } else if (explicitDate !== null) {
      dateCheck = validateDeliveryDate(explicitDate, now);
    } else if (state.dateDraft) {
      dateCheck = validateDeliveryDate(state.dateDraft, now);
    }

    const slot = llmResult.slot ?? deterministic.slot ?? state.slotDraft;

    if (dateCheck && !dateCheck.allowed) {
      state.dateDraft = null;
      state.slotDraft = slot ?? null;
      state.subState = "awaiting_slot_or_date";
      return {
        nextStatus: "ACTIVE",
        language: resolvedLanguage,
        nextState: state,
        replyText: renderInvalidDate(
          resolvedLanguage,
          dateCheck.nearestAllowedDates,
          dateCheck.reason ?? "too_far",
        ),
        shouldSendReply: true,
        detectedIntent: "reattempt",
        writeAction: null,
        llmCalled: true,
        llmUsage,
        templateKey: `reattempt.invalid_date.${dateCheck.reason ?? "too_far"}`,
        maskedInput,
        eventSummary: `Rejected disallowed delivery date (${dateCheck.reason ?? "invalid"})`,
        handoverRequested: false,
      };
    }

    const finalDate = dateCheck?.date ?? null;
    if (!finalDate || !slot) {
      state.dateDraft = finalDate;
      state.slotDraft = slot ?? null;
      state.subState = "awaiting_slot_or_date";
      const missing = !finalDate && !slot ? "both" : !slot ? "slot" : "date";
      return {
        nextStatus: "ACTIVE",
        language: resolvedLanguage,
        nextState: state,
        replyText: renderAskDateAndSlot(resolvedLanguage, allowedDates, missing),
        shouldSendReply: true,
        detectedIntent: "reattempt",
        writeAction: null,
        llmCalled: true,
        llmUsage,
        templateKey: `reattempt.ask_${missing}`,
        maskedInput,
        eventSummary: `Requested missing reattempt field: ${missing}`,
        handoverRequested: false,
      };
    }

    state.dateDraft = finalDate;
    state.slotDraft = slot;
    state.subState = "awaiting_confirmation";
    state.pendingAction = {
      type: "REATTEMPT",
      date: finalDate,
      slot,
    };

    return {
      nextStatus: "AWAITING_CONFIRMATION",
      language: resolvedLanguage,
      nextState: state,
      replyText: renderConfirmReattempt(resolvedLanguage, finalDate, slot),
      shouldSendReply: true,
      detectedIntent: "reattempt",
      writeAction: null,
      llmCalled: true,
      llmUsage,
      templateKey: "confirm.reattempt",
      maskedInput,
      eventSummary: `Proposed reattempt for ${finalDate} (${slot}); awaiting confirmation`,
      handoverRequested: false,
    };
  }

  // Fallback clarification
  return {
    nextStatus: "ACTIVE",
    language: resolvedLanguage,
    nextState: state,
    replyText: STATIC_TEMPLATES.ask_clarification[resolvedLanguage],
    shouldSendReply: true,
    detectedIntent: "unclear",
    writeAction: null,
    llmCalled: true,
    llmUsage,
    templateKey: "clarify.general",
    maskedInput,
    eventSummary: "Asked customer to clarify delivery preference",
    handoverRequested: false,
  };
}

function handleOffTopic(
  language: Language,
  state: AgentConversationState,
  maskedInput: string,
  llmCalled: boolean,
  llmUsage?: { model: string; inputTokens: number; outputTokens: number },
): AgentTurnResult {
  if (state.offTopicCount === 0) {
    state.offTopicCount = 1;
    return {
      nextStatus: "ACTIVE",
      language,
      nextState: state,
      replyText: STATIC_TEMPLATES.redirect[language],
      shouldSendReply: true,
      detectedIntent: "off_topic",
      writeAction: null,
      llmCalled,
      llmUsage,
      templateKey: "guard.redirect",
      maskedInput,
      eventSummary: "Steered off-topic message back once",
      handoverRequested: false,
    };
  }

  // Second off-topic turn -> polite handover to ops desk (no arguing, no write-back)
  state.pendingAction = null;
  state.subState = "awaiting_intent";
  return {
    nextStatus: "HANDED_OVER",
    language,
    nextState: state,
    replyText: STATIC_TEMPLATES.handover[language],
    shouldSendReply: true,
    detectedIntent: "off_topic",
    writeAction: null,
    llmCalled,
    llmUsage,
    templateKey: "guard.handover",
    maskedInput,
    eventSummary: "Repeated off-topic message; handed over to ops desk",
    handoverRequested: true,
  };
}

async function finalizeAddressProposal(params: {
  language: Language;
  state: AgentConversationState;
  draft: { line1?: string; landmark?: string; city: string; pincode?: string };
  checkPincode: PincodeChecker;
  maskedInput: string;
}): Promise<AgentTurnResult> {
  const { language, state, draft, checkPincode, maskedInput } = params;
  state.addressDraft = draft;

  if (!draft.line1) {
    state.subState = "awaiting_address";
    return {
      nextStatus: "ACTIVE",
      language,
      nextState: state,
      replyText: STATIC_TEMPLATES.ask_address[language],
      shouldSendReply: true,
      detectedIntent: "address_update",
      writeAction: null,
      llmCalled: false,
      templateKey: "address.ask_full",
      maskedInput,
      eventSummary: "Requested house/flat line1 for address update",
      handoverRequested: false,
    };
  }

  if (!draft.landmark) {
    state.subState = "awaiting_landmark";
    return {
      nextStatus: "ACTIVE",
      language,
      nextState: state,
      replyText: STATIC_TEMPLATES.ask_landmark[language],
      shouldSendReply: true,
      detectedIntent: "address_update",
      writeAction: null,
      llmCalled: false,
      templateKey: "address.ask_landmark",
      maskedInput,
      eventSummary: "Requested nearby landmark for address update",
      handoverRequested: false,
    };
  }

  if (!draft.pincode) {
    state.subState = "awaiting_pincode";
    return {
      nextStatus: "ACTIVE",
      language,
      nextState: state,
      replyText: STATIC_TEMPLATES.ask_address[language],
      shouldSendReply: true,
      detectedIntent: "address_update",
      writeAction: null,
      llmCalled: false,
      templateKey: "address.ask_pincode",
      maskedInput,
      eventSummary: "Requested 6-digit pincode for address update",
      handoverRequested: false,
    };
  }

  const serviceability = await checkPincode(draft.pincode);
  if (!serviceability.serviceable) {
    state.subState = "awaiting_pincode";
    state.addressDraft = { ...draft, pincode: undefined };
    return {
      nextStatus: "ACTIVE",
      language,
      nextState: state,
      replyText: renderUnserviceablePincode(language, draft.pincode),
      shouldSendReply: true,
      detectedIntent: "address_update",
      writeAction: null,
      llmCalled: false,
      templateKey: "address.unserviceable_pincode",
      maskedInput,
      eventSummary: "Rejected unserviceable pincode via TMS pincode check",
      handoverRequested: false,
      rejectedPincode: draft.pincode,
    };
  }

  state.subState = "awaiting_confirmation";
  state.pendingAction = {
    type: "ADDRESS_UPDATE",
    line1: draft.line1,
    landmark: draft.landmark,
    city: draft.city,
    pincode: draft.pincode,
  };

  return {
    nextStatus: "AWAITING_CONFIRMATION",
    language,
    nextState: state,
    replyText: renderConfirmAddress(language, {
      line1: draft.line1,
      landmark: draft.landmark,
      city: draft.city,
      pincode: draft.pincode,
    }),
    shouldSendReply: true,
    detectedIntent: "address_update",
    writeAction: null,
    llmCalled: false,
    templateKey: "confirm.address",
    maskedInput,
    eventSummary: "Parsed address with code & verified pincode; awaiting confirmation",
    handoverRequested: false,
  };
}
