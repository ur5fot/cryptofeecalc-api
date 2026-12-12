# CryptoFeeCalc API (Cloudflare Workers)

## Обзор
- REST API для оценки комиссии TRON (TRX).
- Платформа: Cloudflare Workers, TypeScript.
- Интеграция: TRON Grid API через TronWeb.

## Ключевые файлы
- `src/worker.ts` — маршруты, CORS, rate limit, основная логика.
- `src/middleware/rateLimit.ts` — лимит запросов через встроенный Rate Limiting binding (без KV).
- `src/types.ts` — типы API и Env.
- `wrangler.jsonc` — окружения, vars, rate limit binding.
- `package.json` — скрипты dev/deploy.

## Переменные и bindings
- Secret: `TRON_GRID_API_KEY` (через `wrangler secret put` для dev/prod).
- Vars: `TRON_GRID_ENDPOINT`.
- Rate limit binding: `RATE_LIMITER` (`ratelimits`, 10 запросов / 60 с на IP, только `POST /api/estimate`).
- Для прод‑деплоя использовать `wrangler deploy --env prod`, чтобы применялись `env.prod.vars`.

## Эндпоинты
- `GET /health` → `{ "status": "ok" }`
- `POST /api/estimate` → расчет комиссии

## Скрипты
- `npm run dev` — локальный сервер (wrangler dev).
- `npm run deploy:dev` / `npm run deploy:prod`.

## Важно
- В API репозитории есть хук синка типов на фронт (`scripts/sync-types.sh`),
  он обновляет `../CryptoFeeCalc.com/types/api.ts`.
