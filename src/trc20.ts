/**
 * TRC20 (USDT) helpers, kept free of network calls so they can be tested.
 *
 * A TRC20 transfer is a TriggerSmartContract transaction that calls
 * transfer(address,uint256) on the token contract. It pays Bandwidth like any
 * transaction and Energy for running the contract:
 * - The Energy a call needs comes from the node's constant call
 *   (wallet/triggerconstantcontract). Its energy_used already includes the
 *   dynamic-energy penalty (energy_penalty is the part of it that is penalty).
 * - Writing a balance for an address that holds none of the token creates a
 *   new storage slot, so a transfer to such an address costs about twice the
 *   Energy. The constant call sees the recipient's real state, so this is
 *   already in energy_used.
 * - The caller's staked and delegated Energy pays first; whatever is left is
 *   paid by burning TRX at getEnergyFee sun per Energy unit
 *   (ReceiptCapsule.payEnergyBill in java-tron).
 * - A TRC20 transfer never creates a TRON account, so there is no activation
 *   fee and the normal Bandwidth rules apply even when the recipient address
 *   is not activated (BandwidthProcessor.contractCreateNewAccount).
 */

/** Tether USD (USDT) on TRON mainnet */
export const USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
/** The same address in hex, the way the node takes it */
export const USDT_CONTRACT_HEX = '41a614f803b6fd780986a42c78ec9c7f77e6ded13c'
export const USDT_DECIMALS = 6
/** 1 TRX = 1,000,000 sun */
export const TRX_DECIMALS = 6
export const TRANSFER_FUNCTION = 'transfer(address,uint256)'
export const BALANCE_OF_FUNCTION = 'balanceOf(address)'

/**
 * fee_limit the transaction is built with. Only its encoded size matters for
 * Bandwidth (any value from 2.1 to 268 TRX takes the same 4 bytes); 225 TRX is
 * what TronLink puts on USDT transfers on mainnet.
 */
export const TRC20_FEE_LIMIT_SUN = 225_000_000

/** "12.5" with 6 decimals -> 12500000n; null when the text is not a valid amount. */
export const parseTokenAmount = (amount: string, decimals: number): bigint | null => {
  const text = String(amount).trim()
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text)
  if (!match) return null
  const fraction = match[2] ?? ''
  if (fraction.length > decimals) return null
  return BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0')
}

/** First 32-byte word of a constant call result as an unsigned integer. */
export const decodeUint256 = (hex: string | undefined): bigint => {
  const word = (hex || '').replace(/^0x/, '').slice(0, 64)
  if (!/^[0-9a-fA-F]+$/.test(word)) return 0n
  return BigInt('0x' + word)
}

export interface EnergyResources {
  EnergyLimit?: number | string
  EnergyUsed?: number | string
}

export interface EnergyFeeInput {
  /** Energy the call needs, penalty included */
  required: bigint
  resources: EnergyResources
  /** getEnergyFee, sun per Energy unit */
  energyFee: bigint
}

export interface EnergyFeeResult {
  required: bigint
  /** Staked plus delegated Energy left on the sender now */
  available: bigint
  /** Part of `required` paid from that Energy */
  fromStake: bigint
  /** Part of `required` paid by burning TRX */
  burned: bigint
  burnSun: bigint
}

const toBig = (value: unknown): bigint => {
  try {
    return BigInt((value as any) || 0)
  } catch {
    return 0n
  }
}

/**
 * Unlike Bandwidth, Energy sources do combine: the account's own Energy pays
 * as much as it can and only the rest is burned.
 */
export const calculateEnergyFee = ({ required, resources, energyFee }: EnergyFeeInput): EnergyFeeResult => {
  const left = toBig(resources.EnergyLimit) - toBig(resources.EnergyUsed)
  const available = left > 0n ? left : 0n
  const need = required > 0n ? required : 0n
  const fromStake = available >= need ? need : available
  const burned = need - fromStake
  return { required: need, available, fromStake, burned, burnSun: burned * energyFee }
}

export interface TokenBalanceCheck {
  balance: bigint
  sufficient: boolean
  shortfall: bigint
}

export const checkTokenBalance = (balance: bigint, amount: bigint): TokenBalanceCheck => {
  const shortfall = amount > balance ? amount - balance : 0n
  return { balance, sufficient: shortfall === 0n, shortfall }
}
