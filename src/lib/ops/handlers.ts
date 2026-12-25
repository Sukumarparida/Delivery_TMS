import { NextResponse } from "next/server";
import { z } from "zod";
import {
  buildClearOpsCookieHeader,
  buildOpsCookieHeader,
  createOpsSessionToken,
  isOpsRequestAuthorized,
  verifyOpsPassword,
} from "./auth";
import type { OpsFilters, OpsRepository } from "./repository";

const statusEnum = z.enum([
  "PENDING_OUTREACH",
  "ACTIVE",
  "AWAITING_CONFIRMATION",
  "REMINDED",
  "HANDED_OVER",
  "RESOLVED",
  "OPTED_OUT",
  "CLOSED_POLITELY",
]);

const reasonEnum = z.enum([
  "CUSTOMER_NOT_REACHABLE",
  "ADDRESS_ISSUE",
  "FUTURE_DELIVERY_REQUESTED",
  "CUSTOMER_REFUSED",
  "COD_NOT_READY",
]);

const languageEnum = z.enum(["en", "hinglish", "hi", "ta"]);

const loginSchema = z.object({
  password: z.string().min(1),
});

const agentActionSchema = z.object({
  agentName: z.string().trim().min(1).max(80).default("NDR Desk Agent"),
});

const agentMessageSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  agentName: z.string().trim().min(1).max(80).default("NDR Desk Agent"),
});

function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export async function handleOpsLogin(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!env.OPS_API_KEY?.trim()) {
    return NextResponse.json(
      { error: "OPS_API_KEY is not configured" },
      { status: 500 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success || !verifyOpsPassword(parsed.data.password, env)) {
    return NextResponse.json({ error: "Invalid password" }, { status: 401 });
  }

  const token = createOpsSessionToken(env);
  if (!token) {
    return NextResponse.json(
      { error: "Unable to create session" },
      { status: 500 },
    );
  }

  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", buildOpsCookieHeader(token, env));
  return res;
}

export async function handleOpsLogout(
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", buildClearOpsCookieHeader(env));
  return res;
}

export async function handleListOpsConversations(
  request: Request,
  repo: OpsRepository,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!isOpsRequestAuthorized(request, env)) {
    return unauthorized();
  }

  const url = new URL(request.url);
  const filters: OpsFilters = {};

  const statusParam = url.searchParams.get("status");
  if (statusParam) {
    const p = statusEnum.safeParse(statusParam);
    if (p.success) filters.status = p.data;
  }

  const reasonParam = url.searchParams.get("reason");
  if (reasonParam) {
    const p = reasonEnum.safeParse(reasonParam);
    if (p.success) filters.reason = p.data;
  }

  const langParam = url.searchParams.get("language");
  if (langParam) {
    const p = languageEnum.safeParse(langParam);
    if (p.success) filters.language = p.data;
  }

  const brandParam = url.searchParams.get("brand")?.trim();
  if (brandParam) filters.brand = brandParam;

  const searchParam = url.searchParams.get("search")?.trim();
  if (searchParam) filters.search = searchParam;

  const data = await repo.listConversations(filters);
  return NextResponse.json(data);
}

export async function handleGetOpsConversation(
  request: Request,
  id: string,
  repo: OpsRepository,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!isOpsRequestAuthorized(request, env)) {
    return unauthorized();
  }

  const detail = await repo.getConversationDetail(id);
  if (!detail) {
    return NextResponse.json(
      { error: "Conversation not found" },
      { status: 404 },
    );
  }
  return NextResponse.json(detail);
}

export async function handleOpsTakeover(
  request: Request,
  id: string,
  repo: OpsRepository,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!isOpsRequestAuthorized(request, env)) {
    return unauthorized();
  }

  let body: unknown = {};
  try {
    const text = await request.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = agentActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const detail = await repo.takeoverConversation({
    id,
    agentName: parsed.data.agentName,
    now: new Date(),
  });
  if (!detail) {
    return NextResponse.json(
      { error: "Conversation not found" },
      { status: 404 },
    );
  }
  return NextResponse.json(detail);
}

export async function handleOpsRelease(
  request: Request,
  id: string,
  repo: OpsRepository,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!isOpsRequestAuthorized(request, env)) {
    return unauthorized();
  }

  let body: unknown = {};
  try {
    const text = await request.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = agentActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const reminderDelayMinutes = Number(env.REMINDER_DELAY_MINUTES ?? 60) || 60;
  const handoverDelayMinutes = Number(env.HANDOVER_DELAY_MINUTES ?? 60) || 60;

  const detail = await repo.releaseConversation({
    id,
    agentName: parsed.data.agentName,
    now: new Date(),
    reminderDelayMinutes,
    handoverDelayMinutes,
  });
  if (!detail) {
    return NextResponse.json(
      { error: "Conversation not found" },
      { status: 404 },
    );
  }
  return NextResponse.json(detail);
}

export async function handleOpsAgentMessage(
  request: Request,
  id: string,
  repo: OpsRepository,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NextResponse> {
  if (!isOpsRequestAuthorized(request, env)) {
    return unauthorized();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = agentMessageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Message text is required" },
      { status: 400 },
    );
  }

  const detail = await repo.sendAgentMessage({
    id,
    agentName: parsed.data.agentName,
    text: parsed.data.text,
    now: new Date(),
  });
  if (!detail) {
    return NextResponse.json(
      { error: "Conversation not found" },
      { status: 404 },
    );
  }
  return NextResponse.json(detail);
}
