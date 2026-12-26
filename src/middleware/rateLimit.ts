/**
 * Rate Limiting Middleware for Cloudflare Workers
 *
 * Uses the built-in Workers Rate Limiting binding instead of KV, so a request
 * costs no KV reads or writes (the free plan allows only 1,000 KV writes a day).
 *
 * The limit and period are set in wrangler.jsonc (`ratelimits`), for example
 * 10 requests per 60 seconds per client IP. Counts are kept per Cloudflare
 * location and are approximate.
 * https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
 */

interface RateLimitResult {
  response: Response | null
}

/**
 * Get client IP address from request
 */
export function getClientIP(request: Request): string {
  // Cloudflare provides the real IP in CF-Connecting-IP header
  return request.headers.get('CF-Connecting-IP') ||
         request.headers.get('X-Forwarded-For')?.split(',')[0] ||
         'unknown'
}

/**
 * Rate limiting middleware
 *
 * @param request - Incoming request
 * @param env - Cloudflare Worker environment (with RATE_LIMITER binding)
 * @param periodSeconds - Window configured for the binding, used for Retry-After
 * @returns Rate limit response (429) or null when the request is allowed
 */
export async function rateLimitMiddleware(
  request: Request,
  env: { RATE_LIMITER?: RateLimit },
  periodSeconds = 60
): Promise<RateLimitResult> {
  // Skip if the binding is not available
  if (!env.RATE_LIMITER) {
    console.warn('RATE_LIMITER not configured, skipping rate limiting')
    return { response: null }
  }

  const { success } = await env.RATE_LIMITER.limit({ key: getClientIP(request) })

  if (success) {
    return { response: null }
  }

  return {
    response: new Response(
      JSON.stringify({
        error: 'Rate limit exceeded',
        message: `Too many requests. Please try again in ${periodSeconds} seconds.`
      }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': periodSeconds.toString()
        }
      }
    )
  }
}
