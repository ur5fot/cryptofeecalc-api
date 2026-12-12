import { describe, expect, it } from 'vitest'
import worker from '../src/worker'

const env = {} as any

describe('worker search engine headers', () => {
  it('answers the root with 200 and noindex', async () => {
    const res = await worker.fetch(new Request('https://api.cryptofeecalc.com/'), env)
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
  })

  it('keeps 404 for unknown paths, with noindex', async () => {
    const res = await worker.fetch(new Request('https://api.cryptofeecalc.com/nope'), env)
    expect(res.status).toBe(404)
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
  })

  it('adds noindex to CORS preflight', async () => {
    const res = await worker.fetch(new Request('https://api.cryptofeecalc.com/api/estimate', { method: 'OPTIONS' }), env)
    expect(res.status).toBe(204)
    expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
  })
})
