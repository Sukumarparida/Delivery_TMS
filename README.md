# Dellivery NDR Rescue

Automated cash-on-delivery (COD) NDR rescue system built for the Dellivery pilot: polls & receives failed-delivery events, runs a deterministic multilingual state-machine conversation agent (English, Hinglish, Hindi, Tamil), writes confirmed outcomes back to the Dellivery TMS safely (rate-limited & idempotent), and gives the NDR desk a password-protected ops console with takeover and metrics.

## Architecture

```mermaid
flowchart LR
  TMS["Dellivery TMS API<br/>(30 req/min, flaky 5xx)"] -->|Poll: GET /v1/ndr| CRON["/api/cron/tick<br/>(External Cron)"]
  TMS -->|Webhook: ndr.created| WH["/api/webhooks/tms"]
  CRON --> ORCH["NDR Orchestrator<br/>(Dedup on ndr_id + Timers)"]
  WH --> ORCH
  ORCH --> DB[("Neon Postgres<br/>(Prisma ORM)")]
  CHAT["/chat/[token]<br/>(WhatsApp-style Web UI)"] <--> ORCH
  ORCH --> AGENT["State Machine Agent<br/>(Code decides every action)"]
  AGENT -->|Masked text only| GEMINI["Gemini API<br/>(Intent, Lang, Date/Slot)"]
  ORCH -->|Idempotent writes<br/>Priority queue| TMS
  OPS["/ops Console<br/>(Password-gated)"] <--> DB
```

## Core Guarantees
- **Explicit state machine**: the LLM only classifies intent, detects language, and extracts date/slot. Code enforces every transition, confirmation-before-write, IST date rules (`today` to `+3` days, no Sundays), and reviewed templates.
- **No PII to LLM or logs**: phone numbers, API keys, street addresses, landmarks, and pincodes are masked before any LLM call or `Event` log. Addresses are parsed deterministically by code.
- **STOP / Opt-out before LLM**: handled in code, recorded globally across all brands (`OptOut.phoneHash`), calls TMS opt-out, and suppresses all future outreach.
- **No double bookings**: every TMS write generates a deterministic `Idempotency-Key` (`awb + ndr_id + action + canonical payload`), persists it in `TmsWrite` **before** sending HTTP, and reuses it on every retry.
- **Cross-instance rate limiting**: shared Postgres sliding-window bucket (`TmsRateLimitBucket` / `TmsRateLimitSlot`) enforces 30 req/min per API key across serverless instances, prioritizing customer writes over polling.
- **Honest failure handling**: if a TMS write fails after retries, the customer is **never** told it succeeded; the conversation hands over to `HUMAN`.
- **No unapproved promises**: never promises refunds, discounts, or free delivery.

## Local Setup

```bash
# 1. Install dependencies
npm install

# 2. Copy env template and fill in your values (never commit .env)
cp .env.example .env

# 3. Push Prisma schema to Neon Postgres and generate client
npx prisma db push
npx prisma generate

# 4. Run development server
npm run dev
```

Open:
- Home: `http://localhost:3000`
- Health check: `http://localhost:3000/api/health`
- Ops Console: `http://localhost:3000/ops` (sign in with `OPS_API_KEY`)
- Customer Chat: `http://localhost:3000/chat/<unguessable-access-token>`

## Environment Variables

| Variable | Description |
|---|---|
| `DATABASE_URL` | Neon pooled Postgres connection string |
| `DATABASE_URL_UNPOOLED` | Neon direct Postgres connection string (for Prisma migrations/push) |
| `TMS_BASE_URL` | Dellivery TMS base URL (`https://d2fx6o52qv8n2b.cloudfront.net`) |
| `TMS_API_KEY` | Default tenant Bearer API key for polling |
| `LLM_PROVIDER` | `gemini` or `mock` |
| `GEMINI_API_KEY` | Google AI Studio API key (when `LLM_PROVIDER=gemini`) |
| `GEMINI_MODEL` | Model name from env (e.g. `gemini-2.5-flash`) |
| `PHONE_HASH_SECRET` | Secret for HMAC phone hashing, AES-256-GCM eval key encryption, and ops session cookie signing |
| `WEBHOOK_SECRET` | Shared secret protecting `/api/cron/tick` and `/api/webhooks/tms` |
| `OPS_API_KEY` | Password / Bearer token protecting `/ops` and `/api/ops/*` |
| `REMINDER_DELAY_MINUTES` | Minutes of silence before sending 1 reminder (default `60`) |
| `HANDOVER_DELAY_MINUTES` | Minutes of silence after reminder before handing over (default `60`) |
| `ENABLE_EVAL_HOOKS` | Must be `true` to enable `/api/eval/conversations` routes (default `false`) |
| `NEXT_PUBLIC_APP_URL` | Public base URL of the deployed app |

## Testing & Evaluation

```bash
# Unit & integration tests (all phases + 300-case offline eval)
npm test

# TypeScript, ESLint, and Next.js production build
npm run typecheck
npm run lint
npm run build

# Live sandbox E2E test (creates isolated tenant + fresh NDR via POST /v1/sandbox/ndr)
RUN_SANDBOX_E2E=true npx vitest run tests/phase3-sandbox-e2e.test.ts

# Live Gemini API eval (uses GEMINI_API_KEY and GEMINI_MODEL from .env)
npx tsx scripts/eval.ts --provider=gemini
```

Latest offline eval report: [`docs/eval_report.md`](docs/eval_report.md) (**300/300** in offline heuristic mode; estimated ₹0.0044/rescued shipment at Gemini Flash-class rates).
Deployment guide: [`docs/deploy.md`](docs/deploy.md).
Milestone audit (M1–M6): [`docs/audit_m1_m6.md`](docs/audit_m1_m6.md).

## Known Limits
- **Sandbox outcome definition**: in the sandbox, "rescued" means a `reattempt`, `address_update`, or `prepaid` write succeeded in the TMS — it does not prove final delivery.
- **No WhatsApp Business / voice calls**: customer outreach uses a WhatsApp-style web chat (`/chat/[token]`). Real WhatsApp delivery and voice calls are out of scope for the pilot.
- **Live Gemini eval pending**: the 300/300 result in `docs/eval_report.md` was verified with the offline heuristic classifier stub (`--provider=heuristic`). Run `scripts/eval.ts --provider=gemini` with a live `GEMINI_API_KEY` to measure real model accuracy and actual `usageMetadata` token cost.
- **External cron required**: Vercel Hobby does not provide sub-daily high-frequency cron; call `/api/cron/tick` every 5 minutes from an external cron service.
- **No automated browser E2E**: `/ops` and `/chat/[token]` are verified by API unit tests and `next build`, not yet by Playwright browser tests.
