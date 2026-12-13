/**
 * What the sender's wallet itself tells us, kept free of network calls so it
 * can be tested: how many signatures a TRX transfer needs and whether the
 * balance covers the amount plus the fee.
 *
 * Permissions follow the TRON multi-signature docs: the owner permission can
 * sign any transaction; an active permission only the contract types set in
 * its `operations` bitmap (bit N = contract type N, TransferContract = 1).
 * A permission is satisfied once the weights of the signing keys reach its
 * threshold. https://developers.tron.network/docs/multi-signature
 */

import { toBigInt } from './fee'

/** Contract type number of TransferContract (TRX transfer) */
export const TRANSFER_CONTRACT_TYPE = 1
/** Contract type number of TriggerSmartContract (TRC20 transfer, any contract call) */
export const TRIGGER_SMART_CONTRACT_TYPE = 31

export interface PermissionKey {
  address?: string
  weight?: number | string
}

export interface AccountPermission {
  type?: string | number
  id?: number
  permission_name?: string
  threshold?: number | string
  /** 32-byte hex bitmap of allowed contract types (active permissions only) */
  operations?: string
  keys?: PermissionKey[]
}

export interface SenderAccount {
  address?: string
  balance?: number | string
  owner_permission?: AccountPermission
  active_permission?: AccountPermission[]
}

export interface SignatureRequirement {
  /** Fewest signatures that can authorize this kind of transaction from the account */
  count: number
  /** Permission that needs that many: 0 = owner, 2+ = an active permission */
  permissionId: number
  permissionName: string
}

/** True when the permission's operations bitmap includes the contract type. */
export const allowsContractType = (operationsHex: string | undefined, contractType: number): boolean => {
  if (!operationsHex) return false
  const byteIndex = Math.floor(contractType / 8)
  const byte = parseInt(operationsHex.slice(byteIndex * 2, byteIndex * 2 + 2), 16)
  if (Number.isNaN(byte)) return false
  return (byte & (1 << contractType % 8)) !== 0
}

/** Fewest keys whose weights reach the threshold, or null if they never do. */
export const minSignaturesFor = (permission: AccountPermission): number | null => {
  const threshold = Number(permission.threshold ?? 1) || 1
  const weights = (permission.keys ?? [])
    .map((key) => Number(key.weight ?? 0) || 0)
    .filter((weight) => weight > 0)
    .sort((a, b) => b - a)

  let total = 0
  for (let i = 0; i < weights.length; i++) {
    total += weights[i]
    if (total >= threshold) return i + 1
  }
  return null
}

/**
 * Signatures a transaction of this contract type (TRX transfer by default)
 * needs from this account. An account that never
 * changed its permissions has the default owner permission: one key, one
 * signature. On a tie the owner permission wins, because wallets use it by
 * default and its transaction carries no Permission_id field.
 */
export const detectSignatureRequirement = (
  account: SenderAccount,
  contractType: number = TRANSFER_CONTRACT_TYPE
): SignatureRequirement => {
  const candidates: SignatureRequirement[] = []

  const owner = account.owner_permission
  if (owner) {
    const count = minSignaturesFor(owner)
    if (count !== null) {
      candidates.push({ count, permissionId: 0, permissionName: owner.permission_name || 'owner' })
    }
  } else {
    candidates.push({ count: 1, permissionId: 0, permissionName: 'owner' })
  }

  for (const active of account.active_permission ?? []) {
    if (!allowsContractType(active.operations, contractType)) continue
    const count = minSignaturesFor(active)
    if (count === null) continue
    candidates.push({
      count,
      permissionId: Number(active.id ?? 2) || 2,
      permissionName: active.permission_name || 'active'
    })
  }

  if (candidates.length === 0) {
    // Permissions that can never be satisfied: report the owner default
    return { count: 1, permissionId: 0, permissionName: 'owner' }
  }

  return candidates.reduce((best, next) => (next.count < best.count ? next : best))
}

export interface BalanceCheck {
  /** Spendable TRX on the sender address (staked TRX is not included) */
  balanceSun: bigint
  /** Amount plus every fee: what leaves the wallet */
  totalDebitSun: bigint
  sufficient: boolean
  /** How much is missing; 0 when the balance is enough */
  shortfallSun: bigint
}

export const checkBalance = (balance: unknown, amountSun: bigint, totalFeeSun: bigint): BalanceCheck => {
  const balanceSun = toBigInt(balance)
  const totalDebitSun = amountSun + totalFeeSun
  const shortfallSun = totalDebitSun > balanceSun ? totalDebitSun - balanceSun : 0n
  return { balanceSun, totalDebitSun, sufficient: shortfallSun === 0n, shortfallSun }
}
