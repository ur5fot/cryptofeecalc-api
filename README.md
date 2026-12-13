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

1. D1 databases `cryptofeecalc-feedback` (prod) and `cryptofeecalc-feedback-dev` (dev) exist, their ids
   are in `wrangler.jsonc`, and migration `0001` is applied. New migrations:
   `npx wrangler d1 migrations apply cryptofeecalc-feedback --env prod --remote`.
2. Enable Email Routing on the `cryptofeecalc.com` zone and add + verify the destination address
   that should receive feedback (Email Routing → Destination addresses). Sending to verified
   destination addresses is free on every plan.
3. Create a Turnstile widget for `cryptofeecalc.com` (and `localhost` for local testing).
   The site key goes to the frontend (`NUXT_PUBLIC_TURNSTILE_SITE_KEY`).
4. Set the secrets:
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

Estimate the fee of a TRX or USDT (TRC20) transfer.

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
| `asset` | string | Yes | `"TRX"` or `"USDT"` |
| `amount` | string | Yes | Amount in TRX or USDT (e.g., `"100"`); USDT takes at most 6 decimal places |
| `from` | string | Yes | Sender TRON address |
| `to` | string | Yes | Recipient TRON address |
| `signatureCount` | number | No | Number of signatures (1-10). Leave out to read it from the sender's permissions |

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
    "stakedAvailable": "0",
    "freeAvailable": "600",
    "usedBytes": "268",
    "priceSunPerByte": "1000",
    "source": "free",
    "burnSun": "0"
  },
  "signatures": { "count": 1, "source": "auto", "required": 1, "permissionId": 0, "permissionName": "owner" },
  "sender": { "balanceSun": "250000000", "totalDebitSun": "100000000", "sufficientBalance": true, "shortfallSun": "0" },
  "recipientActivated": true,
  "createAccountFeeSun": "0",
  "multiSignFeeSun": "0",
  "totalFeeSun": "0",
  "totalFeeTrx": 0
}
```

| Field | Type | Description |
|-------|------|-------------|
| `amount` | string | Original amount in TRX |
| `amountSun` | string | Amount in Sun (1 TRX = 1,000,000 Sun) |
| `bandwidth.available` | string | Most Bandwidth one source can cover (larger of staked and free; only staked for an unactivated recipient). Sources are never combined |
| `bandwidth.usedBytes` | string | Estimated transaction size in bytes |
| `bandwidth.priceSunPerByte` | string | Current bandwidth price |
| `bandwidth.source` | string | `staked`, `free` or `burn` |
| `bandwidth.burnSun` | string | TRX burned for bandwidth (if no source covers the transaction) |
| `signatures.count` | number | Signatures the estimate is for |
| `signatures.source` | string | `auto` (from the sender's permissions) or `manual` (from the request) |
| `signatures.required` | number | Fewest signatures the sender's permissions allow for a TRX transfer |
| `sender.balanceSun` | string | Spendable TRX on the sender address (staked TRX not included) |
| `sender.totalDebitSun` | string | Amount plus total fee |
| `sender.sufficientBalance` | boolean | False when the transfer would fail for lack of TRX |
| `sender.shortfallSun` | string | Missing amount, `"0"` when the balance is enough |
| `createAccountFeeSun` | string | Fee if recipient account doesn't exist |
| `multiSignFeeSun` | string | Extra fee for more than one signature |
| `totalFeeSun` | string | Total fee in Sun |
| `totalFeeTrx` | number | Total fee in TRX |

**USDT (`asset: "USDT"`):** the same fields, plus `token` and `energy`. `amountSun` is `"0"` (no TRX moves), `createAccountFeeSun` is always `"0"` (a TRC20 transfer never activates an address), and `sender.totalDebitSun` is the TRX fee only.

```json
{
  "asset": "USDT",
  "amountSun": "0",
  "token": {
    "symbol": "USDT", "contract": "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", "decimals": 6,
    "amountUnits": "100000000", "senderBalanceUnits": "250000000", "recipientBalanceUnits": "0",
    "recipientHasToken": false, "sufficientBalance": true, "shortfallUnits": "0"
  },
  "energy": {
    "required": "130285", "penalty": "65000", "available": "52023", "fromStake": "52023",
    "burned": "78262", "priceSunPerEnergy": "100", "burnSun": "7826200"
  },
  "bandwidth": { "usedBytes": "345", "source": "free", "burnSun": "0" },
  "totalFeeSun": "7826200"
}
```

| Field | Type | Description |
|-------|------|-------------|
| `token.*Units` | string | USDT in its smallest unit (1 USDT = 1,000,000) |
| `token.recipientHasToken` | boolean | False when the recipient holds no USDT: the transfer then needs about twice the Energy |
| `token.sufficientBalance` | boolean | False when the sender has less USDT than the amount |
| `energy.required` | string | Energy the transfer needs (node constant call, dynamic-energy penalty included) |
| `energy.available` | string | Staked + delegated Energy left on the sender |
| `energy.fromStake` / `energy.burned` | string | Split of `required`: paid from that Energy, and paid by burning TRX |
| `energy.burnSun` | string | TRX burned for Energy (`burned` × `priceSunPerEnergy`) |

**Error Response (400):**
```json
{
  "error": "Invalid from address."
}
```

## How Fee Estimation Works

1. **Read wallets**: sender account (balance, permissions), sender Bandwidth, recipient account (activated or not), chain parameters
2. **Signatures**: unless given, the fewest signatures the owner or an active permission (allowed to send TRX) needs
3. **Build Transaction**: a TRX transfer built with TronWeb (with `Permission_id` when an active permission is used) to get `raw_data_hex`
4. **Calculate Size**: protobuf size of the signed transaction + 64 bytes (see `src/fee.ts`)
5. **Bandwidth**: staked, else free, else burn every byte; sources are never combined. An unactivated recipient can't use free Bandwidth (0.1 TRX burn or staked) and adds 1 TRX
6. **Multi-signature**: +1 TRX when more than one signature
7. **Balance**: compares amount + total fee with the spendable balance

For USDT (see `src/trc20.ts`):

1. **Token balances**: `balanceOf` for the sender and the recipient
2. **Energy**: the transfer run as a constant call (`wallet/triggerconstantcontract`); its `energy_used` includes the dynamic-energy penalty and the extra cost of a recipient with no USDT. With too little USDT the call uses the sender's balance instead (Energy does not depend on the amount)
3. **Energy payment**: staked + delegated Energy first, the rest burned at `getEnergyFee` sun per unit. Unlike Bandwidth, the two combine
4. **Bandwidth**: the TriggerSmartContract transaction built locally with `fee_limit` (225 TRX, like TronLink), normal rules, no activation fee
5. **Signatures**: permissions allowed to call contracts (contract type 31)
6. **Balance**: USDT against the amount; TRX against the total fee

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
│   ├── fee.ts         # Bandwidth and fee math
│   ├── trc20.ts       # USDT (TRC20) amounts and Energy math
│   ├── wallet.ts      # Signatures and balance checks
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

- Only `chain=tron` with `asset=TRX` or `asset=USDT` is supported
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
