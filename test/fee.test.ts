import { test } from 'vitest'
import assert from 'node:assert/strict'
import {
  calculateTrxFee,
  readFeeChainParams,
  type FeeChainParams
} from '../src/fee'

// Mainnet values from wallet/getchainparameters
const MAINNET: FeeChainParams = {
  transactionFee: 1_000n,
  createAccountFee: 100_000n,
  createNewAccountFee: 1_000_000n,
  createNewAccountBandwidthRate: 1n,
  multiSignFee: 1_000_000n
}

const rawOf = (bytes: number) => 'ab'.repeat(bytes)

test('staked Bandwidth pays when it covers the whole transaction', () => {
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 1,
    resources: { NetLimit: 5000, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 0 },
    params: MAINNET,
    recipientExists: true
  })
  assert.equal(fee.bandwidthSource, 'staked')
  assert.equal(fee.totalFeeSun, 0n)
})

test('free Bandwidth pays when staked is not enough but free covers it', () => {
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 1,
    resources: { NetLimit: 100, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 0 },
    params: MAINNET,
    recipientExists: true
  })
  assert.equal(fee.bandwidthSource, 'free')
  assert.equal(fee.totalFeeSun, 0n)
})

test('staked and free are never combined: the whole transaction is burned', () => {
  // 150 staked + 150 free = 300 would cover 268 bytes, but neither does alone
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 1,
    resources: { NetLimit: 150, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 450 },
    params: MAINNET,
    recipientExists: true
  })
  assert.equal(fee.bandwidthBytes, 268n)
  assert.equal(fee.bandwidthSource, 'burn')
  assert.equal(fee.bandwidthBurnSun, 268_000n)
  assert.equal(fee.totalFeeSun, 268_000n)
})

test('two signatures with no Bandwidth: every byte burned plus the multi-signature fee', () => {
  // The old formula gave 264 bytes (0.264 TRX) for this transaction
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 2,
    resources: { NetLimit: 0, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 600 },
    params: MAINNET,
    recipientExists: true
  })
  assert.equal(fee.bandwidthBytes, 335n)
  assert.equal(fee.bandwidthBurnSun, 335_000n)
  assert.equal(fee.multiSignFeeSun, 1_000_000n)
  assert.equal(fee.totalFeeSun, 1_335_000n)
})

test('activating a new address cannot use free Bandwidth: 0.1 TRX burn plus 1 TRX', () => {
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 1,
    resources: { NetLimit: 0, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 0 },
    params: MAINNET,
    recipientExists: false
  })
  assert.equal(fee.bandwidthSource, 'burn')
  assert.equal(fee.bandwidthBurnSun, 100_000n)
  assert.equal(fee.createAccountFeeSun, 1_000_000n)
  assert.equal(fee.totalFeeSun, 1_100_000n)
})

test('activating a new address with enough staked Bandwidth costs only the 1 TRX creation fee', () => {
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 1,
    resources: { NetLimit: 1000, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 0 },
    params: MAINNET,
    recipientExists: false
  })
  assert.equal(fee.bandwidthSource, 'staked')
  assert.equal(fee.totalFeeSun, 1_000_000n)
})

test('chain parameters: missing value means 0, missing key falls back to mainnet', () => {
  const params = readFeeChainParams([
    { key: 'getTransactionFee', value: 1000 },
    { key: 'getCreateAccountFee' }
  ])
  assert.equal(params.transactionFee, 1_000n)
  assert.equal(params.createAccountFee, 0n)
  assert.equal(params.createNewAccountFee, 1_000_000n)
  assert.equal(params.multiSignFee, 1_000_000n)
})

test('usable Bandwidth is the larger single source, never the sum', () => {
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 1,
    resources: { NetLimit: 150, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 450 },
    params: MAINNET,
    recipientExists: true
  })
  assert.equal(fee.stakedAvailable, 150n)
  assert.equal(fee.freeAvailable, 150n)
  assert.equal(fee.usableAvailable, 150n)
})

test('for an unactivated recipient only staked Bandwidth counts as usable', () => {
  const fee = calculateTrxFee({
    rawDataHex: rawOf(134),
    signatureCount: 1,
    resources: { NetLimit: 100, NetUsed: 0, freeNetLimit: 600, freeNetUsed: 0 },
    params: MAINNET,
    recipientExists: false
  })
  assert.equal(fee.usableAvailable, 100n)
})
