export interface EstimateRequest {
    chain: 'tron'
    asset: 'TRX'
    amount: string
    from: string
    to: string
    /** Leave out to use the count the sender's permissions require */
    signatureCount?: number
}

export interface BandwidthInfo {
    /**
     * Most Bandwidth a single source can put toward this transfer: the larger of
     * staked and free (sources are never combined), or only staked when the
     * recipient is not activated
     */
    available: string
    stakedAvailable?: string
    freeAvailable?: string
    usedBytes: string
    priceSunPerByte: string
    /** Which source pays: own/delegated stake, the free daily allowance, or a TRX burn */
    source?: 'staked' | 'free' | 'burn'
    burnSun: string
}

export interface SignatureInfo {
    /** Signatures the estimate is for */
    count: number
    /** auto: read from the sender's permissions; manual: given in the request */
    source: 'auto' | 'manual'
    /** Fewest signatures the sender's permissions allow for a TRX transfer */
    required: number
    /** 0 = owner permission, 2+ = active permission used for that count */
    permissionId: number
    permissionName: string
}

export interface SenderInfo {
    /** Spendable TRX on the sender address, in sun (staked TRX not included) */
    balanceSun: string
    /** Amount plus total fee, in sun */
    totalDebitSun: string
    sufficientBalance: boolean
    /** Missing sun when the balance is not enough, else "0" */
    shortfallSun: string
}

export interface EstimateResponse {
    chain: 'tron'
    asset: 'TRX'
    amount: string
    amountSun: string
    from: string
    to: string
    bandwidth: BandwidthInfo
    signatures?: SignatureInfo
    sender?: SenderInfo
    recipientActivated?: boolean
    createAccountFeeSun: string
    /** Extra fee when the transaction carries more than one signature */
    multiSignFeeSun?: string
    totalFeeSun: string
    totalFeeTrx: number
}

export interface HealthResponse {
    status: 'ok'
}

export interface ErrorResponse {
    error: string
}

export interface FeedbackRequest {
    /** Required, 3 to 2000 characters */
    message: string
    /** Optional email or other contact, up to 200 characters */
    contact?: string
    /** Page the form was sent from */
    page?: string
    /** Cloudflare Turnstile token from the widget */
    turnstileToken: string
    /** Honeypot: must stay empty */
    website?: string
}

export interface FeedbackResponse {
    ok: true
}

/** Minimal shape of the Workers `send_email` binding (structured send) */
export interface FeedbackMailer {
    send(message: {
        from: string | { email: string; name: string }
        to: string
        subject: string
        text: string
        replyTo?: string
    }): Promise<unknown>
}

export interface Env {
    TRON_GRID_API_KEY: string
    TRON_GRID_ENDPOINT: string
    RATE_LIMITER: RateLimit
    /** Stricter limit for POST /api/feedback */
    FEEDBACK_RATE_LIMITER?: RateLimit
    /** D1 database with the `feedback` table */
    FEEDBACK_DB?: D1Database
    /** `send_email` binding (Email Routing) */
    FEEDBACK_EMAIL?: FeedbackMailer
    /** Sender on a domain with Email Routing, e.g. feedback@cryptofeecalc.com */
    FEEDBACK_EMAIL_FROM?: string
    /** Verified Email Routing destination address (secret) */
    FEEDBACK_EMAIL_TO?: string
    /** Turnstile secret key (secret) */
    TURNSTILE_SECRET?: string
}
