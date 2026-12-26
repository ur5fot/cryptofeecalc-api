/**
 * Turns an estimate into plain English for AI agents: what the transfer costs,
 * why, and what would stop it. Pure text building on top of the numbers in
 * EstimateResponse; no fee math of its own, so it cannot disagree with the API.
 */

import type { EstimateResponse } from './types'

/** "7826200" sun -> "7.8262" TRX, exact for any size (no floats). */
export const formatUnits = (units: string | bigint, decimals = 6): string => {
  const value = BigInt(units)
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0')
  const whole = digits.slice(0, -decimals)
  const fraction = digits.slice(-decimals).replace(/0+$/, '')
  return `${value < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

const trx = (sun: string) => `${formatUnits(sun)} TRX`

const energyReasons = (estimate: EstimateResponse): string[] => {
  const { energy, token } = estimate
  if (!energy) return []

  const reasons: string[] = []
  if (energy.burnSun === '0') {
    reasons.push(
      `Energy: 0 TRX. The transfer needs ${energy.required} Energy and the sender's staked or delegated Energy covers all of it.`
    )
  } else {
    const covered = energy.fromStake === '0'
      ? 'the sender has no staked or delegated Energy left'
      : `the sender's staked or delegated Energy covers ${energy.fromStake}`
    reasons.push(
      `Energy: ${trx(energy.burnSun)}. The transfer needs ${energy.required} Energy, ${covered}, ` +
      `and the other ${energy.burned} is paid by burning TRX at ${energy.priceSunPerEnergy} sun each.`
    )
  }
  if (token && !token.recipientHasToken) {
    reasons.push(
      `The recipient holds no ${token.symbol}, so the contract has to create a balance for it. That takes about twice the Energy of a transfer to an address that already holds ${token.symbol}.`
    )
  }
  return reasons
}

const bandwidthReason = (estimate: EstimateResponse): string => {
  const { bandwidth } = estimate
  const size = `The transaction takes ${bandwidth.usedBytes} Bandwidth`
  if (bandwidth.source === 'staked') return `Bandwidth: 0 TRX. ${size}, covered by the sender's staked Bandwidth.`
  if (bandwidth.source === 'free') return `Bandwidth: 0 TRX. ${size}, covered by the sender's free daily Bandwidth.`
  if (estimate.createAccountFeeSun !== '0') {
    return `Bandwidth: ${trx(bandwidth.burnSun)}. Free Bandwidth cannot pay for a transfer that activates an address, so a fixed amount is burned.`
  }
  return `Bandwidth: ${trx(bandwidth.burnSun)}. ${size}. Neither staked nor free Bandwidth covers it alone and TRON does not combine them, so TRX is burned for every byte.`
}

/** One line per part of the fee, in the order it matters. */
export const explainFee = (estimate: EstimateResponse): string[] => {
  const reasons = [...energyReasons(estimate), bandwidthReason(estimate)]
  if (estimate.createAccountFeeSun !== '0') {
    reasons.push(`Activation: ${trx(estimate.createAccountFeeSun)}. The recipient address is not activated yet, and the first TRX transfer to it pays for that.`)
  }
  if (estimate.multiSignFeeSun && estimate.multiSignFeeSun !== '0') {
    const origin = estimate.signatures?.source === 'manual' ? 'as requested' : "as the sender's permissions require"
    reasons.push(`Multi-signature: ${trx(estimate.multiSignFeeSun)}. The transaction carries ${estimate.signatures?.count} signatures, ${origin}; more than one adds a fixed fee.`)
  }
  return reasons
}

/** What would make the transfer fail, or arrive somewhere unexpected. */
export const listWarnings = (estimate: EstimateResponse): string[] => {
  const warnings: string[] = []
  const { token, sender, signatures } = estimate
  if (token && !token.sufficientBalance) {
    warnings.push(`The sender has only ${formatUnits(token.senderBalanceUnits, token.decimals)} ${token.symbol}: ${formatUnits(token.shortfallUnits, token.decimals)} ${token.symbol} is missing.`)
  }
  if (sender && !sender.sufficientBalance) {
    warnings.push(`The sender has only ${trx(sender.balanceSun)} but needs ${trx(sender.totalDebitSun)} in total: ${trx(sender.shortfallSun)} is missing.`)
  }
  if (signatures && signatures.source === 'manual' && signatures.count < signatures.required) {
    warnings.push(`The estimate is for ${signatures.count} signature(s), but the sender's permissions require at least ${signatures.required}.`)
  }
  if (estimate.from === estimate.to) {
    warnings.push('The sender and the recipient are the same address.')
  }
  return warnings
}
