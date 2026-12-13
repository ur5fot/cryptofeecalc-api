import { describe, expect, it } from 'vitest'
import {
  calculateEnergyFee,
  checkTokenBalance,
  decodeUint256,
  parseTokenAmount
} from '../src/trc20'
import { estimateBandwidthBytes, readFeeChainParams } from '../src/fee'
import { detectSignatureRequirement, TRIGGER_SMART_CONTRACT_TYPE } from '../src/wallet'

describe('parseTokenAmount', () => {
  it('turns decimal text into smallest units', () => {
    expect(parseTokenAmount('100', 6)).toBe(100_000_000n)
    expect(parseTokenAmount('12.5', 6)).toBe(12_500_000n)
    expect(parseTokenAmount('0.000001', 6)).toBe(1n)
    expect(parseTokenAmount('7.', 6)).toBe(7_000_000n)
  })

  it('rejects too many decimals and anything that is not a plain number', () => {
    expect(parseTokenAmount('0.0000001', 6)).toBeNull()
    expect(parseTokenAmount('-1', 6)).toBeNull()
    expect(parseTokenAmount('1e6', 6)).toBeNull()
    expect(parseTokenAmount('', 6)).toBeNull()
  })
})

describe('decodeUint256', () => {
  it('reads the first word of a constant call result', () => {
    expect(decodeUint256('0000000000000000000000000000000000000000000000000000000005f5e100')).toBe(100_000_000n)
    expect(decodeUint256(undefined)).toBe(0n)
    expect(decodeUint256('')).toBe(0n)
  })
})

describe('calculateEnergyFee', () => {
  // Real USDT transfers from mainnet (TronGrid): energy_usage_total, the
  // sender's own energy_usage and the energy_fee that was burned.
  it('matches a transfer to an address with no USDT (130285 Energy, 52023 from stake)', () => {
    const fee = calculateEnergyFee({
      required: 130_285n,
      resources: { EnergyLimit: 60_000, EnergyUsed: 7_977 },
      energyFee: 100n
    })
    expect(fee.fromStake).toBe(52_023n)
    expect(fee.burned).toBe(78_262n)
    expect(fee.burnSun).toBe(7_826_200n)
  })

  it('matches a transfer to an address that already holds USDT (64285 Energy, 53547 from stake)', () => {
    const fee = calculateEnergyFee({
      required: 64_285n,
      resources: { EnergyLimit: 53_547, EnergyUsed: 0 },
      energyFee: 100n
    })
    expect(fee.burnSun).toBe(1_073_800n)
  })

  it('burns nothing when staked Energy covers the call, and everything without stake', () => {
    expect(calculateEnergyFee({ required: 64_285n, resources: { EnergyLimit: 100_000 }, energyFee: 100n }).burnSun).toBe(0n)
    const none = calculateEnergyFee({ required: 64_285n, resources: {}, energyFee: 100n })
    expect(none.available).toBe(0n)
    expect(none.burnSun).toBe(6_428_500n)
  })

  it('never reports negative available Energy', () => {
    const fee = calculateEnergyFee({ required: 10n, resources: { EnergyLimit: 5, EnergyUsed: 9 }, energyFee: 100n })
    expect(fee.available).toBe(0n)
    expect(fee.burnSun).toBe(1_000n)
  })
})

describe('checkTokenBalance', () => {
  it('reports the missing amount', () => {
    expect(checkTokenBalance(5n, 7n)).toEqual({ balance: 5n, sufficient: false, shortfall: 2n })
    expect(checkTokenBalance(7n, 7n)).toEqual({ balance: 7n, sufficient: true, shortfall: 0n })
  })
})

describe('USDT transfer Bandwidth', () => {
  it('counts a real mainnet USDT transfer exactly as the network did (net_usage 345)', () => {
    const rawDataHex =
      '0a0270042208aceec4555ad2c3b440f8d6e083a4345aae01081f12a9010a31747970652e676f6f676c65617069732e636f6d2f70726f746f636f6c2e54726967676572536d617274436f6e747261637412740a15417564c79457ded0af7bb3a44313ea413a4fd7430d121541a614f803b6fd780986a42c78ec9c7f77e6ded13c2244a9059cbb000000000000000000000000c8414e5f762474e26a49e702b9f9df28f72a69e3000000000000000000000000000000000000000000000000000000000bebc200709882dd83a4349001c0f4a46b'
    expect(estimateBandwidthBytes(rawDataHex, 1)).toBe(345n)
  })
})

describe('readFeeChainParams', () => {
  it('reads getEnergyFee', () => {
    expect(readFeeChainParams([{ key: 'getEnergyFee', value: 210 }]).energyFee).toBe(210n)
    expect(readFeeChainParams([]).energyFee).toBe(100n)
  })
})

describe('signatures for a contract call', () => {
  it('skips an active permission that may send TRX but not call contracts', () => {
    // bit 1 (TransferContract) set, bit 31 (TriggerSmartContract) not set
    const transferOnly = '0200000000000000000000000000000000000000000000000000000000000000'
    const account = {
      owner_permission: { threshold: 2, keys: [{ weight: 1 }, { weight: 1 }] },
      active_permission: [{ id: 2, permission_name: 'pay', threshold: 1, operations: transferOnly, keys: [{ weight: 1 }] }]
    }
    expect(detectSignatureRequirement(account).count).toBe(1)
    expect(detectSignatureRequirement(account, TRIGGER_SMART_CONTRACT_TYPE)).toMatchObject({ count: 2, permissionId: 0 })
  })
})
