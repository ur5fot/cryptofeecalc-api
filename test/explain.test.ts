import { describe, expect, it } from 'vitest'
import { explainFee, formatUnits, listWarnings } from '../src/explain'
import type { EstimateResponse } from '../src/types'

const base: EstimateResponse = {
  chain: 'tron',
  asset: 'TRX',
  amount: '100',
  amountSun: '100000000',
  from: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
  to: 'TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy',
  bandwidth: { available: '600', usedBytes: '268', priceSunPerByte: '1000', source: 'free', burnSun: '0' },
  signatures: { count: 1, source: 'auto', required: 1, permissionId: 0, permissionName: 'owner' },
  sender: { balanceSun: '200000000', totalDebitSun: '100000000', sufficientBalance: true, shortfallSun: '0' },
  recipientActivated: true,
  createAccountFeeSun: '0',
  multiSignFeeSun: '0',
  totalFeeSun: '0',
  totalFeeTrx: 0
}

describe('formatUnits', () => {
  it('is exact for whole, fractional, tiny, huge and negative amounts', () => {
    expect(formatUnits('0')).toBe('0')
    expect(formatUnits('1000000')).toBe('1')
    expect(formatUnits('7826200')).toBe('7.8262')
    expect(formatUnits('1')).toBe('0.000001')
    expect(formatUnits('9223372036854775807')).toBe('9223372036854.775807')
    expect(formatUnits('-268928')).toBe('-0.268928')
  })
})

describe('explainFee', () => {
  it('says why an ordinary transfer is free', () => {
    expect(explainFee(base)).toEqual([
      "Bandwidth: 0 TRX. The transaction takes 268 Bandwidth, covered by the sender's free daily Bandwidth."
    ])
    expect(listWarnings(base)).toEqual([])
  })

  it('explains burned Bandwidth', () => {
    const [line] = explainFee({ ...base, bandwidth: { ...base.bandwidth, source: 'burn', burnSun: '268000' } })
    expect(line).toMatch(/^Bandwidth: 0\.268 TRX\./)
    expect(line).toMatch(/burned for every byte/)
  })

  it('explains the activation of a new address', () => {
    const lines = explainFee({
      ...base,
      recipientActivated: false,
      createAccountFeeSun: '1000000',
      bandwidth: { ...base.bandwidth, source: 'burn', burnSun: '100000' }
    })
    expect(lines[0]).toMatch(/^Bandwidth: 0\.1 TRX\. Free Bandwidth cannot pay/)
    expect(lines[1]).toMatch(/^Activation: 1 TRX\./)
  })
})

describe('listWarnings', () => {
  it('warns about a low balance, too few signatures and a transfer to itself', () => {
    const warnings = listWarnings({
      ...base,
      to: base.from,
      signatures: { count: 1, source: 'manual', required: 2, permissionId: 0, permissionName: 'owner' },
      sender: { balanceSun: '50000000', totalDebitSun: '100000000', sufficientBalance: false, shortfallSun: '50000000' }
    })
    expect(warnings).toHaveLength(3)
    expect(warnings[0]).toMatch(/only 50 TRX but needs 100 TRX in total: 50 TRX is missing/)
    expect(warnings[1]).toMatch(/require at least 2/)
    expect(warnings[2]).toMatch(/same address/)
  })
})
