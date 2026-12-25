import { NextResponse } from "next/server";
import { z } from "zod";
import {
  OrchestratorConfigError,
  type NdrOrchestrator,
} from "@/lib/orchestrator";
import { extractRequestSecret, verifySharedSecret } from "@/lib/security/auth";
import { TmsApiError, TmsError, type TmsNdrEvent } from "@/lib/tms";

const ndrEventSchema = z.object({
  ndr_id: z.string().min(1),
  awb: z.string().min(1),
  brand: z.string().min(1),
  reason_code: z.enum([
    "CUSTOMER_NOT_REACHABLE",
    "ADDRESS_ISSUE",
    "FUTURE_DELIVERY_REQUESTED",
    "CUSTOMER_REFUSED",
    "COD_NOT_READY",
  ]),
  courier_remark: z.string().nullable().optional(),
  attempt_no: z.number().int().positive().default(1),
  attempted_at: z.string().min(1),
  payment_mode: z.enum(["COD", "PREPAID"]).default("COD"),
  cod_amount: z.number().nonnegative().default(0),
  customer: z.object({
    name: z.string().min(1),
    phone: z.string().min(1),
    preferred_language: z.enum(["en", "hi", "ta"]).nullable().optional(),
  }),
  address: z.object({
    line1: z.string().min(1),
    landmark: z.string().optional(),
    city: z.string().min(1),
    pincode: z.string().min(1),
  }),
  items: z
    .array(
      z.object({
        sku: z.string(),
        name: z.string(),
        qty: z.number().int().positive(),
      }),
    )
    .default([]),
});

const webhookEnvelopeSchema = z.object({
  event: z.string().optional(),
  type: z.string().optional(),
  event_type: z.string().optional(),
  data: z.unknown().optional(),
  ndr: z.unknown().optional(),
  payload: z.unknown().optional(),
});

export async function handleCronTick(
  request: Request,
  orchestratorFactory: () => NdrOrchestrator,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  const expectedSecret = env.CRON_SECRET || env.WEBHOOK_SECRET;
  const providedSecret = extractRequestSecret(request);

  if (!verifySharedSecret(providedSecret, expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const orchestrator = orchestratorFactory();
    const pollResult = await orchestrator.pollOpenNdrs();
    const reminderResult = await orchestrator.processRemindersAndHandovers();

    return NextResponse.json({
      ok: true,
      poll: pollResult,
      timers: reminderResult,
    });
  } catch (err) {
    if (err instanceof OrchestratorConfigError) {
      return NextResponse.json({ error: "Configuration error" }, { status: 500 });
    }
    if (err instanceof TmsApiError) {
      return NextResponse.json(
        { error: "Upstream TMS error", status: err.status },
        { status: 502 },
      );
    }
    if (err instanceof TmsError) {
      return NextResponse.json(
        { error: "Upstream TMS unavailable" },
        { status: 502 },
      );
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function handleTmsWebhook(
  request: Request,
  orchestratorFactory: () => NdrOrchestrator,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  const expectedSecret = env.WEBHOOK_SECRET;
  const providedSecret = extractRequestSecret(request, {
    allowQueryParam: "secret",
  });

  if (!verifySharedSecret(providedSecret, expectedSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const envelope = webhookEnvelopeSchema.safeParse(rawBody);
  const eventName = envelope.success
    ? envelope.data.event ?? envelope.data.type ?? envelope.data.event_type
    : undefined;

  if (eventName && eventName !== "ndr.created") {
    return NextResponse.json({
      ok: true,
      ignored: true,
      event: eventName,
    });
  }

  const candidateNdr =
    envelope.success &&
    (envelope.data.data ?? envelope.data.ndr ?? envelope.data.payload)
      ? (envelope.data.data ?? envelope.data.ndr ?? envelope.data.payload)
      : rawBody;

  const parsedNdr = ndrEventSchema.safeParse(candidateNdr);
  if (!parsedNdr.success) {
    return NextResponse.json(
      { error: "Invalid ndr.created payload" },
      { status: 400 },
    );
  }

  const ndr: TmsNdrEvent = {
    ...parsedNdr.data,
    customer: {
      ...parsedNdr.data.customer,
      preferred_language: parsedNdr.data.customer.preferred_language ?? null,
    },
  };

  const orchestrator = orchestratorFactory();
  const result = await orchestrator.startConversationFromNdr({
    ndr,
    source: "TMS_WEBHOOK",
  });

  return NextResponse.json({
    ok: true,
    conversation_id: result.conversation_id,
    deduped: Boolean(result.alreadyExisted),
    suppressed_opt_out: Boolean(result.suppressedOptOut),
  });
}
