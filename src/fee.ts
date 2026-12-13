/**
 * Pure TRX transfer fee math, kept free of network calls so it can be tested.
 *
 * Rules follow the TRON developer docs:
 * - Bandwidth = protobuf-serialized size of the transaction (raw_data + every
 *   signature, each with its field tag and length prefix) + 64 bytes reserved
 *   for the execution result (FAQ, "How is Bandwidth calculated").
 * - Ordinary transaction: staked/delegated Bandwidth first, then free
 *   Bandwidth. Each source must cover the whole transaction on its own; the
 *   network never combines them and never burns TRX only for the shortfall.
 *   If neither covers it, TRX is burned for every byte (getTransactionFee).
 * - Transfer to an unactivated address: free Bandwidth cannot be used. Staked
 *   Bandwidth (bytes * getCreateNewAccountBandwidthRate) is used if it covers
 *   the whole amount; otherwise a fixed getCreateAccountFee (0.1 TRX) is
 *   burned instead. On top of that the account creation fee
 *   getCreateNewAccountFeeInSystemContract (1 TRX) is always charged.
 * - More than one signature adds getMultiSignFee (1 TRX).
 * https://developers.tron.network/docs/paying-for-resources
 */

/** Bytes for the result reserved in every transaction's Bandwidth count. */
export const RESULT_RESERVE_BYTES = 64n
export const SIGNATURE_SIZE_BYTES = 65

export type BandwidthSource = 'staked' | 'free' | 'burn'

export interface AccountBandwidth {
  freeNetLimit?: number | string
  freeNetUsed?: number | string
  NetLimit?: number | string
  NetUsed?: number | string
}

export interface FeeChainParams {
  /** getTransactionFee, sun per Bandwidth byte */
  transactionFee: bigint
  /** getCreateAccountFee, fixed burn when staked Bandwidth can't pay for activation */
  createAccountFee: bigint
  /** getCreateNewAccountFeeInSystemContract, account creation fee */
  createNewAccountFee: bigint
  /** getCreateNewAccountBandwidthRate */
  createNewAccountBandwidthRate: bigint
  /** getMultiSignFee, charged when there is more than one signature */
  multiSignFee: bigint
  /** getEnergyFee, sun burned per Energy unit the account can't cover */
  energyFee: bigint
}

export interface TrxFeeInput {
  rawDataHex: string
  signatureCount: number
  resources: AccountBandwidth
  params: FeeChainParams
  recipientExists: boolean
}

export interface TrxFeeResult {
  bandwidthBytes: bigint
  stakedAvailable: bigint
  freeAvailable: bigint
  /**
   * Most Bandwidth one source can put toward this transfer. Sources are never
   * combined, so this is the larger of staked and free, or only staked (at
   * the account-creation rate) when the recipient is not activated.
   */
  usableAvailable: bigint
  bandwidthSource: BandwidthSource
  bandwidthBurnSun: bigint
  createAccountFeeSun: bigint
  multiSignFeeSun: bigint
  totalFeeSun: bigint
}

export const toBigInt = (value: unknown): bigint => {
  try {
    return BigInt((value as any) || 0)
  } catch {
    return 0n
  }
}

const nonNegative = (value: bigint) => (value < 0n ? 0n : value)

/** Number of bytes a protobuf varint needs for this value. */
export const varintSize = (value: number): number => {
  let size = 1
  let rest = Math.floor(value / 128)
  while (rest > 0) {
    size += 1
    rest = Math.floor(rest / 128)
  }
  return size
}

/** Size of one length-delimited protobuf field with a one-byte tag. */
const fieldSize = (dataBytes: number) => 1 + varintSize(dataBytes) + dataBytes

/** Bandwidth a transaction consumes, as counted by java-tron. */
export const estimateBandwidthBytes = (rawDataHex: string, signatureCount: number): bigint => {
  const rawBytes = Math.ceil(rawDataHex.length / 2)
  const signatures = Math.max(1, Math.floor(signatureCount) || 1)
  const size = fieldSize(rawBytes) + signatures * fieldSize(SIGNATURE_SIZE_BYTES)
  return BigInt(size) + RESULT_RESERVE_BYTES
}

export const calculateTrxFee = (input: TrxFeeInput): TrxFeeResult => {
  const { rawDataHex, signatureCount, resources, params, recipientExists } = input

  const bandwidthBytes = estimateBandwidthBytes(rawDataHex, signatureCount)
  const stakedAvailable = nonNegative(toBigInt(resources.NetLimit) - toBigInt(resources.NetUsed))
  const freeAvailable = nonNegative(
    toBigInt(resources.freeNetLimit) - toBigInt(resources.freeNetUsed)
  )

  const rate = params.createNewAccountBandwidthRate > 0n ? params.createNewAccountBandwidthRate : 1n
  const usableAvailable = recipientExists
    ? (stakedAvailable > freeAvailable ? stakedAvailable : freeAvailable)
    : stakedAvailable / rate

  let bandwidthSource: BandwidthSource
  let bandwidthBurnSun = 0n
  let createAccountFeeSun = 0n

  if (recipientExists) {
    if (stakedAvailable >= bandwidthBytes) {
      bandwidthSource = 'staked'
    } else if (freeAvailable >= bandwidthBytes) {
      bandwidthSource = 'free'
    } else {
      bandwidthSource = 'burn'
      bandwidthBurnSun = bandwidthBytes * params.transactionFee
    }
  } else {
    if (stakedAvailable >= bandwidthBytes * rate) {
      bandwidthSource = 'staked'
    } else {
      bandwidthSource = 'burn'
      bandwidthBurnSun = params.createAccountFee
    }
    createAccountFeeSun = params.createNewAccountFee
  }

  const multiSignFeeSun = signatureCount > 1 ? params.multiSignFee : 0n
  const totalFeeSun = bandwidthBurnSun + createAccountFeeSun + multiSignFeeSun

  return {
    bandwidthBytes,
    stakedAvailable,
    freeAvailable,
    usableAvailable,
    bandwidthSource,
    bandwidthBurnSun,
    createAccountFeeSun,
    multiSignFeeSun,
    totalFeeSun
  }
}

/** Read the fee parameters from wallet/getchainparameters, with mainnet defaults. */
export const readFeeChainParams = (chainParams: Array<{ key: string; value?: number }>): FeeChainParams => {
  const get = (key: string, fallback: bigint) => {
    const match = chainParams.find((param) => param.key === key)
    // java-tron leaves `value` out of the JSON when it is 0
    return match ? toBigInt(match.value) : fallback
  }

  return {
    transactionFee: get('getTransactionFee', 1_000n),
    createAccountFee: get('getCreateAccountFee', 100_000n),
    createNewAccountFee: get('getCreateNewAccountFeeInSystemContract', 1_000_000n),
    createNewAccountBandwidthRate: get('getCreateNewAccountBandwidthRate', 1n),
    multiSignFee: get('getMultiSignFee', 1_000_000n),
    energyFee: get('getEnergyFee', 100n)
  }
}
