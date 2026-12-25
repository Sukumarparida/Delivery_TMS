import type { ConversationStatus, Language } from "@prisma/client";
import {
  STATIC_TEMPLATES,
  createInitialAgentState,
  createOpeningTurn,
  maskForLlmAndLogs,
  processCustomerTurn,
  type AgentConversationState,
  type AgentShipmentContext,
  type PendingWriteAction,
} from "@/lib/agent";
import type { LlmProvider } from "@/lib/llm/provider";
import {
  decryptSecret,
  encryptSecret,
  getPhoneLast4,
  hashPhone,
} from "@/lib/security/pii";
import type { TmsClient, TmsNdrEvent } from "@/lib/tms";
import type { OrchestratorStore, ShipmentRecord } from "./store";

export class OrchestratorNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrchestratorNotFoundError";
  }
}

export class OrchestratorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrchestratorConfigError";
  }
}

export interface OrchestratorOptions {
  store: OrchestratorStore;
  createTmsClientForKey: (apiKey: string) => TmsClient;
  llm: LlmProvider;
  secretForPii: string;
  defaultTmsApiKey?: string;
  reminderDelayMinutes?: number;
  handoverDelayMinutes?: number;
  now?: () => Date;
  /** Rough LLM cost estimation in micro-INR per 1,000 tokens (1 INR = 1e6 micro-INR). */
  inputCostMicroInrPer1k?: number;
  outputCostMicroInrPer1k?: number;
}

export interface StartConversationResult {
  conversation_id: string;
  messages: Array<{ text: string }>;
  alreadyExisted?: boolean;
  suppressedOptOut?: boolean;
}

export interface HandleMessageResult {
  messages: Array<{ text: string }>;
}

export interface PollOpenNdrsResult {
  polledCount: number;
  startedCount: number;
  skippedExistingCount: number;
  suppressedOptOutCount: number;
}

export interface ReminderHandoverResult {
  remindersSent: number;
  handedOver: number;
}

function toAgentState(raw: unknown): AgentConversationState {
  if (raw && typeof raw === "object" && "subState" in raw) {
    return raw as AgentConversationState;
  }
  return createInitialAgentState();
}

function toShipmentContext(s: ShipmentRecord): AgentShipmentContext {
  return {
    awb: s.awb,
    ndrId: s.ndrId,
    brand: s.brand,
    reasonCode: s.reasonCode,
    courierRemark: s.courierRemark,
    codAmount: s.codAmount,
    city: s.addressCity,
    preferredLanguage: s.preferredLanguage,
  };
}

function normalizeLanguage(lang: string | null | undefined): Language | null {
  if (lang === "en" || lang === "hinglish" || lang === "hi" || lang === "ta") {
    return lang;
  }
  return null;
}

function sanitizeMessageForLog(msg: string, apiKey: string): string {
  const withoutKey = apiKey ? msg.split(apiKey).join("[REDACTED_API_KEY]") : msg;
  return maskForLlmAndLogs(withoutKey);
}

function extractOutcomeFromAction(action: PendingWriteAction): string {
  switch (action.type) {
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

export class NdrOrchestrator {
  private readonly store: OrchestratorStore;
  private readonly createTmsClientForKey: (apiKey: string) => TmsClient;
  private readonly llm: LlmProvider;
  private readonly secretForPii: string;
  private readonly defaultTmsApiKey?: string;
  private readonly reminderDelayMs: number;
  private readonly handoverDelayMs: number;
  private readonly now: () => Date;
  private readonly inputCostMicroInrPer1k: number;
  private readonly outputCostMicroInrPer1k: number;

  constructor(options: OrchestratorOptions) {
    this.store = options.store;
    this.createTmsClientForKey = options.createTmsClientForKey;
    this.llm = options.llm;
    this.secretForPii = options.secretForPii;
    this.defaultTmsApiKey = options.defaultTmsApiKey;
    this.reminderDelayMs = (options.reminderDelayMinutes ?? 60) * 60_000;
    this.handoverDelayMs = (options.handoverDelayMinutes ?? 60) * 60_000;
    this.now = options.now ?? (() => new Date());
    // Default rough estimate for Gemini Flash-class pricing (~₹0.015 / 1k input, ₹0.06 / 1k output)
    this.inputCostMicroInrPer1k = options.inputCostMicroInrPer1k ?? 15_000;
    this.outputCostMicroInrPer1k = options.outputCostMicroInrPer1k ?? 60_000;
  }

  /**
   * Fetches the NDR event for an AWB using the supplied TMS API key,
   * upserts Shipment, creates/loads Conversation (storing encrypted per-conversation key),
   * sends the opening message (unless globally opted out), and records every Event.
   */
  async startConversationForAwb(params: {
    awb: string;
    tmsApiKey: string;
    source?: "TMS_POLL" | "TMS_WEBHOOK" | "OPS";
  }): Promise<StartConversationResult> {
    const apiKey = params.tmsApiKey.trim();
    if (!apiKey) {
      throw new OrchestratorConfigError("tms_api_key is required");
    }

    const tms = this.createTmsClientForKey(apiKey);
    const events = await tms.listNdrs({ awb: params.awb });
    const ndr = events.find((e) => e.awb === params.awb) ?? events[0];
    if (!ndr) {
      throw new OrchestratorNotFoundError(
        `No NDR event found in TMS for AWB ${params.awb}`,
      );
    }

    return this.startConversationFromNdr({
      ndr,
      tmsApiKey: apiKey,
      source: params.source ?? "TMS_POLL",
    });
  }

  /**
   * Starts (or returns an existing) rescue conversation for a known NDR event.
   */
  async startConversationFromNdr(params: {
    ndr: TmsNdrEvent;
    tmsApiKey?: string;
    source: "TMS_POLL" | "TMS_WEBHOOK" | "OPS";
  }): Promise<StartConversationResult> {
    const now = this.now();
    const { ndr } = params;
    const phoneHash = hashPhone(ndr.customer.phone, this.secretForPii);
    const phoneLast4 = getPhoneLast4(ndr.customer.phone);
    const encryptedKey = params.tmsApiKey
      ? encryptSecret(params.tmsApiKey.trim(), this.secretForPii)
      : null;

    const shipment = await this.store.upsertShipment({
      awb: ndr.awb,
      ndrId: ndr.ndr_id,
      brand: ndr.brand,
      reasonCode: ndr.reason_code,
      courierRemark: ndr.courier_remark ?? null,
      attemptNo: ndr.attempt_no,
      attemptedAt: new Date(ndr.attempted_at),
      paymentMode: ndr.payment_mode === "PREPAID" ? "PREPAID" : "COD",
      codAmount: ndr.cod_amount,
      customerName: ndr.customer.name,
      customerPhone: ndr.customer.phone,
      customerPhoneHash: phoneHash,
      customerPhoneLast4: phoneLast4,
      preferredLanguage: normalizeLanguage(ndr.customer.preferred_language),
      addressLine1: ndr.address.line1,
      addressLandmark: ndr.address.landmark ?? null,
      addressCity: ndr.address.city,
      addressPincode: ndr.address.pincode,
      itemsJson: ndr.items ?? [],
      tmsStatus: "open",
      lastSyncedAt: now,
    });

    await this.store.createEvent({
      shipmentId: shipment.id,
      source: params.source,
      eventType: "ndr.ingested",
      dedupeKey: `ndr.ingested:${ndr.ndr_id}`,
      payloadJson: {
        awb: ndr.awb,
        ndrId: ndr.ndr_id,
        brand: ndr.brand,
        reasonCode: ndr.reason_code,
        attemptNo: ndr.attempt_no,
        preferredLanguage: normalizeLanguage(ndr.customer.preferred_language),
        phoneLast4,
      },
    });

    let conversation = await this.store.findConversationByNdrId(ndr.ndr_id);
    if (conversation) {
      if (encryptedKey) {
        conversation = await this.store.updateConversation(conversation.id, {
          tmsApiKeyEnc: encryptedKey,
        });
      }
      const existingMessages = await this.store.listMessages(conversation.id);
      if (existingMessages.length > 0 || conversation.status === "OPTED_OUT") {
        return {
          conversation_id: conversation.id,
          messages: existingMessages
            .filter((m) => m.role === "BOT" || m.role === "AGENT")
            .map((m) => ({ text: m.content })),
          alreadyExisted: true,
          suppressedOptOut: conversation.status === "OPTED_OUT",
        };
      }
    } else {
      const optedOut = await this.store.isOptedOut(phoneHash);
      conversation = await this.store.createConversation({
        shipmentId: shipment.id,
        awb: shipment.awb,
        ndrId: shipment.ndrId,
        status: optedOut ? "OPTED_OUT" : "PENDING_OUTREACH",
        owner: "BOT",
        language: shipment.preferredLanguage ?? "en",
        pendingActionJson: createInitialAgentState(),
        tmsApiKeyEnc: encryptedKey,
      });

      if (optedOut) {
        await this.store.createEvent({
          shipmentId: shipment.id,
          conversationId: conversation.id,
          source: "OPT_OUT",
          eventType: "outreach.suppressed_opt_out",
          payloadJson: {
            awb: shipment.awb,
            ndrId: shipment.ndrId,
            phoneLast4,
          },
        });
        return {
          conversation_id: conversation.id,
          messages: [],
          alreadyExisted: false,
          suppressedOptOut: true,
        };
      }
    }

    // Generate reviewed opening turn and persist Message + state transition Events.
    const opening = createOpeningTurn({
      shipment: toShipmentContext(shipment),
      now,
    });
    const prevStatus = conversation.status;

    const reminderDueAt = new Date(now.getTime() + this.reminderDelayMs);
    const handoverDueAt = new Date(
      now.getTime() + this.reminderDelayMs + this.handoverDelayMs,
    );

    conversation = await this.store.updateConversation(conversation.id, {
      status: opening.nextStatus,
      language: opening.language,
      firstMessagedAt: now,
      lastBotMessageAt: now,
      reminderDueAt,
      handoverDueAt,
      pendingActionJson: opening.nextState,
    });

    await this.store.createEvent({
      shipmentId: shipment.id,
      conversationId: conversation.id,
      source: "ORCHESTRATOR",
      eventType: "conversation.status_changed",
      payloadJson: {
        from: prevStatus,
        to: opening.nextStatus,
        reason: "opening_sent",
      },
    });

    const msg = await this.store.createMessage({
      conversationId: conversation.id,
      role: "BOT",
      content: opening.replyText,
      redactedContent: maskForLlmAndLogs(opening.replyText),
      language: opening.language,
      intent: "opening",
      metadataJson: { templateKey: opening.templateKey },
    });

    await this.store.createEvent({
      shipmentId: shipment.id,
      conversationId: conversation.id,
      source: "CHAT",
      eventType: "message.sent",
      payloadJson: {
        messageId: msg.id,
        role: "BOT",
        language: opening.language,
        templateKey: opening.templateKey,
        redactedText: msg.redactedContent,
      },
    });

    return {
      conversation_id: conversation.id,
      messages: [{ text: opening.replyText }],
    };
  }

  /**
   * Processes one incoming customer message end-to-end.
   * Awaits ALL actions — including pincode checks, TMS writes, Shipment updates,
   * Messages, and Event timeline records — BEFORE returning.
   */
  async handleIncomingMessage(params: {
    conversationId: string;
    text: string;
  }): Promise<HandleMessageResult> {
    const now = this.now();
    const conversation = await this.store.findConversationById(
      params.conversationId,
    );
    if (!conversation) {
      throw new OrchestratorNotFoundError(
        `Conversation not found: ${params.conversationId}`,
      );
    }

    const shipment = await this.store.findShipmentById(conversation.shipmentId);
    if (!shipment) {
      throw new OrchestratorNotFoundError(
        `Shipment not found for conversation: ${params.conversationId}`,
      );
    }

    const rawText = params.text;
    const maskedText = maskForLlmAndLogs(rawText);

    // 1. Persist incoming customer message + audit event (masked text ONLY in Event).
    const incomingMsg = await this.store.createMessage({
      conversationId: conversation.id,
      role: "CUSTOMER",
      content: rawText,
      redactedContent: maskedText,
      language: conversation.language,
      intent: null,
    });

    await this.store.createEvent({
      shipmentId: shipment.id,
      conversationId: conversation.id,
      source: "CHAT",
      eventType: "message.received",
      payloadJson: {
        messageId: incomingMsg.id,
        role: "CUSTOMER",
        redactedText: maskedText,
      },
    });

    // 2. Global OptOut defense-in-depth: never reply or invoke LLM if phone is opted out.
    if (
      conversation.status === "OPTED_OUT" ||
      (await this.store.isOptedOut(shipment.customerPhoneHash))
    ) {
      if (conversation.status !== "OPTED_OUT") {
        await this.store.updateConversation(conversation.id, {
          status: "OPTED_OUT",
          closedAt: now,
          reminderDueAt: null,
          handoverDueAt: null,
        });
        await this.store.createEvent({
          shipmentId: shipment.id,
          conversationId: conversation.id,
          source: "OPT_OUT",
          eventType: "conversation.status_changed",
          payloadJson: {
            from: conversation.status,
            to: "OPTED_OUT",
            reason: "global_opt_out_registry",
          },
        });
      }
      return { messages: [] };
    }

    // 2b. Human takeover guard: when a human agent owns the conversation, STOP the bot.
    // The customer's message is already persisted above so the agent sees it live.
    if (conversation.owner === "HUMAN") {
      await this.store.updateConversation(conversation.id, {
        lastCustomerMessageAt: now,
      });
      return { messages: [] };
    }

    const apiKey = this.resolveConversationApiKey(conversation.tmsApiKeyEnc);
    const tms = this.createTmsClientForKey(apiKey);

    // 3. Run deterministic state machine (with live TMS pincode serviceability check).
    let pincodeCheckFailed = false;
    let turn;
    try {
      turn = await processCustomerTurn({
        shipment: toShipmentContext(shipment),
        conversation: {
          status: conversation.status,
          language: conversation.language,
          state: toAgentState(conversation.pendingActionJson),
        },
        customerText: rawText,
        llm: this.llm,
        checkPincode: async (pincode) => {
          try {
            const res = await tms.checkPincode(pincode);
            return {
              pincode,
              serviceable: Boolean(res.serviceable),
            };
          } catch (err) {
            pincodeCheckFailed = true;
            throw err;
          }
        },
        now,
      });
    } catch (err) {
      if (pincodeCheckFailed) {
        const safeErr = sanitizeMessageForLog(
          err instanceof Error ? err.message : "Pincode check failed",
          apiKey,
        );
        await this.store.createEvent({
          shipmentId: shipment.id,
          conversationId: conversation.id,
          source: "TMS_WRITE",
          eventType: "pincode_check.failed",
          payloadJson: { error: safeErr },
        });
        return this.handoverAfterFailure({
          shipment,
          conversationId: conversation.id,
          previousStatus: conversation.status,
          language: conversation.language,
          nextState: toAgentState(conversation.pendingActionJson),
          reason: "pincode_check_failed",
          now,
        });
      }
      throw err;
    }

    // Compute incremental LLM cost in micro-INR
    const llmCostMicroInrIncrement = turn.llmUsage
      ? Math.round(
          (turn.llmUsage.inputTokens / 1000) * this.inputCostMicroInrPer1k +
            (turn.llmUsage.outputTokens / 1000) * this.outputCostMicroInrPer1k,
        )
      : 0;

    // Record status transition event if status changed (before write executes)
    let currentStatus: ConversationStatus = conversation.status;

    if (turn.writeAction) {
      // 4. Execute TMS write SYNCHRONOUSLY before confirming to the customer.
      const action = turn.writeAction;

      // For STOP / OPT_OUT: record global opt-out in our DB FIRST so we NEVER message again
      // even if the remote TMS opt-out call fails.
      if (action.type === "OPT_OUT") {
        await this.store.recordOptOut({
          phoneHash: shipment.customerPhoneHash,
          phoneLast4: shipment.customerPhoneLast4,
          sourceAwb: shipment.awb,
          reason: "customer_stop",
        });
        await this.store.createEvent({
          shipmentId: shipment.id,
          conversationId: conversation.id,
          source: "OPT_OUT",
          eventType: "opt_out.recorded",
          payloadJson: {
            awb: shipment.awb,
            phoneLast4: shipment.customerPhoneLast4,
          },
        });
      }

      await this.store.createEvent({
        shipmentId: shipment.id,
        conversationId: conversation.id,
        source: "TMS_WRITE",
        eventType: "tms_write.started",
        payloadJson: {
          action: action.type,
          awb: shipment.awb,
          ndrId: shipment.ndrId,
        },
      });

      try {
        const writeResult = await this.executeTmsWrite({
          tms,
          shipment,
          conversationId: conversation.id,
          action,
        });

        await this.store.createEvent({
          shipmentId: shipment.id,
          conversationId: conversation.id,
          source: "TMS_WRITE",
          eventType: "tms_write.succeeded",
          payloadJson: {
            action: action.type,
            writeId: writeResult.writeId,
            idempotencyKey: writeResult.idempotencyKey,
            deduped: writeResult.deduped,
            status: writeResult.status,
            attempts: writeResult.attempts,
          },
        });

        const outcome = extractOutcomeFromAction(action);
        const isRescued =
          action.type === "REATTEMPT" ||
          action.type === "ADDRESS_UPDATE" ||
          action.type === "PAYMENT_MODE_PREPAID";

        await this.store.updateShipmentOutcome(shipment.id, {
          rescued: isRescued,
          resolvedOutcome: outcome,
          resolvedAt: now,
          ...(action.type === "PAYMENT_MODE_PREPAID"
            ? { paymentMode: "PREPAID" }
            : {}),
          ...(action.type === "ADDRESS_UPDATE"
            ? {
                addressLine1: action.line1,
                addressLandmark: action.landmark,
                addressCity: action.city,
                addressPincode: action.pincode,
              }
            : {}),
        });

        if (action.type === "OPT_OUT") {
          await this.store.markOptOutSynced(shipment.customerPhoneHash, now);
        }

        await this.store.updateConversation(conversation.id, {
          status: turn.nextStatus,
          language: turn.language,
          lastCustomerMessageAt: now,
          lastBotMessageAt: turn.shouldSendReply ? now : conversation.lastBotMessageAt,
          closedAt: now,
          reminderDueAt: null,
          handoverDueAt: null,
          pendingActionJson: turn.nextState,
          llmCostMicroInrIncrement,
        });

        if (turn.nextStatus !== currentStatus) {
          await this.store.createEvent({
            shipmentId: shipment.id,
            conversationId: conversation.id,
            source: "ORCHESTRATOR",
            eventType: "conversation.status_changed",
            payloadJson: {
              from: currentStatus,
              to: turn.nextStatus,
              reason: turn.eventSummary,
            },
          });
          currentStatus = turn.nextStatus;
        }

        if (turn.shouldSendReply && turn.replyText) {
          const outMsg = await this.store.createMessage({
            conversationId: conversation.id,
            role: "BOT",
            content: turn.replyText,
            redactedContent: maskForLlmAndLogs(turn.replyText),
            language: turn.language,
            intent: turn.detectedIntent,
            metadataJson: {
              templateKey: turn.templateKey,
              writeAction: action.type,
              writeId: writeResult.writeId,
            },
          });
          await this.store.createEvent({
            shipmentId: shipment.id,
            conversationId: conversation.id,
            source: "CHAT",
            eventType: "message.sent",
            payloadJson: {
              messageId: outMsg.id,
              role: "BOT",
              language: turn.language,
              templateKey: turn.templateKey,
              redactedText: outMsg.redactedContent,
            },
          });
          return { messages: [{ text: turn.replyText }] };
        }
        return { messages: [] };
      } catch (err) {
        const safeErr = sanitizeMessageForLog(
          err instanceof Error ? err.message : "TMS write failed",
          apiKey,
        );

        await this.store.createEvent({
          shipmentId: shipment.id,
          conversationId: conversation.id,
          source: "TMS_WRITE",
          eventType: "tms_write.failed",
          payloadJson: {
            action: action.type,
            awb: shipment.awb,
            error: safeErr,
          },
        });

        // For STOP / OPT_OUT: customer stays globally OPTED_OUT (never messaged again);
        // log sync failure for the ops desk to retry TMS opt-out without bothering the customer.
        if (action.type === "OPT_OUT") {
          await this.store.updateConversation(conversation.id, {
            status: "OPTED_OUT",
            owner: "HUMAN",
            language: turn.language,
            lastCustomerMessageAt: now,
            lastBotMessageAt: now,
            handedOverAt: now,
            closedAt: now,
            reminderDueAt: null,
            handoverDueAt: null,
            pendingActionJson: turn.nextState,
            llmCostMicroInrIncrement,
          });
          await this.store.createEvent({
            shipmentId: shipment.id,
            conversationId: conversation.id,
            source: "ORCHESTRATOR",
            eventType: "conversation.status_changed",
            payloadJson: {
              from: currentStatus,
              to: "OPTED_OUT",
              reason: "opt_out_recorded_tms_sync_failed",
            },
          });
          const optOutReply = STATIC_TEMPLATES.opt_out[turn.language];
          const outMsg = await this.store.createMessage({
            conversationId: conversation.id,
            role: "BOT",
            content: optOutReply,
            redactedContent: maskForLlmAndLogs(optOutReply),
            language: turn.language,
            intent: "opt_out",
            metadataJson: { templateKey: "guard.opt_out", tmsSyncFailed: true },
          });
          await this.store.createEvent({
            shipmentId: shipment.id,
            conversationId: conversation.id,
            source: "CHAT",
            eventType: "message.sent",
            payloadJson: {
              messageId: outMsg.id,
              role: "BOT",
              language: turn.language,
              templateKey: "guard.opt_out",
              redactedText: outMsg.redactedContent,
            },
          });
          return { messages: [{ text: optOutReply }] };
        }

        // For all other writes (reattempt, address, prepaid, rto):
        // NEVER tell the customer it succeeded! Hand over to the desk.
        return this.handoverAfterFailure({
          shipment,
          conversationId: conversation.id,
          previousStatus: currentStatus,
          language: turn.language,
          nextState: turn.nextState,
          reason: `tms_write_failed:${action.type}`,
          now,
          llmCostMicroInrIncrement,
        });
      }
    }

    // 5. No TMS write on this turn — persist state, handover (if requested), and reply.
    const isTerminal =
      turn.nextStatus === "OPTED_OUT" ||
      turn.nextStatus === "CLOSED_POLITELY" ||
      turn.nextStatus === "RESOLVED" ||
      turn.nextStatus === "HANDED_OVER";

    await this.store.updateConversation(conversation.id, {
      status: turn.nextStatus,
      owner: turn.handoverRequested ? "HUMAN" : conversation.owner,
      language: turn.language,
      lastCustomerMessageAt: now,
      lastBotMessageAt: turn.shouldSendReply ? now : conversation.lastBotMessageAt,
      handedOverAt: turn.handoverRequested ? now : conversation.handedOverAt,
      closedAt:
        turn.nextStatus === "CLOSED_POLITELY" || turn.nextStatus === "RESOLVED"
          ? now
          : conversation.closedAt,
      reminderDueAt:
        isTerminal || conversation.reminderCount > 0
          ? null
          : new Date(now.getTime() + this.reminderDelayMs),
      handoverDueAt: isTerminal
        ? null
        : conversation.reminderCount > 0
          ? new Date(now.getTime() + this.handoverDelayMs)
          : new Date(now.getTime() + this.reminderDelayMs + this.handoverDelayMs),
      pendingActionJson: turn.nextState,
      llmCostMicroInrIncrement,
    });

    if (turn.nextStatus !== currentStatus) {
      await this.store.createEvent({
        shipmentId: shipment.id,
        conversationId: conversation.id,
        source: "ORCHESTRATOR",
        eventType: "conversation.status_changed",
        payloadJson: {
          from: currentStatus,
          to: turn.nextStatus,
          reason: turn.eventSummary,
        },
      });
    }

    if (turn.handoverRequested) {
      await this.store.createEvent({
        shipmentId: shipment.id,
        conversationId: conversation.id,
        source: "ORCHESTRATOR",
        eventType: "conversation.handover",
        payloadJson: { reason: turn.eventSummary },
      });
    }

    if (turn.shouldSendReply && turn.replyText) {
      const outMsg = await this.store.createMessage({
        conversationId: conversation.id,
        role: "BOT",
        content: turn.replyText,
        redactedContent: maskForLlmAndLogs(turn.replyText),
        language: turn.language,
        intent: turn.detectedIntent,
        metadataJson: {
          templateKey: turn.templateKey,
          llmCalled: turn.llmCalled,
          ...(turn.rejectedPincode
            ? { rejectedPincode: turn.rejectedPincode }
            : {}),
        },
      });
      await this.store.createEvent({
        shipmentId: shipment.id,
        conversationId: conversation.id,
        source: "CHAT",
        eventType: "message.sent",
        payloadJson: {
          messageId: outMsg.id,
          role: "BOT",
          language: turn.language,
          templateKey: turn.templateKey,
          redactedText: outMsg.redactedContent,
        },
      });
      return { messages: [{ text: turn.replyText }] };
    }

    return { messages: [] };
  }

  /**
   * Polls all open NDRs from the TMS and starts one conversation per ndr_id.
   * Deduplicates cleanly against conversations already created by polling or webhook.
   */
  async pollOpenNdrs(params?: {
    tmsApiKey?: string;
  }): Promise<PollOpenNdrsResult> {
    const apiKey = (params?.tmsApiKey ?? this.defaultTmsApiKey ?? "").trim();
    if (!apiKey) {
      throw new OrchestratorConfigError("TMS_API_KEY is required for polling");
    }

    const tms = this.createTmsClientForKey(apiKey);
    const events = await tms.listNdrs({ status: "open" });

    let startedCount = 0;
    let skippedExistingCount = 0;
    let suppressedOptOutCount = 0;

    for (const ndr of events) {
      const existing = await this.store.findConversationByNdrId(ndr.ndr_id);
      if (existing) {
        skippedExistingCount += 1;
        continue;
      }

      const res = await this.startConversationFromNdr({
        ndr,
        source: "TMS_POLL",
      });
      if (res.suppressedOptOut) {
        suppressedOptOutCount += 1;
      } else if (!res.alreadyExisted) {
        startedCount += 1;
      } else {
        skippedExistingCount += 1;
      }
    }

    return {
      polledCount: events.length,
      startedCount,
      skippedExistingCount,
      suppressedOptOutCount,
    };
  }

  /**
   * Sends at most ONE reminder after 1 hour of customer silence,
   * and hands over to the ops desk after another hour of silence.
   */
  async processRemindersAndHandovers(): Promise<ReminderHandoverResult> {
    const now = this.now();
    let remindersSent = 0;
    let handedOver = 0;

    // 1. Due for 1-hour reminder
    const dueReminders = await this.store.listConversationsDueForReminder(now);
    for (const conv of dueReminders) {
      const shipment = await this.store.findShipmentById(conv.shipmentId);
      if (shipment && (await this.store.isOptedOut(shipment.customerPhoneHash))) {
        await this.store.updateConversation(conv.id, {
          status: "OPTED_OUT",
          reminderDueAt: null,
          handoverDueAt: null,
          closedAt: now,
        });
        continue;
      }

      const reminderText = STATIC_TEMPLATES.reminder[conv.language];
      const nextHandoverDueAt = new Date(now.getTime() + this.handoverDelayMs);

      await this.store.updateConversation(conv.id, {
        status: "REMINDED",
        reminderCount: 1,
        reminderDueAt: null,
        handoverDueAt: nextHandoverDueAt,
        lastBotMessageAt: now,
      });

      await this.store.createEvent({
        shipmentId: conv.shipmentId,
        conversationId: conv.id,
        source: "ORCHESTRATOR",
        eventType: "conversation.status_changed",
        payloadJson: {
          from: conv.status,
          to: "REMINDED",
          reason: "silence_reminder_1h",
        },
      });

      const msg = await this.store.createMessage({
        conversationId: conv.id,
        role: "BOT",
        content: reminderText,
        redactedContent: maskForLlmAndLogs(reminderText),
        language: conv.language,
        intent: "reminder",
        metadataJson: { templateKey: "reminder.1h" },
      });

      await this.store.createEvent({
        shipmentId: conv.shipmentId,
        conversationId: conv.id,
        source: "CHAT",
        eventType: "message.sent",
        payloadJson: {
          messageId: msg.id,
          role: "BOT",
          language: conv.language,
          templateKey: "reminder.1h",
          redactedText: msg.redactedContent,
        },
      });

      remindersSent += 1;
    }

    // 2. Due for handover after another hour of silence
    const dueHandovers = await this.store.listConversationsDueForHandover(now);
    for (const conv of dueHandovers) {
      const handoverText = STATIC_TEMPLATES.handover[conv.language];

      await this.store.updateConversation(conv.id, {
        status: "HANDED_OVER",
        owner: "HUMAN",
        handedOverAt: now,
        handoverDueAt: null,
        reminderDueAt: null,
        lastBotMessageAt: now,
      });

      await this.store.createEvent({
        shipmentId: conv.shipmentId,
        conversationId: conv.id,
        source: "ORCHESTRATOR",
        eventType: "conversation.status_changed",
        payloadJson: {
          from: conv.status,
          to: "HANDED_OVER",
          reason: "silence_handover_after_reminder",
        },
      });

      await this.store.createEvent({
        shipmentId: conv.shipmentId,
        conversationId: conv.id,
        source: "ORCHESTRATOR",
        eventType: "conversation.handover",
        payloadJson: { reason: "silence_handover_after_reminder" },
      });

      const msg = await this.store.createMessage({
        conversationId: conv.id,
        role: "BOT",
        content: handoverText,
        redactedContent: maskForLlmAndLogs(handoverText),
        language: conv.language,
        intent: "handover",
        metadataJson: { templateKey: "guard.handover" },
      });

      await this.store.createEvent({
        shipmentId: conv.shipmentId,
        conversationId: conv.id,
        source: "CHAT",
        eventType: "message.sent",
        payloadJson: {
          messageId: msg.id,
          role: "BOT",
          language: conv.language,
          templateKey: "guard.handover",
          redactedText: msg.redactedContent,
        },
      });

      handedOver += 1;
    }

    return { remindersSent, handedOver };
  }

  /**
   * Handles a customer message arriving from the unguessable web chat link (/chat/[token]).
   */
  async handleIncomingMessageByToken(params: {
    accessToken: string;
    text: string;
  }): Promise<HandleMessageResult> {
    const conv = await this.store.findConversationByAccessToken(
      params.accessToken,
    );
    if (!conv) {
      throw new OrchestratorNotFoundError("Conversation not found");
    }
    return this.handleIncomingMessage({
      conversationId: conv.id,
      text: params.text,
    });
  }

  private resolveConversationApiKey(tmsApiKeyEnc: string | null): string {
    if (tmsApiKeyEnc) {
      return decryptSecret(tmsApiKeyEnc, this.secretForPii);
    }
    if (this.defaultTmsApiKey && this.defaultTmsApiKey.trim()) {
      return this.defaultTmsApiKey.trim();
    }
    throw new OrchestratorConfigError(
      "No TMS API key configured for this conversation",
    );
  }

  private async executeTmsWrite(params: {
    tms: TmsClient;
    shipment: ShipmentRecord;
    conversationId: string;
    action: PendingWriteAction;
  }) {
    const { tms, shipment, conversationId, action } = params;
    switch (action.type) {
      case "REATTEMPT":
        return tms.scheduleReattempt({
          shipmentId: shipment.id,
          conversationId,
          awb: shipment.awb,
          ndrId: shipment.ndrId,
          payload: {
            date: action.date,
            slot: action.slot,
            ...(action.note ? { note: action.note } : {}),
          },
        });
      case "ADDRESS_UPDATE":
        return tms.updateAddress({
          shipmentId: shipment.id,
          conversationId,
          awb: shipment.awb,
          ndrId: shipment.ndrId,
          payload: {
            line1: action.line1,
            landmark: action.landmark,
            city: action.city,
            pincode: action.pincode,
          },
        });
      case "PAYMENT_MODE_PREPAID":
        return tms.switchPaymentMode({
          shipmentId: shipment.id,
          conversationId,
          awb: shipment.awb,
          ndrId: shipment.ndrId,
        });
      case "RTO":
        return tms.markRto({
          shipmentId: shipment.id,
          conversationId,
          awb: shipment.awb,
          ndrId: shipment.ndrId,
          payload: { reason: action.reason },
        });
      case "OPT_OUT":
        return tms.optOut({
          shipmentId: shipment.id,
          conversationId,
          awb: shipment.awb,
          ndrId: shipment.ndrId,
        });
    }
  }

  private async handoverAfterFailure(params: {
    shipment: ShipmentRecord;
    conversationId: string;
    previousStatus: ConversationStatus;
    language: Language;
    nextState: AgentConversationState;
    reason: string;
    now: Date;
    llmCostMicroInrIncrement?: number;
  }): Promise<HandleMessageResult> {
    const handoverText = STATIC_TEMPLATES.write_failed_handover[params.language];

    await this.store.updateConversation(params.conversationId, {
      status: "HANDED_OVER",
      owner: "HUMAN",
      language: params.language,
      lastCustomerMessageAt: params.now,
      lastBotMessageAt: params.now,
      handedOverAt: params.now,
      reminderDueAt: null,
      handoverDueAt: null,
      pendingActionJson: params.nextState,
      llmCostMicroInrIncrement: params.llmCostMicroInrIncrement,
    });

    await this.store.createEvent({
      shipmentId: params.shipment.id,
      conversationId: params.conversationId,
      source: "ORCHESTRATOR",
      eventType: "conversation.status_changed",
      payloadJson: {
        from: params.previousStatus,
        to: "HANDED_OVER",
        reason: params.reason,
      },
    });

    await this.store.createEvent({
      shipmentId: params.shipment.id,
      conversationId: params.conversationId,
      source: "ORCHESTRATOR",
      eventType: "conversation.handover",
      payloadJson: { reason: params.reason },
    });

    const outMsg = await this.store.createMessage({
      conversationId: params.conversationId,
      role: "BOT",
      content: handoverText,
      redactedContent: maskForLlmAndLogs(handoverText),
      language: params.language,
      intent: "handover",
      metadataJson: { templateKey: "guard.write_failed_handover", reason: params.reason },
    });

    await this.store.createEvent({
      shipmentId: params.shipment.id,
      conversationId: params.conversationId,
      source: "CHAT",
      eventType: "message.sent",
      payloadJson: {
        messageId: outMsg.id,
        role: "BOT",
        language: params.language,
        templateKey: "guard.write_failed_handover",
        redactedText: outMsg.redactedContent,
      },
    });

    return { messages: [{ text: handoverText }] };
  }
}
