/* SMS to applicants through Onfon Media. Onfon has two APIs, and which one we use depends on
   which credentials you put in the environment (everything Onfon-specific lives in this file):

   1. API key + client ID + sender ID  ->  "legacy" API: POST ONFON_API_URL, JSON body
        { ApiKey, ClientId, SenderId, MessageParameters: [{ Number, Text }] }
   2. API username + password + sender ID  ->  developer-portal API: POST {base}/v1/onfonapps/sms:compose
        multipart form, Basic auth, one number in `contacts`

   If both are set, the legacy one is used unless ONFON_MODE=portal. */

import { deps } from './deps.js';

const DEFAULT_PAID_MESSAGE =
    'Congratulations {name}, we have received your Hela Loan application of KSh {amount} and your KSh {fee} fee (M-Pesa ref {receipt}). We will update you within 48 hours. Thank you for choosing Hela Loan!';

const DEFAULT_LEGACY_URL = 'https://api.onfonmedia.co.ke/v1/sms/SendBulkSMS';
const DEFAULT_PORTAL_BASE = 'https://apis.onfonmedia.co.ke';

export class SmsError extends Error {
    constructor(message, detail) {
        super(message);
        this.name = 'SmsError';
        this.detail = detail;
    }
}

/* Read at call time, like the other config. `ready` is false when SMS is off or incomplete. */
export function smsConfig(env = process.env) {
    const enabled = (env.SMS_ENABLED || '').trim().toLowerCase() !== 'false';
    const apiKey = env.ONFON_API_KEY || '';
    const clientId = env.ONFON_CLIENT_ID || '';
    const username = env.ONFON_API_USERNAME || '';
    const password = env.ONFON_API_PASSWORD || '';

    const haveLegacy = Boolean(apiKey && clientId);
    const havePortal = Boolean(username && password);
    const wanted = (env.ONFON_MODE || '').trim().toLowerCase();
    const mode = wanted === 'portal' && havePortal ? 'portal'
        : wanted === 'legacy' && haveLegacy ? 'legacy'
        : haveLegacy ? 'legacy'
        : havePortal ? 'portal'
        : (wanted === 'portal' ? 'portal' : 'legacy');

    const cfg = {
        enabled, mode, apiKey, clientId, username, password,
        senderId: env.ONFON_SENDER_ID || '',
        legacyUrl: env.ONFON_API_URL || DEFAULT_LEGACY_URL,
        portalBase: (env.ONFON_BASE_URL || DEFAULT_PORTAL_BASE).replace(/\/+$/, ''),
        paidMessage: env.SMS_MESSAGE_PAID || DEFAULT_PAID_MESSAGE
    };

    const need = mode === 'legacy'
        ? [['ONFON_API_KEY', apiKey], ['ONFON_CLIENT_ID', clientId]]
        : [['ONFON_API_USERNAME', username], ['ONFON_API_PASSWORD', password]];
    cfg.missing = [...need, ['ONFON_SENDER_ID', cfg.senderId]].filter(([, v]) => !v).map(([k]) => k);
    const url = mode === 'legacy' ? cfg.legacyUrl : cfg.portalBase;
    if (!/^https:\/\//i.test(url)) cfg.missing.push(mode === 'legacy' ? 'ONFON_API_URL (must be https)' : 'ONFON_BASE_URL (must be https)');

    cfg.ready = enabled && cfg.missing.length === 0;
    return cfg;
}

/* Fills {name} {fee} {receipt}. If there is no receipt, the whole "(M-Pesa ref )" part is dropped. */
export function renderTemplate(template, { name, fee, receipt, amount }) {
    const first = String(name || '').trim().split(/\s+/)[0].slice(0, 20) || 'there';
    const loan = amount ? Number(amount).toLocaleString('en-US') : '';
    return String(template)
        .replaceAll('{name}', first)
        .replaceAll('{amount}', loan)
        .replaceAll('{fee}', String(fee))
        .replaceAll('{receipt}', receipt || '')
        .replace(/\s*\(\s*M-?Pesa ref\s*\)/i, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

async function call(url, options) {
    try {
        // Short timeout: Netlify functions are short-lived and Safaricom is waiting on our callback reply
        return await deps.fetch(url, { ...options, signal: AbortSignal.timeout(5000) });
    } catch (err) {
        throw new SmsError('Could not reach the SMS service.', { cause: err && err.name });
    }
}

const isZero = v => v === 0 || v === '0';

async function sendLegacy(cfg, { to, message }) {
    const res = await call(cfg.legacyUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
            SenderId: cfg.senderId,
            IsUnicode: false,
            IsFlash: false,
            ApiKey: cfg.apiKey,
            ClientId: cfg.clientId,
            MessageParameters: [{ Number: to, Text: message }]
        })
    });
    const raw = await res.text().catch(() => '');
    let data = {};
    try { data = JSON.parse(raw); } catch { /* not JSON */ }
    if (!res.ok) {
        // Onfon's own reply is what says why, so keep a short piece of it (it never contains our credentials)
        const why = raw.replace(/\s+/g, ' ').slice(0, 600);
        throw new SmsError(`The SMS service refused the message (HTTP ${res.status})${why ? ': ' + why : ''}.`, { status: res.status, body: data });
    }

    // Onfon can answer HTTP 200 with an error code inside, so check both levels
    if (data.ErrorCode !== undefined && !isZero(data.ErrorCode)) {
        throw new SmsError(`SMS rejected: ${data.ErrorDescription || 'error ' + data.ErrorCode}`, { code: data.ErrorCode });
    }
    const first = Array.isArray(data.Data) ? data.Data[0] : null;
    if (first && first.MessageErrorCode !== undefined && !isZero(first.MessageErrorCode)) {
        throw new SmsError(`SMS rejected: ${first.MessageErrorDescription || 'error ' + first.MessageErrorCode}`, { code: first.MessageErrorCode });
    }
    return { messageId: (first && first.MessageId) || null };
}

async function sendPortal(cfg, { to, message, campaignName }) {
    const auth = Buffer.from(`${cfg.username}:${cfg.password}`).toString('base64');
    const form = new FormData();
    form.set('message', message);
    form.set('senderName', cfg.senderId);
    form.set('campaignName', campaignName);
    form.set('contacts', to);
    form.set('fileExists', 'NO');
    form.set('removeDuplicate', 'YES');

    const res = await call(`${cfg.portalBase}/v1/onfonapps/sms:compose`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' }, // fetch adds the multipart boundary
        body: form
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new SmsError(`The SMS service refused the message (HTTP ${res.status}).`, { status: res.status, body: data });
    return { messageId: null };
}

/* Sends one text to one number (format 2547XXXXXXXX). Throws SmsError on any failure. */
export function sendSms(cfg, args) {
    return cfg.mode === 'portal' ? sendPortal(cfg, args) : sendLegacy(cfg, args);
}
