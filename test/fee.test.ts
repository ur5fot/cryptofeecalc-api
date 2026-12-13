import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  calculateTrxFee,
  estimateBandwidthBytes,
  readFeeChainParams,
  type FeeChainParams
} from '../src/fee'

const require = createRequire(import.meta.url)
const { TronWeb, utils } = require('tronweb')

// Mainnet values from wallet/getchainparameters
const MAINNET: FeeChainParams = {
  transactionFee: 1_000n,
  createAccountFee: 100_000n,
  createNewAccountFee: 1_000_000n,
  createNewAccountBandwidthRate: 1n,
  multiSignFee: 1_000_000n
}

const FROM = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'
const TO = 'TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy'

/** A TransferContract transaction shaped like the one a node returns for sendTrx. */
const buildTransferTx = (amountSun: number) => {
  const tx = {
    visible: false,
    raw_data: {
      contract: [
        {
          parameter: {
            value: {
              amount: amountSun,
              owner_address: TronWeb.address.toHex(FROM),
              to_address: TronWeb.address.toHex(TO)
            },
            type_url: 'type.googleapis.com/protocol.TransferContract'
          },
          type: 'TransferContract'
        }
      ],
      ref_block_bytes: 'c3a1',
      ref_block_hash: '6d2b4f6e9a1c0b77',
      expiration: 1765548000000,
      timestamp: 1765547940000
    }
  }
  const pb = utils.transaction.txJsonToPb(tx)
  return { pb, rawDataHex: utils.transaction.txPbToRawDataHex(pb) as string }
}

test('bandwidth matches the protobuf size of the signed transaction plus 64 bytes', () => {
  for (const amountSun of [1, 100_000_000, 99_000_000_000_000]) {
    for (const signatures of [1, 2, 5]) {
      const { pb, rawDataHex } = buildTransferTx(amountSun)
      for (let i = 0; i < signatures; i++) {
        pb.addSignature(new Uint8Array(65).fill(i + 1))
      }
      const expected = BigInt(pb.serializeBinary().length) + 64n
      assert.equal(
        estimateBandwidthBytes(rawDataHex, signatures),
        expected,
        `amount ${amountSun}, ${signatures} signature(s)`
      )
    }
  }
})

test('a single-signature TRX transfer needs roughly 265-270 Bandwidth', () => {
  const { rawDataHex } = buildTransferTx(100_000_000)
  const bytes = Number(estimateBandwidthBytes(rawDataHex, 1))
  assert.ok(bytes >= 260 && bytes <= 275, `got ${bytes}`)
})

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
