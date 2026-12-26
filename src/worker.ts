import { TronWeb } from 'tronweb'
import type { EstimateRequest, EstimateResponse, ErrorResponse, Env } from './types'
import { rateLimitMiddleware } from './middleware/rateLimit'
import { calculateTrxFee, readFeeChainParams, toBigInt } from './fee'
import {
  checkBalance,
  detectSignatureRequirement,
  TRIGGER_SMART_CONTRACT_TYPE,
  type SenderAccount
} from './wallet'
import {
  BALANCE_OF_FUNCTION,
  calculateEnergyFee,
  checkTokenBalance,
  decodeUint256,
  parseTokenAmount,
  TRANSFER_FUNCTION,
  TRC20_FEE_LIMIT_SUN,
  USDT_CONTRACT,
  USDT_DECIMALS
} from './trc20'
import { handleFeedback } from './feedback'
import { handleMcp, MCP_PATH } from './mcp'

// Configuration
const ALLOWED_ORIGINS = [
  'https://cryptofeecalc.com',
  'https://www.cryptofeecalc.com',
  'http://localhost:3000' // для локальной разработки
] as const

const MAX_SIGNATURE_COUNT = 10
const SUPPORTED_ASSETS = ['TRX', 'USDT']
// Must match `simple.period` of the RATE_LIMITER binding in wrangler.jsonc
const RATE_LIMIT_PERIOD_SECONDS = 60

// Utility functions
const getOrigin = (request: any) => request.headers.get('Origin')

const getCorsHeaders = (origin:any) => {
  const allowedOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  }
}

const jsonResponse = (data: any, status = 200, request: Request | null = null) => {
  const headers = {
    'Content-Type': 'application/json',
    ...(request ? getCorsHeaders(getOrigin(request)) : {})
  }

  return new Response(JSON.stringify(data), { status, headers })
}

const initTronWeb = (env: Env) =>
  new TronWeb({
    fullHost: env.TRON_GRID_ENDPOINT,
    headers: env.TRON_GRID_API_KEY ? { 'TRON-PRO-API-KEY': env.TRON_GRID_API_KEY } : {}
  })

// Validation
const hasManualSignatureCount = (value: unknown) => value !== undefined && value !== null && value !== ''

const validateEstimateRequest = (body: EstimateRequest) => {
  const { chain, asset, amount, from, to, signatureCount } = body || {}

  if (!chain || chain.toLowerCase() !== 'tron') {
    return { valid: false, error: 'Only chain=tron is supported.' }
  }

  if (!asset || !SUPPORTED_ASSETS.includes(asset.toUpperCase())) {
    return { valid: false, error: 'Only asset=TRX or asset=USDT is supported.' }
  }

  if (!amount || !from || !to) {
    return { valid: false, error: 'amount, from, and to are required.' }
  }

  // Validate amount format
  if (!/^\d+\.?\d*$/.test(amount.toString()) || parseFloat(amount.toString()) <= 0) {
    return { valid: false, error: 'Invalid amount format. Must be a positive number.' }
  }

  if (asset.toUpperCase() === 'USDT' && parseTokenAmount(amount.toString(), USDT_DECIMALS) === null) {
    return { valid: false, error: `USDT amounts can have at most ${USDT_DECIMALS} decimal places.` }
  }

  // Validate TRON addresses
  if (!TronWeb.isAddress(from)) {
    return { valid: false, error: 'Invalid from address.' }
  }

  if (!TronWeb.isAddress(to)) {
    return { valid: false, error: 'Invalid to address.' }
  }

  // signatureCount is optional: without it the count comes from the sender's permissions
  const sigCount = Number(signatureCount)
  if (hasManualSignatureCount(signatureCount) && (!Number.isInteger(sigCount) || sigCount < 1 || sigCount > MAX_SIGNATURE_COUNT)) {
    return {
      valid: false,
      error: `signatureCount must be an integer between 1 and ${MAX_SIGNATURE_COUNT}.`
    }
  }

  return { valid: true }
}

// getAccount returns {} for an address that was never activated
const accountIsActivated = (account: any) => Boolean(account && (account.address || account.create_time))

const signatureInfo = (
  signatures: number,
  manual: boolean,
  detected: ReturnType<typeof detectSignatureRequirement>
) => ({
  count: signatures,
  source: manual ? 'manual' : 'auto',
  required: detected.count,
  permissionId: detected.permissionId,
  permissionName: detected.permissionName
})

// Core estimation logic
const estimateFee = async (tronWeb: TronWeb, body: any) => {
  const validation = validateEstimateRequest(body)
  if (!validation.valid) {
    return { error: validation.error }
  }

  return String(body.asset).toUpperCase() === 'USDT' ? estimateUsdtFee(tronWeb, body) : estimateTrxFee(tronWeb, body)
}

const estimateTrxFee = async (tronWeb: TronWeb, body: any) => {
  const { amount, from, to, signatureCount } = body

  try {
    const amountSun = TronWeb.toSun(amount)

    const [resources, chainParams, fromAccount, toAccount] = await Promise.all([
      tronWeb.trx.getAccountResources(from),
      tronWeb.trx.getChainParameters(),
      tronWeb.trx.getAccount(from),
      tronWeb.trx.getAccount(to)
    ])

    if (!accountIsActivated(fromAccount)) {
      return { error: 'The sender address is not activated yet: it has never received TRX, so it cannot send.' }
    }

    const params = readFeeChainParams(chainParams)
    const detected = detectSignatureRequirement(fromAccount as SenderAccount)
    const manual = hasManualSignatureCount(signatureCount)
    const signatures = manual ? Number(signatureCount) : detected.count

    // Built locally by TronWeb (no node validation), so it works even when the
    // balance is too low; Permission_id is set the way a wallet would set it
    const tx = await tronWeb.transactionBuilder.sendTrx(
      to,
      +amountSun,
      from,
      detected.permissionId > 0 ? { permissionId: detected.permissionId } : {}
    )
    const accountExists = accountIsActivated(toAccount)

    const fee = calculateTrxFee({
      rawDataHex: tx.raw_data_hex,
      signatureCount: signatures,
      resources,
      params,
      recipientExists: accountExists
    })
    const balance = checkBalance((fromAccount as SenderAccount).balance, BigInt(amountSun.toString()), fee.totalFeeSun)

    return {
      chain: 'tron',
      asset: 'TRX',
      amount,
      amountSun: amountSun.toString(),
      from,
      to,
      bandwidth: {
        available: fee.usableAvailable.toString(),
        stakedAvailable: fee.stakedAvailable.toString(),
        freeAvailable: fee.freeAvailable.toString(),
        usedBytes: fee.bandwidthBytes.toString(),
        priceSunPerByte: params.transactionFee.toString(),
        source: fee.bandwidthSource,
        burnSun: fee.bandwidthBurnSun.toString()
      },
      signatures: signatureInfo(signatures, manual, detected),
      sender: {
        balanceSun: balance.balanceSun.toString(),
        totalDebitSun: balance.totalDebitSun.toString(),
        sufficientBalance: balance.sufficient,
        shortfallSun: balance.shortfallSun.toString()
      },
      recipientActivated: accountExists,
      createAccountFeeSun: fee.createAccountFeeSun.toString(),
      multiSignFeeSun: fee.multiSignFeeSun.toString(),
      totalFeeSun: fee.totalFeeSun.toString(),
      totalFeeTrx: Number(fee.totalFeeSun) / 1_000_000
    }
  } catch (error) {
    // Don't expose internal error details in production
    console.error('Estimation error:', error)
    return { error: 'Failed to estimate fee. Please check your inputs and try again.' }
  }
}

/** balanceOf(address) on the USDT contract, in the token's smallest units. */
const readUsdtBalance = async (tronWeb: TronWeb, address: string, caller: string): Promise<bigint> => {
  const res: any = await tronWeb.transactionBuilder.triggerConstantContract(
    USDT_CONTRACT,
    BALANCE_OF_FUNCTION,
    {},
    [{ type: 'address', value: address }],
    caller
  )
  return decodeUint256(res?.constant_result?.[0])
}

const estimateUsdtFee = async (tronWeb: TronWeb, body: any) => {
  const { amount, from, to, signatureCount } = body

  try {
    const amountUnits = parseTokenAmount(String(amount), USDT_DECIMALS) as bigint

    const [resources, chainParams, fromAccount, toAccount] = await Promise.all([
      tronWeb.trx.getAccountResources(from),
      tronWeb.trx.getChainParameters(),
      tronWeb.trx.getAccount(from),
      tronWeb.trx.getAccount(to)
    ])

    if (!accountIsActivated(fromAccount)) {
      return { error: 'The sender address is not activated yet: it has never received TRX, so it cannot send.' }
    }

    const [senderTokens, recipientTokens] = await Promise.all([
      readUsdtBalance(tronWeb, from, from),
      readUsdtBalance(tronWeb, to, from)
    ])

    if (senderTokens === 0n) {
      return { error: 'The sender address has no USDT, so it cannot send USDT.' }
    }

    const token = checkTokenBalance(senderTokens, amountUnits)

    // Run the transfer as a constant call to get its Energy. A transfer above
    // the balance would revert, so with too little USDT run the largest one
    // that goes through: the Energy does not depend on the amount.
    const simulatedUnits = token.sufficient ? amountUnits : senderTokens
    let simulation: any
    try {
      simulation = await tronWeb.transactionBuilder.triggerConstantContract(
        USDT_CONTRACT,
        TRANSFER_FUNCTION,
        {},
        [{ type: 'address', value: to }, { type: 'uint256', value: simulatedUnits.toString() }],
        from
      )
    } catch (error) {
      console.error('USDT transfer simulation failed:', error)
      return { error: 'The USDT contract would reject this transfer, so it cannot be sent.' }
    }
    if (!simulation?.result?.result) {
      return { error: 'The USDT contract would reject this transfer, so it cannot be sent.' }
    }

    const params = readFeeChainParams(chainParams)
    const detected = detectSignatureRequirement(fromAccount as SenderAccount, TRIGGER_SMART_CONTRACT_TYPE)
    const manual = hasManualSignatureCount(signatureCount)
    const signatures = manual ? Number(signatureCount) : detected.count

    // Built locally the way a wallet builds it (fee_limit and Permission_id
    // included), for its exact size; nothing is sent to the node
    const built: any = await tronWeb.transactionBuilder.triggerSmartContract(
      USDT_CONTRACT,
      TRANSFER_FUNCTION,
      {
        feeLimit: TRC20_FEE_LIMIT_SUN,
        txLocal: true,
        ...(detected.permissionId > 0 ? { permissionId: detected.permissionId } : {})
      },
      [{ type: 'address', value: to }, { type: 'uint256', value: amountUnits.toString() }],
      from
    )

    // A TRC20 transfer never creates a TRON account, so the normal Bandwidth
    // rules apply even when the recipient address is not activated
    const bandwidth = calculateTrxFee({
      rawDataHex: built.transaction.raw_data_hex,
      signatureCount: signatures,
      resources,
      params,
      recipientExists: true
    })
    const energy = calculateEnergyFee({
      required: toBigInt(simulation.energy_used),
      resources: resources as any,
      energyFee: params.energyFee
    })

    const totalFeeSun = bandwidth.totalFeeSun + energy.burnSun
    // No TRX moves, but the fee is paid in TRX from the same address
    const trx = checkBalance((fromAccount as SenderAccount).balance, 0n, totalFeeSun)

    return {
      chain: 'tron',
      asset: 'USDT',
      amount,
      amountSun: '0',
      from,
      to,
      token: {
        symbol: 'USDT',
        contract: USDT_CONTRACT,
        decimals: USDT_DECIMALS,
        amountUnits: amountUnits.toString(),
        senderBalanceUnits: senderTokens.toString(),
        recipientBalanceUnits: recipientTokens.toString(),
        recipientHasToken: recipientTokens > 0n,
        sufficientBalance: token.sufficient,
        shortfallUnits: token.shortfall.toString()
      },
      energy: {
        required: energy.required.toString(),
        penalty: toBigInt(simulation.energy_penalty).toString(),
        available: energy.available.toString(),
        fromStake: energy.fromStake.toString(),
        burned: energy.burned.toString(),
        priceSunPerEnergy: params.energyFee.toString(),
        burnSun: energy.burnSun.toString()
      },
      bandwidth: {
        available: bandwidth.usableAvailable.toString(),
        stakedAvailable: bandwidth.stakedAvailable.toString(),
        freeAvailable: bandwidth.freeAvailable.toString(),
        usedBytes: bandwidth.bandwidthBytes.toString(),
        priceSunPerByte: params.transactionFee.toString(),
        source: bandwidth.bandwidthSource,
        burnSun: bandwidth.bandwidthBurnSun.toString()
      },
      signatures: signatureInfo(signatures, manual, detected),
      sender: {
        balanceSun: trx.balanceSun.toString(),
        totalDebitSun: trx.totalDebitSun.toString(),
        sufficientBalance: trx.sufficient,
        shortfallSun: trx.shortfallSun.toString()
      },
      recipientActivated: accountIsActivated(toAccount),
      createAccountFeeSun: '0',
      multiSignFeeSun: bandwidth.multiSignFeeSun.toString(),
      totalFeeSun: totalFeeSun.toString(),
      totalFeeTrx: Number(totalFeeSun) / 1_000_000
    }
  } catch (error) {
    console.error('USDT estimation error:', error)
    return { error: 'Failed to estimate fee. Please check your inputs and try again.' }
  }
}

// The API is not a website: tell search engines not to index any response
const withNoIndex = (response: Response): Response => {
  const headers = new Headers(response.headers)
  headers.set('X-Robots-Tag', 'noindex, nofollow')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

// Adds CORS headers to a response built elsewhere (for example the rate limiter)
const withCors = (response: Response, origin: string | null): Response => {
  const headers = new Headers(response.headers)
  Object.entries(getCorsHeaders(origin)).forEach(([key, value]) => headers.set(key, value))
  return new Response(response.body, { status: response.status, headers })
}

const handleRequest = {
  async handle(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const origin = getOrigin(request)

    // MCP endpoint for AI agents; it has its own Origin and CORS rules, and rate limits per tool call
    if (url.pathname === MCP_PATH) {
      return handleMcp(request, env, (body) => estimateFee(initTronWeb(env), body) as Promise<EstimateResponse | ErrorResponse>)
    }

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(origin)
      })
    }

    // Health check endpoint (also served at the root, so crawlers get 200 instead of 404)
    if ((url.pathname === '/health' || url.pathname === '/') && request.method === 'GET') {
      return jsonResponse({ status: 'ok' }, 200, request)
    }

    // Estimate endpoint
    if (url.pathname === '/api/estimate' && request.method === 'POST') {
      // Rate limit only this endpoint, so unknown paths (bots, scanners) cost nothing
      const rateLimitResult = await rateLimitMiddleware(request, env, RATE_LIMIT_PERIOD_SECONDS)
      if (rateLimitResult.response) {
        // Add CORS headers to rate limit response
        const headers = new Headers(rateLimitResult.response.headers)
        const corsHeaders = getCorsHeaders(origin)
        Object.entries(corsHeaders).forEach(([key, value]) => {
          headers.set(key, value)
        })

        return new Response(rateLimitResult.response.body, {
          status: rateLimitResult.response.status,
          headers
        })
      }

      let payload = null

      try {
        payload = await request.json()
      } catch (error) {
        return jsonResponse({ error: 'Invalid JSON body.' }, 400, request)
      }

      try {
        const tronWeb = initTronWeb(env)
        const result: any = await estimateFee(tronWeb, payload)

        if (result.error) {
          return jsonResponse(result, 400, request)
        }

        return jsonResponse(result, 200, request)
      } catch (error) {
        console.error('Unexpected error:', error)
        return jsonResponse({ error: 'Internal server error.' }, 500, request)
      }
    }

    // Feedback endpoint (form on cryptofeecalc.com)
    if (url.pathname === '/api/feedback' && request.method === 'POST') {
      const rateLimitResult = await rateLimitMiddleware(
        request,
        { RATE_LIMITER: env.FEEDBACK_RATE_LIMITER },
        RATE_LIMIT_PERIOD_SECONDS
      )
      if (rateLimitResult.response) {
        return withCors(rateLimitResult.response, origin)
      }

      let payload: unknown = null
      try {
        payload = await request.json()
      } catch (error) {
        return jsonResponse({ error: 'Invalid JSON body.' }, 400, request)
      }

      try {
        const result = await handleFeedback(payload, env, {
          ip: request.headers.get('CF-Connecting-IP'),
          country: request.headers.get('CF-IPCountry'),
          userAgent: request.headers.get('User-Agent')
        })
        return jsonResponse(result.body, result.status, request)
      } catch (error) {
        console.error('Unexpected feedback error:', error)
        return jsonResponse({ error: 'Internal server error.' }, 500, request)
      }
    }

    // 404 for all other routes
    return jsonResponse({ error: 'Not found' }, 404, request)
  }
}

// Main worker handler
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return withNoIndex(await handleRequest.handle(request, env))
  }
}
