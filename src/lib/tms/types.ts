/**
 * TypeScript contracts strictly matching the documented Dellivery TMS API:
 * https://d2fx6o52qv8n2b.cloudfront.net
 */

import type { TmsWriteAction } from "@prisma/client";

export type TmsReasonCode =
  | "CUSTOMER_NOT_REACHABLE"
  | "ADDRESS_ISSUE"
  | "FUTURE_DELIVERY_REQUESTED"
  | "CUSTOMER_REFUSED"
  | "COD_NOT_READY";

export type TmsSlot = "morning" | "afternoon" | "evening";

export type TmsNdrStatusFilter = "open" | "closed";

export type TmsRequestPriority = "write" | "read" | "poll";

export interface TmsCustomer {
  name: string;
  phone: string;
  preferred_language: "en" | "hi" | "ta" | null;
}

export interface TmsAddress {
  line1: string;
  landmark?: string;
  city: string;
  pincode: string;
}

export interface TmsItem {
  sku: string;
  name: string;
  qty: number;
}

export interface TmsNdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: TmsReasonCode;
  courier_remark?: string | null;
  attempt_no: number;
  attempted_at: string;
  payment_mode: "COD" | "PREPAID";
  cod_amount: number;
  customer: TmsCustomer;
  address: TmsAddress;
  items: TmsItem[];
}

export interface TmsNdrListResponse {
  items?: TmsNdrEvent[];
  events?: TmsNdrEvent[];
  data?: TmsNdrEvent[];
  results?: TmsNdrEvent[];
  page?: number;
  per_page?: number;
  next_page: number | null;
  [key: string]: unknown;
}

export interface TmsShipmentResponse {
  awb?: string;
  status?: string;
  timeline?: unknown[];
  [key: string]: unknown;
}

export interface TmsPincodeResponse {
  pincode?: string;
  serviceable?: boolean;
  [key: string]: unknown;
}

export interface TmsReattemptRequest {
  date: string; // YYYY-MM-DD (today to +3 days IST, not Sunday)
  slot: TmsSlot;
  note?: string;
}

export interface TmsAddressUpdateRequest {
  line1: string;
  landmark: string;
  city: string;
  pincode: string;
}

export interface TmsPaymentModeRequest {
  mode: "prepaid";
}

export interface TmsRtoRequest {
  reason: string;
}

export type TmsOptOutRequest = Record<string, never>;

export interface TmsWebhookRegisterRequest {
  url: string;
}

export interface TmsSandboxNdrRequest {
  reason_code: TmsReasonCode;
  language?: "en" | "hi" | "ta";
  customer_name?: string;
}

export interface TmsWriteCallInput<TPayload> {
  shipmentId: string;
  conversationId?: string | null;
  awb: string;
  ndrId: string;
  payload: TPayload;
}

export interface TmsWriteExecutionResult<TResponse = Record<string, unknown>> {
  writeId: string;
  action: TmsWriteAction;
  idempotencyKey: string;
  endpoint: string;
  deduped: boolean;
  status: number;
  attempts: number;
  data: TResponse;
}
