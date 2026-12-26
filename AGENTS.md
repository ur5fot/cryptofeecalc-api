# CryptoFeeCalc API (Cloudflare Workers)

## Обзор
- REST API для оценки комиссии TRON (TRX).
- Платформа: Cloudflare Workers, TypeScript.
- Интеграция: TRON Grid API напрямую через `fetch` (`src/tron.ts`). TronWeb не возвращать: он не укладывается в 10 мс CPU бесплатного тарифа.

## Ключевые файлы
- `src/worker.ts` — маршруты, CORS, rate limit, основная логика.
- `src/tron.ts` — адреса, байты транзакций (сверены с TronWeb 6.1.1) и запросы к узлу.
- `src/middleware/rateLimit.ts` — лимит запросов через встроенный Rate Limiting binding (без KV).
- `src/feedback.ts` — форма обратной связи: валидация, Turnstile, запись в D1, отправка письма.
- `src/mcp.ts` — MCP-сервер для ИИ-агентов (`/mcp`), один инструмент только для чтения; считает тот же `estimateFee`.
- `src/explain.ts` — объяснение расчёта словами для MCP, без своей математики.
- `migrations/` — схема D1 (таблица `feedback`).
- `src/types.ts` — типы API и Env.
- `wrangler.jsonc` — окружения, vars, rate limit binding.
- `package.json` — скрипты dev/deploy.

## Переменные и bindings
- Secrets: `TRON_GRID_API_KEY`, `TURNSTILE_SECRET`, `FEEDBACK_EMAIL_TO` (через `wrangler secret put` для dev/prod).
- Vars: `TRON_GRID_ENDPOINT`, `FEEDBACK_EMAIL_FROM`.
- D1 binding: `FEEDBACK_DB` (отзывы; не хранить их в KV, там лимит 1000 записей в день).
- Email binding: `FEEDBACK_EMAIL` (`send_email`, Cloudflare Email Routing, получатель — верифицированный адрес).
- Rate limit binding: `FEEDBACK_RATE_LIMITER` (3 запроса / 60 с на IP, только `POST /api/feedback`).
- Rate limit binding: `RATE_LIMITER` (`ratelimits`, 10 запросов / 60 с на IP, только `POST /api/estimate`).
- Rate limit bindings: `MCP_RATE_LIMITER` (10 вызовов инструмента / 60 с на IP) и `MCP_TOTAL_RATE_LIMITER` (30 / 60 с на всех MCP-клиентов).
- Для прод‑деплоя использовать `wrangler deploy --env prod`, чтобы применялись `env.prod.vars`.

## Эндпоинты
- `GET /health` → `{ "status": "ok" }`
- `POST /api/estimate` → расчет комиссии
- `POST /api/feedback` → отзыв с сайта (Turnstile → D1 → письмо)
- `POST /mcp` → MCP (Streamable HTTP, без сессий), инструмент `estimate_tron_transfer_fee`

## Скрипты
- `npm run dev` — локальный сервер (wrangler dev).
- `npm run deploy:dev` / `npm run deploy:prod`.

## Важно
- В API репозитории есть хук синка типов на фронт (`scripts/sync-types.sh`),
  он обновляет `../CryptoFeeCalc.com/types/api.ts`.
