import type { FeedbackRequest, Env } from './types'

/**
 * Feedback from the website form.
 *
 * Flow: validate input -> verify the Cloudflare Turnstile token -> save to D1
 * -> email it through the Workers `send_email` binding (Cloudflare Email
 * Routing). Feedback is never stored in KV (the free plan allows only 1,000
 * KV writes a day).
 */

export const FEEDBACK_LIMITS = {
  messageMin: 3,
  messageMax: 2000,
  contactMax: 200,
  pageMax: 200
} as const

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

export interface CleanFeedback {
  message: string
  contact: string | null
  page: string | null
}

export type FeedbackValidation =
  | { valid: true; data: CleanFeedback; isBot: boolean }
  | { valid: false; error: string }

const optionalString = (value: unknown): string | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

export const validateFeedback = (body: unknown): FeedbackValidation => {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Invalid request body.' }
  }

  const { message, contact, page, website, turnstileToken } = body as Partial<FeedbackRequest>

  if (typeof message !== 'string') {
    return { valid: false, error: 'message is required.' }
  }

  const cleanMessage = message.trim()
  if (cleanMessage.length < FEEDBACK_LIMITS.messageMin) {
    return { valid: false, error: `message must be at least ${FEEDBACK_LIMITS.messageMin} characters.` }
  }
  if (cleanMessage.length > FEEDBACK_LIMITS.messageMax) {
    return { valid: false, error: `message must be at most ${FEEDBACK_LIMITS.messageMax} characters.` }
  }

  if (contact !== undefined && contact !== null && typeof contact !== 'string') {
    return { valid: false, error: 'contact must be a string.' }
  }
  const cleanContact = optionalString(contact)
  if (cleanContact && cleanContact.length > FEEDBACK_LIMITS.contactMax) {
    return { valid: false, error: `contact must be at most ${FEEDBACK_LIMITS.contactMax} characters.` }
  }

  const cleanPage = optionalString(page)?.slice(0, FEEDBACK_LIMITS.pageMax) ?? null

  if (typeof turnstileToken !== 'string' || !turnstileToken) {
    return { valid: false, error: 'Spam check token is missing.' }
  }

  // Honeypot: a hidden field that people never fill in
  const isBot = typeof website === 'string' && website.trim().length > 0

  return { valid: true, isBot, data: { message: cleanMessage, contact: cleanContact, page: cleanPage } }
}

/**
 * Verify a Turnstile token on the server.
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 */
export const verifyTurnstile = async (
  token: string,
  secret: string,
  remoteIp: string | null
): Promise<boolean> => {
  const form = new FormData()
  form.append('secret', secret)
  form.append('response', token)
  if (remoteIp) form.append('remoteip', remoteIp)

  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body: form })
    if (!res.ok) return false
    const data = (await res.json()) as { success?: boolean }
    return data.success === true
  } catch (error) {
    console.error('Turnstile verification failed:', error)
    return false
  }
}

export const saveFeedback = async (
  db: D1Database,
  feedback: CleanFeedback,
  meta: { country: string | null; userAgent: string | null }
): Promise<void> => {
  await db
    .prepare(
      'INSERT INTO feedback (message, contact, page, country, user_agent) VALUES (?, ?, ?, ?, ?)'
    )
    .bind(feedback.message, feedback.contact, feedback.page, meta.country, meta.userAgent)
    .run()
}

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

export const buildFeedbackEmail = (
  feedback: CleanFeedback,
  meta: { country: string | null },
  addresses: { from: string; to: string }
) => {
  const preview = feedback.message.replace(/\s+/g, ' ').slice(0, 60)
  const details: string[] = []
  if (feedback.contact) details.push(`Contact: ${feedback.contact}`)
  if (feedback.page) details.push(`Page: ${feedback.page}`)
  if (meta.country) details.push(`Country: ${meta.country}`)

  const text = [feedback.message, '', '---', ...details, 'Sent from the CryptoFeeCalc feedback form.']
    .join('\n')

  return {
    from: { email: addresses.from, name: 'CryptoFeeCalc feedback' },
    to: addresses.to,
    subject: `Feedback: ${preview}`,
    text,
    // Lets you answer straight from the mail client when the visitor left an email
    ...(feedback.contact && EMAIL_PATTERN.test(feedback.contact) ? { replyTo: feedback.contact } : {})
  }
}

export type FeedbackResult =
  | { status: 200; body: { ok: true } }
  | { status: 400 | 403 | 500 | 503; body: { error: string } }

/** Handle a parsed feedback body. Returns the status and JSON body to send. */
export const handleFeedback = async (
  body: unknown,
  env: Env,
  meta: { ip: string | null; country: string | null; userAgent: string | null }
): Promise<FeedbackResult> => {
  if (!env.TURNSTILE_SECRET) {
    console.error('TURNSTILE_SECRET is not set')
    return { status: 503, body: { error: 'Feedback is not available right now.' } }
  }

  const validation = validateFeedback(body)
  if (!validation.valid) {
    return { status: 400, body: { error: validation.error } }
  }

  const token = (body as FeedbackRequest).turnstileToken
  const human = await verifyTurnstile(token, env.TURNSTILE_SECRET, meta.ip)
  if (!human) {
    return { status: 403, body: { error: 'Spam check failed. Please try again.' } }
  }

  // Pretend success for bots that filled in the honeypot, so they don't retry
  if (validation.isBot) {
    return { status: 200, body: { ok: true } }
  }

  const feedback = validation.data
  const userAgent = meta.userAgent ? meta.userAgent.slice(0, 300) : null
  let saved = false
  let sent = false

  if (env.FEEDBACK_DB) {
    try {
      await saveFeedback(env.FEEDBACK_DB, feedback, { country: meta.country, userAgent })
      saved = true
    } catch (error) {
      console.error('Saving feedback to D1 failed:', error)
    }
  } else {
    console.warn('FEEDBACK_DB not configured, feedback not saved')
  }

  if (env.FEEDBACK_EMAIL && env.FEEDBACK_EMAIL_FROM && env.FEEDBACK_EMAIL_TO) {
    try {
      await env.FEEDBACK_EMAIL.send(
        buildFeedbackEmail(feedback, { country: meta.country }, {
          from: env.FEEDBACK_EMAIL_FROM,
          to: env.FEEDBACK_EMAIL_TO
        })
      )
      sent = true
    } catch (error) {
      console.error('Sending feedback email failed:', error)
    }
  } else {
    console.warn('Feedback email is not configured, feedback not emailed')
  }

  if (!saved && !sent) {
    return { status: 500, body: { error: 'Could not send feedback. Please try again later.' } }
  }

  return { status: 200, body: { ok: true } }
}
