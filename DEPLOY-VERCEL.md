# Deploying Property AI Agent on Vercel (Square payments)

Everything runs on Vercel:

| Part | On Vercel as |
|---|---|
| Dashboard (React + Vite) | Static site from `build/` |
| API (Express) | One serverless function, `api/index.js` → `backend/src/vercel.ts` |
| Daily jobs (rent invoices, reminders) | Vercel Cron → `GET /api/cron/daily` |
| Database | Any hosted Postgres (Neon, Vercel Postgres, Supabase) |
| Payments | Square (sandbox or production) |

## 1. Database

Create a Postgres database, then create the tables and the demo data from your machine:

```bash
npm install --workspace=backend --workspace=dashboard --include-workspace-root
export DATABASE_URL="postgresql://USER:PASSWORD@HOST/DB?sslmode=require"   # direct (non-pooled) URL
npm run db:push            # creates all tables from backend/prisma/schema.prisma
npm run db:seed:demo       # demo users, properties, leases, work orders
```

Every demo account uses the password `Password123!`, for example `admin@growlyze.com`,
`owner@growlyze.com`, `sarah.manager@growlyze.com`, `john.tenant@example.com` and
`contractor@growlyze.com`.

For the Vercel `DATABASE_URL`, use the **pooled** connection string and add
`&connection_limit=1` (Neon: the `-pooler` host; add `&pgbouncer=true`).

## 2. Square

1. In <https://developer.squareup.com/apps>, create an application and open its **Sandbox** tab.
2. Copy the **Sandbox Access Token**, **Application ID** and a **Location ID**.
3. Under **Webhooks**, add a subscription:
   - URL: `https://<your-app>.vercel.app/api/square/webhook`
   - Events: `payment.created`, `payment.updated`, `invoice.payment_made`, `invoice.updated`,
     `invoice.scheduled_charge_failed`, `invoice.canceled`, `refund.created`, `refund.updated`
   - Copy its **Signature key**.

## 3. Vercel project

Import the GitHub repo into Vercel. Leave **Root Directory** at the repository root. `vercel.json`
already sets the install command, build command, output directory, function, rewrites and cron.

Environment variables (Production and Preview):

| Variable | Value |
|---|---|
| `DATABASE_URL` | pooled Postgres URL (see step 1) |
| `JWT_SECRET`, `JWT_REFRESH_SECRET`, `SESSION_SECRET` | long random strings |
| `SQUARE_ENVIRONMENT` | `sandbox` (or `production`) |
| `SQUARE_ACCESS_TOKEN` | Square access token |
| `SQUARE_APPLICATION_ID` | Square application ID |
| `SQUARE_LOCATION_ID` | default Square location ID |
| `SQUARE_WEBHOOK_SIGNATURE_KEY` | webhook subscription signature key |
| `SQUARE_WEBHOOK_URL` | exactly the URL registered in Square |
| `CRON_SECRET` | long random string (Vercel sends it to the cron route) |
| `MONGODB_URI` | optional; without it, transcriptions and AI-content history are off |
| `REDIS_URL` | optional; without it, caching is off |
| `GEMINI_API_KEY`, `GOOGLE_GEMINI_API_KEY` | optional; AI features |

Then deploy.

## 4. Try the Square flow (sandbox)

1. Log in as `john.tenant@example.com`, then go to **Payments** → **Save a card**. Use the test card
   `4111 1111 1111 1111`, any future expiry date, CVV `111` and ZIP `12345`.
2. **Maintenance** → **Report an issue**. The saved card is shown and nothing is charged yet.
3. As a manager or admin, assign a vendor and mark the work order **Completed**.
4. Admin → **Square Payments** → **Ready to charge** → **Approve & charge**. The payment appears in
   the Square sandbox dashboard.
5. Declined card: save the card `4000 0000 0000 0002`, then charge again. Square emails an invoice
   with a pay link, and the payment shows on the **Needs attention** counter.
6. **Rent invoices** tab: send this month's invoice. Tenants with a card on file are set to autopay.

## How payments work

| Flow | Square APIs | Safeguard |
|---|---|---|
| Save card when reporting a repair | Web Payments SDK → Customers + Cards | Card data never touches our servers |
| Charge after the job is done and approved | Payments (`autocomplete: true`) | One `SquarePayment` per work order (unique), idempotency key per attempt |
| Declined card | Orders + Invoices (pay link) | Flagged **Needs attention** until paid |
| Monthly rent | Orders + Invoices, autopay with the card on file | One invoice per lease per month (unique) |
| Refunds | Refunds | Only completed payments, capped at the remaining amount |
| Status updates | Webhooks (HMAC-SHA256 signature) | Event id stored first, so replays are ignored |
| Location per property | `Rental.squareLocationId` (Admin → Square Payments → Locations) | Falls back to `SQUARE_LOCATION_ID` |

Square only collects money from customers. Vendor payouts are recorded in the app and approved
there; the money itself is sent outside Square (bank transfer, check or payroll).

## Limits on Vercel

- **Realtime:** Socket.io needs a long-running server, so realtime updates are off and pages refresh by polling.
- **Uploads:** files go to `/tmp` and are lost when the function restarts. Use S3 or Vercel Blob for files you need to keep.
- **Python ML server:** not deployed, so the AI pages show their built-in demo data.
- **Cold starts:** the API is a single large function, so the first request after it has been idle takes a few seconds.
