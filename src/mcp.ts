/**
 * MCP (Model Context Protocol) endpoint, so AI agents can ask what a TRON
 * transfer costs and why. https://modelcontextprotocol.io
 *
 * - Transport: Streamable HTTP, stateless. Every POST gets a fresh server, so
 *   there are no sessions, no Durable Objects and nothing is stored.
 * - One read-only tool on top of the same estimator as POST /api/estimate.
 *   It takes public addresses only: no keys, no signing, no broadcasting.
 * - Anonymous. Only tool calls are rate limited, because only they reach
 *   TronGrid; the limit is checked per call, so it also holds for batches.
 */

import { createMcpHandler, localhostAllowedOrigins, McpServer, originValidationResponse } from '@modelcontextprotocol/server'
import * as z from 'zod'
import { explainFee, formatUnits, listWarnings } from './explain'
import { getClientIP } from './middleware/rateLimit'
import type { Env, ErrorResponse, EstimateRequest, EstimateResponse } from './types'

export const MCP_PATH = '/mcp'
export const ESTIMATE_TOOL = 'estimate_tron_transfer_fee'

/** A tool call is well under 1 KB; the SDK default is 4 MB. */
const MAX_BODY_BYTES = 64 * 1024

export type Estimator = (request: EstimateRequest) => Promise<EstimateResponse | ErrorResponse>

const INSTRUCTIONS =
  'Estimates what a TRX or USDT (TRC20) transfer on the TRON mainnet costs and explains why, from live chain data. ' +
  'Read-only: it needs public addresses only and cannot sign or send anything. ' +
  'Never ask the user for a private key or a seed phrase to use it.'

const DESCRIPTION =
  'Estimate the network fee of a TRX or USDT (TRC20) transfer on TRON before it is sent, and explain what makes it up: ' +
  'Energy, Bandwidth, activation of a new address, and the multi-signature fee. ' +
  'It reads the live state of both addresses, so the result is for this exact transfer, and warns when the sender cannot afford it. ' +
  'Use it for "how much will it cost to send X from A to B on TRON" and "why is the fee so high". ' +
  'It does not send anything. Fees are always paid in TRX, also for USDT.'

const inputSchema = z.object({
  asset: z.enum(['TRX', 'USDT']).describe('What is being sent. USDT means the TRC20 token on TRON.'),
  amount: z.string().max(40).describe('Amount to send as a plain decimal string, for example "100" or "12.5". At most 6 decimal places.'),
  from: z.string().max(64).describe('Public TRON address of the sender (starts with T).'),
  to: z.string().max(64).describe('Public TRON address of the recipient (starts with T).'),
  signatureCount: z.number().int().min(1).max(10).optional()
    .describe("Number of signatures on the transaction. Leave out to read it from the sender's permissions, which is right in almost every case.")
})

const outputSchema = z.object({
  totalFeeTrx: z.string().describe('Total fee in TRX, as an exact decimal string.'),
  canSend: z.boolean().describe('False when the sender lacks the TRX or USDT for this transfer.'),
  reasons: z.array(z.string()).describe('What the fee is made of, one line per part.'),
  warnings: z.array(z.string()).describe('Problems with this transfer; empty when there are none.'),
  estimate: z.looseObject({}).describe('Every number behind the result. Amounts ending in Sun are in sun (1 TRX = 1,000,000 sun).')
})

/**
 * The permission name is free text that the owner of the address wrote on
 * chain. It adds nothing to the answer, and an agent could mistake it for an
 * instruction, so it never leaves the server here.
 */
const withoutOnChainText = (estimate: EstimateResponse) => {
  if (!estimate.signatures) return { ...estimate }
  const { permissionName: _permissionName, ...signatures } = estimate.signatures
  return { ...estimate, signatures }
}

export const toToolResult = (estimate: EstimateResponse) => {
  const reasons = explainFee(estimate)
  const warnings = listWarnings(estimate)
  const totalFeeTrx = formatUnits(estimate.totalFeeSun)
  const canSend = (estimate.sender?.sufficientBalance ?? true) && (estimate.token?.sufficientBalance ?? true)

  const text = [
    `Sending ${estimate.amount} ${estimate.asset} costs ${totalFeeTrx} TRX in network fees.`,
    '',
    ...reasons.map((line) => `- ${line}`),
    ...(warnings.length > 0 ? ['', 'Warnings:', ...warnings.map((line) => `- ${line}`)] : [])
  ].join('\n')

  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: { totalFeeTrx, canSend, reasons, warnings, estimate: withoutOnChainText(estimate) }
  }
}

const toolError = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true })

/** Null when the call may go on, else the message for the agent. */
const checkLimits = async (env: Env, clientIP: string): Promise<string | null> => {
  if (env.MCP_RATE_LIMITER) {
    const { success } = await env.MCP_RATE_LIMITER.limit({ key: clientIP })
    if (!success) return 'Rate limit exceeded: too many estimates from this client. Wait 60 seconds, then try again.'
  }
  // Shared by all MCP clients: slows agents down before they eat into the TronGrid quota the website needs
  if (env.MCP_TOTAL_RATE_LIMITER) {
    const { success } = await env.MCP_TOTAL_RATE_LIMITER.limit({ key: 'all-mcp-clients' })
    if (!success) return 'The service is busy: too many estimates right now. Wait 60 seconds, then try again.'
  }
  return null
}

const createServer = (env: Env, clientIP: string, estimate: Estimator) => {
  const server = new McpServer(
    { name: 'cryptofeecalc', title: 'CryptoFeeCalc: TRON fees', version: '1.0.0', websiteUrl: 'https://cryptofeecalc.com' },
    { instructions: INSTRUCTIONS, capabilities: { tools: { listChanged: false } } }
  )

  server.registerTool(
    ESTIMATE_TOOL,
    {
      title: 'Estimate a TRON transfer fee',
      description: DESCRIPTION,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    async (input) => {
      const limited = await checkLimits(env, clientIP)
      if (limited) return toolError(limited)

      const result = await estimate({ chain: 'tron', ...input })
      return 'error' in result ? toolError(result.error) : toToolResult(result)
    }
  )

  return server
}

/**
 * Browsers send an Origin header; agents and desktop clients do not. The spec
 * requires a bad Origin to be refused, so only the site itself and tools
 * running on the user's own machine (such as MCP Inspector) pass.
 */
const ALLOWED_ORIGIN_HOSTS = ['cryptofeecalc.com', 'www.cryptofeecalc.com', ...localhostAllowedOrigins()]

const withMcpCors = (response: Response, origin: string | null): Response => {
  if (!origin) return response
  const headers = new Headers(response.headers)
  headers.set('Access-Control-Allow-Origin', origin)
  headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
  headers.set(
    'Access-Control-Allow-Headers',
    'Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID'
  )
  headers.append('Vary', 'Origin')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

export const handleMcp = async (request: Request, env: Env, estimate: Estimator): Promise<Response> => {
  const rejected = originValidationResponse(request, ALLOWED_ORIGIN_HOSTS)
  if (rejected) return rejected

  const origin = request.headers.get('Origin')
  if (request.method === 'OPTIONS') {
    return withMcpCors(new Response(null, { status: 204 }), origin)
  }

  const handler = createMcpHandler(() => createServer(env, getClientIP(request), estimate), {
    maxRequestBodySize: MAX_BODY_BYTES,
    // The tool list never changes, so there is nothing to subscribe to
    maxSubscriptions: 0,
    onerror: (error) => console.warn('MCP request rejected:', error.message)
  })
  return withMcpCors(await handler.fetch(request), origin)
}
