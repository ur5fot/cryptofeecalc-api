import { describe, expect, it } from 'vitest'
import {
  allowsContractType,
  checkBalance,
  detectSignatureRequirement,
  minSignaturesFor,
  TRANSFER_CONTRACT_TYPE
} from '../src/wallet'

// Default active permission of a new mainnet account: every contract type but a few
const DEFAULT_ACTIVE_OPS = '7fff1fc0033e0000000000000000000000000000000000000000000000000000'
// Only contract type 2 (TransferAssetContract) allowed: TRX transfers are not
const ASSET_ONLY_OPS = '0400000000000000000000000000000000000000000000000000000000000000'

const key = (weight: number, address = 'T' + weight) => ({ address, weight })

describe('allowsContractType', () => {
  it('reads bit N of the operations bitmap', () => {
    expect(allowsContractType(DEFAULT_ACTIVE_OPS, TRANSFER_CONTRACT_TYPE)).toBe(true)
    expect(allowsContractType(ASSET_ONLY_OPS, TRANSFER_CONTRACT_TYPE)).toBe(false)
    expect(allowsContractType(ASSET_ONLY_OPS, 2)).toBe(true)
  })

  it('treats a missing or broken bitmap as not allowed', () => {
    expect(allowsContractType(undefined, 1)).toBe(false)
    expect(allowsContractType('zz', 1)).toBe(false)
  })
})

describe('minSignaturesFor', () => {
  it('takes the heaviest keys first until the threshold is reached', () => {
    expect(minSignaturesFor({ threshold: 1, keys: [key(1)] })).toBe(1)
    expect(minSignaturesFor({ threshold: 2, keys: [key(1, 'a'), key(1, 'b'), key(1, 'c')] })).toBe(2)
    expect(minSignaturesFor({ threshold: 3, keys: [key(1, 'a'), key(3, 'b')] })).toBe(1)
  })

  it('returns null when all keys together stay below the threshold', () => {
    expect(minSignaturesFor({ threshold: 5, keys: [key(1, 'a'), key(2, 'b')] })).toBeNull()
  })
})

describe('detectSignatureRequirement', () => {
  it('an account without permission data needs one owner signature', () => {
    expect(detectSignatureRequirement({ address: 'x' })).toEqual({
      count: 1,
      permissionId: 0,
      permissionName: 'owner'
    })
  })

  it('a default account needs one signature and uses the owner permission', () => {
    const result = detectSignatureRequirement({
      owner_permission: { permission_name: 'owner', threshold: 1, keys: [key(1)] },
      active_permission: [
        { type: 'Active', id: 2, permission_name: 'active', threshold: 1, operations: DEFAULT_ACTIVE_OPS, keys: [key(1)] }
      ]
    })
    expect(result).toEqual({ count: 1, permissionId: 0, permissionName: 'owner' })
  })

  it('a 2-of-3 multi-signature owner needs two signatures', () => {
    const result = detectSignatureRequirement({
      owner_permission: { permission_name: 'owner', threshold: 2, keys: [key(1, 'a'), key(1, 'b'), key(1, 'c')] },
      active_permission: [
        { id: 2, permission_name: 'active', threshold: 2, operations: DEFAULT_ACTIVE_OPS, keys: [key(1, 'a'), key(1, 'b')] }
      ]
    })
    expect(result.count).toBe(2)
    expect(result.permissionId).toBe(0)
  })

  it('picks an active permission when it needs fewer signatures than the owner', () => {
    const result = detectSignatureRequirement({
      owner_permission: { threshold: 3, keys: [key(1, 'a'), key(1, 'b'), key(1, 'c')] },
      active_permission: [
        { id: 2, permission_name: 'payments', threshold: 1, operations: DEFAULT_ACTIVE_OPS, keys: [key(1, 'd')] }
      ]
    })
    expect(result).toEqual({ count: 1, permissionId: 2, permissionName: 'payments' })
  })

  it('ignores active permissions that cannot send TRX', () => {
    const result = detectSignatureRequirement({
      owner_permission: { threshold: 2, keys: [key(1, 'a'), key(1, 'b')] },
      active_permission: [{ id: 3, threshold: 1, operations: ASSET_ONLY_OPS, keys: [key(1, 'd')] }]
    })
    expect(result.count).toBe(2)
    expect(result.permissionId).toBe(0)
  })
})

describe('checkBalance', () => {
  it('is sufficient when the balance covers amount plus fee', () => {
    expect(checkBalance(101_000_000, 100_000_000n, 268_000n)).toEqual({
      balanceSun: 101_000_000n,
      totalDebitSun: 100_268_000n,
      sufficient: true,
      shortfallSun: 0n
    })
  })

  it('reports the shortfall when the fee does not fit', () => {
    const result = checkBalance('100000000', 100_000_000n, 268_000n)
    expect(result.sufficient).toBe(false)
    expect(result.shortfallSun).toBe(268_000n)
  })

  it('treats a missing balance (0 TRX) as zero', () => {
    const result = checkBalance(undefined, 1n, 0n)
    expect(result.balanceSun).toBe(0n)
    expect(result.sufficient).toBe(false)
  })
})
