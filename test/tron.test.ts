import { afterEach, describe, expect, it, vi } from 'vitest'
import { estimateBandwidthBytes } from '../src/fee'
import { TRC20_FEE_LIMIT_SUN, USDT_CONTRACT, USDT_CONTRACT_HEX } from '../src/trc20'
import { createTronNode, encodeTransfer, parseAddress, tokenTransferRawData, trxTransferRawData } from '../src/tron'
import reference from './fixtures/tronweb-reference.json'
import { mockTronNode } from './helpers/tronNode'

const [FROM, TO] = reference.addresses

afterEach(() => vi.restoreAllMocks())

describe('parseAddress', () => {
  it('reads base58 and hex addresses like TronWeb', async () => {
    for (const { base58, hex } of reference.addresses) {
      expect(await parseAddress(base58)).toBe(hex)
      expect(await parseAddress(hex)).toBe(hex)
      expect(await parseAddress(hex.toUpperCase())).toBe(hex)
    }
    expect(await parseAddress(USDT_CONTRACT)).toBe(USDT_CONTRACT_HEX)
  })

  it('rejects typos, other networks and anything else', async () => {
    const wrong = [
      FROM.base58.slice(0, -1) + (FROM.base58.endsWith('E') ? 'F' : 'E'), // checksum
      FROM.base58.replace('Q', 'R'),
      FROM.base58.toLowerCase(),
      FROM.base58.slice(1),
      FROM.base58 + ' ',
      '0x' + FROM.hex.slice(2), // Ethereum style
      '42' + FROM.hex.slice(2), // wrong prefix
      '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', // Bitcoin, 34 characters
      'z'.repeat(34),
      'T' + '0'.repeat(33),
      '',
      undefined,
      null,
      123
    ]
    for (const address of wrong) expect(await parseAddress(address), String(address)).toBeNull()
  })
})

describe('transaction bytes', () => {
  it('are the same as TronWeb builds for TRX, byte for byte', () => {
    for (const { amountSun, permissionId, rawDataHex, signedBytes } of reference.trx) {
      const raw = trxTransferRawData({ from: FROM.hex, to: TO.hex, amountSun: BigInt(amountSun), permissionId })
      expect(raw).toBe(rawDataHex)
      expect([1, 2, 5].map((count) => estimateBandwidthBytes(raw, count))).toEqual(signedBytes.map((size) => BigInt(size) + 64n))
    }
  })

  it('are the same as TronWeb builds for USDT, byte for byte', () => {
    for (const { amount, permissionId, rawDataHex, signedBytes } of reference.usdt) {
      const raw = tokenTransferRawData({
        from: FROM.hex,
        to: TO.hex,
        contract: USDT_CONTRACT_HEX,
        amount: BigInt(amount),
        permissionId,
        feeLimitSun: TRC20_FEE_LIMIT_SUN
      })
      expect(raw).toBe(rawDataHex)
      expect([1, 2, 5].map((count) => estimateBandwidthBytes(raw, count))).toEqual(signedBytes.map((size) => BigInt(size) + 64n))
    }
  })

  it('refuses an amount that does not fit in uint256', () => {
    expect(() => encodeTransfer(TO.hex, 2n ** 256n)).toThrow(/uint256/)
  })
})

describe('createTronNode', () => {
  it('sends the API key and hex addresses', async () => {
    const requests = mockTronNode()
    await createTronNode('https://api.trongrid.io/', 'secret').getAccount(FROM.hex)
    expect(requests[0].path).toBe('/walletsolidity/getaccount')
    expect(requests[0].headers.get('TRON-PRO-API-KEY')).toBe('secret')
    expect(requests[0].body).toEqual({ address: FROM.hex })
  })

  it('leaves the key header out without a key', async () => {
    const requests = mockTronNode()
    await createTronNode('https://api.trongrid.io').getChainParameters()
    expect(requests[0].headers.has('TRON-PRO-API-KEY')).toBe(false)
  })

  it('throws on an HTTP error, a node error and a reverted call', async () => {
    const node = createTronNode('https://api.trongrid.io')
    mockTronNode({ status: 429 })
    await expect(node.getAccount(FROM.hex)).rejects.toThrow(/429/)

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ Error: 'class java.lang.Exception' }))
    await expect(node.getAccount(FROM.hex)).rejects.toThrow(/java\.lang\.Exception/)

    mockTronNode({ transferReverts: true })
    const call = { contract: USDT_CONTRACT_HEX, caller: FROM.hex, selector: 'transfer(address,uint256)', parameter: encodeTransfer(TO.hex, 1n) }
    await expect(node.callConstant(call)).rejects.toThrow(/Contract call failed/)
  })
})
