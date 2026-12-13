import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Trx } from 'tronweb'
import worker from '../src/worker'

const FROM = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'
const TO = 'TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy'
const DEFAULT_ACTIVE_OPS = '7fff1fc0033e0000000000000000000000000000000000000000000000000000'

const env = {
  TRON_GRID_ENDPOINT: 'https://api.trongrid.io',
  RATE_LIMITER: { limit: async () => ({ success: true }) }
} as any

const CHAIN_PARAMS = [
  { key: 'getTransactionFee', value: 1000 },
  { key: 'getCreateAccountFee', value: 100000 },
  { key: 'getCreateNewAccountFeeInSystemContract', value: 1000000 },
  { key: 'getCreateNewAccountBandwidthRate', value: 1 },
  { key: 'getMultiSignFee', value: 1000000 }
]

const singleSigAccount = (balance: number) => ({
  address: '41aa',
  balance,
  create_time: 1,
  owner_permission: { permission_name: 'owner', threshold: 1, keys: [{ address: 'a', weight: 1 }] },
  active_permission: [
    { type: 'Active', id: 2, permission_name: 'active', threshold: 1, operations: DEFAULT_ACTIVE_OPS, keys: [{ address: 'a', weight: 1 }] }
  ]
})

const multiSigAccount = (balance: number) => ({
  ...singleSigAccount(balance),
  owner_permission: {
    permission_name: 'owner',
    threshold: 2,
    keys: [{ address: 'a', weight: 1 }, { address: 'b', weight: 1 }, { address: 'c', weight: 1 }]
  },
  active_permission: [
    {
      type: 'Active',
      id: 2,
      permission_name: 'active',
      threshold: 2,
      operations: DEFAULT_ACTIVE_OPS,
      keys: [{ address: 'a', weight: 1 }, { address: 'b', weight: 1 }]
    }
  ]
})

const mockChain = (accounts: Record<string, unknown>) => {
  vi.spyOn(Trx.prototype, 'getAccount').mockImplementation(async (address: any) => (accounts[address] ?? {}) as any)
  vi.spyOn(Trx.prototype, 'getAccountResources').mockResolvedValue({ freeNetLimit: 600, freeNetUsed: 600 } as any)
  vi.spyOn(Trx.prototype, 'getChainParameters').mockResolvedValue(CHAIN_PARAMS as any)
  vi.spyOn(Trx.prototype, 'getCurrentRefBlockParams').mockResolvedValue({
    ref_block_bytes: 'c3a1',
    ref_block_hash: '6d2b4f6e9a1c0b77',
    expiration: 1765548000000,
    timestamp: 1765547940000
  } as any)
}

const estimate = async (body: Record<string, unknown>) => {
  const res = await worker.fetch(
    new Request('https://api.cryptofeecalc.com/api/estimate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://cryptofeecalc.com' },
      body: JSON.stringify({ chain: 'tron', asset: 'TRX', from: FROM, to: TO, ...body })
    }),
    env
  )
  return { status: res.status, data: (await res.json()) as any }
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

describe('POST /api/estimate with wallet state', () => {
  it('reads one signature from a normal account and flags a balance that is too low', async () => {
    mockChain({ [FROM]: singleSigAccount(100_000_000), [TO]: { address: '41bb', create_time: 1 } })
    const { status, data } = await estimate({ amount: '100' })
    expect(status).toBe(200)
    expect(data.signatures).toMatchObject({ count: 1, source: 'auto', required: 1, permissionId: 0 })
    expect(data.multiSignFeeSun).toBe('0')
    expect(data.sender.balanceSun).toBe('100000000')
    expect(data.sender.sufficientBalance).toBe(false)
    expect(data.sender.shortfallSun).toBe(data.totalFeeSun)
  })

  it('reads two signatures from a 2-of-3 account and charges the multi-signature fee', async () => {
    mockChain({ [FROM]: multiSigAccount(500_000_000), [TO]: { address: '41bb', create_time: 1 } })
    const { data } = await estimate({ amount: '100' })
    expect(data.signatures).toMatchObject({ count: 2, source: 'auto', required: 2 })
    expect(data.multiSignFeeSun).toBe('1000000')
    expect(data.sender.sufficientBalance).toBe(true)
    expect(data.sender.shortfallSun).toBe('0')
    expect(BigInt(data.sender.totalDebitSun)).toBe(100_000_000n + BigInt(data.totalFeeSun))
  })

  it('keeps a manual signature count as an override', async () => {
    mockChain({ [FROM]: singleSigAccount(500_000_000), [TO]: { address: '41bb', create_time: 1 } })
    const { data } = await estimate({ amount: '1', signatureCount: 3 })
    expect(data.signatures).toMatchObject({ count: 3, source: 'manual', required: 1 })
    expect(data.multiSignFeeSun).toBe('1000000')
  })

  it('counts the 1 TRX activation fee in the balance check', async () => {
    mockChain({ [FROM]: singleSigAccount(1_050_000) })
    const { data } = await estimate({ amount: '0.000001' })
    expect(data.recipientActivated).toBe(false)
    expect(data.totalFeeSun).toBe('1100000')
    expect(data.sender.sufficientBalance).toBe(false)
  })

  it('reports usable Bandwidth as one source, not staked plus free', async () => {
    mockChain({ [FROM]: singleSigAccount(500_000_000), [TO]: { address: '41bb', create_time: 1 } })
    vi.spyOn(Trx.prototype, 'getAccountResources').mockResolvedValue({
      NetLimit: 150,
      freeNetLimit: 600,
      freeNetUsed: 450
    } as any)
    const { data } = await estimate({ amount: '1' })
    expect(data.bandwidth.available).toBe('150')
    expect(data.bandwidth.source).toBe('burn')
  })

  it('explains that an unactivated sender cannot send', async () => {
    mockChain({})
    const { status, data } = await estimate({ amount: '1' })
    expect(status).toBe(400)
    expect(data.error).toMatch(/sender address is not activated/)
  })

  it('still rejects a signature count out of range', async () => {
    mockChain({})
    const { status } = await estimate({ amount: '1', signatureCount: 11 })
    expect(status).toBe(400)
  })
})
