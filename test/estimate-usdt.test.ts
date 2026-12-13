import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TransactionBuilder, Trx } from 'tronweb'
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
  { key: 'getMultiSignFee', value: 1000000 },
  { key: 'getEnergyFee', value: 100 }
]

const account = (balance: number, ownerThreshold = 1) => ({
  address: '41aa',
  balance,
  create_time: 1,
  owner_permission: {
    permission_name: 'owner',
    threshold: ownerThreshold,
    keys: [{ address: 'a', weight: 1 }, { address: 'b', weight: 1 }]
  },
  active_permission: [
    { type: 'Active', id: 2, permission_name: 'active', threshold: ownerThreshold, operations: DEFAULT_ACTIVE_OPS, keys: [{ address: 'a', weight: 1 }, { address: 'b', weight: 1 }] }
  ]
})

const word = (value: bigint) => value.toString(16).padStart(64, '0')

interface ChainState {
  accounts: Record<string, unknown>
  usdt: Record<string, bigint>
  energyUsed?: number
  resources?: Record<string, number>
  transferThrows?: boolean
}

const mockChain = (state: ChainState) => {
  vi.spyOn(Trx.prototype, 'getAccount').mockImplementation(async (address: any) => (state.accounts[address] ?? {}) as any)
  vi.spyOn(Trx.prototype, 'getAccountResources').mockResolvedValue(
    (state.resources ?? { freeNetLimit: 600, freeNetUsed: 0, EnergyLimit: 60_000, EnergyUsed: 7_977 }) as any
  )
  vi.spyOn(Trx.prototype, 'getChainParameters').mockResolvedValue(CHAIN_PARAMS as any)
  vi.spyOn(Trx.prototype, 'getCurrentRefBlockParams').mockResolvedValue({
    ref_block_bytes: 'c3a1',
    ref_block_hash: '6d2b4f6e9a1c0b77',
    expiration: 1765548000000,
    timestamp: 1765547940000
  } as any)
  return vi
    .spyOn(TransactionBuilder.prototype, 'triggerConstantContract')
    .mockImplementation(async (_contract: any, selector: any, _options: any, params: any) => {
      if (selector === 'balanceOf(address)') {
        return { result: { result: true }, constant_result: [word(state.usdt[params[0].value] ?? 0n)] } as any
      }
      if (state.transferThrows) throw new Error('REVERT opcode executed')
      return {
        result: { result: true },
        energy_used: state.energyUsed ?? 130_285,
        energy_penalty: 65_000,
        constant_result: [word(1n)]
      } as any
    })
}

const estimate = async (body: Record<string, unknown>) => {
  const res = await worker.fetch(
    new Request('https://api.cryptofeecalc.com/api/estimate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://cryptofeecalc.com' },
      body: JSON.stringify({ chain: 'tron', asset: 'USDT', from: FROM, to: TO, ...body })
    }),
    env
  )
  return { status: res.status, data: (await res.json()) as any }
}

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

describe('POST /api/estimate with asset=USDT', () => {
  it('uses staked Energy first and burns TRX for the rest', async () => {
    mockChain({
      accounts: { [FROM]: account(500_000_000), [TO]: { address: '41bb', create_time: 1 } },
      usdt: { [FROM]: 250_000_000n }
    })
    const { status, data } = await estimate({ amount: '100' })
    expect(status).toBe(200)
    expect(data.asset).toBe('USDT')
    expect(data.amountSun).toBe('0')
    expect(data.token).toMatchObject({
      amountUnits: '100000000',
      senderBalanceUnits: '250000000',
      recipientBalanceUnits: '0',
      recipientHasToken: false,
      sufficientBalance: true
    })
    expect(data.energy).toMatchObject({
      required: '130285',
      penalty: '65000',
      available: '52023',
      fromStake: '52023',
      burned: '78262',
      priceSunPerEnergy: '100',
      burnSun: '7826200'
    })
    // Same size as a real TronLink USDT transfer (raw_data 211 bytes): 345
    expect(data.bandwidth).toMatchObject({ usedBytes: '345', source: 'free', burnSun: '0' })
    expect(data.createAccountFeeSun).toBe('0')
    expect(data.totalFeeSun).toBe('7826200')
    expect(data.sender).toMatchObject({ totalDebitSun: '7826200', sufficientBalance: true })
  })

  it('charges no activation fee when the recipient address is not activated', async () => {
    mockChain({ accounts: { [FROM]: account(500_000_000) }, usdt: { [FROM]: 250_000_000n }, energyUsed: 130_285 })
    const { data } = await estimate({ amount: '1' })
    expect(data.recipientActivated).toBe(false)
    expect(data.createAccountFeeSun).toBe('0')
    expect(data.bandwidth.source).toBe('free')
  })

  it('flags too little USDT and runs the energy check with the balance it has', async () => {
    const spy = mockChain({
      accounts: { [FROM]: account(500_000_000), [TO]: { address: '41bb', create_time: 1 } },
      usdt: { [FROM]: 40_000_000n, [TO]: 5n },
      energyUsed: 64_285
    })
    const { data } = await estimate({ amount: '100' })
    expect(data.token).toMatchObject({ sufficientBalance: false, shortfallUnits: '60000000', recipientHasToken: true })
    const transferCall = spy.mock.calls.find((call) => call[1] === 'transfer(address,uint256)')
    expect((transferCall?.[3] as any)[1].value).toBe('40000000')
    expect(data.energy.required).toBe('64285')
  })

  it('flags a TRX balance that cannot pay the burned Energy', async () => {
    mockChain({
      accounts: { [FROM]: account(1_000_000), [TO]: { address: '41bb', create_time: 1 } },
      usdt: { [FROM]: 250_000_000n },
      resources: { freeNetLimit: 600, freeNetUsed: 0 }
    })
    const { data } = await estimate({ amount: '100' })
    expect(data.energy.burnSun).toBe('13028500')
    expect(data.sender).toMatchObject({ sufficientBalance: false, shortfallSun: '12028500' })
  })

  it('reads signatures for a contract call and adds the multi-signature fee', async () => {
    mockChain({
      accounts: { [FROM]: account(500_000_000, 2), [TO]: { address: '41bb', create_time: 1 } },
      usdt: { [FROM]: 250_000_000n }
    })
    const { data } = await estimate({ amount: '100' })
    expect(data.signatures).toMatchObject({ count: 2, source: 'auto' })
    expect(data.multiSignFeeSun).toBe('1000000')
    expect(data.totalFeeSun).toBe(String(7_826_200 + 1_000_000))
  })

  it('explains that a sender without USDT cannot send it', async () => {
    mockChain({ accounts: { [FROM]: account(500_000_000) }, usdt: {} })
    const { status, data } = await estimate({ amount: '1' })
    expect(status).toBe(400)
    expect(data.error).toMatch(/no USDT/)
  })

  it('explains when the USDT contract would reject the transfer', async () => {
    mockChain({ accounts: { [FROM]: account(500_000_000) }, usdt: { [FROM]: 5_000_000n }, transferThrows: true })
    const { status, data } = await estimate({ amount: '1' })
    expect(status).toBe(400)
    expect(data.error).toMatch(/USDT contract would reject/)
  })

  it('rejects more than 6 decimal places and unknown assets', async () => {
    mockChain({ accounts: {}, usdt: {} })
    expect((await estimate({ amount: '1.0000001' })).status).toBe(400)
    const { status, data } = await estimate({ asset: 'BTC', amount: '1' })
    expect(status).toBe(400)
    expect(data.error).toMatch(/TRX or asset=USDT/)
  })
})
