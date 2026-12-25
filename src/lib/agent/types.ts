import type {
  ConversationStatus,
  Language,
  NdrReasonCode,
} from "@prisma/client";
import type { TmsSlot } from "@/lib/tms";

export type AgentIntent =
  | "opt_out"
  | "abuse"
  | "no_promise"
  | "off_topic"
  | "reattempt"
  | "address_update"
  | "prepaid"
  | "rto"
  | "confirm_yes"
  | "confirm_no"
  | "unclear";

export type RefusalSubflow = "refused_at_door" | "not_ordered" | "generic";

export type AgentSubState =
  | "awaiting_intent"
  | "awaiting_address"
  | "awaiting_landmark"
  | "awaiting_pincode"
  | "awaiting_slot_or_date"
  | "awaiting_confirmation";

export type PendingWriteAction =
  | {
      type: "REATTEMPT";
      date: string; // YYYY-MM-DD (IST, not Sunday)
      slot: TmsSlot;
      note?: string;
    }
  | {
      type: "ADDRESS_UPDATE";
      line1: string;
      landmark: string;
      city: string;
      pincode: string;
    }
  | {
      type: "PAYMENT_MODE_PREPAID";
      mode: "prepaid";
    }
  | {
      type: "RTO";
      reason: string;
    }
  | {
      type: "OPT_OUT";
    };

export interface PartialAddressDraft {
  line1?: string;
  landmark?: string;
  city: string;
  pincode?: string;
}

export interface AgentConversationState {
  subState: AgentSubState;
  offTopicCount: number;
  refusalClaimCount: number;
  pendingAction: PendingWriteAction | null;
  addressDraft: PartialAddressDraft | null;
  dateDraft: string | null;
  slotDraft: TmsSlot | null;
}

export interface AgentShipmentContext {
  awb: string;
  ndrId: string;
  brand: string;
  reasonCode: NdrReasonCode;
  courierRemark?: string | null;
  codAmount: number;
  city: string;
  preferredLanguage?: Language | null;
}

export interface AgentConversationSnapshot {
  status: ConversationStatus;
  language: Language;
  state: AgentConversationState;
}

export interface PincodeCheckResult {
  pincode: string;
  serviceable: boolean;
}

export type PincodeChecker = (pincode: string) => Promise<PincodeCheckResult>;

export interface LlmClassification {
  intent: AgentIntent;
  language: Language | null;
  dayOffset: number | null;
  date: string | null;
  slot: TmsSlot | null;
  insistsNotOrdered: boolean;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export interface AgentTurnResult {
  nextStatus: ConversationStatus;
  language: Language;
  nextState: AgentConversationState;
  replyText: string | null;
  shouldSendReply: boolean;
  detectedIntent: AgentIntent | "already_closed";
  writeAction: PendingWriteAction | null;
  llmCalled: boolean;
  llmUsage?: {
    model: string;
    inputTokens: number;
    outputTokens: number;
  };
  templateKey: string | null;
  /** PII-masked version of the customer's message safe for logs and LLM calls. */
  maskedInput: string;
  /** Non-PII audit summary safe to store in Event.payloadJson. */
  eventSummary: string;
  handoverRequested: boolean;
  rejectedPincode?: string;
}

export function createInitialAgentState(): AgentConversationState {
  return {
    subState: "awaiting_intent",
    offTopicCount: 0,
    refusalClaimCount: 0,
    pendingAction: null,
    addressDraft: null,
    dateDraft: null,
    slotDraft: null,
  };
}

export function resolveRefusalSubflow(
  reasonCode: NdrReasonCode,
  courierRemark?: string | null,
): RefusalSubflow {
  if (reasonCode !== "CUSTOMER_REFUSED") {
    return "generic";
  }
  const remark = (courierRemark ?? "").toLowerCase();
  if (remark.includes("not ordered") || remark.includes("never ordered")) {
    return "not_ordered";
  }
  if (remark.includes("refused at door")) {
    return "refused_at_door";
  }
  return "generic";
}
