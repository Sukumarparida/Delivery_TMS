# Deployment Guide: Vercel + Neon + External Cron

## 1. Database (Neon Postgres)
1. Create a Neon project and select the region closest to your Vercel deployment (e.g., AWS Singapore `ap-southeast-1`).
2. Obtain **both** connection strings:
   - `DATABASE_URL` — pooled connection string (`-pooler` hostname), used at runtime by Vercel serverless functions.
   - `DATABASE_URL_UNPOOLED` — direct connection string (no `-pooler`), used by Prisma for schema push/migrations.
3. Push the Prisma schema from your local machine or CI:
   ```bash
   npx prisma db push
   ```
   *(Optionally run `npx prisma migrate deploy` if you switch to versioned migrations.)*

## 2. Environment Variables (Vercel)
Configure these in **Vercel Project → Settings → Environment Variables** (never commit `.env`):

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | Yes | Neon pooled Postgres URL |
| `DATABASE_URL_UNPOOLED` | Yes | Neon direct Postgres URL |
| `TMS_BASE_URL` | Yes | `https://d2fx6o52qv8n2b.cloudfront.net` |
| `TMS_API_KEY` | Yes | Tenant API key from `POST /v1/sandbox/tenants` |
| `LLM_PROVIDER` | Yes | `gemini` (or `mock` for offline smoke tests) |
| `GEMINI_API_KEY` | If `LLM_PROVIDER=gemini` | Google AI Studio key |
| `GEMINI_MODEL` | Yes | e.g. `gemini-2.5-flash` |
| `PHONE_HASH_SECRET` | Yes | Long random hex string (HMAC phone hashing + AES key for encrypted per-conversation keys + ops cookie salt) |
| `WEBHOOK_SECRET` | Yes | Long random hex string guarding `/api/cron/tick` and `/api/webhooks/tms` |
| `OPS_API_KEY` | Yes | Password/key for `/ops` console and `/api/ops/*` APIs |
| `REMINDER_DELAY_MINUTES` | No | Default `60` |
| `HANDOVER_DELAY_MINUTES` | No | Default `60` |
| `ENABLE_EVAL_HOOKS` | No | Keep `false` in production; set `true` only when running automated evals against `/api/eval/*` |
| `NEXT_PUBLIC_APP_URL` | Yes | Public Vercel URL (e.g. `https://your-app.vercel.app`) |

## 3. Deploy to Vercel
1. Import the GitHub repository in Vercel (`Framework Preset: Next.js`).
2. Vercel runs `npm run build`. Add a `postinstall` script or set Build Command to:
   ```bash
   npx prisma generate && npm run build
   ```
3. After deployment, verify:
   ```bash
   curl https://your-app.vercel.app/api/health
   ```
   Confirm `status: "ok"`, `databaseConfigured: true`, `tmsConfigured: true`, and `llmModelConfigured: true`.

## 4. Register the TMS Webhook (`ndr.created`)
```bash
curl -X POST "$TMS_BASE_URL/v1/webhooks" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://your-app.vercel.app/api/webhooks/tms?secret=YOUR_WEBHOOK_SECRET"}'
```
Because webhooks can drop events, keep external polling enabled as the source of truth.

## 5. External Cron Service (Polling, Reminders, Handover)
Configure an external cron service (e.g. cron-job.org, GitHub Actions schedule, or Upstash QStash) to call your app every **5 minutes**:
- **URL**: `https://your-app.vercel.app/api/cron/tick`
- **Method**: `POST` (or `GET`)
- **Header**: `Authorization: Bearer YOUR_WEBHOOK_SECRET` (or `x-cron-secret: YOUR_WEBHOOK_SECRET`)

Each tick:
1. Polls all open NDRs from the TMS (respecting the DB-backed 30 req/min per-key limit).
2. Starts one conversation per `ndr_id` (deduplicated with the webhook).
3. Sends **one** reminder after `REMINDER_DELAY_MINUTES` (default 60m) of customer silence.
4. Hands over to `HUMAN` after another `HANDOVER_DELAY_MINUTES` (default 60m) of silence.

## 6. Post-Deploy Smoke Check
1. Open `https://your-app.vercel.app/ops` and sign in with `OPS_API_KEY`.
2. Trigger one cron tick manually and verify conversations appear in `/ops` with masked PII.
3. Open a conversation's `/chat/[token]` link in a private browser window to confirm the WhatsApp-style UI loads and replies work.
