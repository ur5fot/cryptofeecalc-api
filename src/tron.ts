/**
 * The few pieces of TRON this API needs, without TronWeb: addresses, the bytes
 * of the two transactions it measures, and the TronGrid calls.
 *
 * TronWeb also brings axios, ethers, a protobuf runtime and elliptic curve code
 * that a read-only estimate never uses, and most of the CPU time went there
 * (the Workers Free plan allows 10 ms per request).
 */

// --- Addresses ---

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const HEX_ADDRESS = /^41[0-9a-f]{40}$/i
const ADDRESS_LENGTH = 34
/** Prefix 0x41, 20 address bytes, 4 checksum bytes */
const DECODED_LENGTH = 25

const toHexString = (bytes: Uint8Array): string => {
  let hex = ''
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/** Base58 to exactly 25 bytes, or null when the text is not that. */
const decodeBase58 = (text: string): Uint8Array | null => {
  const bytes = new Uint8Array(DECODED_LENGTH)
  for (const char of text) {
    let carry = BASE58.indexOf(char)
    if (carry < 0) return null
    for (let i = DECODED_LENGTH - 1; i >= 0; i--) {
      carry += bytes[i] * 58
      bytes[i] = carry & 0xff
      carry >>= 8
    }
    if (carry > 0) return null
  }
  return bytes
}

const sha256 = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', data))

/**
 * A TRON address, base58 ("T...") or hex ("41..."), as lower-case hex; null
 * when it is not valid. Base58 addresses carry a checksum: the first 4 bytes
 * of a double SHA-256.
 */
export const parseAddress = async (address: unknown): Promise<string | null> => {
  if (typeof address !== 'string') return null
  if (HEX_ADDRESS.test(address)) return address.toLowerCase()
  if (address.length !== ADDRESS_LENGTH) return null

  const decoded = decodeBase58(address)
  if (!decoded || decoded[0] !== 0x41) return null
  const payload = decoded.subarray(0, DECODED_LENGTH - 4)
  const checksum = await sha256(await sha256(payload))
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== decoded[payload.length + i]) return null
  }
  return toHexString(payload)
}

// --- Transactions ---
// Protobuf by hand, as hex: raw_data of a transaction with one contract, as
// defined in java-tron's Tron.proto. Only the size matters for Bandwidth.

/**
 * Reference block, expiration and timestamp. They always take the same number
 * of bytes (2, 8, 6 and 6), so there is no need to ask the node for a block.
 */
const REF_BLOCK_BYTES = '0000'
const REF_BLOCK_HASH = '0000000000000000'
const EXPIRATION = 1_765_548_000_000n
const TIMESTAMP = 1_765_547_940_000n

const varint = (value: bigint): string => {
  let hex = ''
  let rest = BigInt.asUintN(64, value)
  while (rest > 127n) {
    hex += ((rest & 127n) | 128n).toString(16)
    rest >>= 7n
  }
  return hex + rest.toString(16).padStart(2, '0')
}

const numberField = (field: number, value: bigint) => (value === 0n ? '' : varint(BigInt(field << 3)) + varint(value))
const bytesField = (field: number, hex: string) => varint(BigInt((field << 3) | 2)) + varint(BigInt(hex.length / 2)) + hex
const textField = (field: number, text: string) => bytesField(field, toHexString(new TextEncoder().encode(text)))

interface ContractInput {
  type: number
  name: string
  value: string
  permissionId: number
  feeLimit?: bigint
}

const rawData = ({ type, name, value, permissionId, feeLimit = 0n }: ContractInput): string => {
  const parameter = textField(1, `type.googleapis.com/protocol.${name}`) + bytesField(2, value)
  const contract = numberField(1, BigInt(type)) + bytesField(2, parameter) + numberField(5, BigInt(permissionId))
  return (
    bytesField(1, REF_BLOCK_BYTES) +
    bytesField(4, REF_BLOCK_HASH) +
    numberField(8, EXPIRATION) +
    bytesField(11, contract) +
    numberField(14, TIMESTAMP) +
    numberField(18, feeLimit)
  )
}

/** One 32-byte ABI word; throws when the value does not fit. */
const abiWord = (value: bigint): string => {
  const hex = value.toString(16)
  if (value < 0n || hex.length > 64) throw new Error('Value does not fit in uint256')
  return hex.padStart(64, '0')
}

/** The ABI takes the 20 address bytes, without TRON's 0x41 prefix. */
export const encodeAddress = (address: string): string => abiWord(BigInt('0x' + address.slice(2)))
export const encodeTransfer = (to: string, amount: bigint): string => encodeAddress(to) + abiWord(amount)

/** First 4 bytes of keccak256('transfer(address,uint256)') */
const TRANSFER_SELECTOR = 'a9059cbb'

export interface TrxTransfer {
  from: string
  to: string
  amountSun: bigint
  /** 0 = owner permission: wallets then leave the field out */
  permissionId: number
}

/** raw_data of a TRX transfer. Addresses in hex. */
export const trxTransferRawData = ({ from, to, amountSun, permissionId }: TrxTransfer): string =>
  rawData({
    type: 1,
    name: 'TransferContract',
    value: bytesField(1, from) + bytesField(2, to) + numberField(3, amountSun),
    permissionId
  })

export interface TokenTransfer {
  from: string
  to: string
  contract: string
  amount: bigint
  permissionId: number
  feeLimitSun: number
}

/** raw_data of a TRC20 transfer. Addresses in hex. */
export const tokenTransferRawData = ({ from, to, contract, amount, permissionId, feeLimitSun }: TokenTransfer): string =>
  rawData({
    type: 31,
    name: 'TriggerSmartContract',
    value: bytesField(1, from) + bytesField(2, contract) + bytesField(4, TRANSFER_SELECTOR + encodeTransfer(to, amount)),
    permissionId,
    feeLimit: BigInt(feeLimitSun)
  })

// --- Node ---

const REQUEST_TIMEOUT_MS = 30_000

export interface ConstantCall {
  contract: string
  caller: string
  selector: string
  parameter: string
}

/** Read-only calls to a TRON full node (TronGrid). Addresses in hex. */
export const createTronNode = (endpoint: string, apiKey?: string) => {
  const host = endpoint.replace(/\/+$/, '')

  const post = async (path: string, body?: Record<string, unknown>): Promise<any> => {
    const response = await fetch(`${host}/${path}`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    if (!response.ok) throw new Error(`${path} answered ${response.status}`)
    const data: any = await response.json()
    if (data?.Error) throw new Error(`${path}: ${data.Error}`)
    return data
  }

  return {
    /** {} for an address that was never activated */
    getAccount: (address: string) => post('walletsolidity/getaccount', { address }),
    getAccountResources: (address: string) => post('wallet/getaccountresource', { address }),
    getChainParameters: async (): Promise<Array<{ key: string; value?: number }>> =>
      (await post('wallet/getchainparameters')).chainParameter ?? [],
    /** Runs a contract function without a transaction; throws when it reverts. */
    callConstant: async ({ contract, caller, selector, parameter }: ConstantCall) => {
      const data = await post('wallet/triggerconstantcontract', {
        contract_address: contract,
        owner_address: caller,
        function_selector: selector,
        parameter,
        call_value: 0
      })
      if (data?.result?.message) throw new Error(`Contract call failed: ${data.result.message}`)
      return data
    }
  }
}

export type TronNode = ReturnType<typeof createTronNode>
