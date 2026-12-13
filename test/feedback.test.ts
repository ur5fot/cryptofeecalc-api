import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from '../src/worker'
import { buildFeedbackEmail, validateFeedback } from '../src/feedback'

const URL_FEEDBACK = 'https://api.cryptofeecalc.com/api/feedback'

const makeDb = (fail = false) => {
  const run = fail ? vi.fn().mockRejectedValue(new Error('db down')) : vi.fn().mockResolvedValue({})
  const bind = vi.fn(() => ({ run }))
  const prepare = vi.fn(() => ({ bind }))
  return { db: { prepare } as any, prepare, bind, run }
}

const makeMailer = (fail = false) => {
  const send = fail ? vi.fn().mockRejectedValue(new Error('mail down')) : vi.fn().mockResolvedValue({ messageId: '1' })
  return { mailer: { send }, send }
}

const makeEnv = (overrides: Record<string, unknown> = {}) => {
  const { db, bind } = makeDb()
  const { mailer, send } = makeMailer()
  const env = {
    TURNSTILE_SECRET: 'secret',
    FEEDBACK_DB: db,
    FEEDBACK_EMAIL: mailer,
    FEEDBACK_EMAIL_FROM: 'feedback@cryptofeecalc.com',
    FEEDBACK_EMAIL_TO: 'owner@example.com',
    ...overrides
  } as any
  return { env, bind, send }
}

const stubTurnstile = (success: boolean) => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ success }), { headers: { 'Content-Type': 'application/json' } })
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const post = (body: unknown, origin = 'https://cryptofeecalc.com') =>
  new Request(URL_FEEDBACK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': '1.2.3.4' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })

const validBody = { message: 'The TRX fee looks right, thanks!', contact: 'me@example.com', page: '/', turnstileToken: 'tok' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('validateFeedback', () => {
  it('requires a message of reasonable length', () => {
    expect(validateFeedback({ turnstileToken: 't' }).valid).toBe(false)
    expect(validateFeedback({ message: 'hi', turnstileToken: 't' }).valid).toBe(false)
    expect(validateFeedback({ message: 'x'.repeat(2001), turnstileToken: 't' }).valid).toBe(false)
    expect(validateFeedback({ message: '  hello  ', turnstileToken: 't' })).toEqual({
      valid: true,
      isBot: false,
      data: { message: 'hello', contact: null, page: null }
    })
  })

  it('limits the contact and requires a Turnstile token', () => {
    expect(validateFeedback({ message: 'hello', contact: 'x'.repeat(201), turnstileToken: 't' }).valid).toBe(false)
    expect(validateFeedback({ message: 'hello', contact: 42, turnstileToken: 't' }).valid).toBe(false)
    expect(validateFeedback({ message: 'hello' }).valid).toBe(false)
  })

  it('flags the honeypot', () => {
    const result = validateFeedback({ message: 'hello', website: 'spam.example', turnstileToken: 't' })
    expect(result.valid && result.isBot).toBe(true)
  })
})

describe('buildFeedbackEmail', () => {
  it('sets reply-to only for an email contact', () => {
    const addresses = { from: 'feedback@cryptofeecalc.com', to: 'owner@example.com' }
    const withEmail = buildFeedbackEmail({ message: 'Hi\nthere', contact: 'a@b.co', page: '/' }, { country: 'SK' }, addresses)
    expect(withEmail.replyTo).toBe('a@b.co')
    expect(withEmail.subject).toBe('Feedback: Hi there')
    expect(withEmail.text).toContain('Country: SK')

    const withHandle = buildFeedbackEmail({ message: 'Hi', contact: '@someone', page: null }, { country: null }, addresses)
    expect(withHandle).not.toHaveProperty('replyTo')
  })
})

describe('POST /api/feedback', () => {
  it('saves to D1, sends the email and answers with CORS and noindex', async () => {
    const fetchMock = stubTurnstile(true)
    const { env, bind, send } = makeEnv()

    const res = await worker.fetch(post(validBody), env)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://cryptofeecalc.com')
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      expect.objectContaining({ method: 'POST' })
    )
    expect(bind).toHaveBeenCalledWith('The TRX fee looks right, thanks!', 'me@example.com', '/', null, null)
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'owner@example.com', replyTo: 'me@example.com' })
    )
  })

  it('rejects a failed Turnstile check without saving', async () => {
    stubTurnstile(false)
    const { env, bind, send } = makeEnv()

    const res = await worker.fetch(post(validBody), env)

    expect(res.status).toBe(403)
    expect(bind).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('returns 400 for invalid input and bad JSON', async () => {
    stubTurnstile(true)
    const { env } = makeEnv()

    expect((await worker.fetch(post({ message: 'hi', turnstileToken: 'tok' }), env)).status).toBe(400)
    expect((await worker.fetch(post('{oops'), env)).status).toBe(400)
  })

  it('pretends success for the honeypot and stores nothing', async () => {
    stubTurnstile(true)
    const { env, bind, send } = makeEnv()

    const res = await worker.fetch(post({ ...validBody, website: 'http://spam' }), env)

    expect(res.status).toBe(200)
    expect(bind).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('still succeeds when only the email goes out', async () => {
    stubTurnstile(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { env, send } = makeEnv({ FEEDBACK_DB: makeDb(true).db })

    const res = await worker.fetch(post(validBody), env)

    expect(res.status).toBe(200)
    expect(send).toHaveBeenCalled()
  })

  it('fails when neither D1 nor email worked', async () => {
    stubTurnstile(true)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { env } = makeEnv({ FEEDBACK_DB: makeDb(true).db, FEEDBACK_EMAIL: makeMailer(true).mailer })

    const res = await worker.fetch(post(validBody), env)

    expect(res.status).toBe(500)
  })

  it('answers 503 when Turnstile is not configured', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { env } = makeEnv({ TURNSTILE_SECRET: undefined })

    const res = await worker.fetch(post(validBody), env)

    expect(res.status).toBe(503)
  })

  it('applies the feedback rate limiter', async () => {
    stubTurnstile(true)
    const limiter = { limit: vi.fn().mockResolvedValue({ success: false }) }
    const { env } = makeEnv({ FEEDBACK_RATE_LIMITER: limiter })

    const res = await worker.fetch(post(validBody), env)

    expect(res.status).toBe(429)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://cryptofeecalc.com')
  })
})
