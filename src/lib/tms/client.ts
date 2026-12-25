import type { PrismaClient, TmsWriteAction } from "@prisma/client";
import { TmsApiError, TmsRateLimitError, TmsTimeoutError, TmsError } from "./errors";
import { deriveIdempotencyKey, hashApiKey } from "./idempotency";
import {
  PrismaRateLimitStore,
  TmsRateLimiter,
} from "./rate-limiter";
import {
  PrismaTmsWriteStore,
  type TmsWriteStore,
} from "./write-store";
import type {
  TmsAddressUpdateRequest,
  TmsNdrEvent,
  TmsNdrListResponse,
  TmsNdrStatusFilter,
  TmsPaymentModeRequest,
  TmsPincodeResponse,
  TmsReattemptRequest,
  TmsRequestPriority,
  TmsRtoRequest,
  TmsShipmentResponse,
  TmsWriteCallInput,
  TmsWriteExecutionResult,
} from "./types";

export const DEFAULT_TMS_BASE_URL = "https://d2fx6o52qv8n2b.cloudfront.net";
export const DEFAULT_PER_PAGE = 50;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BASE_BACKOFF_MS = 250;
export const DEFAULT_MAX_BACKOFF_MS = 8_000;
export const DEFAULT_MAX_PAGES = 200;

export interface TmsClientOptions {
  /** Bearer API key for this TMS tenant (parameterized, never read from a global). */
  apiKey: string;
  baseUrl?: string;
  db?: PrismaClient;
  rateLimiter?: TmsRateLimiter;
  writeStore?: TmsWriteStore;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Parses Retry-After header (delta-seconds or HTTP-date) into milliseconds.
 */
export function parseRetryAfterMs(
  headerValue: string | null,
  nowMs: number,
  fallbackMs: number,
): number {
  if (!headerValue) {
    return fallbackMs;
  }
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && trimmed !== "") {
    return Math.max(0, Math.round(seconds * 1000));
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return fallbackMs;
}

function extractNdrArray(response: TmsNdrListResponse): TmsNdrEvent[] {
  // The root docs specify paginated NDR events with next_page null at the end;
  // check the documented/standard array envelope properties safely.
  if (Array.isArray(response.items)) return response.items;
  if (Array.isArray(response.events)) return response.events;
  if (Array.isArray(response.data)) return response.data;
  if (Array.isArray(response.results)) return response.results;
  throw new TmsError("Unexpected TMS NDR list response shape: missing event array");
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}

function sanitizeErrorMessage(message: string, apiKey: string): string {
  return apiKey ? message.split(apiKey).join("[REDACTED_API_KEY]") : message;
}

async function parseJsonSafely(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text.slice(0, 500) };
  }
}

export class TmsClient {
  private readonly apiKey: string;
  private readonly apiKeyHash: string;
  private readonly baseUrl: string;
  private readonly rateLimiter: TmsRateLimiter;
  private readonly writeStore: TmsWriteStore;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: TmsClientOptions) {
    if (!options.apiKey || !options.apiKey.trim()) {
      throw new TmsError("TMS API key parameter is required");
    }

    this.apiKey = options.apiKey.trim();
    this.apiKeyHash = hashApiKey(this.apiKey);
    this.baseUrl = (options.baseUrl ?? DEFAULT_TMS_BASE_URL).replace(/\/+$/, "");
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? Math.random;

    if (options.rateLimiter && options.writeStore) {
      this.rateLimiter = options.rateLimiter;
      this.writeStore = options.writeStore;
    } else if (options.db) {
      this.rateLimiter =
        options.rateLimiter ??
        new TmsRateLimiter({ store: new PrismaRateLimitStore(options.db) });
      this.writeStore =
        options.writeStore ?? new PrismaTmsWriteStore(options.db);
    } else {
      throw new TmsError(
        "Provide either db (PrismaClient) or both rateLimiter and writeStore",
      );
    }
  }

  // ==========================================================================
  // Read & Poll Endpoints
  // ==========================================================================

  /**
   * Fetches a single page of NDR events: GET /v1/ndr?status=&page=&per_page=&awb=
   */
  async listNdrPage(params?: {
    status?: TmsNdrStatusFilter;
    awb?: string;
    page?: number;
    perPage?: number;
  }): Promise<{ events: TmsNdrEvent[]; nextPage: number | null }> {
    const query = new URLSearchParams();
    if (params?.status) query.set("status", params.status);
    if (params?.awb) query.set("awb", params.awb);
    query.set("page", String(params?.page ?? 1));
    query.set("per_page", String(params?.perPage ?? DEFAULT_PER_PAGE));

    const { data } = await this.executeWithRetry<TmsNdrListResponse>({
      method: "GET",
      path: `/v1/ndr?${query.toString()}`,
      priority: "poll",
    });

    return {
      events: extractNdrArray(data),
      nextPage: data.next_page ?? null,
    };
  }

  /**
   * Fetches ALL pages of NDR events until next_page is null.
   */
  async listNdrs(params?: {
    status?: TmsNdrStatusFilter;
    awb?: string;
    perPage?: number;
    maxPages?: number;
  }): Promise<TmsNdrEvent[]> {
    const allEvents: TmsNdrEvent[] = [];
    const maxPages = params?.maxPages ?? DEFAULT_MAX_PAGES;
    let page: number | null = 1;
    let fetchedPages = 0;

    while (page !== null) {
      if (fetchedPages >= maxPages) {
        throw new TmsError(`Pagination safety cap reached (${maxPages} pages)`);
      }
      const result = await this.listNdrPage({
        status: params?.status,
        awb: params?.awb,
        page,
        perPage: params?.perPage ?? DEFAULT_PER_PAGE,
      });
      allEvents.push(...result.events);
      fetchedPages += 1;
      page = result.nextPage;
    }

    return allEvents;
  }

  /**
   * Fetches shipment details, status and timeline: GET /v1/shipments/{awb}
   */
  async getShipment(awb: string): Promise<TmsShipmentResponse> {
    const { data } = await this.executeWithRetry<TmsShipmentResponse>({
      method: "GET",
      path: `/v1/shipments/${encodeURIComponent(awb)}`,
      priority: "read",
    });
    return data;
  }

  /**
   * Checks pincode serviceability: GET /v1/pincodes/{pincode}
   */
  async checkPincode(pincode: string): Promise<TmsPincodeResponse> {
    const { data } = await this.executeWithRetry<TmsPincodeResponse>({
      method: "GET",
      path: `/v1/pincodes/${encodeURIComponent(pincode)}`,
      priority: "read",
    });
    return data;
  }

  // ==========================================================================
  // Idempotent Write Endpoints (prioritized over polling)
  // ==========================================================================

  /**
   * POST /v1/shipments/{awb}/reattempt
   */
  async scheduleReattempt<TResponse = Record<string, unknown>>(
    input: TmsWriteCallInput<TmsReattemptRequest>,
  ): Promise<TmsWriteExecutionResult<TResponse>> {
    const payload: TmsReattemptRequest = {
      date: input.payload.date,
      slot: input.payload.slot,
      ...(input.payload.note !== undefined ? { note: input.payload.note } : {}),
    };
    return this.executeIdempotentWrite<TResponse>({
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      awb: input.awb,
      ndrId: input.ndrId,
      action: "REATTEMPT",
      endpoint: `/v1/shipments/${encodeURIComponent(input.awb)}/reattempt`,
      payload,
    });
  }

  /**
   * POST /v1/shipments/{awb}/address
   */
  async updateAddress<TResponse = Record<string, unknown>>(
    input: TmsWriteCallInput<TmsAddressUpdateRequest>,
  ): Promise<TmsWriteExecutionResult<TResponse>> {
    const payload: TmsAddressUpdateRequest = {
      line1: input.payload.line1,
      landmark: input.payload.landmark,
      city: input.payload.city,
      pincode: input.payload.pincode,
    };
    return this.executeIdempotentWrite<TResponse>({
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      awb: input.awb,
      ndrId: input.ndrId,
      action: "ADDRESS_UPDATE",
      endpoint: `/v1/shipments/${encodeURIComponent(input.awb)}/address`,
      payload,
    });
  }

  /**
   * POST /v1/shipments/{awb}/payment-mode {"mode":"prepaid"}
   */
  async switchPaymentMode<TResponse = Record<string, unknown>>(
    input: Omit<TmsWriteCallInput<TmsPaymentModeRequest>, "payload"> & {
      payload?: TmsPaymentModeRequest;
    },
  ): Promise<TmsWriteExecutionResult<TResponse>> {
    const payload: TmsPaymentModeRequest = { mode: "prepaid" };
    return this.executeIdempotentWrite<TResponse>({
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      awb: input.awb,
      ndrId: input.ndrId,
      action: "PAYMENT_MODE_PREPAID",
      endpoint: `/v1/shipments/${encodeURIComponent(input.awb)}/payment-mode`,
      payload,
    });
  }

  /**
   * POST /v1/shipments/{awb}/rto {"reason"}
   */
  async markRto<TResponse = Record<string, unknown>>(
    input: TmsWriteCallInput<TmsRtoRequest>,
  ): Promise<TmsWriteExecutionResult<TResponse>> {
    const payload: TmsRtoRequest = { reason: input.payload.reason };
    return this.executeIdempotentWrite<TResponse>({
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      awb: input.awb,
      ndrId: input.ndrId,
      action: "RTO",
      endpoint: `/v1/shipments/${encodeURIComponent(input.awb)}/rto`,
      payload,
    });
  }

  /**
   * POST /v1/shipments/{awb}/opt-out {}
   */
  async optOut<TResponse = Record<string, unknown>>(
    input: Omit<TmsWriteCallInput<Record<string, never>>, "payload">,
  ): Promise<TmsWriteExecutionResult<TResponse>> {
    return this.executeIdempotentWrite<TResponse>({
      shipmentId: input.shipmentId,
      conversationId: input.conversationId,
      awb: input.awb,
      ndrId: input.ndrId,
      action: "OPT_OUT",
      endpoint: `/v1/shipments/${encodeURIComponent(input.awb)}/opt-out`,
      payload: {},
    });
  }

  // ==========================================================================
  // Internal Execution Logic
  // ==========================================================================

  private computeBackoffMs(retryIndex: number): number {
    const exp = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * 2 ** retryIndex,
    );
    const jitter = exp * 0.2 * this.random();
    return Math.round(exp + jitter);
  }

  private async executeIdempotentWrite<TResponse>(params: {
    shipmentId: string;
    conversationId?: string | null;
    awb: string;
    ndrId: string;
    action: TmsWriteAction;
    endpoint: string;
    payload: unknown;
  }): Promise<TmsWriteExecutionResult<TResponse>> {
    // Derive deterministic Idempotency-Key and persist BEFORE any HTTP call.
    const idempotencyKey = deriveIdempotencyKey({
      awb: params.awb,
      ndrId: params.ndrId,
      action: params.action,
      payload: params.payload,
    });

    const record = await this.writeStore.getOrCreatePending({
      shipmentId: params.shipmentId,
      conversationId: params.conversationId,
      action: params.action,
      idempotencyKey,
      endpoint: params.endpoint,
      requestPayload: params.payload,
    });

    // If this logical action already succeeded earlier, do NOT call TMS again.
    if (record.status === "SUCCEEDED") {
      return {
        writeId: record.id,
        action: params.action,
        idempotencyKey: record.idempotencyKey,
        endpoint: record.endpoint,
        deduped: true,
        status: record.responseStatus ?? 200,
        attempts: record.attempts,
        data: (record.responseBody ?? {}) as TResponse,
      };
    }

    let attempts = record.attempts;

    for (let retry = 0; retry <= this.maxRetries; retry++) {
      attempts += 1;
      await this.writeStore.markInProgress(record.id, attempts);

      try {
        const result = await this.executeOnce<TResponse>({
          method: "POST",
          path: params.endpoint,
          body: params.payload,
          priority: "write",
          idempotencyKey: record.idempotencyKey,
        });

        await this.writeStore.markSucceeded(record.id, {
          attempts,
          responseStatus: result.status,
          responseBody: result.data,
          completedAt: new Date(this.now()),
        });

        return {
          writeId: record.id,
          action: params.action,
          idempotencyKey: record.idempotencyKey,
          endpoint: record.endpoint,
          deduped: false,
          status: result.status,
          attempts,
          data: result.data,
        };
      } catch (err) {
        const canRetry = retry < this.maxRetries && this.isRetryableError(err);
        const safeMessage = sanitizeErrorMessage(
          err instanceof Error ? err.message : "Unknown TMS write error",
          this.apiKey,
        );

        if (err instanceof TmsRateLimitError) {
          const waitMs = err.retryAfterMs ?? this.computeBackoffMs(retry);
          await this.rateLimiter.reportRateLimit(this.apiKeyHash, waitMs);

          await this.writeStore.markAttemptFailed(record.id, {
            attempts,
            status: canRetry ? "PENDING" : "DEAD_LETTER",
            responseStatus: 429,
            lastError: safeMessage,
            nextRetryAt: canRetry ? new Date(this.now() + waitMs) : null,
          });

          if (!canRetry) throw err;
          await this.sleep(waitMs);
          continue;
        }

        if (canRetry) {
          const waitMs = this.computeBackoffMs(retry);
          await this.writeStore.markAttemptFailed(record.id, {
            attempts,
            status: "PENDING",
            responseStatus: err instanceof TmsApiError ? err.status : null,
            responseBody: err instanceof TmsApiError ? err.responseBody : undefined,
            lastError: safeMessage,
            nextRetryAt: new Date(this.now() + waitMs),
          });
          await this.sleep(waitMs);
          continue;
        }

        const terminalStatus =
          err instanceof TmsApiError && !err.retryable
            ? "FAILED"
            : "DEAD_LETTER";

        await this.writeStore.markAttemptFailed(record.id, {
          attempts,
          status: terminalStatus,
          responseStatus: err instanceof TmsApiError ? err.status : null,
          responseBody: err instanceof TmsApiError ? err.responseBody : undefined,
          lastError: safeMessage,
          nextRetryAt: null,
        });
        throw err;
      }
    }

    throw new TmsError("TMS write exhausted retry loop unexpectedly");
  }

  private async executeWithRetry<TResponse>(params: {
    method: "GET" | "POST";
    path: string;
    body?: unknown;
    priority: TmsRequestPriority;
    idempotencyKey?: string;
  }): Promise<{ status: number; data: TResponse }> {
    for (let retry = 0; retry <= this.maxRetries; retry++) {
      try {
        return await this.executeOnce<TResponse>(params);
      } catch (err) {
        const canRetry = retry < this.maxRetries && this.isRetryableError(err);
        if (err instanceof TmsRateLimitError) {
          const waitMs = err.retryAfterMs ?? this.computeBackoffMs(retry);
          await this.rateLimiter.reportRateLimit(this.apiKeyHash, waitMs);
          if (!canRetry) throw err;
          await this.sleep(waitMs);
          continue;
        }
        if (!canRetry) throw err;
        await this.sleep(this.computeBackoffMs(retry));
      }
    }
    throw new TmsError("TMS request exhausted retry loop unexpectedly");
  }

  private async executeOnce<TResponse>(params: {
    method: "GET" | "POST";
    path: string;
    body?: unknown;
    priority: TmsRequestPriority;
    idempotencyKey?: string;
  }): Promise<{ status: number; data: TResponse }> {
    return this.rateLimiter.schedule(this.apiKeyHash, params.priority, async () => {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        controller.abort();
      }, this.timeoutMs);

      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: "application/json",
      };
      if (params.body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      if (params.idempotencyKey) {
        headers["Idempotency-Key"] = params.idempotencyKey;
      }

      const url = `${this.baseUrl}${params.path}`;

      try {
        const response = await this.fetchFn(url, {
          method: params.method,
          headers,
          body:
            params.body !== undefined ? JSON.stringify(params.body) : undefined,
          signal: controller.signal,
        });

        if (response.status === 429) {
          const retryAfterMs = parseRetryAfterMs(
            response.headers.get("retry-after"),
            this.now(),
            this.baseBackoffMs,
          );
          throw new TmsRateLimitError(retryAfterMs);
        }

        const data = await parseJsonSafely(response);

        if (!response.ok) {
          const retryable = response.status >= 500 && response.status <= 599;
          throw new TmsApiError({
            message: sanitizeErrorMessage(
              `TMS API returned ${response.status} for ${params.method} ${params.path}`,
              this.apiKey,
            ),
            status: response.status,
            retryable,
            responseBody: data,
          });
        }

        return {
          status: response.status,
          data: data as TResponse,
        };
      } catch (err) {
        if (err instanceof TmsError) {
          throw err;
        }
        if (isAbortError(err)) {
          throw new TmsTimeoutError(this.timeoutMs);
        }
        const safeMsg = sanitizeErrorMessage(
          err instanceof Error ? err.message : "Network error calling TMS",
          this.apiKey,
        );
        throw new TmsError(`TMS network error: ${safeMsg}`, { cause: err });
      } finally {
        clearTimeout(timeoutHandle);
      }
    });
  }

  private isRetryableError(err: unknown): boolean {
    if (err instanceof TmsRateLimitError) return true;
    if (err instanceof TmsTimeoutError) return true;
    if (err instanceof TmsApiError) return err.retryable;
    if (err instanceof TmsError) return true; // network/socket failures
    return false;
  }
}

export function createTmsClient(options: TmsClientOptions): TmsClient {
  return new TmsClient(options);
}
