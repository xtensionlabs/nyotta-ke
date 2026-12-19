/* Framework-free request handlers. Each takes a plain request object and returns
   { status, body }. Netlify functions and the standalone Node server both just call these.

   Payment safety rules, in plain terms:
   - The fee is recomputed here. The browser's number is never trusted.
   - The browser only ever gets our own application id. It never sees Safaricom's CheckoutRequestID,
     so nobody can forge a "paid" callback for an application they did not pay for.
   - A callback saying "success" is double-checked with Safaricom's STK Query before we mark it paid.
   - Callbacks and status checks are idempotent: a finished application is never changed again. */

import crypto from 'node:crypto';
import { loadConfig } from './config.js';
import { feeFor } from './fee.js';
import { validateApplication } from './validation.js';
import { stkPush, stkQuery, failureReason } from './mpesa.js';
import { getStoreInstance } from './store.js';
import { smsConfig, renderTemplate, sendSms } from './sms.js';

const HOUR = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ack = { status: 200, body: { ResultCode: 0, ResultDesc: 'Accepted' } };

const json = (status, body) => ({ status, body });
const nowIso = () => new Date().toISOString();

/* Constant-time token comparison */
function tokenMatches(supplied, expected) {
    const a = Buffer.from(String(supplied || ''));
    const b = Buffer.from(String(expected || ''));
    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

/* Simple fixed-window counter. Returns true if this hit is allowed. */
async function allow(store, key, limit, windowMs) {
    const now = Date.now();
    const rec = (await store.get(key)) || { count: 0, start: now };
    if (now - rec.start > windowMs) { rec.count = 0; rec.start = now; }
    if (rec.count >= limit) return false;
    rec.count += 1;
    await store.set(key, rec);
    return true;
}

async function save(store, record) {
    record.updatedAt = nowIso();
    await store.set(`app:${record.id}`, record);
}

function markPaid(record, receipt) {
    record.status = 'paid';
    record.payment.paidAt = nowIso();
    record.payment.receipt = receipt || record.payment.pendingReceipt || null;
    delete record.payment.pendingReceipt;
}

function markFailed(record, code, desc) {
    record.status = 'failed';
    record.payment.resultCode = code === null || code === undefined ? null : String(code);
    record.payment.resultDesc = desc || null;
    record.payment.reason = failureReason(code);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const LOCK_WAIT_MS = () => (process.env.SMS_LOCK_WAIT_MS !== undefined ? Number(process.env.SMS_LOCK_WAIT_MS) : 700);

/* Texts the applicant once their fee is confirmed. Never throws and never affects the payment:
   a failure is recorded on the application and logged, nothing more.
   Safe to call from several places: it sends at most once per application (a 60 second claim
   stops two requests that land together from both sending). */
async function sendPaidNotice(store, id) {
    try {
        const sms = smsConfig();
        const record = await store.get(`app:${id}`);
        if (!record || record.status !== 'paid') return;
        const prior = record.sms || {};

        if (!sms.ready) {
            // Leave a visible note on the application so the admin list can say why no text went out
            const why = !sms.enabled ? 'SMS_ENABLED is false' : `not configured: ${sms.missing.join(', ')}`;
            if (sms.enabled) console.warn('[sms] Not sending,', why);
            if (!prior.sentAt && prior.skipped !== why) {
                record.sms = { ...prior, skipped: why };
                await save(store, record);
            }
            return;
        }
        if (prior.sentAt) return;
        if (prior.claimedAt && Date.now() - Date.parse(prior.claimedAt) < 60000) return;
        if ((prior.attempts || 0) >= 3) return;

        // Only one request may send. The record itself can't arbitrate (two requests can both read
        // "not sent" and both write), so contenders write a token to a lock key, wait a moment and
        // read it back: they all see the same last write, so exactly one finds its own token.
        const lockKey = `smslock_${id}`;
        const held = await store.get(lockKey);
        if (held && (held.done || Date.now() - held.at < 120000)) return;
        const token = crypto.randomUUID();
        await store.set(lockKey, { token, at: Date.now() });
        await sleep(LOCK_WAIT_MS());
        const won = await store.get(lockKey);
        if (!won || won.token !== token) return;

        delete prior.skipped;
        record.sms = { ...prior, claimedAt: nowIso(), attempts: (prior.attempts || 0) + 1 };
        await save(store, record);

        try {
            const message = renderTemplate(sms.paidMessage, { name: record.name, fee: record.fee, amount: record.amount, receipt: record.payment.receipt });
            await sendSms(sms, { to: record.phone, message, campaignName: `HelaLoan_Receipt_${record.id.slice(0, 8)}` });
            record.sms.sentAt = nowIso();
            delete record.sms.lastError;
            await store.set(lockKey, { token, at: Date.now(), done: true }); // never send again
        } catch (err) {
            await store.set(lockKey, { token, at: 0 }).catch(() => {}); // failed: free the lock so a retry can run
            record.sms.lastError = String(err.message || 'SMS failed').slice(0, 700);
            console.error('[sms] Failed for application', record.id, '-', err.message, err.detail ? JSON.stringify(err.detail) : '');
        }
        delete record.sms.claimedAt;
        await save(store, record);
    } catch (err) {
        console.error('[sms] Unexpected error:', err && err.message);
    }
}

/* What the admin list shows for an application's text message. */
function smsState(s) {
    if (!s) return null;
    if (s.sentAt) return 'sent';
    if (s.lastError) return 'failed';
    if (s.claimedAt) return 'in progress or interrupted';
    if (s.skipped) return 'skipped';
    return null;
}

/* ---------- POST /api/apply ---------- */
export async function handleApply({ body, ip }) {
    const result = validateApplication(body);
    if (!result.ok) return json(400, { error: 'Please check the highlighted details.', fields: result.fields });
    const data = result.data;

    const cfg = loadConfig();
    if (cfg.missing.length) {
        console.error('[apply] Missing configuration:', cfg.missing.join(', '));
        return json(503, { error: 'Payments are not available right now. Please try again later.' });
    }

    const store = await getStoreInstance();

    // Optional test fee (1-199). Only accepted together with the admin token, so the public
    // can never choose their own fee. Wrong tokens are rate-limited to stop guessing.
    let fee = feeFor(data.amount);
    let isTest = false;
    if (body && body.testFee !== undefined && body.testFee !== null && body.testFee !== '') {
        if (!cfg.adminToken || !tokenMatches(body.testToken, cfg.adminToken)) {
            // Only wrong guesses count against the limit; the real owner is never locked out
            if (!(await allow(store, `rl_tok_${ip || 'unknown'}`, 10, HOUR))) {
                return json(429, { error: 'Too many attempts. Please wait a little while and try again.' });
            }
            return json(403, { error: 'Test mode is not allowed.' });
        }
        const t = Number(body.testFee);
        if (!Number.isInteger(t) || t < 1 || t > 199) {
            return json(400, { error: 'Test fee must be a whole number from 1 to 199.' });
        }
        fee = t;
        isTest = true;
    }

    // Stop people using the form to spam M-Pesa prompts onto other people's phones
    // (skipped for the owner's token-verified test payments)
    if (!isTest) {
        const okIp = await allow(store, `rl_ip_${ip || 'unknown'}`, 8, HOUR);
        const okPhone = await allow(store, `rl_phone_${data.phone}`, 4, HOUR);
        if (!okIp || !okPhone) {
            return json(429, { error: 'Too many attempts. Please wait a little while and try again.' });
        }
    }

    const record = {
        id: crypto.randomUUID(),
        createdAt: nowIso(),
        updatedAt: nowIso(),
        status: 'pending_payment',
        name: data.name,
        phone: data.phone,
        email: data.email,
        amount: data.amount,
        fee,
        test: isTest,
        purpose: data.purpose,
        plan: data.plan,
        payment: {}
    };

    try {
        const sent = await stkPush(cfg, { phone: record.phone, amount: record.fee });
        record.payment.checkoutRequestId = sent.checkoutRequestId;
        record.payment.merchantRequestId = sent.merchantRequestId;
        await store.set(`ck_${sent.checkoutRequestId}`, { id: record.id });
        await save(store, record);
        return json(200, { id: record.id, fee: record.fee });
    } catch (err) {
        console.error('[apply] STK push failed:', err.message, err.detail ? JSON.stringify(err.detail) : '');
        record.status = 'failed';
        record.payment.reason = 'could_not_send';
        await save(store, record);
        return json(502, { error: "We couldn't send the M-Pesa prompt. Check the number and try again." });
    }
}

/* Ask Safaricom for the truth on a pending application and update the record. */
async function reconcile(store, cfg, record) {
    if (record.status !== 'pending_payment' || !record.payment.checkoutRequestId) return record;
    const q = await stkQuery(cfg, record.payment.checkoutRequestId);
    if (q.state === 'pending') return record;

    // Re-read so we never overwrite a result that landed while we were asking
    const fresh = (await store.get(`app:${record.id}`)) || record;
    if (fresh.status !== 'pending_payment') return fresh;

    if (q.state === 'paid') markPaid(fresh);
    else markFailed(fresh, q.code, q.desc);
    await save(store, fresh);
    if (fresh.status === 'paid') await sendPaidNotice(store, fresh.id);
    return (await store.get(`app:${fresh.id}`)) || fresh;
}

/* ---------- GET /api/status?id=... ---------- */
export async function handleStatus({ query }) {
    const id = query && query.id;
    if (!id || !UUID.test(id)) return json(400, { error: 'Invalid id.' });

    const store = await getStoreInstance();
    let record = await store.get(`app:${id}`);
    if (!record) return json(404, { error: 'Not found.' });

    // The callback normally settles this within seconds. If it has not, ask Safaricom directly.
    if (record.status === 'pending_payment' && Date.now() - Date.parse(record.createdAt) > 12000) {
        const cfg = loadConfig();
        if (!cfg.missing.length) record = await reconcile(store, cfg, record);
    }

    if (record.status === 'paid') return json(200, { status: 'paid', receipt: record.payment.receipt || null });
    if (record.status === 'failed') return json(200, { status: 'failed', reason: record.payment.reason || 'failed' });
    if (record.status === 'review') return json(200, { status: 'review' });
    return json(200, { status: 'pending' });
}

/* ---------- POST (Safaricom) /stk-callback ---------- */
export async function handleCallback({ body }) {
    const cb = body && body.Body && body.Body.stkCallback;
    if (!cb || !cb.CheckoutRequestID) return json(400, { error: 'Malformed callback.' });

    const store = await getStoreInstance();
    const link = await store.get(`ck_${cb.CheckoutRequestID}`);
    if (!link) {
        console.warn('[callback] Unknown CheckoutRequestID, ignoring.');
        return ack;
    }

    const record = await store.get(`app:${link.id}`);
    if (!record || record.status !== 'pending_payment') return ack; // already settled, nothing to do
    if (cb.MerchantRequestID && cb.MerchantRequestID !== record.payment.merchantRequestId) {
        console.warn('[callback] MerchantRequestID mismatch, ignoring.');
        return ack;
    }

    const code = String(cb.ResultCode);
    record.payment.callbackAt = nowIso();

    if (code !== '0') {
        markFailed(record, code, cb.ResultDesc);
        await save(store, record);
        return ack;
    }

    // Success claimed. Read what was paid.
    const items = (cb.CallbackMetadata && cb.CallbackMetadata.Item) || [];
    const meta = Object.fromEntries(items.map(i => [i.Name, i.Value]));
    const paidAmount = Number(meta.Amount);
    record.payment.pendingReceipt = meta.MpesaReceiptNumber ? String(meta.MpesaReceiptNumber) : null;

    if (paidAmount !== record.fee) {
        console.error('[callback] Amount mismatch for application', record.id);
        record.status = 'review';
        record.payment.note = `Expected ${record.fee}, callback said ${paidAmount}`;
        await save(store, record);
        return ack;
    }

    // Do not trust the callback alone: confirm with Safaricom before marking paid.
    const cfg = loadConfig();
    if (!cfg.missing.length) {
        const q = await stkQuery(cfg, cb.CheckoutRequestID);
        if (q.state === 'paid') markPaid(record);
        else if (q.state === 'failed') markFailed(record, q.code, q.desc);
        // 'pending': leave it; /api/status will reconcile shortly
    }
    await save(store, record);
    if (record.status === 'paid') await sendPaidNotice(store, record.id);
    return ack;
}

/* ---------- GET /api/admin/applications  (Authorization: Bearer ADMIN_TOKEN) ---------- */
export async function handleAdminList({ headers, query }) {
    const cfg = loadConfig();
    if (!cfg.adminToken) return json(503, { error: 'Admin access is not configured.' });

    const supplied = String((headers && (headers.authorization || headers.Authorization)) || '').replace(/^Bearer\s+/i, '');
    if (!tokenMatches(supplied, cfg.adminToken)) return json(401, { error: 'Unauthorized.' });

    const wanted = (query && query.status) || 'paid'; // paid | pending_payment | failed | review | all
    const store = await getStoreInstance();
    const keys = await store.list('app:');
    const rows = [];
    for (const key of keys.slice(0, 1000)) {
        const rec = await store.get(key);
        if (!rec || (wanted !== 'all' && rec.status !== wanted)) continue;
        rows.push({
            id: rec.id, createdAt: rec.createdAt, status: rec.status,
            name: rec.name, phone: rec.phone, email: rec.email,
            amount: rec.amount, fee: rec.fee, test: !!rec.test, purpose: rec.purpose, plan: rec.plan,
            receipt: rec.payment.receipt || null, paidAt: rec.payment.paidAt || null,
            sms: smsState(rec.sms),
            smsError: rec.sms && !rec.sms.sentAt ? (rec.sms.lastError || rec.sms.skipped || undefined) : undefined,
            smsAttempts: rec.sms && rec.sms.attempts ? rec.sms.attempts : undefined
        });
    }
    rows.sort((x, y) => (y.createdAt > x.createdAt ? 1 : -1));
    return json(200, { count: rows.length, applications: rows });
}
