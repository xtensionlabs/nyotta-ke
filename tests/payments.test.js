import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';

import { deps, timestamp, password } from '../server/core/mpesa.js';
import { feeFor } from '../server/core/fee.js';
import { normalisePhone, validateApplication } from '../server/core/validation.js';
import { resetStoreCache } from '../server/core/store.js';
import { handleApply, handleStatus, handleCallback, handleAdminList } from '../server/core/handlers.js';

const good = {
    name: 'Wakhungu Mwangi', phone: '0719123127', email: '', amount: 25000,
    purpose: 'Business / entrepreneurship', plan: 'Buy stock for my shop.', consent: true
};

let calls;       // every request our code sent to "Safaricom"
let queryAnswer; // what the mocked STK Query returns

function mockSafaricom() {
    calls = [];
    deps.fetch = async (url, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : null;
        calls.push({ url: String(url), body });
        const reply = (status, data) => ({ ok: status < 400, status, json: async () => data });
        if (String(url).includes('/oauth/')) return reply(200, { access_token: 'tok', expires_in: '3599' });
        if (String(url).includes('processrequest')) {
            return reply(200, { MerchantRequestID: 'mr-1', CheckoutRequestID: 'ws_CO_1', ResponseCode: '0', ResponseDescription: 'ok' });
        }
        if (String(url).includes('stkpushquery')) return queryAnswer();
        throw new Error('unexpected url ' + url);
    };
}

beforeEach(() => {
    Object.assign(process.env, {
        MPESA_ENV: 'sandbox', MPESA_CONSUMER_KEY: 'k', MPESA_CONSUMER_SECRET: 's', MPESA_PASSKEY: 'pk',
        MPESA_SHORTCODE: '174379', MPESA_TILL_NUMBER: '5551234', MPESA_TRANSACTION_TYPE: 'CustomerBuyGoodsOnline',
        MPESA_CALLBACK_URL: 'https://helaloan.netlify.app/.netlify/functions/stk-callback',
        ADMIN_TOKEN: 'admin-secret', STORE_DRIVER: 'file',
        DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'hela-'))
    });
    resetStoreCache();
    queryAnswer = () => ({ ok: true, status: 200, json: async () => ({ ResponseCode: '0', ResultCode: '0', ResultDesc: 'The service request is processed successfully.' }) });
    mockSafaricom();
});

const callbackBody = (over = {}) => ({
    Body: { stkCallback: {
        MerchantRequestID: 'mr-1', CheckoutRequestID: 'ws_CO_1', ResultCode: 0, ResultDesc: 'ok',
        CallbackMetadata: { Item: [{ Name: 'Amount', Value: 117 }, { Name: 'MpesaReceiptNumber', Value: 'SLK1ABC23' }] },
        ...over
    } }
});

/* ---------- pure helpers ---------- */
test('fee runs from 100 to a 199 cap', () => {
    assert.equal(feeFor(10000), 100);
    assert.equal(feeFor(100000), 199);
    assert.equal(feeFor(500000), 199);
    assert.equal(feeFor(50000), 144);
    assert.equal(feeFor(25000), 117);
});

test('Daraja timestamp is East Africa Time and password is base64(shortcode+passkey+timestamp)', () => {
    assert.equal(timestamp(new Date('2026-12-08T21:30:05Z')), '20261209003005'); // 21:30 UTC is 00:30 next day EAT
    assert.equal(password({ shortcode: '174379', passkey: 'pk' }, '20261209003005'),
        Buffer.from('174379pk20261209003005').toString('base64'));
});

test('phone numbers are normalised, bad ones rejected', () => {
    for (const p of ['0719123127', '+254719123127', '254719123127', '0719 123 127']) assert.equal(normalisePhone(p), '254719123127');
    assert.equal(normalisePhone('0112345678'), '254112345678');
    for (const p of ['071912312', '0819123127', 'abc', '', null]) assert.equal(normalisePhone(p), null);
});

test('validation catches bad input', () => {
    assert.equal(validateApplication(good).ok, true);
    const bad = validateApplication({ ...good, name: 'Wakhungu', amount: 5000, purpose: 'Gambling', plan: 'x', consent: false });
    assert.equal(bad.ok, false);
    for (const f of ['name', 'amount', 'purpose', 'plan', 'consent']) assert.ok(bad.fields[f], f);
});

/* ---------- full payment flow ---------- */
test('apply sends a correct Till STK push using the server-computed fee', async () => {
    const res = await handleApply({ body: { ...good, fee: 1 }, ip: '1.1.1.1' }); // client-sent fee is ignored
    assert.equal(res.status, 200);
    assert.ok(res.body.id);
    assert.equal('checkoutRequestId' in res.body, false); // never exposed to the browser

    const push = calls.find(c => c.url.includes('processrequest')).body;
    assert.equal(push.Amount, 117);
    assert.equal(push.TransactionType, 'CustomerBuyGoodsOnline');
    assert.equal(push.BusinessShortCode, '174379');
    assert.equal(push.PartyB, '5551234');
    assert.equal(push.PartyA, '254719123127');
    assert.equal(push.CallBackURL, process.env.MPESA_CALLBACK_URL);
    assert.ok(push.AccountReference.length <= 12 && push.TransactionDesc.length <= 13);
});

test('successful callback, confirmed by STK Query, marks the application paid with the receipt', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    assert.deepEqual((await handleStatus({ query: { id } })).body, { status: 'pending' });

    const cb = await handleCallback({ body: callbackBody() });
    assert.equal(cb.body.ResultCode, 0);
    assert.deepEqual((await handleStatus({ query: { id } })).body, { status: 'paid', receipt: 'SLK1ABC23' });

    // A repeated or late callback cannot change a finished application
    await handleCallback({ body: callbackBody({ ResultCode: 1032 }) });
    assert.equal((await handleStatus({ query: { id } })).body.status, 'paid');
});

test('a forged success callback is not trusted when Safaricom says it is not paid', async () => {
    queryAnswer = () => ({ ok: false, status: 500, json: async () => ({ errorCode: '500.001.1001', errorMessage: 'The transaction is being processed' }) });
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });
    assert.equal((await handleStatus({ query: { id } })).body.status, 'pending');
});

test('callback with the wrong amount is held for review, not paid', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    const bad = callbackBody();
    bad.Body.stkCallback.CallbackMetadata.Item[0].Value = 1;
    await handleCallback({ body: bad });
    assert.equal((await handleStatus({ query: { id } })).body.status, 'review');
});

test('cancelled payment is reported with a reason', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: { Body: { stkCallback: { MerchantRequestID: 'mr-1', CheckoutRequestID: 'ws_CO_1', ResultCode: 1032, ResultDesc: 'Request cancelled by user' } } } });
    assert.deepEqual((await handleStatus({ query: { id } })).body, { status: 'failed', reason: 'cancelled' });
});

test('callback for an unknown payment is ignored safely', async () => {
    const res = await handleCallback({ body: callbackBody({ CheckoutRequestID: 'ws_CO_unknown' }) });
    assert.equal(res.status, 200);
});

test('status check falls back to asking Safaricom if the callback never arrives', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    // pretend 30 seconds passed
    const { getStoreInstance } = await import('../server/core/store.js');
    const store = await getStoreInstance();
    const rec = await store.get(`app:${id}`);
    rec.createdAt = new Date(Date.now() - 30000).toISOString();
    await store.set(`app:${id}`, rec);
    assert.equal((await handleStatus({ query: { id } })).body.status, 'paid');
});

/* ---------- safety ---------- */
test('rejects bad ids and unknown applications', async () => {
    assert.equal((await handleStatus({ query: { id: 'nope' } })).status, 400);
    assert.equal((await handleStatus({ query: { id: '00000000-0000-4000-8000-000000000000' } })).status, 404);
});

test('missing configuration returns a safe 503 and sends nothing to Safaricom', async () => {
    delete process.env.MPESA_PASSKEY;
    const res = await handleApply({ body: good, ip: '1.1.1.1' });
    assert.equal(res.status, 503);
    assert.equal(calls.length, 0);
    assert.doesNotMatch(JSON.stringify(res.body), /PASSKEY/);
});

test('one phone number cannot be prompted endlessly', async () => {
    const results = [];
    for (let i = 0; i < 6; i++) results.push((await handleApply({ body: good, ip: `9.9.9.${i}` })).status);
    assert.deepEqual(results.slice(0, 4), [200, 200, 200, 200]);
    assert.equal(results[4], 429);
});

test('admin list needs the token and only shows paid applications by default', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });
    assert.equal((await handleAdminList({ headers: {}, query: {} })).status, 401);
    assert.equal((await handleAdminList({ headers: { authorization: 'Bearer wrong' }, query: {} })).status, 401);
    const ok = await handleAdminList({ headers: { authorization: 'Bearer admin-secret' }, query: {} });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.count, 1);
    assert.equal(ok.body.applications[0].id, id);
    assert.equal(ok.body.applications[0].receipt, 'SLK1ABC23');
});

/* ---------- test fee (owner-only) ---------- */
test('test fee with the admin token charges the chosen amount and is flagged as a test', async () => {
    const res = await handleApply({ body: { ...good, testFee: 5, testToken: 'admin-secret' }, ip: '1.1.1.1' });
    assert.equal(res.status, 200);
    assert.equal(res.body.fee, 5);
    assert.equal(calls.find(c => c.url.includes('processrequest')).body.Amount, 5);

    // callback for KSh 5 is accepted because the stored expected fee is 5
    const cb = callbackBody();
    cb.Body.stkCallback.CallbackMetadata.Item[0].Value = 5;
    await handleCallback({ body: cb });
    const list = await handleAdminList({ headers: { authorization: 'Bearer admin-secret' }, query: {} });
    assert.equal(list.body.applications[0].fee, 5);
    assert.equal(list.body.applications[0].test, true);
});

test('a wrong, empty or missing token can never lower the fee', async () => {
    for (const testToken of ['wrong', '', undefined]) {
        const res = await handleApply({ body: { ...good, testFee: 5, testToken }, ip: '2.2.2.2' });
        assert.equal(res.status, 403);
    }
    assert.equal(calls.filter(c => c.url.includes('processrequest')).length, 0);

    delete process.env.ADMIN_TOKEN; // no token configured at all -> test mode is off
    const off = await handleApply({ body: { ...good, testFee: 5, testToken: 'anything' }, ip: '3.3.3.3' });
    assert.equal(off.status, 403);
});

test('test fee must be a whole number from 1 to 199', async () => {
    for (const testFee of [0, -1, 200, 2.5, 'abc']) {
        const res = await handleApply({ body: { ...good, testFee, testToken: 'admin-secret' }, ip: '4.4.4.4' });
        assert.equal(res.status, 400, String(testFee));
    }
});

test('normal applications are not marked as tests', async () => {
    const res = await handleApply({ body: good, ip: '5.5.5.5' });
    assert.equal(res.body.fee, 117);
    await handleCallback({ body: callbackBody() });
    const list = await handleAdminList({ headers: { authorization: 'Bearer admin-secret' }, query: {} });
    assert.equal(list.body.applications[0].test, false);
});
