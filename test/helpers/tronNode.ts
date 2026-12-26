import { vi } from 'vitest'
import { parseAddress } from '../../src/tron'

/** What the fake TRON node knows. Accounts and balances are keyed by base58 address. */
export interface NodeState {
  accounts?: Record<string, unknown>
  resources?: Record<string, number>
  chainParameters?: Array<{ key: string; value?: number }>
  usdt?: Record<string, bigint>
  energyUsed?: number
  /** The contract rejects the transfer */
  transferReverts?: boolean
  /** HTTP status of every answer */
  status?: number
}

export const MAINNET_PARAMETERS = [
  { key: 'getTransactionFee', value: 1000 },
  { key: 'getCreateAccountFee', value: 100000 },
  { key: 'getCreateNewAccountFeeInSystemContract', value: 1000000 },
  { key: 'getCreateNewAccountBandwidthRate', value: 1 },
  { key: 'getMultiSignFee', value: 1000000 },
  { key: 'getEnergyFee', value: 100 }
]

const word = (value: bigint) => value.toString(16).padStart(64, '0')

const byHexAddress = async <T>(entries: Record<string, T> = {}) =>
  new Map(await Promise.all(Object.entries(entries).map(async ([address, value]) => [await parseAddress(address), value] as const)))

export interface NodeRequest {
  path: string
  headers: Headers
  body: any
}

/** Replaces fetch with a TRON full node; returns every request made to it. */
export const mockTronNode = (state: NodeState = {}): NodeRequest[] => {
  const requests: NodeRequest[] = []

  const answer = async (path: string, body: any): Promise<unknown> => {
    switch (path) {
      case '/walletsolidity/getaccount':
        return (await byHexAddress(state.accounts)).get(body.address) ?? {}
      case '/wallet/getaccountresource':
        return state.resources ?? { freeNetLimit: 600 }
      case '/wallet/getchainparameters':
        return { chainParameter: state.chainParameters ?? MAINNET_PARAMETERS }
      case '/wallet/triggerconstantcontract': {
        if (body.function_selector === 'balanceOf(address)') {
          const balance = (await byHexAddress(state.usdt)).get('41' + body.parameter.slice(24)) ?? 0n
          return { result: { result: true }, constant_result: [word(balance)] }
        }
        if (state.transferReverts) {
          return { result: { result: true, message: '524556455254206f70636f6465206578656375746564' } }
        }
        return {
          result: { result: true },
          energy_used: state.energyUsed ?? 130_285,
          energy_penalty: 65_000,
          constant_result: [word(1n)]
        }
      }
      default:
        throw new Error(`Unexpected request to the TRON node: ${path}`)
    }
  }

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ path, headers: new Headers(init?.headers), body })
    return Response.json(await answer(path, body), { status: state.status ?? 200 })
  })
  return requests
}
