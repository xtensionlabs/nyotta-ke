import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';

import { deps } from '../server/core/deps.js';
import { smsConfig, renderTemplate } from '../server/core/sms.js';
import { resetStoreCache } from '../server/core/store.js';
import { handleApply, handleStatus, handleCallback, handleAdminList } from '../server/core/handlers.js';

const good = {
    name: 'Wakhungu Mwangi', phone: '0719123127', email: '', amount: 25000,
    purpose: 'Business / entrepreneurship', plan: 'Buy stock for my shop.', consent: true
};

let smsCalls;    // every request our code sent to "Onfon"
let smsAnswer;   // what the fake Onfon replies with

const reply = (status, data) => ({ ok: status < 400, status, json: async () => data, text: async () => JSON.stringify(data) });

function mockWorld() {
    smsCalls = [];
    smsAnswer = () => reply(200, { ErrorCode: 0, ErrorDescription: 'Success', Data: [{ MessageErrorCode: 0, MobileNumber: '254719123127', MessageId: 'm-1' }] });
    deps.fetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('onfonmedia')) {
            smsCalls.push({ url: u, headers: opts.headers || {}, body: opts.body });
            return smsAnswer();
        }
        if (u.includes('/oauth/')) return reply(200, { access_token: 'tok', expires_in: '3599' });
        if (u.includes('processrequest')) return reply(200, { MerchantRequestID: 'mr-1', CheckoutRequestID: 'ws_CO_1', ResponseCode: '0' });
        if (u.includes('stkpushquery')) return reply(200, { ResponseCode: '0', ResultCode: '0', ResultDesc: 'ok' });
        throw new Error('unexpected url ' + u);
    };
}

beforeEach(() => {
    for (const k of Object.keys(process.env)) if (k.startsWith('ONFON_') || k.startsWith('SMS_')) delete process.env[k];
    Object.assign(process.env, {
        MPESA_ENV: 'sandbox', MPESA_CONSUMER_KEY: 'k', MPESA_CONSUMER_SECRET: 's', MPESA_PASSKEY: 'pk',
        MPESA_SHORTCODE: '174379', MPESA_TILL_NUMBER: '5551234', MPESA_TRANSACTION_TYPE: 'CustomerBuyGoodsOnline',
        MPESA_CALLBACK_URL: 'https://helaloan.netlify.app/.netlify/functions/stk-callback',
        ADMIN_TOKEN: 'admin-secret', STORE_DRIVER: 'file',
        DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'hela-sms-')),
        // legacy credentials by default
        ONFON_API_KEY: 'key-123', ONFON_CLIENT_ID: 'client-9', ONFON_SENDER_ID: 'HELALOAN',
        SMS_LOCK_WAIT_MS: '0'
    });
    resetStoreCache();
    mockWorld();
});

const callbackBody = (code = 0) => ({
    Body: { stkCallback: {
        MerchantRequestID: 'mr-1', CheckoutRequestID: 'ws_CO_1', ResultCode: code, ResultDesc: code ? 'cancelled' : 'ok',
        ...(code === 0 ? { CallbackMetadata: { Item: [{ Name: 'Amount', Value: 99 }, { Name: 'MpesaReceiptNumber', Value: 'SLK1ABC23' }] } } : {})
    } }
});

const admin = () => handleAdminList({ headers: { authorization: 'Bearer admin-secret' }, query: { status: 'all' } });

/* ---------- helpers ---------- */
test('message template fills name, fee and receipt', () => {
    assert.equal(
        renderTemplate('Hi {name}, fee {fee} ref {receipt}.', { name: 'Wakhungu Mwangi', fee: 117, receipt: 'SLK1ABC23' }),
        'Hi Wakhungu, fee 117 ref SLK1ABC23.');
});

test('a missing receipt drops the whole "(M-Pesa ref )" part instead of leaving a gap', () => {
    const t = 'Hi {name}, we got your KSh {fee} fee (M-Pesa ref {receipt}). Thanks.';
    assert.equal(renderTemplate(t, { name: 'Ann', fee: 100, receipt: null }), 'Hi Ann, we got your KSh 100 fee. Thanks.');
});

test('config picks the API from the credentials you provide', () => {
    assert.equal(smsConfig(process.env).mode, 'legacy');
    assert.equal(smsConfig(process.env).ready, true);

    const portal = smsConfig({ ONFON_API_USERNAME: 'u', ONFON_API_PASSWORD: 'p', ONFON_SENDER_ID: 'HELALOAN' });
    assert.equal(portal.mode, 'portal');
    assert.equal(portal.ready, true);

    const none = smsConfig({ ONFON_SENDER_ID: 'HELALOAN' });
    assert.equal(none.ready, false);
    assert.deepEqual(none.missing, ['ONFON_API_KEY', 'ONFON_CLIENT_ID']);

    assert.equal(smsConfig({ ...process.env, SMS_ENABLED: 'false' }).ready, false);
});

/* ---------- sending ---------- */
test('confirmed payment sends one SMS in the legacy API format', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });

    assert.equal(smsCalls.length, 1);
    const sent = JSON.parse(smsCalls[0].body);
    assert.equal(sent.ApiKey, 'key-123');
    assert.equal(sent.ClientId, 'client-9');
    assert.equal(sent.SenderId, 'HELALOAN');
    assert.equal(sent.MessageParameters.length, 1);
    assert.equal(sent.MessageParameters[0].Number, '254719123127');
    assert.match(sent.MessageParameters[0].Text, /Congratulations Wakhungu,.*KSh 25,000.*KSh 99.*SLK1ABC23/);
    assert.equal((await handleStatus({ query: { id } })).body.status, 'paid');
    assert.equal((await admin()).body.applications[0].sms, 'sent');
});

test('a repeated callback or status check never sends a second SMS', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });
    await handleCallback({ body: callbackBody() });
    await handleStatus({ query: { id } });
    await handleStatus({ query: { id } });
    assert.equal(smsCalls.length, 1);
});

test('portal credentials send a multipart Compose request with Basic auth', async () => {
    delete process.env.ONFON_API_KEY; delete process.env.ONFON_CLIENT_ID;
    Object.assign(process.env, { ONFON_API_USERNAME: 'onfon', ONFON_API_PASSWORD: '!@pas123' });
    await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });

    assert.equal(smsCalls.length, 1);
    assert.equal(smsCalls[0].url, 'https://apis.onfonmedia.co.ke/v1/onfonapps/sms:compose');
    assert.equal(smsCalls[0].headers.Authorization, 'Basic ' + Buffer.from('onfon:!@pas123').toString('base64'));
    const form = smsCalls[0].body;
    assert.ok(form instanceof FormData);
    assert.equal(form.get('contacts'), '254719123127');
    assert.equal(form.get('senderName'), 'HELALOAN');
    assert.match(form.get('campaignName'), /^HelaLoan_Receipt_[0-9a-f]{8}$/);
    assert.match(form.get('message'), /SLK1ABC23/);
});

/* ---------- failure never hurts the payment ---------- */
test('if Onfon is down, the application is still paid and the failure is recorded', async () => {
    smsAnswer = () => reply(500, { error: 'boom' });
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });
    assert.deepEqual((await handleStatus({ query: { id } })).body, { status: 'paid', receipt: 'SLK1ABC23' });
    assert.equal((await admin()).body.applications[0].sms, 'failed');
});

test('an error code inside a 200 response from Onfon counts as a failure', async () => {
    smsAnswer = () => reply(200, { ErrorCode: 12, ErrorDescription: 'Invalid sender id', Data: [] });
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });
    assert.equal((await handleStatus({ query: { id } })).body.status, 'paid');
    assert.equal((await admin()).body.applications[0].sms, 'failed');
});

test('a network error from Onfon does not break the payment', async () => {
    const original = deps.fetch;
    deps.fetch = async (url, opts) => { if (String(url).includes('onfonmedia')) throw new Error('network down'); return original(url, opts); };
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    const cb = await handleCallback({ body: callbackBody() });
    assert.equal(cb.status, 200);
    assert.equal((await handleStatus({ query: { id } })).body.status, 'paid');
});

test('no SMS when it is switched off or credentials are missing, and payment is unaffected', async () => {
    process.env.SMS_ENABLED = 'false';
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody() });
    assert.equal(smsCalls.length, 0);
    assert.equal((await handleStatus({ query: { id } })).body.status, 'paid');

    process.env.SMS_ENABLED = 'true';
    delete process.env.ONFON_SENDER_ID;
    await handleApply({ body: { ...good, phone: '0722000111' }, ip: '2.2.2.2' });
    await handleCallback({ body: callbackBody() });
    assert.equal(smsCalls.length, 0);
});

test('a failed or cancelled payment sends no SMS', async () => {
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    await handleCallback({ body: callbackBody(1032) });
    assert.equal((await handleStatus({ query: { id } })).body.status, 'failed');
    assert.equal(smsCalls.length, 0);
});

test('when SMS is not configured the admin list says why instead of staying blank', async () => {
    await handleApply({ body: good, ip: '1.1.1.1' });
    delete process.env.ONFON_CLIENT_ID;
    await handleCallback({ body: callbackBody() });

    assert.equal(smsCalls.length, 0);
    const row = (await admin()).body.applications[0];
    assert.equal(row.status, 'paid');
    assert.equal(row.sms, 'skipped');
    assert.match(row.smsError, /ONFON_CLIENT_ID/);
});

test('message template can include the loan amount with thousands separators', () => {
    assert.equal(
        renderTemplate('Hi {name}, application of KSh {amount}.', { name: 'Ann Wanjiru', fee: 100, receipt: 'X', amount: 50000 }),
        'Hi Ann, application of KSh 50,000.');
});

test('requests landing at the same moment still send exactly one SMS', async () => {
    process.env.SMS_LOCK_WAIT_MS = '80';
    const { body: { id } } = await handleApply({ body: good, ip: '1.1.1.1' });
    const orig = deps.fetch;
    deps.fetch = async (url, opts) => {
        if (String(url).includes('onfonmedia')) await new Promise(r => setTimeout(r, 40)); // a slow send, so the others overlap it
        return orig(url, opts);
    };
    await Promise.all([
        handleCallback({ body: callbackBody() }),
        handleCallback({ body: callbackBody() }),
        handleStatus({ query: { id } }),
        handleStatus({ query: { id } })
    ]);
    assert.equal(smsCalls.length, 1);
    assert.equal((await admin()).body.applications[0].sms, 'sent');
});
