/* Safaricom Daraja client: OAuth token, STK Push, STK Query.
   Plain fetch, no dependencies. `deps` exists so tests can swap fetch and the clock. */

export const deps = {
    fetch: (...args) => fetch(...args),
    now: () => new Date()
};

export class MpesaError extends Error {
    constructor(message, detail) {
        super(message);
        this.name = 'MpesaError';
        this.detail = detail;
    }
}

const tokenCache = { token: null, expiresAt: 0, key: '' };

/* Daraja timestamps are YYYYMMDDHHmmss in East Africa Time (UTC+3). */
export function timestamp(now = deps.now()) {
    const eat = new Date(now.getTime() + 3 * 60 * 60 * 1000);
    return eat.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export function password(cfg, ts) {
    return Buffer.from(`${cfg.shortcode}${cfg.passkey}${ts}`).toString('base64');
}

async function getToken(cfg) {
    const cacheKey = cfg.baseUrl + cfg.consumerKey;
    if (tokenCache.token && tokenCache.key === cacheKey && Date.now() < tokenCache.expiresAt) return tokenCache.token;

    const auth = Buffer.from(`${cfg.consumerKey}:${cfg.consumerSecret}`).toString('base64');
    const res = await deps.fetch(`${cfg.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(15000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) throw new MpesaError('Could not get an M-Pesa access token.', { status: res.status });

    tokenCache.token = data.access_token;
    tokenCache.key = cacheKey;
    tokenCache.expiresAt = Date.now() + Math.max(60, (Number(data.expires_in) || 3599) - 120) * 1000;
    return tokenCache.token;
}

async function post(cfg, path, payload) {
    const token = await getToken(cfg);
    const res = await deps.fetch(`${cfg.baseUrl}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20000)
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
}

/* Sends the payment prompt to the customer's phone.
   Returns { checkoutRequestId, merchantRequestId }. */
export async function stkPush(cfg, { phone, amount }) {
    const ts = timestamp();
    const { ok, data } = await post(cfg, '/mpesa/stkpush/v1/processrequest', {
        BusinessShortCode: cfg.shortcode,
        Password: password(cfg, ts),
        Timestamp: ts,
        TransactionType: cfg.transactionType,
        Amount: amount,
        PartyA: phone,
        PartyB: cfg.partyB,
        PhoneNumber: phone,
        CallBackURL: cfg.callbackUrl,
        AccountReference: cfg.accountReference,
        TransactionDesc: cfg.transactionDesc
    });

    if (!ok || String(data.ResponseCode) !== '0' || !data.CheckoutRequestID) {
        throw new MpesaError('STK push was not accepted.', {
            code: data.errorCode || data.ResponseCode,
            message: data.errorMessage || data.ResponseDescription
        });
    }
    return { checkoutRequestId: data.CheckoutRequestID, merchantRequestId: data.MerchantRequestID };
}

/* Asks Safaricom for the real outcome of a payment.
   Returns { state: 'paid' | 'failed' | 'pending', code, desc }.
   Any unclear answer is 'pending' so we never wrongly fail or confirm a payment. */
export async function stkQuery(cfg, checkoutRequestId) {
    const ts = timestamp();
    let result;
    try {
        result = await post(cfg, '/mpesa/stkpushquery/v1/query', {
            BusinessShortCode: cfg.shortcode,
            Password: password(cfg, ts),
            Timestamp: ts,
            CheckoutRequestID: checkoutRequestId
        });
    } catch {
        return { state: 'pending', code: null, desc: 'query unavailable' };
    }

    const { ok, data } = result;
    // While the customer is still entering their PIN, Daraja answers with an error like
    // 500.001.1001 "The transaction is being processed". That means "not finished yet".
    if (!ok || data.ResultCode === undefined) return { state: 'pending', code: data.errorCode || null, desc: data.errorMessage || '' };

    const code = String(data.ResultCode);
    if (code === '0') return { state: 'paid', code, desc: data.ResultDesc };
    return { state: 'failed', code, desc: data.ResultDesc };
}

/* Maps a Daraja result code to a short reason the front end can explain to the customer. */
export function failureReason(code) {
    switch (String(code)) {
        case '1032': return 'cancelled';
        case '1': return 'insufficient_funds';
        case '1037': return 'timeout';
        case '2001': return 'wrong_pin';
        default: return 'failed';
    }
}
