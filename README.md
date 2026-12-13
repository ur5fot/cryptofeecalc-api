# CryptoFeeCalc API

TRON fee estimation API built with Cloudflare Workers and TypeScript.

## Tech Stack

- **Runtime**: Cloudflare Workers (Edge)
- **Language**: TypeScript
- **Blockchain**: TronWeb ^6.1.1
- **Package Manager**: npm

## Setup

```bash
npm install
```

Note: Wrangler v4 requires Node.js 20+.

### Environment Variables

Copy `.env.example` to `.dev.vars` for local development:

```bash
cp .env.example .dev.vars
```

Then edit `.dev.vars` and add your actual TRON Grid API key.

**⚠️ Important:** Never commit `.dev.vars` to git! It's already in `.gitignore`.

| Variable | Description | Default |
|----------|-------------|---------|
| `TRON_GRID_API_KEY` | TronGrid API key (required) | — |
| `TRON_GRID_ENDPOINT` | TronGrid API endpoint | `https://api.trongrid.io` |
| `ALLOWED_ORIGINS` | CORS allowed origins (comma separated) | — |
| `TURNSTILE_SECRET` | Cloudflare Turnstile secret key for the feedback form (secret) | — |
| `FEEDBACK_EMAIL_TO` | Verified Email Routing destination address that receives feedback (secret) | — |
| `FEEDBACK_EMAIL_FROM` | Sender address on the Email Routing domain (var in `wrangler.jsonc`) | `feedback@cryptofeecalc.com` |

Notes:
- `ALLOWED_ORIGINS` is currently hardcoded in `src/worker.ts` (env wiring planned).
- Production vars live in `wrangler.jsonc` under `env.*.vars` and apply on deploy with `--env`.

## Rate Limiting

Rate limiting uses the built-in Workers Rate Limiting binding `RATE_LIMITER`
(`ratelimits` in `wrangler.jsonc`), so it costs no KV operations.

- Applies to `POST /api/estimate` only; `/health` and unknown paths are not counted.
- Limit: 10 requests per 60 seconds per client IP (change `simple.limit` / `simple.period`;
  the period can only be `10` or `60`, and `RATE_LIMIT_PERIOD_SECONDS` in `src/worker.ts` should match).
- Counts are approximate and kept per Cloudflare location.
- 429 responses include `Retry-After`.

## Feedback

`POST /api/feedback` takes messages from the form on cryptofeecalc.com.

1. Validates the body (`message` 3–2000 chars, optional `contact` up to 200 chars).
2. Verifies the Cloudflare Turnstile token server-side (`TURNSTILE_SECRET`).
3. Saves the message to the D1 table `feedback` (binding `FEEDBACK_DB`, schema in `migrations/`).
4. Emails it through the `send_email` binding `FEEDBACK_EMAIL` (Cloudflare Email Routing),
   from `FEEDBACK_EMAIL_FROM` to `FEEDBACK_EMAIL_TO`. When the visitor leaves an email as
   the contact, it is set as Reply-To.

It answers `200 { "ok": true }` when the message was saved or emailed (either is enough),
`400` for invalid input, `403` when the spam check fails, `429` over the limit
(binding `FEEDBACK_RATE_LIMITER`, 3 messages per 60 s per IP) and `503` when Turnstile is not configured.
A hidden `website` field works as a honeypot: when it is filled, the API answers 200 and stores nothing.

### Setup before the first deploy

Per environment (`dev` / `prod`):

1. Create the D1 database and put its id into `wrangler.jsonc` (`REPLACE_WITH_..._D1_DATABASE_ID`):
   `npx wrangler d1 create cryptofeecalc-feedback` (prod) / `cryptofeecalc-feedback-dev` (dev).
2. Apply the migration: `npx wrangler d1 migrations apply cryptofeecalc-feedback --env prod --remote`.
3. Enable Email Routing on the `cryptofeecalc.com` zone and add + verify the destination address
   that should receive feedback (Email Routing → Destination addresses). Sending to verified
   destination addresses is free on every plan.
4. Create a Turnstile widget for `cryptofeecalc.com` (and `localhost` for local testing).
   The site key goes to the frontend (`NUXT_PUBLIC_TURNSTILE_SITE_KEY`).
5. Set the secrets:
   `npx wrangler secret put TURNSTILE_SECRET --env prod` and
   `npx wrangler secret put FEEDBACK_EMAIL_TO --env prod`.

For local development, Turnstile's test secret `1x0000000000000000000000000000000AA` always passes,
and `wrangler dev` simulates the email binding (it logs the message instead of sending it).

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start local development server (Wrangler) |
| `npm run type-check` | Run TypeScript type checking |
| `npm test` | Run fee calculation tests (Vitest) |
| `npm run deploy:dev` | Deploy to dev environment |
| `npm run deploy:prod` | Deploy to production |
| `npm run sync-types` | Sync types to frontend project |

## Development

Run locally:
```bash
npm run dev
```

The API will be available at `http://localhost:8787`.

## Agent Notes

Project-specific agent guidance: `AGENTS.md`.
Global session summaries: `../AGENTS.md`.

### Type Sync

Types are automatically synced to the frontend project on every commit via husky pre-commit hook. To manually sync:

```bash
npm run sync-types
```

This copies `src/types.ts` to `../CryptoFeeCalc.com/types/api.ts`.

## API Endpoints

### GET /health

Health check endpoint.

**Response:**
```json
{ "status": "ok" }
```

### POST /api/feedback

Send feedback from the website form (see [Feedback](#feedback)).

**Request:**
```json
{
  "message": "The fee for a new account looks too high",
  "contact": "me@example.com",
  "page": "/",
  "turnstileToken": "<token from the Turnstile widget>"
}
```

**Response:**
```json
{ "ok": true }
```

### POST /api/estimate

Estimate TRX transfer fee.

**Request:**
```json
{
  "chain": "tron",
  "asset": "TRX",
  "amount": "100",
  "from": "TGrzqMjhZH85X8q3EkUfFdXUB3zSW8oDH7",
  "to": "TYukBQZ2XXCcRCReAUguyXncCWNY9CEiDQ",
  "signatureCount": 1
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `chain` | string | Yes | Must be `"tron"` |
| `asset` | string | Yes | Must be `"TRX"` |
| `amount` | string | Yes | Amount in TRX (e.g., `"100"`) |
| `from` | string | Yes | Sender TRON address |
| `to` | string | Yes | Recipient TRON address |
| `signatureCount` | number | No | Number of signatures (1-10, default: 1) |

**Success Response (200):**
```json
{
  "chain": "tron",
  "asset": "TRX",
  "amount": "100",
  "amountSun": "100000000",
  "from": "TGrzqMjhZH85X8q3EkUfFdXUB3zSW8oDH7",
  "to": "TYukBQZ2XXCcRCReAUguyXncCWNY9CEiDQ",
  "bandwidth": {
    "available": "600",
    "usedBytes": "264",
    "priceSunPerByte": "1000",
    "burnSun": "0"
  },
  "createAccountFeeSun": "0",
  "totalFeeSun": "0",
  "totalFeeTrx": 0
}
```

| Field | Type | Description |
|-------|------|-------------|
| `amount` | string | Original amount in TRX |
| `amountSun` | string | Amount in Sun (1 TRX = 1,000,000 Sun) |
| `bandwidth.available` | string | Available bandwidth for sender |
| `bandwidth.usedBytes` | string | Estimated transaction size in bytes |
| `bandwidth.priceSunPerByte` | string | Current bandwidth price |
| `bandwidth.burnSun` | string | TRX burned for bandwidth (if insufficient) |
| `createAccountFeeSun` | string | Fee if recipient account doesn't exist |
| `totalFeeSun` | string | Total fee in Sun |
| `totalFeeTrx` | number | Total fee in TRX |

**Error Response (400):**
```json
{
  "error": "Invalid from address."
}
```

## How Fee Estimation Works

1. **Build Transaction**: Creates a TRX transfer transaction with TronWeb to get `raw_data_hex`
2. **Calculate Size**: Estimates total size as `raw_data bytes + (65 × signatureCount)`
3. **Get Resources**: Fetches sender's available bandwidth (free + staked)
4. **Get Chain Params**: Retrieves current bandwidth price and account creation fee
5. **Calculate Bandwidth Burn**: If bandwidth is insufficient, calculates TRX to burn
6. **Add Account Fee**: If recipient doesn't exist, adds account creation fee
7. **Return Total**: Returns total fee breakdown

## CORS Configuration

Allowed origins:
- `https://cryptofeecalc.com`
- `https://www.cryptofeecalc.com`
- `http://localhost:3000` (development)

## Deployment

### Dev Environment
```bash
npm run deploy:dev
```
Deploys to `cryptofeecalc-api-dev` worker.

### Production
```bash
npm run deploy:prod
```
Deploys to `cryptofeecalc-api` worker.

Note: CI/CD must run `wrangler deploy --env prod` to apply production `env.*.vars`.

### Environment Secrets

Set secrets via Wrangler:
```bash
wrangler secret put TRON_GRID_API_KEY --env dev
wrangler secret put TRON_GRID_API_KEY --env prod
```

Non-secret vars are managed in `wrangler.jsonc` under `env.*.vars`.

## Project Structure

```
cryptofeecalc-api/
├── src/
│   ├── worker.ts      # Main Cloudflare Worker handler
│   └── types.ts       # TypeScript type definitions
├── scripts/
│   └── sync-types.sh  # Script to sync types to frontend
├── .husky/
│   └── pre-commit     # Auto-sync types on commit
├── wrangler.jsonc     # Cloudflare Workers configuration
├── tsconfig.json      # TypeScript configuration
├── package.json
└── README.md
```

## Limitations

- Only `chain=tron` and `asset=TRX` are supported
- Multi-signature wallets: actual bandwidth may vary with additional fields
- For exact fee, use a signed transaction and measure final byte length
- `signatureCount` is limited to 1-10

## Type Definitions

Types are defined in `src/types.ts` and shared with the frontend:

```typescript
interface EstimateRequest {
  chain: 'tron'
  asset: 'TRX'
  amount: string
  from: string
  to: string
  signatureCount?: number
}

interface EstimateResponse {
  chain: 'tron'
  asset: 'TRX'
  amount: string
  amountSun: string
  from: string
  to: string
  bandwidth: BandwidthInfo
  createAccountFeeSun: string
  totalFeeSun: string
  totalFeeTrx: number
}

interface BandwidthInfo {
  available: string
  usedBytes: string
  priceSunPerByte: string
  burnSun: string
}
```

## License

Private
